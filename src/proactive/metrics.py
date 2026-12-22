"""主动层的状态和度量（契约 9.4 的 `ProactiveStatusData`、第 11 节的 `ProactiveMetricsData`）。

验收门要的两个数（建议采纳率、每日主动通知数）和另外两个跟踪指标都在这里算好，日界按
设置时区（契约 7.1）。`proactive_run` 的读取经 `src/proactive/runs.py`；本文件对事项表只读。
"""

from __future__ import annotations

import sqlite3
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Mapping, Optional, Union

from src.agents import cost_ledger
from src.proactive import runs
from src.proactive.clock import check_in_slots, local_day, settings_zone, zone_state
from src.proactive.deliver import count_sent, day_bounds_ms

DbPath = Union[str, Path]

METRICS_MAX_DAYS = 30


def zone_name(settings: Mapping[str, Any]) -> str:
    """当前生效的时区名：设置为空时是系统时区，解析不了时是 UTC。"""
    return getattr(settings_zone(settings), "key", None) or "UTC"


def _ratio(numerator: int, denominator: int) -> Optional[float]:
    return None if denominator == 0 else numerator / denominator


def next_check_in_at(now_ms: int, settings: Mapping[str, Any]) -> Optional[int]:
    """下一个会运行的日间查看时刻（时刻本身在工作时段内、不在免打扰里），往后看一周。"""
    today = date.fromisoformat(local_day(now_ms, settings_zone(settings)))
    for offset in range(8):
        for slot in check_in_slots((today + timedelta(days=offset)).isoformat(), settings):
            if slot.at_ms > now_ms and zone_state(slot.at_ms, settings) == "work":
                return slot.at_ms
    return None


def _queued_intakes(db_path: DbPath) -> int:
    conn = sqlite3.connect(str(db_path), timeout=30.0)
    try:
        return int(
            conn.execute("SELECT COUNT(*) FROM matter_intake WHERE state='queued'").fetchone()[0]
        )
    finally:
        conn.close()


def build_status(db_path: DbPath, settings: Mapping[str, Any], *, now_ms: int) -> dict[str, Any]:
    """`ProactiveStatusData`。``failed_today`` 数的是当天失败的分诊调用次数；``task_budget`` 是
    行动项运行的任务每日总额和当天已花（阶段 3 契约 8.8），和主动预算 ``budget`` 分开。"""
    day = local_day(now_ms, settings_zone(settings))
    summary = runs.triage_day_summary(db_path, day)
    last = runs.latest_run(db_path, "triage")
    brief = runs.get_slot_run(db_path, f"brief:{day}")
    brief_ok = brief is not None and brief["status"] == "ok"
    return {
        "paused": bool(settings["paused"]),
        "timezone": zone_name(settings),
        "local_day": day,
        "zone": zone_state(now_ms, settings),
        "budget": {
            "limit_usd": float(settings["daily_budget_usd"]),
            "spent_usd": summary["spent_usd"],
            "blocked": summary["blocked"],
            "fallback_charged_calls": summary["fallback_charged_calls"],
        },
        "notifications": {
            "limit": int(settings["daily_notification_limit"]),
            "sent": count_sent(db_path, *day_bounds_ms(day, settings)),
        },
        "triage": {
            "queued": _queued_intakes(db_path),
            "failed_today": summary["failed"],
            "last_run_at_ms": last["started_at"] if last else None,
            "last_status": last["status"] if last else None,
            "last_error_code": last["error_code"] if last else None,
        },
        "brief": {
            "run_id": brief["id"] if brief_ok else None,
            "generated_at_ms": brief["finished_at"] if brief_ok else None,
        },
        "next_check_in_at_ms": next_check_in_at(now_ms, settings),
        "task_budget": {
            "limit_usd": float(settings["task_daily_budget_usd"]),
            "spent_usd": cost_ledger.spent_today_usd(db_path, day),
        },
    }


def _intake_and_suggestion_counts(
    db_path: DbPath, bounds: Mapping[str, tuple[int, int]]
) -> dict[str, dict[str, int]]:
    """按本地日数信号（按写入时刻）和分诊建议（新建按 `created_at`，三种终态按 `resolved_at`）。

    整理收集箱的提议不是分诊建出来的，不算。助手自己放进清单的不算「开始」：采纳率量的是用户
    点了什么。
    """
    conn = sqlite3.connect(str(db_path), timeout=30.0)
    try:
        out: dict[str, dict[str, int]] = {}
        for day, (start, end) in bounds.items():
            intake = conn.execute(
                "SELECT COUNT(*), "
                "COALESCE(SUM(verdict_by='rule' AND verdict='ignore'), 0), "
                "COALESCE(SUM(verdict_by='model'), 0) "
                "FROM matter_intake WHERE created_at >= ? AND created_at < ?",
                (start, end),
            ).fetchone()
            created = conn.execute(
                "SELECT COUNT(*) FROM matter_suggestion WHERE found_by='triage' "
                "AND kind<>'organize' AND created_at >= ? AND created_at < ?",
                (start, end),
            ).fetchone()[0]
            resolved = dict(
                conn.execute(
                    "SELECT s.state, COUNT(*) FROM matter_suggestion s "
                    "LEFT JOIN matter_item i ON i.id = s.started_item_id "
                    "WHERE s.found_by='triage' AND s.kind<>'organize' "
                    "AND s.state IN ('started','declined','expired') "
                    "AND COALESCE(i.created_by_kind, 'user') <> 'system' "
                    "AND s.resolved_at >= ? AND s.resolved_at < ? GROUP BY s.state",
                    (start, end),
                ).fetchall()
            )
            out[day] = {
                "intakes_recorded": int(intake[0]),
                "intakes_ignored_by_rule": int(intake[1]),
                "intakes_triaged_by_model": int(intake[2]),
                "suggestions_created": int(created),
                "suggestions_started": int(resolved.get("started", 0)),
                "suggestions_declined": int(resolved.get("declined", 0)),
                "suggestions_expired": int(resolved.get("expired", 0)),
            }
        return out
    finally:
        conn.close()


def build_metrics(
    db_path: DbPath, settings: Mapping[str, Any], *, now_ms: int, days: int
) -> dict[str, Any]:
    """`ProactiveMetricsData`：今天往前共 ``days`` 个本地日，新的在前。

    采纳率只算分诊建议（`found_by='triage'`），`expired` 不进分母；无变化跳过率只算日间查看。
    分母为 0 时为 null。`notification_limit`、`budget_usd` 取当前设置，不存历史值。
    """
    today = date.fromisoformat(local_day(now_ms, settings_zone(settings)))
    day_list = [(today - timedelta(days=offset)).isoformat() for offset in range(days)]
    bounds = {day: day_bounds_ms(day, settings) for day in day_list}
    rollup = runs.daily_rollup(db_path, day_list)
    counts = _intake_and_suggestion_counts(db_path, bounds)
    rows = [
        {
            "local_day": day,
            "notifications_sent": count_sent(db_path, *bounds[day]),
            "notification_limit": int(settings["daily_notification_limit"]),
            "budget_usd": float(settings["daily_budget_usd"]),
            **rollup[day],
            **counts[day],
        }
        for day in day_list
    ]
    started = sum(r["suggestions_started"] for r in rows)
    declined = sum(r["suggestions_declined"] for r in rows)
    check_ins = sum(r["check_ins"] for r in rows)
    skipped = sum(r["check_ins_skipped_no_change"] for r in rows)
    return {
        "timezone": zone_name(settings),
        "days": rows,
        "window": {
            "adoption_rate": _ratio(started, started + declined),
            "started": started,
            "declined": declined,
            "skip_rate": _ratio(skipped, check_ins),
        },
    }
