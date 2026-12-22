"""Minute agenda worker for Matter schedules, retries, Attention, and notifications."""

from __future__ import annotations

import asyncio
import json
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from loguru import logger

from src.agents.schedule_rule import parse_anchor, parse_rule, prev_occurrence
from src.contacts.service import get_contact_id_for_email, normalize_email
from src.events.publisher import safe_publish
from src.notify.center import NotifyCenter
from src.notify.center_models import NOTIFICATION_SEVERITY_VALUES

from .attention import AttentionService
from .inbox import notice_title
from .models import MatterAttentionKind, MatterRunTrigger
from .repository import MatterRepository
from .run_service import MatterRunService
from .service import MatterService
from .triggers import (
    CALENDAR_ENDED_EVENT_TYPE,
    EVENT_TRIGGER_CRITERIA,
    idempotency_key,
    is_legacy_shape,
    marker_key,
    parse_trigger_set,
)

#: 通知中心行的 `source` 值（design §2.3 的信源枚举）。
#: 🔴 写成常量而不是字面量：时间线 i18n 闸
#: (`frontend/tests/shared/matterTimelineModel.test.ts`) 会把 `src/matters/*.py` 里所有
#: `source="…"` 字面量当成 **matter_event 的 source** 抽走、要求配一条事件来源文案。
#: 这里的 source 是 notification 行的，与事件来源是两回事。
_NOTIFY_SOURCE = "matter"

TICK_SECONDS = 60
CATCHUP_WINDOW = timedelta(minutes=30)
MATTER_RUN_RETRY_BACKOFF = (timedelta(minutes=5), timedelta(minutes=30))

#: `calendar_event_ended` 的回看窗口 —— 沿用 before_start 的迟到不补语义
#: （`src/agents/trigger_worker.FIRE_WINDOW_MIN`，常量本地定义）：app 离线超过它，
#: 错过的「会议结束」不补跑。
CALENDAR_ENDED_FIRE_WINDOW = timedelta(minutes=30)

#: event→matter 关联提案（L4 批次 1 #3）的全局扫描 watermark 与错过上限。
#: watermark 是 `sync_state` KV（不 bump DB_VERSION，`alert.*` 先例）；离线超过
#: 上限的结束会议不补提案 —— 提案的价值窗口就在会后不久。
CALENDAR_ENDED_WATERMARK_KEY = "matters.calendar_ended.watermark"
CALENDAR_PROPOSAL_LOOKBACK_MAX = timedelta(hours=2)


class MatterAgendaWorker:
    def __init__(
        self,
        *,
        repository: MatterRepository,
        sync_store: Any,
        notify_level_reader: Callable[[], str] | None = None,
        clock_ms: Callable[[], int] | None = None,
        run_service: MatterRunService | None = None,
        matter_service: "MatterService | None" = None,
    ):
        self.repository = repository
        self.sync_store = sync_store
        self.notify_level_reader = notify_level_reader or (lambda: "high")
        self.clock_ms = clock_ms or (lambda: int(datetime.now(timezone.utc).timestamp() * 1000))
        self.attention = AttentionService(repository, clock_ms=self.clock_ms)
        self.run_service = run_service or MatterRunService(repository, clock_ms=self.clock_ms)
        #: event→matter 提案的写入口（#3）—— 提案必须走 matters 域唯一写面
        #: （transaction gate 纪律），worker 自己不碰 repository.transaction。
        self.matter_service = matter_service or MatterService(
            repository, clock_ms=self.clock_ms
        )
        #: 通知中心写面（只持 db_path，不开连接；per-call connect 在 NotifyCenter 内部）。
        self._notify_center = NotifyCenter(str(repository.db_path))

    async def run(self, shutdown_event: asyncio.Event) -> None:
        while not shutdown_event.is_set():
            await self.tick()
            try:
                await asyncio.wait_for(shutdown_event.wait(), timeout=TICK_SECONDS)
            except asyncio.TimeoutError:
                pass

    async def tick(self) -> None:
        changed: set[int] = set()
        try:
            await asyncio.to_thread(self._schedule_tick)
            changed.update(await asyncio.to_thread(self._retry_tick))
        except Exception as exc:  # noqa: BLE001
            logger.exception(f"[matter-agenda] schedule/retry tick failed: {exc}")
        try:
            await asyncio.to_thread(self._calendar_proposal_tick)
        except Exception as exc:  # noqa: BLE001
            logger.exception(f"[matter-agenda] calendar proposal tick failed: {exc}")
        try:
            result = await asyncio.to_thread(self.attention.reconcile)
            changed.update(result["changed_matter_ids"])
            if changed:
                # perf-sse-realtime: payload 增发 public_ids —— 前端缓存键用的是
                # publicId 字符串, 之前只发内部数字主键 matter_ids 导致消费端只能按
                # 形状全量失效 (sse-events.md 记为踩坑活证据)。matter_ids 保留一版
                # (SSE 是对外可观察面, 不做无预告的字段删除)。
                safe_publish(
                    "matter.attention",
                    data={
                        "matter_ids": sorted(changed),
                        "public_ids": await asyncio.to_thread(
                            self._public_ids_for, sorted(changed)
                        ),
                    },
                )
            level = await asyncio.to_thread(self._notify_level)
            notifications = await asyncio.to_thread(
                self.attention.eligible_notifications, level
            )
            published = 0
            for signal in notifications:
                matter = signal["matter"]
                safe_publish(
                    "matter.notify",
                    data={
                        "matter_id": signal["matter_id"],
                        "public_id": matter["public_id"],
                        "matter_title": matter["title"],
                        "signal_id": signal["id"],
                        "kind": signal["kind"],
                        "severity": signal["severity"],
                        "why": signal["why"],
                    },
                )
                if signal.get("kind") == MatterAttentionKind.NEEDS_REVIEW:
                    # 通知中心有意不发 needs_review（提案审阅由 run_service 的 reviews
                    # 条目精准覆盖），但必须无条件 ack —— 否则信号永留 eligible，
                    # `matter.notify` 每 tick 重发。
                    await asyncio.to_thread(self._ack_notified, signal)
                    continue
                if await asyncio.to_thread(self._publish_attention_notification, signal):
                    published += 1
                    # 两阶段投递：NC 落库成功才写水位；失败不 ack ⇒ 下一 tick 重试，
                    # NC dedupe 把重试吸收为计次。
                    await asyncio.to_thread(self._ack_notified, signal)
            if published:
                # 批量写：循环里各条 emit_event=False，末尾统一 flush 一条刷新信号
                # （design §3.2；一轮开十条信号不该让前端失效十次）。
                self._notify_center.emit_changed(category="action_required")
        except Exception as exc:  # noqa: BLE001
            logger.exception(f"[matter-agenda] attention tick failed: {exc}")

    def _publish_attention_notification(self, signal: dict[str, Any]) -> bool:
        """关注信号 → 通知中心 action_required 条目（design §7 / §8.c）。返回是否落库。

        两阶段投递（`src/im/worker.py::_notify_publish` 同款）：返回 True 调用方才写
        `last_notified_at` 水位；落库失败不 ack ⇒ 信号留在 eligible，下一 tick 重试。
        macOS 弹窗由 main 的 notification_fanout 消费 `notification.changed` 承担，
        通知中心行是唯一弹窗来源。`needs_review` 的跳过判定在 `tick`（跳过也要 ack）。

        severity 直通：`MatterAttentionSeverity` 与通知中心值域同为 info/warn/critical
        （center_models.py:37-39 已注记「无需映射表」），认不出的值 fail-safe 记 warn
        而不是丢掉这条信号。
        """
        try:
            matter = signal["matter"]
            severity = str(signal.get("severity") or "")
            self._notify_center.publish(
                category="action_required",
                source=_NOTIFY_SOURCE,
                title=notice_title(matter),
                body=str(signal.get("why") or ""),
                severity=(
                    severity if severity in NOTIFICATION_SEVERITY_VALUES else "warn"
                ),
                dedupe_key=f"matter_attention:{int(signal['id'])}",
                payload={
                    "link": {"type": "matter", "publicId": matter["public_id"]},
                    "matter_id": signal["matter_id"],
                    "signal_id": signal["id"],
                    "kind": signal["kind"],
                },
                emit_event=False,
            )
            return True
        except Exception as exc:  # noqa: BLE001 — 通知失败不阻断本轮其余信号 / macOS 链
            logger.warning(
                f"[matter-agenda] notify publish failed signal={signal.get('id')}: {exc}"
            )
            return False

    def _ack_notified(self, signal: dict[str, Any]) -> None:
        """写 `last_notified_at` 投递水位（老 macOS 弹窗链退役后由 worker 自 ack）。

        🔴 死锁纪律：`acknowledge_notified` 自己开事务自己 commit，与 NC publish 的
        独立连接 `BEGIN IMMEDIATE` 前后串行、绝不嵌套。失败只告警：信号留在
        eligible，下一 tick 重发（NC dedupe 吸收为计次）。
        """
        try:
            self.attention.acknowledge_notified(
                signal["matter"]["public_id"], int(signal["id"])
            )
        except Exception as exc:  # noqa: BLE001 — ack 失败不阻断本轮其余信号
            logger.warning(
                f"[matter-agenda] attention ack failed signal={signal.get('id')}: {exc}"
            )

    def _public_ids_for(self, matter_ids: list[int]) -> list[str]:
        """内部数字主键 → public_id（``matter.attention`` payload 用, 保持输入序）。

        失败返 [] —— 消费端 (useEventBridge) 拿不到 public_ids 时回落按形状全量失效,
        与旧行为等价, 不会漏刷。
        """
        if not matter_ids:
            return []
        try:
            with self.repository.connect() as conn:
                placeholders = ",".join("?" for _ in matter_ids)
                rows = conn.execute(
                    f"SELECT id, public_id FROM matter WHERE id IN ({placeholders})",
                    matter_ids,
                ).fetchall()
            by_id = {int(row["id"]): str(row["public_id"]) for row in rows}
            return [by_id[i] for i in matter_ids if i in by_id]
        except Exception as exc:  # noqa: BLE001
            logger.warning(f"[matter-agenda] public_id mapping failed: {exc}")
            return []

    def _notify_level(self) -> str:
        try:
            value = self.notify_level_reader()
        except Exception as exc:  # noqa: BLE001
            logger.warning(f"[matter-agenda] notify level read failed, using high: {exc}")
            return "high"
        return value if value in ("high", "all", "off") else "high"

    def _schedule_tick(self) -> set[int]:
        """遍历所有启用的 trigger entry，按 kind 分派到三条判定路径（P6-B D6/D16）。

        🔴 单条 entry 解析失败**只跳过那一条** —— 一个坏掉的 event trigger 不该顺带
        让同一事项的定时跟进也停摆。
        """
        now = datetime.fromtimestamp(self.clock_ms() / 1000, timezone.utc)
        changed: set[int] = set()
        with self.repository.connect() as conn:
            rows = conn.execute(
                "SELECT id,public_id,schedule_json FROM matter WHERE deleted_at IS NULL "
                "AND archived_at IS NULL AND status NOT IN ('done','canceled') "
                "AND agent_enabled=1 AND schedule_json IS NOT NULL"
            ).fetchall()
        for row in rows:
            matter_id = int(row["id"])
            raw = row["schedule_json"]
            try:
                legacy = is_legacy_shape(raw)
                entries = parse_trigger_set(raw, seed=str(matter_id))
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    f"[matter-agenda] skipping matter={row['public_id']}: {exc}"
                )
                continue
            for entry in entries:
                if not entry.enabled:
                    continue
                try:
                    fired = self._fire_trigger(row, matter_id, entry, now, legacy=legacy)
                except Exception as exc:  # noqa: BLE001
                    logger.warning(
                        f"[matter-agenda] skipping trigger {entry.id} "
                        f"matter={row['public_id']}: {exc}"
                    )
                    continue
                if fired:
                    changed.add(matter_id)
        return changed

    def _fire_trigger(self, row, matter_id: int, entry, now, *, legacy: bool) -> bool:
        """判定单条 trigger 是否该触发；触发则入队并推进 marker。返回是否入队。"""
        if entry.kind == MatterRunTrigger.MANUAL:
            return False
        if entry.kind == MatterRunTrigger.SCHEDULE:
            occurrence = prev_occurrence(
                parse_rule(entry.rule), entry.timezone, parse_anchor(entry.anchor), now
            )
            if occurrence is None or now - occurrence > CATCHUP_WINDOW:
                return False
            stamp = occurrence.isoformat()
            key = marker_key(matter_id, entry, legacy=legacy)
            marker = self.sync_store.get_state(key)
            if marker:
                try:
                    if occurrence <= datetime.fromisoformat(marker):
                        return False
                except ValueError:
                    logger.warning(f"[matter-agenda] invalid marker {key}={marker!r}")
        else:
            # EVENT / CONDITION：判据各自产出一个**稳定**的证据标识；marker 存的就是它。
            # 同一条持续 open 的信号、同一个已消费过的事件，标识不变 ⇒ 只 fire 一次。
            if entry.kind == MatterRunTrigger.EVENT:
                stamp = (
                    self._calendar_ended_evidence(matter_id, now)
                    if entry.event_type == CALENDAR_ENDED_EVENT_TYPE
                    else self._event_evidence(matter_id, entry)
                )
            else:
                stamp = self._condition_evidence(matter_id, entry)
            if stamp is None:
                return False
            key = marker_key(matter_id, entry, legacy=legacy)
            if self.sync_store.get_state(key) == stamp:
                return False

        self.run_service.enqueue_run(
            row["public_id"],
            idempotency_key=idempotency_key(matter_id, entry, stamp, legacy=legacy),
            source=f"matter_{entry.kind}",
            trigger_kind=str(entry.kind),
        )
        self.sync_store.set_state(key, stamp)
        return True

    def _event_evidence(self, matter_id: int, entry) -> str | None:
        """最新一条符合该 event trigger 判据的 `matter_event` 行 id。"""
        event_kind, resource_kinds = EVENT_TRIGGER_CRITERIA[entry.event_type]
        with self.repository.connect() as conn:
            rows = conn.execute(
                "SELECT e.id, e.payload_json FROM matter_event e "
                "WHERE e.matter_id=? AND e.kind=? ORDER BY e.id DESC LIMIT 20",
                (matter_id, event_kind),
            ).fetchall()
            for event_row in rows:
                if not resource_kinds:
                    return f"event:{int(event_row['id'])}"
                try:
                    payload = json.loads(event_row["payload_json"] or "{}")
                except (TypeError, ValueError):
                    continue
                kind = payload.get("resource_kind") or payload.get("kind")
                if kind in resource_kinds:
                    return f"event:{int(event_row['id'])}"
        return None

    def _calendar_ended_evidence(self, matter_id: int, now) -> str | None:
        """本 matter 已确认的 kind='event' 资料里，最近一个「刚结束」的 occurrence。

        证据标识 = ``{ical_uid}|{recurrence_id or ''}|{occurrence_end_iso}`` ——
        markerless 幂等的镜像（before_start 先例）：同一次结束只 fire 一次；改期产生
        新的 end ⇒ 新标识。迟到超窗（``CALENDAR_ENDED_FIRE_WINDOW``）不补。
        日历同步关闭时静默返回 None（判据的数据源不在更新）。
        """
        from src.config import config

        if not config.calendar_caldav_sync_enabled:
            return None
        uids = self._linked_event_uids(matter_id)
        if not uids:
            return None
        from src.calendar_sync.repository import CalendarEventRepository

        calendar_repo = CalendarEventRepository(str(self.repository.db_path), pool=False)
        best = None
        for occ in calendar_repo.list_ended_occurrences(
            now - CALENDAR_ENDED_FIRE_WINDOW, now
        ):
            if occ.row.ical_uid not in uids:
                continue
            if best is None or occ.occurrence_end_utc > best.occurrence_end_utc:
                best = occ
        if best is None:
            return None
        return (
            f"{best.row.ical_uid}|{best.row.recurrence_id or ''}|"
            f"{best.occurrence_end_utc.isoformat()}"
        )

    def _linked_event_uids(self, matter_id: int) -> set[str]:
        """已**确认**关联进本 matter 的 kind='event' 资料 → ical_uid 集。

        未确认的 agent 建议不算 —— 一条 owner 还没接受的提案不该开始驱动跟进 run。
        """
        with self.repository.connect() as conn:
            rows = conn.execute(
                "SELECT r.external_key FROM matter_resource mr "
                "JOIN resource r ON r.id=mr.resource_id "
                "WHERE mr.matter_id=? AND mr.deleted_at IS NULL "
                "AND mr.confirmed_at IS NOT NULL "
                "AND r.provider='mailagent' AND r.kind='event'",
                (matter_id,),
            ).fetchall()
        prefix = "event:"
        return {
            key[len(prefix):]
            for row in rows
            if (key := str(row["external_key"] or "")).startswith(prefix)
        }

    def _condition_evidence(self, matter_id: int, entry) -> str | None:
        """该条件当前是否有 open 信号；返回信号的稳定标识。"""
        with self.repository.connect() as conn:
            signal = conn.execute(
                "SELECT id, subject_key FROM matter_attention "
                "WHERE matter_id=? AND kind=? AND state='open' ORDER BY id LIMIT 1",
                (matter_id, entry.condition),
            ).fetchone()
        if signal is None:
            return None
        return f"signal:{int(signal['id'])}:{signal['subject_key']}"

    # ── event→matter 关联提案（L4 批次 1 #3）────────────────────────────────────

    def _calendar_proposal_tick(self) -> None:
        """会议结束 → 与会者双腿匹配 open matter → unconfirmed link 提案。

        全局 watermark（``sync_state`` KV，上次窗口末端 iso），错过上限 2h 不补；
        挂 60s agenda tick，**不触碰 5s radar 节拍**。零自动写：落库的只有
        ``confirmed_at IS NULL`` 的提案（`propose_calendar_event_resource`），
        确认 / 拒绝恒在 owner 手里。
        """
        from src.config import config

        if not config.calendar_caldav_sync_enabled:
            return
        now = datetime.fromtimestamp(self.clock_ms() / 1000, timezone.utc)
        floor = now - CALENDAR_PROPOSAL_LOOKBACK_MAX
        window_start = floor
        raw = self.sync_store.get_state(CALENDAR_ENDED_WATERMARK_KEY)
        if raw:
            try:
                window_start = max(datetime.fromisoformat(raw), floor)
            except ValueError:
                logger.warning(
                    f"[matter-agenda] invalid calendar watermark {raw!r}, using floor"
                )
        if window_start >= now:
            return
        from src.calendar_sync.repository import CalendarEventRepository

        calendar_repo = CalendarEventRepository(str(self.repository.db_path), pool=False)
        for occurrence in calendar_repo.list_ended_occurrences(window_start, now):
            try:
                self._propose_for_ended_occurrence(occurrence)
            except Exception as exc:  # noqa: BLE001 — 单个会议失败不拖累其余与 watermark
                logger.warning(
                    "[matter-agenda] event proposal failed "
                    f"uid={occurrence.row.ical_uid}: {exc}"
                )
        self.sync_store.set_state(CALENDAR_ENDED_WATERMARK_KEY, now.isoformat())

    def _propose_for_ended_occurrence(self, occurrence) -> None:
        emails = self._attendee_emails(occurrence.row.attendees)
        if not emails:
            return
        row = occurrence.row
        for public_id, matched in self._open_matters_for_emails(emails).items():
            # per-matter 兜底：watermark 在外层无条件推进，单 matter 抛异常若打断
            # 同场会议剩余 matter，那几条提案会永久丢失（不会重扫）。
            try:
                result = self.matter_service.propose_calendar_event_resource(
                    public_id,
                    ical_uid=row.ical_uid,
                    title=row.summary or None,
                    recurrence_id=row.recurrence_id,
                    occurrence_start_ms=int(
                        occurrence.occurrence_start_utc.timestamp() * 1000
                    ),
                    occurrence_end_ms=int(
                        occurrence.occurrence_end_utc.timestamp() * 1000
                    ),
                    matched_emails=matched,
                )
            except Exception as exc:  # noqa: BLE001
                logger.warning(
                    f"[matter-agenda] event proposal failed matter={public_id} "
                    f"uid={row.ical_uid}: {exc}"
                )
                continue
            logger.info(
                f"[matter-agenda] event proposal matter={public_id} "
                f"uid={row.ical_uid}: {result['status']}"
            )

    @staticmethod
    def _attendee_emails(attendees: list) -> list[str]:
        """attendees_json → 归一小写去重的 email 列表（保序）。

        兜底形状兼容：repository 写侧对老数据只包 ``{"email": …}``，消费方不得假设
        name/response/role 在场；无 email 的与会者直接丢（身份判据只有归一 email）。
        """
        seen: list[str] = []
        for attendee in attendees or []:
            raw = attendee.get("email") if isinstance(attendee, dict) else attendee
            email = normalize_email(raw) if isinstance(raw, str) else None
            if email and email not in seen:
                seen.append(email)
        return seen

    def _open_matters_for_emails(self, emails: list[str]) -> dict[str, list[str]]:
        """与会者 email → open matter 的双腿匹配（public_id → 命中的 email 列表）。

        腿 1 = ``contact_email`` 锚点 → ``matter_stakeholder.contact_id``（v67 独立索引）；
        腿 2 = ``matter_stakeholder.email_normalized`` 直匹（老数据 / 未绑 contact 的行）。
        open 判据沿用 agenda worker 先例：未删未归档且 status 不在终态。
        """
        hits: dict[str, list[str]] = {}
        with self.repository.connect() as conn:
            for email in emails:
                contact_id = get_contact_id_for_email(conn, email)
                rows = conn.execute(
                    "SELECT DISTINCT m.public_id FROM matter_stakeholder ms "
                    "JOIN matter m ON m.id=ms.matter_id "
                    "WHERE ms.deleted_at IS NULL AND m.deleted_at IS NULL "
                    "AND m.archived_at IS NULL AND m.status NOT IN ('done','canceled') "
                    "AND m.builtin IS NULL "
                    "AND (ms.email_normalized=? OR (? IS NOT NULL AND ms.contact_id=?))",
                    (email, contact_id, contact_id),
                ).fetchall()
                for row in rows:
                    hits.setdefault(str(row["public_id"]), []).append(email)
        return hits

    def _retry_tick(self) -> set[int]:
        now = self.clock_ms()
        changed: set[int] = set()
        with self.repository.connect() as conn:
            matters = conn.execute(
                "SELECT id,public_id FROM matter WHERE deleted_at IS NULL AND archived_at IS NULL "
                "AND status NOT IN ('done','canceled')"
            ).fetchall()
            histories = {
                int(matter["id"]): conn.execute(
                    "SELECT * FROM matter_run WHERE matter_id=? AND completed_at IS NOT NULL "
                    "ORDER BY completed_at DESC,id DESC",
                    (matter["id"],),
                ).fetchall()
                for matter in matters
            }
        public_ids = {int(matter["id"]): matter["public_id"] for matter in matters}
        for matter_id, rows in histories.items():
            if not rows or rows[0]["status"] != "fail":
                continue
            failures = []
            for row in rows:
                if row["status"] != "fail":
                    break
                failures.append(row)
            latest = failures[0]
            if latest["trigger_kind"] == "manual":
                if self.attention.open_signal(
                    matter_id=matter_id,
                    kind="run_failed",
                    subject_key=f"run:{int(latest['id'])}",
                    severity="critical",
                    why="手动跟进运行失败，需要检查后重试",
                    payload={"run_id": int(latest["id"])},
                    reason_code="run_failed_manual",
                ):
                    changed.add(matter_id)
                continue
            failure_count = len(failures)
            if failure_count <= len(MATTER_RUN_RETRY_BACKOFF):
                completed_at = int(latest["completed_at"] or 0)
                delay_ms = int(
                    MATTER_RUN_RETRY_BACKOFF[failure_count - 1].total_seconds() * 1000
                )
                if now - completed_at < delay_ms:
                    continue
                self.run_service.enqueue_run(
                    public_ids[matter_id],
                    idempotency_key=(
                        f"matter_followup:{matter_id}:retry:{int(latest['id'])}"
                    ),
                    source="matter_retry",
                    trigger_kind="schedule",
                )
            else:
                if self.attention.open_signal(
                    matter_id=matter_id,
                    kind="run_failed",
                    subject_key=f"run:{int(latest['id'])}",
                    severity="critical",
                    why="定时跟进连续失败 3 次，需要人工处理",
                    payload={"run_id": int(latest["id"]), "attempts": failure_count},
                    reason_code="run_failed_scheduled",
                    reason_params={"attempts": failure_count},
                ):
                    changed.add(matter_id)
        return changed
