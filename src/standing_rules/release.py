"""放行的发送和命中记录的绑定（阶段 4 契约 10.6）。

``send-approved`` 带 ``releaseHitId`` 时才走这里；不带的请求不查命中记录。

:func:`bind_release` 整个在一个工作线程里、一个 ``BEGIN IMMEDIATE`` 事务里完成：按编号取
记录，核对结果是 ``allowed``、幂等键和内容哈希相等、没用过、没超过 5 分钟、规则或授权仍
有效（授权还要没过期、Gateway 启动编号没变）；再经调用方交来的 ``enqueue``（``send_approved``
里唯一的那个 ``svc.schedule_send`` 调用点）在同一个连接上排队，窗口用设置值；最后写
``consumed_at`` 和 ``schedule_id``，提交。任何一步出错都整个回滚：没有队列行，记录也没被
用掉。提交之后才发放行通知。

撤销规则或授权也要写锁：在这个事务之前提交的撤销让核对不过（``E_RULE_REVOKED``），之后
提交的撤销会撤回这里排上的行。
"""

from __future__ import annotations

import json
import sqlite3
import time
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Callable, Iterator, Optional

from loguru import logger

from src.notify.center import NotifyCenter
from src.proactive.settings import load_proactive_settings
from src.services.scheduled_send import ScheduledSend
from src.standing_rules.grants import current_gateway_boot
from src.standing_rules.models import HIT_MAX_AGE_MS

#: 等写锁的上限。等不到就抛 ``sqlite3.OperationalError``，接口回 500，不排队、不发。
_BUSY_TIMEOUT_MS = 5000

#: ``enqueue(conn, release_basis, release_hit_id, delay_seconds)``：在给定连接的事务里排队。
Enqueue = Callable[[sqlite3.Connection, str, int, int], ScheduledSend]
_NOTIFY_MAX_RECIPIENTS = 5


class ReleaseBindError(Exception):
    """``code`` 是 ``E_RULE_HIT_INVALID`` 或 ``E_RULE_REVOKED``（都是 409）。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


@dataclass(frozen=True)
class ReleaseBinding:
    hit_id: int
    #: ``rule`` 或 ``task_grant``，原样写进队列行的 ``release_basis``。
    basis: str
    rule_id: Optional[int]
    grant_id: Optional[int]
    window_seconds: int
    recipients: tuple[str, ...]


def _now_ms() -> int:
    return int(time.time() * 1000)


@contextmanager
def _write(db_path: str) -> Iterator[sqlite3.Connection]:
    conn = sqlite3.connect(db_path, timeout=_BUSY_TIMEOUT_MS / 1000)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute(f"PRAGMA busy_timeout = {_BUSY_TIMEOUT_MS}")
        conn.execute("BEGIN IMMEDIATE")
        yield conn
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
    finally:
        conn.close()


def _revoked(
    conn: sqlite3.Connection, basis: str, rule_id: Optional[int], grant_id: Optional[int]
) -> bool:
    if basis == "rule":
        row = conn.execute("SELECT revoked_at FROM standing_rule WHERE id = ?", (rule_id,)).fetchone()
    else:
        row = conn.execute(
            "SELECT revoked_at FROM standing_task_grant WHERE id = ?", (grant_id,)
        ).fetchone()
    return row is None or row["revoked_at"] is not None


def _invalid(hit_id: int, why: str) -> ReleaseBindError:
    logger.info(f"[standing-rules] release hit {hit_id} refused ({why})")
    return ReleaseBindError("E_RULE_HIT_INVALID", f"release hit {hit_id} is not usable: {why}")


def bind_release(
    db_path: str,
    release_hit_id: int,
    *,
    idempotency_key: str,
    content_hash: str,
    enqueue: Enqueue,
) -> ScheduledSend:
    """核对放行记录、排队、标记用掉，一个事务。不对就抛 :class:`ReleaseBindError`，库不变。"""
    window = int(load_proactive_settings(db_path)["rule_send_window_seconds"])
    now = _now_ms()
    with _write(db_path) as conn:
        hit = conn.execute(
            "SELECT * FROM standing_rule_hit WHERE id = ?", (release_hit_id,)
        ).fetchone()
        if hit is None:
            raise _invalid(release_hit_id, "not_found")
        if hit["outcome"] != "allowed":
            raise _invalid(release_hit_id, "not_allowed")
        if hit["idempotency_key"] != idempotency_key:
            raise _invalid(release_hit_id, "idempotency_key")
        if hit["content_hash"] != content_hash:
            raise _invalid(release_hit_id, "content_hash")
        if hit["consumed_at"] is not None:
            raise _invalid(release_hit_id, "consumed")
        if now - int(hit["created_at"]) > HIT_MAX_AGE_MS:
            raise _invalid(release_hit_id, "expired")
        if _revoked(conn, hit["basis"], hit["rule_id"], hit["grant_id"]):
            logger.info(f"[standing-rules] release hit {release_hit_id} refused (revoked)")
            raise ReleaseBindError(
                "E_RULE_REVOKED", f"the rule or grant behind hit {release_hit_id} is revoked"
            )
        if hit["basis"] == "task_grant":
            grant = conn.execute(
                "SELECT expires_at, gateway_boot_id FROM standing_task_grant WHERE id = ?",
                (hit["grant_id"],),
            ).fetchone()
            if int(grant["expires_at"]) <= now:
                raise _invalid(release_hit_id, "grant_expired")
            if grant["gateway_boot_id"] != current_gateway_boot():
                raise _invalid(release_hit_id, "gateway_restarted")
        scheduled = enqueue(conn, hit["basis"], release_hit_id, window)
        conn.execute(
            "UPDATE standing_rule_hit SET consumed_at = ?, schedule_id = ? "
            "WHERE id = ? AND consumed_at IS NULL",
            (now, scheduled.schedule_id, release_hit_id),
        )
    binding = ReleaseBinding(
        hit_id=release_hit_id,
        basis=hit["basis"],
        rule_id=hit["rule_id"],
        grant_id=hit["grant_id"],
        window_seconds=window,
        recipients=tuple(json.loads(hit["recipients_json"]) if hit["recipients_json"] else ()),
    )
    _notify_release(db_path, binding, scheduled)
    return scheduled


def _notify_release(db_path: str, binding: ReleaseBinding, scheduled: ScheduledSend) -> None:
    """放行通知：标题固定，正文只有收件人和窗口秒数，不写主题和正文（契约 10.5、S14）。"""
    logger.info(
        f"[standing-rules] release hit {binding.hit_id} queued as {scheduled.schedule_id} "
        f"(basis={binding.basis}, window={binding.window_seconds}s)"
    )
    try:
        shown = "、".join(binding.recipients[:_NOTIFY_MAX_RECIPIENTS])
        if len(binding.recipients) > _NOTIFY_MAX_RECIPIENTS:
            shown += f" 等 {len(binding.recipients)} 个收件人"
        NotifyCenter(db_path).publish(
            category="system",
            source="standing_rule",
            title="按规则排队发信",
            body=f"收件人：{shown}。{binding.window_seconds} 秒后发出，到点前可以撤回。",
            severity="info",
            dedupe_key=f"standing_release:{binding.hit_id}",
            payload={
                "release_hit_id": binding.hit_id,
                "schedule_id": scheduled.schedule_id,
                "link": {"type": "route", "to": "/settings", "search": {"tab": "ai", "section": "rules"}},
            },
        )
    except Exception as exc:  # noqa: BLE001 — 通知落库失败不影响已经排上的信
        logger.warning(
            f"[standing-rules] release notify failed for hit {binding.hit_id}: {type(exc).__name__}"
        )
