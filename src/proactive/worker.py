"""主动作业的 60 秒循环 `ProactiveWorker`（契约 6.1）。

一个 tick 依次做：读设置 → 收尾已经交给发送队列的回信、了结用不上的 → 暂停则只做每日清理 → 看日程（最多五分钟扫一遍） → 规则预筛 → 当天第一次时回看还没回的
旧消息 → 快速通道和到了条件的一批普通信号分诊、把有把握的建议直接放进清单、事件直达 →
晨间简报 → 日间查看 → 了结已经办完的任务、先写好该回的信、提议整理收集箱 → 每日清理。各段各自兜异常，一段失败不影响其余段。

🔴 主动层的模型调用只有 `run_triage` 这一处；回看、简报、日间查看、事件直达都不调模型。
免打扰时段内不调模型；工作时段外（不在免打扰时）照样分诊（契约 3.4）。
有把握的建议任何时段都会开始（只在主动档），通知遵守免打扰。
🔴 暂停时零模型调用、零主动通知，规则预筛也停；信号照常由入口写入（契约 7.5）。
🔴 主动通知只经 `deliver` 发。只有这一个循环会调它，所以当天计数和发送之间没有并发。
🔴 日志只写编号、计数和代码，不写标题和正文。
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import sqlite3
import time as _time
from pathlib import Path
from typing import Any, Callable, Mapping, Optional, Sequence, Union

from loguru import logger

from src.events.publisher import safe_publish
from src.matters.calendar_signals import scan_calendar, withdraw_stale
from src.matters.intake import (
    BACKLOG_RULE_CODES,
    calendar_enabled,
    parse_json_object,
    screen_pending_intakes,
)
from src.matters.organize import refresh_organize_suggestions
from src.matters.repository import MatterRepository
from src.matters.suggestions import MatterSuggestionService
from src.matters.triage import AppliedResult, TriageReport, run_triage
from src.proactive import runs
from src.proactive.auto_done import finish_handled_items
from src.proactive.auto_start import auto_start_since, start_confident_suggestions
from src.proactive.brief import brief_due_day, brief_slot_key, build_brief_output
from src.proactive.clock import current_check_in_slot, local_day, settings_zone, zone_state
from src.proactive.deliver import NOTIFICATION_TITLE_MAX_CHARS, deliver
from src.proactive.lookback import run_lookback
from src.proactive.reply_drafts import tidy_reply_drafts, write_reply_drafts
from src.proactive.settings import load_proactive_settings

DbPath = Union[str, Path]

TICK_SECONDS = 60
#: 每日清理的最后一次本地日期（契约 2.10、6.6）。
MAINTENANCE_STATE_KEY = "proactive.maintenance.last_day"
#: 回看还没回的旧消息的最后一次本地日期（契约 6.8）。
LOOKBACK_STATE_KEY = "proactive.lookback.last_day"
#: 截止时间在这么近之内的行动项和事项事件直达（契约 6.4）。
DUE_SOON_MS = 2 * 60 * 60 * 1000
#: 普通信号分批处理（契约 3.4）：最早一条等满这么久，或攒够这么多条，就分诊一批；
#: 失败之后隔这么久才再试。
BATCH_MAX_WAIT_MS = 3 * 60 * 1000
BATCH_MIN_SIGNALS = 10
BATCH_RETRY_AFTER_MS = 15 * 60 * 1000
#: 日程最多隔这么久扫一遍。
CALENDAR_SCAN_EVERY_MS = 5 * 60 * 1000
#: 一条建议自动开始失败之后隔这么久才再试。
AUTO_START_RETRY_AFTER_MS = 15 * 60 * 1000
#: 四种触发各自的分诊批数（契约 3.4）。
FAST_LANE_MAX_BATCHES = 1
QUEUE_MAX_BATCHES = 1
BRIEF_MAX_BATCHES = 3
CHECK_IN_MAX_BATCHES = 5

_OPEN_MATTER = (
    "m.deleted_at IS NULL AND m.archived_at IS NULL AND m.status NOT IN ('done','canceled')"
)
_ROUTE_TODAY = {"type": "route", "to": "/today"}


def _quoted(template: str, text: Any) -> str:
    """把 ``text`` 截短后填进带「」的固定句子，整句不超过通知标题的上限，收尾的引号不被截掉。"""
    room = NOTIFICATION_TITLE_MAX_CHARS - len(template.format(""))
    return template.format(str(text or "")[: max(room, 0)])


def _suggestion_notice(suggestion: Mapping[str, Any]) -> Optional[str]:
    """通知里怎么说这条建议。助手已经自己开始做的不说，等结果出来再通知。"""
    if suggestion["state"] != "started":
        return _quoted("助手建议：{}", suggestion["title"])
    if suggestion["started_owner"] == "me":
        return _quoted("已加进清单：{}", suggestion["title"])
    return None


def _delivery_output(delivery: str) -> dict[str, Any]:
    return {"delivery": delivery, "deferred": 1 if delivery.startswith("deferred") else 0}


class ProactiveWorker:
    def __init__(
        self,
        db_path: DbPath,
        *,
        clock_ms: Optional[Callable[[], int]] = None,
        triage_client: Any = None,
    ):
        self.db_path = str(db_path)
        self.clock_ms = clock_ms or (lambda: int(_time.time() * 1000))
        #: 测试换桩用；缺省由 `run_triage` 自己建 `LLMClient` 并在用完后关掉。
        self.triage_client = triage_client
        self._last_paused: Optional[bool] = None
        #: 上次被预算拦下时的（本地日、每日预算、分诊模型）；任何一项变了就值得再试。
        self._blocked_at: Optional[tuple[str, Any, Any]] = None
        #: 自动开始失败的建议各自什么时候可以再试。重启后重新计。
        self._auto_start_after: dict[int, int] = {}
        self._calendar_scanned_at: Optional[int] = None

    async def run(self, shutdown_event: asyncio.Event) -> None:
        while not shutdown_event.is_set():
            await self.tick()
            try:
                await asyncio.wait_for(shutdown_event.wait(), timeout=TICK_SECONDS)
            except asyncio.TimeoutError:
                pass

    async def tick(self) -> None:
        now = self.clock_ms()
        # 每个 tick 读一次，改设置不用重启；读失败时它自己回缺省，不抛（契约 8.1）。
        settings = await asyncio.to_thread(load_proactive_settings, self.db_path)
        paused = bool(settings["paused"])
        if self._last_paused is not None and paused != self._last_paused:
            self._publish("status")
        self._last_paused = paused

        # 暂停也要做：用户已经按了发送的，结果总得记上。
        try:
            await asyncio.to_thread(tidy_reply_drafts, self._suggestions(now))
        except Exception as exc:  # noqa: BLE001
            logger.exception(f"[proactive] reply_tidy failed: {type(exc).__name__}")
        if not paused:
            for name, step in (
                ("calendar", self._calendar),
                ("screen", self._screen),
                ("lookback", self._lookback),
                ("triage", self._triage_and_direct),
                ("brief", self._brief),
                ("check_in", self._check_in),
                ("auto_done", self._auto_done),
                ("reply_drafts", self._reply_drafts),
                ("organize", self._organize),
            ):
                try:
                    await step(settings, now)
                except Exception as exc:  # noqa: BLE001 — 一段失败不影响其余段
                    logger.exception(f"[proactive] {name} failed: {type(exc).__name__}")
        try:
            await asyncio.to_thread(self._daily_cleanup, settings, now)
        except Exception as exc:  # noqa: BLE001
            logger.exception(f"[proactive] cleanup failed: {type(exc).__name__}")

    # ── 公共小件 ─────────────────────────────────────────────────────────────

    @staticmethod
    def _publish(scope: str) -> None:
        """提交之后发；载荷只有 scope（契约 9.2）。"""
        safe_publish("assistant.changed", data={"scope": scope})

    def _day(self, settings: Mapping[str, Any], now: int) -> str:
        return local_day(now, settings_zone(settings))

    def _budget_key(self, settings: Mapping[str, Any], now: int) -> tuple[str, Any, Any]:
        return (self._day(settings, now), settings["daily_budget_usd"], settings["triage_model"])

    async def _triage(
        self, settings: Mapping[str, Any], now: int, *, fast_lane_only: bool, max_batches: int
    ) -> TriageReport:
        report = await run_triage(
            self.db_path,
            settings,
            now_ms=now,
            fast_lane_only=fast_lane_only,
            max_batches=max_batches,
            client=self.triage_client,
        )
        budget = self._budget_key(settings, now)
        newly_blocked = report.blocked and self._blocked_at != budget
        if report.blocked:
            self._blocked_at = budget
        # 同一份预算拦下只发一次，免得每个 tick 都让前端刷新一遍。
        if report.batches or newly_blocked:
            self._publish("status")
        return report

    async def _deliver(
        self, settings: Mapping[str, Any], kind: str, now: int, **kwargs: Any
    ) -> str:
        return await asyncio.to_thread(deliver, self.db_path, settings, kind, now_ms=now, **kwargs)

    def _day_marked(self, key: str, day: str) -> bool:
        """`sync_state` 里这个键记的是不是今天。"""
        conn = sqlite3.connect(self.db_path, timeout=30.0)
        try:
            row = conn.execute("SELECT value FROM sync_state WHERE key=?", (key,)).fetchone()
        finally:
            conn.close()
        return row is not None and row[0] == day

    def _mark_day(self, key: str, day: str, now: int) -> None:
        conn = sqlite3.connect(self.db_path, timeout=30.0)
        try:
            conn.execute(
                "INSERT INTO sync_state (key, value, updated_at) VALUES (?, ?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
                (key, day, now / 1000),
            )
            conn.commit()
        finally:
            conn.close()

    def _suggestions(self, now: int) -> MatterSuggestionService:
        return MatterSuggestionService(MatterRepository(self.db_path), clock_ms=lambda: now)

    # ── 看日程（契约 3.1）────────────────────────────────────────────────────

    async def _calendar(self, settings: Mapping[str, Any], now: int) -> None:
        await asyncio.to_thread(self._look_at_calendar, now)

    def _look_at_calendar(self, now: int) -> None:
        if not calendar_enabled():
            return
        # 每个 tick 都收：会议一开始，还排着队的会前准备就不该再送去分诊。
        withdrawn = withdraw_stale(self._suggestions(now), now)
        written = 0
        last = self._calendar_scanned_at
        if last is None or now - last >= CALENDAR_SCAN_EVERY_MS:
            self._calendar_scanned_at = now
            written = scan_calendar(self.db_path, now)
        if written or any(withdrawn.values()):
            logger.info(f"[proactive] calendar signals={written} withdrawn={json.dumps(withdrawn)}")

    # ── 规则预筛（契约 3.3）──────────────────────────────────────────────────

    async def _screen(self, settings: Mapping[str, Any], now: int) -> None:
        await asyncio.to_thread(screen_pending_intakes, self.db_path, now_ms=now)

    # ── 回看还没回的旧消息（契约 6.8）────────────────────────────────────────

    async def _lookback(self, settings: Mapping[str, Any], now: int) -> None:
        await asyncio.to_thread(self._daily_lookback, settings, now)

    def _daily_lookback(self, settings: Mapping[str, Any], now: int) -> None:
        day = self._day(settings, now)
        if self._day_marked(LOOKBACK_STATE_KEY, day):
            return
        # 抛出时不记日期，下个 tick 重来；写进去的信号有去重键，重来不会重复。
        counts = run_lookback(self.db_path, now)
        self._mark_day(LOOKBACK_STATE_KEY, day, now)
        logger.info(f"[proactive] lookback day={day} {json.dumps(counts, sort_keys=True)}")

    # ── 分诊和事件直达（契约 3.4、6.4）───────────────────────────────────────

    def _batch_due(self, settings: Mapping[str, Any], now: int) -> bool:
        """普通信号到没到分诊一批的条件。"""
        if self._blocked_at == self._budget_key(settings, now):
            return False
        if runs.triage_failed_since(self.db_path, now - BATCH_RETRY_AFTER_MS):
            return False
        conn = MatterRepository(self.db_path).connect()
        try:
            # 试过一次的信号单独等：模型漏答时那次调用算成功，不等的话三个 tick 就用完三次机会。
            count, oldest = conn.execute(
                "SELECT COUNT(*), MIN(updated_at) FROM matter_intake "
                "WHERE state='queued' AND (attempts=0 OR updated_at <= ?)",
                (now - BATCH_RETRY_AFTER_MS,),
            ).fetchone()
        finally:
            conn.close()
        return count >= BATCH_MIN_SIGNALS or (
            oldest is not None and oldest <= now - BATCH_MAX_WAIT_MS
        )

    async def _auto_start(self, settings: Mapping[str, Any], now: int) -> None:
        """每次分诊之后都要做，在挑通知和出简报之前：已经进清单的不再当建议说。"""
        self._auto_start_after = {
            sid: after for sid, after in self._auto_start_after.items() if after > now
        }
        failed = await asyncio.to_thread(
            start_confident_suggestions,
            self._suggestions(now),
            settings,
            now,
            skip=set(self._auto_start_after),
        )
        for suggestion_id in failed:
            self._auto_start_after[suggestion_id] = now + AUTO_START_RETRY_AFTER_MS

    async def _auto_done(self, settings: Mapping[str, Any], now: int) -> None:
        await asyncio.to_thread(finish_handled_items, self._suggestions(now), now)

    async def _reply_drafts(self, settings: Mapping[str, Any], now: int) -> None:
        await asyncio.to_thread(write_reply_drafts, self._suggestions(now), settings, now)

    async def _organize(self, settings: Mapping[str, Any], now: int) -> None:
        await asyncio.to_thread(refresh_organize_suggestions, self._suggestions(now))

    async def _triage_and_direct(self, settings: Mapping[str, Any], now: int) -> None:
        # 先记下起点再分诊：主动档的第一拍里新分诊出来的也算新产生的。
        await asyncio.to_thread(auto_start_since, self.db_path, now)
        results: list[AppliedResult] = []
        if zone_state(now, settings) != "quiet":
            report = await self._triage(
                settings, now, fast_lane_only=True, max_batches=FAST_LANE_MAX_BATCHES
            )
            results.extend(report.results)
            if await asyncio.to_thread(self._batch_due, settings, now):
                report = await self._triage(
                    settings, now, fast_lane_only=False, max_batches=QUEUE_MAX_BATCHES
                )
                results.extend(report.results)
        await self._auto_start(settings, now)
        candidates = await asyncio.to_thread(
            self._direct_candidates, results, now, self._day(settings, now)
        )
        for candidate in candidates:
            await self._deliver_direct(settings, now, candidate)

    def _direct_candidates(
        self, results: Sequence[AppliedResult], now: int, day: str
    ) -> list[dict[str, Any]]:
        """这个 tick 要投递决定的事件直达，按契约 6.4 的三类加「等不了」的建议。

        一个分诊结果只出一条：按 p0 事项、核心干系人、等不了的建议的顺序，取第一个
        去重键还没有过投递决定的；到期扫描每个到期时刻一条。
        """
        conn = MatterRepository(self.db_path).connect()
        try:
            out: list[dict[str, Any]] = []
            for result in results:
                urgent = result.suggestion_id if result.urgency == "now" else None
                out.append(
                    {
                        "options": self._result_options(conn, result, day),
                        "suggestion_id": urgent,
                    }
                )
            for row in conn.execute(
                f"SELECT m.public_id, m.title, m.due_at FROM matter m WHERE {_OPEN_MATTER} "
                "AND m.due_at > ? AND m.due_at <= ? ORDER BY m.due_at, m.id",
                (now, now + DUE_SOON_MS),
            ):
                out.append(
                    self._due_option(row["public_id"], None, row["title"], row["due_at"])
                )
            for row in conn.execute(
                "SELECT m.public_id, i.id, i.title, i.due_at FROM matter_item i "
                f"JOIN matter m ON m.id = i.matter_id WHERE {_OPEN_MATTER} AND i.kind='action' "
                "AND i.deleted_at IS NULL AND COALESCE(i.status,'open') NOT IN ('done','canceled') "
                "AND i.due_at > ? AND i.due_at <= ? ORDER BY i.due_at, i.id",
                (now, now + DUE_SOON_MS),
            ):
                out.append(
                    self._due_option(row["public_id"], row["id"], row["title"], row["due_at"])
                )
            return out
        finally:
            conn.close()

    @staticmethod
    def _due_option(
        public_id: str, item_id: Optional[int], title: str, due_at: int
    ) -> dict[str, Any]:
        """``item_id`` 为 None 时是事项本身快到期。"""
        link: dict[str, Any] = {"type": "matter", "publicId": public_id}
        if item_id is not None:
            link["itemId"] = item_id
        return {
            "options": [
                {
                    "rule": "due_2h",
                    "dedupe_key": (
                        f"proactive:direct:due:{public_id}:{item_id or 'matter'}:{int(due_at)}"
                    ),
                    "title": _quoted("「{}」两小时内到期", title),
                    "link": link,
                }
            ],
            "suggestion_id": None,
        }

    @staticmethod
    def _result_options(
        conn: sqlite3.Connection, result: AppliedResult, day: str
    ) -> list[dict[str, Any]]:
        marks = ",".join("?" for _ in result.intake_ids)
        intakes = conn.execute(
            "SELECT id, thread_key, facts_json, rule_code FROM matter_intake "
            f"WHERE id IN ({marks}) ORDER BY id",
            tuple(result.intake_ids),
        ).fetchall()
        facts = {int(r["id"]): parse_json_object(r["facts_json"]) or {} for r in intakes}
        thread_key = next((r["thread_key"] for r in intakes if r["thread_key"]), None)
        anchor = thread_key or f"intake:{min(result.intake_ids)}"
        matter = None
        if result.matter_id is not None:
            matter = conn.execute(
                "SELECT public_id, title, priority FROM matter WHERE id=?", (result.matter_id,)
            ).fetchone()
        suggestion = None
        if result.suggestion_id is not None:
            suggestion = conn.execute(
                "SELECT s.title, s.notified_at, s.state, s.started_owner, m.public_id "
                "FROM matter_suggestion s "
                "LEFT JOIN matter m ON m.id = s.matter_id AND m.builtin IS NULL WHERE s.id=?",
                (result.suggestion_id,),
            ).fetchone()
        announce = _suggestion_notice(suggestion) if suggestion is not None else None
        matter_link = {"type": "matter", "publicId": matter["public_id"]} if matter else None
        options: list[dict[str, Any]] = []
        # 回看来的是几天前的消息，不按「来了新消息」通知；「等不了」的建议照发。
        if all(r["rule_code"] in BACKLOG_RULE_CODES for r in intakes):
            facts = {}
        direct_or_mention = any(f.get("direct_to_me") or f.get("mention") for f in facts.values())
        if (
            matter is not None
            and matter["priority"] == "p0"
            and result.verdict in ("attach", "suggest_task")
            and direct_or_mention
        ):
            options.append(
                {
                    "rule": "p0_matter",
                    "dedupe_key": f"proactive:direct:matter:{matter['public_id']}:{anchor}:{day}",
                    "title": _quoted("「{}」来了新消息", matter["title"]),
                    "link": matter_link,
                }
            )
        core = next(
            (
                intake_id
                for intake_id, f in sorted(facts.items())
                if f.get("core_stakeholder_matter_ids") and f.get("direct_to_me")
            ),
            None,
        )
        if core is not None and result.verdict != "ignore":
            if matter is not None:
                title = _quoted("「{}」来了新消息", matter["title"])
            else:
                title = announce
            if title is not None:
                options.append(
                    {
                        "rule": "core_stakeholder",
                        "dedupe_key": f"proactive:direct:intake:{core}",
                        "title": title,
                        "link": matter_link or _ROUTE_TODAY,
                    }
                )
        if announce is not None and result.urgency == "now" and suggestion["notified_at"] is None:
            options.append(
                {
                    "rule": "urgent_suggestion",
                    "dedupe_key": f"proactive:direct:suggestion:{result.suggestion_id}",
                    "title": announce,
                    "link": (
                        {"type": "matter", "publicId": suggestion["public_id"]}
                        if suggestion["public_id"]
                        else _ROUTE_TODAY
                    ),
                }
            )
        added = suggestion is not None and suggestion["state"] == "started"
        return [{**option, "added": added} for option in options]

    async def _deliver_direct(
        self, settings: Mapping[str, Any], now: int, candidate: Mapping[str, Any]
    ) -> None:
        day = self._day(settings, now)
        for option in candidate["options"]:
            if await asyncio.to_thread(runs.direct_decided, self.db_path, option["dedupe_key"]):
                continue
            delivery = await self._deliver(
                settings,
                "direct",
                now,
                dedupe_key=option["dedupe_key"],
                title=option["title"],
                body="",
                link=option["link"],
                category="action_required",
                severity="warn",
                urgency="now",
            )
            await asyncio.to_thread(self._record_direct, day, now, option, delivery)
            # 已经进清单的不在牌堆里，也不进简报的建议；推迟了就留给下一次日间查看说。
            if candidate["suggestion_id"] is not None and not (
                delivery.startswith("deferred") and option.get("added")
            ):
                await asyncio.to_thread(
                    self._suggestions(now).mark_suggestions_notified, [candidate["suggestion_id"]]
                )
            logger.info(f"[proactive] direct rule={option['rule']} delivery={delivery}")
            return

    def _record_direct(self, day: str, now: int, option: Mapping[str, Any], delivery: str) -> None:
        run_id = runs.start_run(self.db_path, kind="direct", local_day=day, now_ms=now)
        runs.finish_run(
            self.db_path,
            run_id,
            status="ok",
            now_ms=now,
            output={
                "rule": option["rule"],
                **_delivery_output(delivery),
                "dedupe_key": option["dedupe_key"],
            },
        )

    # ── 晨间简报（契约 6.2）──────────────────────────────────────────────────

    def _record_slot(
        self, kind: str, day: str, slot_key: str, now: int, **finish: Any
    ) -> Optional[int]:
        """干完活之后才写这一行，插入紧接着收尾：分诊要几十秒到几分钟，先占时刻再干活的话，
        应用在中途退出会留下一行 running，当天这一份就再也补不回来。主动循环只有一个、tick
        串行，这一行只用来跨重启不重复，不承担互斥。撞上唯一索引（不该发生）返回 None。"""
        run_id = runs.start_run(
            self.db_path, kind=kind, local_day=day, now_ms=now, slot_key=slot_key
        )
        if run_id is not None:
            runs.finish_run(self.db_path, run_id, now_ms=now, **finish)
        return run_id

    async def _brief(self, settings: Mapping[str, Any], now: int) -> None:
        day = brief_due_day(now, settings)
        if day is None:
            return
        slot_key = brief_slot_key(day)
        if await asyncio.to_thread(runs.get_slot_run, self.db_path, slot_key) is not None:
            return
        # 分诊或聚合抛出时不写行，下个 tick 重来。
        await self._triage(settings, now, fast_lane_only=False, max_batches=BRIEF_MAX_BATCHES)
        await self._auto_start(settings, now)
        deferred = await asyncio.to_thread(runs.deferred_since_last_brief, self.db_path)
        output = await asyncio.to_thread(
            build_brief_output, self.db_path, settings, now_ms=now, day=day, deferred=deferred
        )
        run_id = await asyncio.to_thread(
            self._record_slot, "brief", day, slot_key, now, status="ok", output=output
        )
        if run_id is None:
            return
        counts = output["counts"]
        try:
            delivery = await self._deliver(
                settings,
                "brief",
                now,
                dedupe_key=f"proactive:brief:{day}",
                title="今天的简报",
                body=(
                    f"需要我 {counts['decisions_waiting']} 件 · 助手建议 {counts['suggestions_open']} 条"
                    f" · 今天到期 {counts['due_today']} 件"
                ),
                link=_ROUTE_TODAY,
                category="results",
                severity="info",
                allow_off_hours=True,
                urgency="today",
            )
            logger.info(f"[proactive] brief run={run_id} delivery={delivery}")
        finally:
            self._publish("brief")

    # ── 日间查看（契约 6.3）──────────────────────────────────────────────────

    def _watermark(self, now: int) -> dict[str, Any]:
        conn = MatterRepository(self.db_path).connect()
        try:
            due = sorted(
                [
                    f"m:{r[0]}:{r[1]}"
                    for r in conn.execute(
                        f"SELECT m.public_id, m.due_at FROM matter m WHERE {_OPEN_MATTER} "
                        "AND m.due_at IS NOT NULL AND m.due_at <= ?",
                        (now + DUE_SOON_MS,),
                    )
                ]
                + [
                    f"i:{r[0]}:{r[1]}"
                    for r in conn.execute(
                        "SELECT i.id, i.due_at FROM matter_item i JOIN matter m ON m.id = i.matter_id "
                        f"WHERE {_OPEN_MATTER} AND i.kind='action' AND i.deleted_at IS NULL "
                        "AND COALESCE(i.status,'open') NOT IN ('done','canceled') "
                        "AND i.due_at IS NOT NULL AND i.due_at <= ?",
                        (now + DUE_SOON_MS,),
                    )
                ]
            )
            return {
                "max_intake_id": conn.execute(
                    "SELECT COALESCE(MAX(id), 0) FROM matter_intake"
                ).fetchone()[0],
                "queued": conn.execute(
                    "SELECT COUNT(*) FROM matter_intake WHERE state='queued'"
                ).fetchone()[0],
                "max_matter_event_id": conn.execute(
                    "SELECT COALESCE(MAX(id), 0) FROM matter_event"
                ).fetchone()[0],
                "open_suggestion_max_updated_at": conn.execute(
                    "SELECT COALESCE(MAX(updated_at), 0) FROM matter_suggestion "
                    "WHERE state IN ('pending','later')"
                ).fetchone()[0],
                "due_soon": hashlib.sha1("|".join(due).encode()).hexdigest(),
            }
        finally:
            conn.close()

    def _findings(self, now: int) -> list[dict[str, Any]]:
        """等不了的发现：`urgency='now'`、还没主动通知过的，先旧后新。包括读模型此刻列着的建议，
        和助手直接加进清单、归用户、还没做完的任务。"""
        conn = MatterRepository(self.db_path).connect()
        try:
            return [
                dict(r)
                for r in conn.execute(
                    "SELECT s.id, s.title FROM matter_suggestion s LEFT JOIN matter m ON m.id = s.matter_id "
                    "LEFT JOIN matter_item i ON i.id = s.started_item_id "
                    "WHERE (s.state='pending' OR (s.state='later' AND s.later_until <= ?) "
                    "OR (s.state='started' AND s.started_owner='me' AND i.created_by_kind='system' "
                    "AND i.deleted_at IS NULL AND COALESCE(i.status,'open') NOT IN ('done','canceled'))) "
                    f"AND (s.kind='matter' OR (m.id IS NOT NULL AND {_OPEN_MATTER})) "
                    "AND s.urgency='now' AND s.notified_at IS NULL ORDER BY s.created_at, s.id",
                    (now,),
                )
            ]
        finally:
            conn.close()

    async def _check_in(self, settings: Mapping[str, Any], now: int) -> None:
        slot = current_check_in_slot(now, settings)
        if slot is None:
            return
        if await asyncio.to_thread(runs.get_slot_run, self.db_path, slot.slot_key) is not None:
            return
        day = self._day(settings, now)
        before = await asyncio.to_thread(self._watermark, now)
        previous = await asyncio.to_thread(runs.latest_check_in_watermark, self.db_path, day)
        if previous == before and before["queued"] == 0:
            await asyncio.to_thread(
                self._record_slot,
                "check_in",
                day,
                slot.slot_key,
                now,
                status="skipped",
                reason="no_change",
                watermark=before,
            )
            return
        # 中途抛出或被杀时不写行，下个 tick 重来：排队的信号已经分诊过，投递过的建议已写
        # notified_at，通知的去重键也按时刻，重来不会重复通知。
        report = await self._triage(
            settings, now, fast_lane_only=False, max_batches=CHECK_IN_MAX_BATCHES
        )
        await self._auto_start(settings, now)
        findings = await asyncio.to_thread(self._findings, now)
        delivery = "none"
        if findings:
            delivery = await self._deliver(
                settings,
                "check_in",
                now,
                dedupe_key=f"proactive:check_in:{slot.slot_key}",
                title=f"有 {len(findings)} 件事等不了",
                body=str(findings[0]["title"]),
                link=_ROUTE_TODAY,
                category="action_required",
                severity="warn",
                urgency="now",
            )
            # 发出和延后都写，免得下一次查看再挑出来；延后的会进下一份简报的 top。
            await asyncio.to_thread(
                self._suggestions(now).mark_suggestions_notified, [f["id"] for f in findings]
            )
        # 存分诊和投递之后的水位：下一次只在这之后又有变化时才运行。
        after = await asyncio.to_thread(self._watermark, now)
        await asyncio.to_thread(
            self._record_slot,
            "check_in",
            day,
            slot.slot_key,
            now,
            status="ok",
            output={
                "triaged": report.processed,
                "findings": len(findings),
                **_delivery_output(delivery),
            },
            watermark=after,
        )

    # ── 每日清理（契约 6.6）──────────────────────────────────────────────────

    def _daily_cleanup(self, settings: Mapping[str, Any], now: int) -> None:
        day = self._day(settings, now)
        if self._day_marked(MAINTENANCE_STATE_KEY, day):
            return
        counts = self._suggestions(now).daily_cleanup()
        counts.update(runs.cleanup_runs(self.db_path, now))
        self._mark_day(MAINTENANCE_STATE_KEY, day, now)
        logger.info(f"[proactive] daily cleanup day={day} {json.dumps(counts, sort_keys=True)}")
