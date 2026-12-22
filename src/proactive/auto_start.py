"""主动档把有把握的建议直接放进清单，不等用户点「开始」。

开始本身走 `MatterSuggestionService.auto_start_suggestion`，和用户自己点是同一条路径、同样的
执行权限；这里只决定开始哪些、一天多少。没被选中的照旧是建议卡，下个 tick 再看一遍，不写库、
不记日志。

🔴 不调模型，不直接触发任何对外动作。日志只写编号和代码。
"""

from __future__ import annotations

import sqlite3
from collections.abc import Collection, Mapping
from pathlib import Path
from typing import Any, Union

from loguru import logger

from src.agents import cost_ledger
from src.matters.item_draft import REPLY_DRAFT_KEY_PREFIX
from src.matters.models import MatterOwnerChoice
from src.matters.service import MatterError
from src.matters.suggestions import MatterSuggestionService
from src.proactive.clock import local_day, settings_zone
from src.proactive.deliver import day_bounds_ms
from src.proactive.settings import AUTONOMY_PROACTIVE, load_autonomy

DbPath = Union[str, Path]

#: 分诊的把握不低于这个数才直接进清单；再低的（分诊的下限是 0.5）仍是建议卡。
AUTO_START_MIN_CONFIDENCE = 0.7
#: 一个本地日最多直接进清单几条，其中最多自动派发几条。
AUTO_START_DAILY_LIMIT = 20
AUTO_DISPATCH_DAILY_LIMIT = 10
#: 从什么时候起新建的建议才会自动开始（毫秒）。只在主动档有值。
SINCE_STATE_KEY = "proactive.auto_start.since"
#: Teams 的单聊和群聊没有会话主题，整个聊天是同一个 `thread_key`，只看这么近的。
CHAT_THREAD_WINDOW_MS = 24 * 60 * 60 * 1000

_OPEN_MATTER = (
    "m.deleted_at IS NULL AND m.archived_at IS NULL AND m.status NOT IN ('done','canceled')"
)

# 同一个会话里已经有过建议、用户又没了结它的，这一条留给用户决定：前一件还开着，再进一条多半
# 是重复；撤销过任务、取消或驳回过派发、点过「不需要」「稍后」的，是用户不想要助手代劳。
_CANDIDATES_SQL = f"""
    SELECT s.id, s.proposed_owner,
           EXISTS (SELECT 1 FROM matter_event e
                   WHERE e.dedupe_key = 'suggestion:' || s.id || ':item') AS half_started
    FROM matter_suggestion s JOIN matter m ON m.id = s.matter_id
    WHERE s.state = 'pending' AND s.kind = 'task' AND s.found_by = 'triage'
      AND s.confidence >= :confidence AND s.created_at >= :since AND {_OPEN_MATTER}
      AND NOT EXISTS (
          SELECT 1 FROM matter_intake a
          JOIN matter_intake b ON b.thread_key = a.thread_key
          JOIN matter_suggestion p ON p.id = b.suggestion_id AND p.id <> s.id
          LEFT JOIN matter_item i ON i.id = p.started_item_id
          WHERE a.suggestion_id = s.id
            AND (a.thread_key NOT LIKE 'teams:%' OR a.thread_key LIKE 'teams:%/%'
                 OR p.updated_at >= :chat_since)
            AND (p.state IN ('later','declined') OR (p.state = 'started' AND (
                 i.id IS NULL OR i.deleted_at IS NOT NULL
                 OR COALESCE(i.status, 'open') NOT IN ('done','canceled')
                 OR EXISTS (SELECT 1 FROM matter_item_dispatch d
                            WHERE d.item_id = i.id AND d.state = 'canceled')))))
"""


def auto_start_since(db_path: DbPath, now_ms: int) -> int | None:
    """主动档：从什么时候起的建议可以自动开始，第一次问的时候就是现在。谨慎档：None，并忘掉
    以前的起点，这样切回主动档时，谨慎档里攒下的建议不会一下子全开工。"""
    proactive = load_autonomy(db_path) == AUTONOMY_PROACTIVE
    conn = sqlite3.connect(str(db_path), timeout=30.0)
    try:
        row = conn.execute(
            "SELECT value FROM sync_state WHERE key=?", (SINCE_STATE_KEY,)
        ).fetchone()
        if proactive and row is not None:
            return int(row[0])
        if proactive:
            conn.execute(
                "INSERT OR REPLACE INTO sync_state (key, value, updated_at) VALUES (?, ?, ?)",
                (SINCE_STATE_KEY, str(int(now_ms)), now_ms / 1000),
            )
        elif row is not None:
            conn.execute("DELETE FROM sync_state WHERE key=?", (SINCE_STATE_KEY,))
        conn.commit()
        return int(now_ms) if proactive else None
    finally:
        conn.close()


def _candidates(
    service: MatterSuggestionService, since: int, now_ms: int, suggestion_id: int | None = None
) -> list[sqlite3.Row]:
    sql = _CANDIDATES_SQL
    params: dict[str, Any] = {
        "confidence": AUTO_START_MIN_CONFIDENCE,
        "since": since,
        "chat_since": now_ms - CHAT_THREAD_WINDOW_MS,
    }
    if suggestion_id is not None:
        sql += " AND s.id = :id"
        params["id"] = suggestion_id
    # 上次做到一半的先做完，再按急的在前、早的在前。
    sql += (
        " ORDER BY half_started DESC, "
        "CASE s.urgency WHEN 'now' THEN 0 WHEN 'today' THEN 1 ELSE 2 END, s.id"
    )
    with service.repository.connect() as conn:
        return conn.execute(sql, params).fetchall()


def committed_today_usd(
    service: MatterSuggestionService, settings: Mapping[str, Any], now_ms: int
) -> float:
    """今天的任务花费：已用的，加上在跑和排队的派发还可能花掉的。"""
    db_path = service.repository.db_path
    with service.repository.connect() as conn:
        active = conn.execute(
            "SELECT id, budget_usd FROM matter_item_dispatch WHERE state IN ('queued','running')"
        ).fetchall()
    day = local_day(now_ms, settings_zone(settings))
    return cost_ledger.spent_today_usd(db_path, day) + sum(
        max(
            float(row["budget_usd"] or settings["task_budget_usd"])
            - cost_ledger.dispatch_spent_usd(db_path, int(row["id"])),
            0.0,
        )
        for row in active
    )


def _used_today(
    service: MatterSuggestionService, settings: Mapping[str, Any], now_ms: int
) -> tuple[int, int]:
    """今天已经自动进清单几条、自动派发几条。先写回信的派发有自己的每日上限，不算在内。"""
    start, end = day_bounds_ms(local_day(now_ms, settings_zone(settings)), settings)
    with service.repository.connect() as conn:
        items = conn.execute(
            "SELECT COUNT(*) FROM matter_item WHERE created_by_kind='system' "
            "AND found_by='triage' AND created_at >= ? AND created_at < ?",
            (start, end),
        ).fetchone()[0]
        dispatches = conn.execute(
            "SELECT COUNT(*) FROM matter_item_dispatch WHERE created_by_kind='system' "
            "AND idempotency_key NOT LIKE ? AND dispatched_at >= ? AND dispatched_at < ?",
            (f"{REPLY_DRAFT_KEY_PREFIX}%", start, end),
        ).fetchone()[0]
    return int(items), int(dispatches)


def start_confident_suggestions(
    service: MatterSuggestionService,
    settings: Mapping[str, Any],
    now_ms: int,
    *,
    skip: Collection[int] = (),
) -> list[int]:
    """把够条件的建议开始掉。返回没做成的编号，调用方隔一阵子再让它们进来。"""
    since = auto_start_since(service.repository.db_path, now_ms)
    if since is None:
        return []
    waiting = [int(row["id"]) for row in _candidates(service, since, now_ms)]
    failed: list[int] = []
    for suggestion_id in waiting:
        if suggestion_id in skip:
            continue
        # 逐条重查：前面刚开始的可能和它是同一个会话，用户也可能刚点过它。
        current = _candidates(service, since, now_ms, suggestion_id)
        if not current:
            continue
        owner = str(current[0]["proposed_owner"])
        if not current[0]["half_started"]:
            items, dispatches = _used_today(service, settings, now_ms)
            if items >= AUTO_START_DAILY_LIMIT:
                break
            if owner == MatterOwnerChoice.AGENT.value and (
                dispatches >= AUTO_DISPATCH_DAILY_LIMIT
                or committed_today_usd(service, settings, now_ms)
                >= float(settings["task_daily_budget_usd"])
            ):
                continue
        try:
            result = service.auto_start_suggestion(suggestion_id, owner=owner)
        except Exception as exc:  # noqa: BLE001 — 一条失败不影响其余的
            failed.append(suggestion_id)
            code = exc.code if isinstance(exc, MatterError) else type(exc).__name__
            logger.warning(f"[proactive] auto-start failed suggestion={suggestion_id} code={code}")
            continue
        logger.info(
            f"[proactive] auto-start suggestion={suggestion_id} owner={owner} "
            f"dispatch_error={result['dispatch_error_code']}"
        )
    return failed
