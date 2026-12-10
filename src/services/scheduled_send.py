"""延迟发送队列 —— 撤销发送的后端。

``POST /api/email/send`` 带 ``delaySeconds`` 时, 这次发送先落 ``email_scheduled_send``
表 (sync_store.db, v77), 到点由 serve-api 进程里的 ``ScheduledSendWorker`` 按立即发送
的同一条路径 (``MailWriteService.send``) 发出; 到点之前可以撤回。

状态机: pending → sending → sent | failed, 或 pending → cancelled。认领
(pending → sending) 与撤回 (pending → cancelled) 都是 ``WHERE status='pending'`` 的
条件更新, 同一行只有一方能成功 —— 不会既撤回又发出, 也不会发两次。

进程退出时还没到点的行留在 pending, 下次进程启动立刻补发。启动时卡在 sending 的行
(上个进程发到一半被杀) 不重发: 信可能已经发出, 标 failed 并提示用户去「已发送」确认。
"""

from __future__ import annotations

import dataclasses
import json
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, Callable, Iterator, Optional

from loguru import logger

from src.events.publisher import safe_publish
from src.notify.center import NotifyCenter
from src.services.errors import ServiceError, ServiceNotFoundError
from src.services.guards import Actor
from src.services.mail_write import ComposeRequest, MailWriteService

if TYPE_CHECKING:
    from src.config import Config
    from src.services.context import ServiceDeps

MAX_DELAY_SECONDS = 30

SEND_RESULT_UNKNOWN_CODE = "E_SEND_RESULT_UNKNOWN"
SEND_RESULT_UNKNOWN_MESSAGE = "发送结果未知，请到「已发送」确认"

# 已结束 (sent / failed / cancelled) 的行保留这么久: request_json 带整封信的正文,
# 不清理会无限增长。
_FINISHED_RETENTION_SEC = 30 * 24 * 3600

_WORKER_ACTOR = Actor(kind="system", authenticated=True, label="scheduled-send")


class ScheduledSendStateError(ServiceError):
    """这封信已经不在等待发送 (正在发 / 已发出 / 发送失败), 撤不回。

    ``item`` 是撤回时读到的那一行, 界面按 ``item.status`` 选本地化文案。
    """

    code = "E_INVALID_STATE"

    def __init__(self, message: str, *, item: ScheduledSend) -> None:
        super().__init__(message)
        self.item = item


@dataclass(frozen=True)
class ScheduledSend:
    """``email_scheduled_send`` 的一行。时间都是 epoch 秒。"""

    schedule_id: str
    internal_id: int
    request_json: str
    send_at: float
    status: str
    result: Optional[dict[str, Any]]
    error_code: Optional[str]
    error_message: Optional[str]
    created_at: float
    updated_at: float

    def request(self) -> ComposeRequest:
        return ComposeRequest(**json.loads(self.request_json))


def _from_row(row: sqlite3.Row) -> ScheduledSend:
    return ScheduledSend(
        schedule_id=row["schedule_id"],
        internal_id=row["internal_id"],
        request_json=row["request_json"],
        send_at=row["send_at"],
        status=row["status"],
        result=json.loads(row["result_json"]) if row["result_json"] else None,
        error_code=row["error_code"],
        error_message=row["error_message"],
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


class ScheduledSendStore:
    """``email_scheduled_send`` 的读写。每次调用自开自关连接, 可跨线程 / 进程并发。"""

    def __init__(self, db_path: str) -> None:
        self.db_path = str(db_path)

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, timeout=30.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout = 30000")
        return conn

    @contextmanager
    def _transaction(self) -> Iterator[sqlite3.Connection]:
        conn = self._connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def enqueue(
        self, request: ComposeRequest, *, delay_seconds: int, now: float
    ) -> ScheduledSend:
        item = ScheduledSend(
            schedule_id=str(uuid.uuid4()),
            internal_id=request.internal_id,
            request_json=json.dumps(dataclasses.asdict(request), ensure_ascii=False),
            send_at=now + delay_seconds,
            status="pending",
            result=None,
            error_code=None,
            error_message=None,
            created_at=now,
            updated_at=now,
        )
        with self._transaction() as conn:
            conn.execute(
                "INSERT INTO email_scheduled_send "
                "(schedule_id, internal_id, request_json, send_at, status, "
                " created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)",
                (
                    item.schedule_id,
                    item.internal_id,
                    item.request_json,
                    item.send_at,
                    item.created_at,
                    item.updated_at,
                ),
            )
        return item

    def get(self, schedule_id: str) -> Optional[ScheduledSend]:
        conn = self._connect()
        try:
            row = conn.execute(
                "SELECT * FROM email_scheduled_send WHERE schedule_id = ?",
                (schedule_id,),
            ).fetchone()
        finally:
            conn.close()
        return _from_row(row) if row else None

    def list_unfinished(self) -> list[ScheduledSend]:
        """还没有结果的行 (pending / sending), 按到点先后。

        主进程退出前据此决定要不要等: 只看 pending 的话, 认领之后、SMTP 还没发完的那几秒
        会被当成已经发完。
        """
        conn = self._connect()
        try:
            rows = conn.execute(
                "SELECT * FROM email_scheduled_send "
                "WHERE status IN ('pending', 'sending') ORDER BY send_at"
            ).fetchall()
        finally:
            conn.close()
        return [_from_row(row) for row in rows]

    def cancel(self, schedule_id: str, *, now: float) -> ScheduledSend:
        """撤回一封还在等待发送的信。已撤回的再撤一次算成功 (连点)。

        不存在 → ``ServiceNotFoundError``; 已被认领 (正在发 / 已发出 / 失败) →
        ``ScheduledSendStateError``。
        """
        with self._transaction() as conn:
            row = conn.execute(
                "UPDATE email_scheduled_send SET status = 'cancelled', updated_at = ? "
                "WHERE schedule_id = ? AND status = 'pending' RETURNING *",
                (now, schedule_id),
            ).fetchone()
            if row is None:
                row = conn.execute(
                    "SELECT * FROM email_scheduled_send WHERE schedule_id = ?",
                    (schedule_id,),
                ).fetchone()
        if row is None:
            raise ServiceNotFoundError(f"找不到这次发送的记录: {schedule_id}")
        item = _from_row(row)
        if item.status == "sending":
            raise ScheduledSendStateError("这封信正在发出，撤不回了", item=item)
        if item.status == "sent":
            raise ScheduledSendStateError("这封信已经发出，撤不回了", item=item)
        if item.status == "failed":
            raise ScheduledSendStateError(
                f"这封信已经不在等待发送，撤不回了（{item.error_message}）", item=item
            )
        return item

    def claim_due(self, *, now: float) -> Optional[ScheduledSend]:
        """认领最早到期的一行 (pending → sending)。没有到期的行返回 None。"""
        # 轮询每秒来一次, 绝大多数时候没有到期的行: 先只读看一眼, 不去抢写锁
        # (同一个库上还有同步进程在写)。
        conn = self._connect()
        try:
            due = conn.execute(
                "SELECT 1 FROM email_scheduled_send "
                "WHERE status = 'pending' AND send_at <= ? LIMIT 1",
                (now,),
            ).fetchone()
        finally:
            conn.close()
        if due is None:
            return None
        with self._transaction() as conn:
            row = conn.execute(
                "UPDATE email_scheduled_send SET status = 'sending', updated_at = ? "
                "WHERE status = 'pending' AND schedule_id = ("
                "  SELECT schedule_id FROM email_scheduled_send "
                "  WHERE status = 'pending' AND send_at <= ? "
                "  ORDER BY send_at LIMIT 1"
                ") RETURNING *",
                (now, now),
            ).fetchone()
        return _from_row(row) if row else None

    def mark_sent(
        self, schedule_id: str, result: dict[str, Any], *, now: float
    ) -> None:
        with self._transaction() as conn:
            conn.execute(
                "UPDATE email_scheduled_send "
                "SET status = 'sent', result_json = ?, updated_at = ? "
                "WHERE schedule_id = ? AND status = 'sending'",
                (json.dumps(result, ensure_ascii=False), now, schedule_id),
            )

    def mark_failed(
        self, schedule_id: str, *, error_code: str, error_message: str, now: float
    ) -> Optional[ScheduledSend]:
        with self._transaction() as conn:
            row = conn.execute(
                "UPDATE email_scheduled_send "
                "SET status = 'failed', error_code = ?, error_message = ?, updated_at = ? "
                "WHERE schedule_id = ? AND status = 'sending' RETURNING *",
                (error_code, error_message, now, schedule_id),
            ).fetchone()
        return _from_row(row) if row else None

    def fail_interrupted(self, *, now: float) -> list[ScheduledSend]:
        """把卡在 sending 的行全部标成「发送结果未知」, 返回这些行。

        只该在进程启动时调: 那时本进程还没认领过任何行, sending 只可能是上个进程留下的。
        """
        with self._transaction() as conn:
            rows = conn.execute(
                "UPDATE email_scheduled_send "
                "SET status = 'failed', error_code = ?, error_message = ?, updated_at = ? "
                "WHERE status = 'sending' RETURNING *",
                (SEND_RESULT_UNKNOWN_CODE, SEND_RESULT_UNKNOWN_MESSAGE, now),
            ).fetchall()
        return [_from_row(row) for row in rows]

    def purge_finished(self, *, before: float) -> None:
        with self._transaction() as conn:
            conn.execute(
                "DELETE FROM email_scheduled_send "
                "WHERE status IN ('sent', 'failed', 'cancelled') AND updated_at < ?",
                (before,),
            )


def _event_internal_id(internal_id: int) -> Optional[int]:
    """写全新邮件没有对应的邮件行 (哨兵 -1), 事件信封里不带 internal_id。"""
    return internal_id if internal_id >= 0 else None


class ScheduledSendWorker:
    """把到期的 pending 行发出去。``clock`` / ``ctx_factory`` 可注入 (测试)。"""

    def __init__(
        self,
        config: "Config",
        *,
        ctx_factory: Optional[Callable[[], "ServiceDeps"]] = None,
        clock: Callable[[], float] = time.time,
    ) -> None:
        self._store = ScheduledSendStore(config.sync_store_db_path)
        self._ctx_factory = ctx_factory or (lambda: _service_context(config))
        self._clock = clock
        self._poll_interval_sec = 1.0

    def _db_exists(self) -> bool:
        # sqlite3.connect 会顺手建出空库文件 —— 库还没初始化 (首次启动) 时不碰它。
        return Path(self._store.db_path).is_file()

    def recover(self) -> None:
        """进程启动时跑一次: 上个进程发到一半的行标为结果未知, 清掉过期的已结束行。"""
        if not self._db_exists():
            return
        now = self._clock()
        for item in self._store.fail_interrupted(now=now):
            logger.warning(
                f"[scheduled-send] {item.schedule_id} was interrupted mid-send "
                f"(internal_id={item.internal_id}); marked failed, not resending"
            )
            self._report_failure(item)
        self._store.purge_finished(before=now - _FINISHED_RETENTION_SEC)

    def run_due_once(self) -> int:
        """发出所有已到期的行, 返回处理的行数。"""
        if not self._db_exists():
            return 0
        handled = 0
        while True:
            item = self._store.claim_due(now=self._clock())
            if item is None:
                return handled
            self._send(item)
            handled += 1

    def run(self, stop: threading.Event) -> None:
        """恢复 + 轮询, 直到 ``stop`` 被置位。单轮出错只记日志, 下一轮照常。"""
        recovered = False
        while True:
            try:
                if not recovered:
                    self.recover()
                    recovered = True
                self.run_due_once()
            except sqlite3.OperationalError as exc:
                # 表还没建好 (另一个进程正在迁移) 或库暂时被锁: 下一轮重试。
                logger.debug(f"[scheduled-send] database not ready: {exc}")
            except Exception as exc:  # noqa: BLE001 — 循环不能死, 否则排队的信永远发不出
                logger.warning(f"[scheduled-send] round failed: {exc}")
            if stop.wait(self._poll_interval_sec):
                return

    def _send(self, item: ScheduledSend) -> None:
        try:
            request = item.request()
            svc = MailWriteService(self._ctx_factory())
            result = svc.send(request, actor=_WORKER_ACTOR, confirmed=True)
        except ServiceError as exc:
            self._fail(item, exc.code, exc.message)
            return
        except Exception as exc:  # noqa: BLE001 — 任何失败都要落成 failed, 不能卡在 sending
            self._fail(item, "E_INTERNAL", str(exc) or type(exc).__name__)
            return

        logger.info(
            f"[scheduled-send] {item.schedule_id} sent "
            f"(internal_id={item.internal_id}, message_id={result.message_id})"
        )
        try:
            self._store.mark_sent(
                item.schedule_id,
                {"sent": True, **dataclasses.asdict(result)},
                now=self._clock(),
            )
        except Exception as exc:  # noqa: BLE001
            # 信已经发出。行留在 sending, 下次启动按「发送结果未知」提示用户, 不重发。
            logger.error(
                f"[scheduled-send] {item.schedule_id} sent but not recorded: {exc}"
            )
        safe_publish(
            "email.send.completed",
            internal_id=_event_internal_id(item.internal_id),
            data={
                "schedule_id": item.schedule_id,
                "internal_id": item.internal_id,
                "message_id": result.message_id,
            },
            source="scheduled-send",
        )
        if request.mode == "new" and request.source_draft_id is not None:
            # 发出的是草稿箱里的一封草稿: 发出后把它删掉 (立即发送时由界面在收到
            # 响应后调删除草稿, 这里界面可能已经不在了)。
            try:
                svc.delete_draft(request.source_draft_id, actor=_WORKER_ACTOR)
            except Exception as exc:  # noqa: BLE001 — 信已发出, 草稿残留不算发送失败
                logger.warning(
                    f"[scheduled-send] {item.schedule_id} sent, but deleting draft "
                    f"{request.source_draft_id} failed: {exc}"
                )

    def _fail(self, item: ScheduledSend, error_code: str, error_message: str) -> None:
        logger.warning(
            f"[scheduled-send] {item.schedule_id} failed "
            f"(internal_id={item.internal_id}): {error_code} {error_message}"
        )
        failed = self._store.mark_failed(
            item.schedule_id,
            error_code=error_code,
            error_message=error_message,
            now=self._clock(),
        )
        if failed is not None:
            self._report_failure(failed)

    def _report_failure(self, item: ScheduledSend) -> None:
        safe_publish(
            "email.send.failed",
            internal_id=_event_internal_id(item.internal_id),
            data={
                "schedule_id": item.schedule_id,
                "internal_id": item.internal_id,
                "error_code": item.error_code,
                "error_message": item.error_message,
            },
            source="scheduled-send",
        )
        # 事件发出去没人收就没了, 而失败常常发生在界面不在线的时候 (应用已退出,
        # 或刚启动还没连上事件流)。再落一条通知, 用户回来能看到这封信没发出去。
        unknown = item.error_code == SEND_RESULT_UNKNOWN_CODE
        try:
            subject = (json.loads(item.request_json).get("subject") or "").strip()
            subject = subject[:80] or "(无主题)"
            NotifyCenter(self._store.db_path).publish(
                category="system",
                source="compose",
                title="邮件发送结果未知" if unknown else "邮件没有发出",
                body=(
                    f"「{subject}」{SEND_RESULT_UNKNOWN_MESSAGE}"
                    if unknown
                    else f"「{subject}」没有发出：{(item.error_message or '未知错误')[:240]}"
                ),
                severity="warn",
                dedupe_key=f"email_send_failed:{item.schedule_id}",
                payload={
                    "schedule_id": item.schedule_id,
                    "internal_id": item.internal_id,
                },
            )
        except Exception as exc:  # noqa: BLE001 — 通知落库失败不影响失败状态本身
            logger.warning(
                f"[scheduled-send] notify failed for {item.schedule_id}: {exc}"
            )


def _service_context(config: "Config") -> "ServiceDeps":
    from src.services.context import ServiceContext

    return ServiceContext(config)


def start_scheduled_send_worker(
    config: "Config",
    *,
    stop_event: Optional[threading.Event] = None,
    ctx_factory: Optional[Callable[[], "ServiceDeps"]] = None,
) -> threading.Thread:
    """起延迟发送的守护线程 (serve-api 进程启动时调一次)。"""
    worker = ScheduledSendWorker(config, ctx_factory=ctx_factory)
    thread = threading.Thread(
        target=worker.run,
        args=(stop_event or threading.Event(),),
        name="mailagent-scheduled-send",
        daemon=True,
    )
    thread.start()
    return thread
