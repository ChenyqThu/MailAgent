"""行动项运行的费用账本 `agent_job_cost`（阶段 3 契约 3.6、8.5）。

一轮行动项运行（一个 `async_jobs` 任务号）一行。每任务上限按派发求和，任务每日总额按
本地日求和。定时跟进、自定义助手和联系人治理都不写这本账（Q16、Q13）。

🔴 全仓只有本文件拼这张表的写 SQL。
"""

from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Optional, Union

from src.proactive.clock import local_day, settings_zone
from src.proactive.settings import load_proactive_settings

DbPath = Union[str, Path]

#: 保留期（契约 3.11）。
COST_RETENTION_MS = 90 * 24 * 60 * 60 * 1000


def _connect(db_path: DbPath) -> sqlite3.Connection:
    conn = sqlite3.connect(str(db_path), timeout=30.0)
    conn.execute("PRAGMA busy_timeout = 30000")
    return conn


def record_job_cost(
    db_path: DbPath,
    *,
    job_id: int,
    matter_id: int,
    dispatch_id: int,
    model: Optional[str],
    cost_usd: float,
    cost_source: str,
    now_ms: int,
) -> bool:
    """记一轮的费用；同一个任务号已经记过时什么都不做。返回这次是否写入了新行。

    本地日按主动层设置里的时区算（为空时用系统时区）。只吞任务号重复：负数费用、
    不认识的来源照样由 `CHECK` 报错，不会被当成重放静默丢掉（`INSERT OR IGNORE`
    会连 `CHECK` 违规一起吞）。
    """
    day = local_day(now_ms, settings_zone(load_proactive_settings(db_path)))
    conn = _connect(db_path)
    try:
        cursor = conn.execute(
            "INSERT INTO agent_job_cost (job_id, matter_id, dispatch_id, local_day, model, "
            "cost_usd, cost_source, created_at) VALUES (?,?,?,?,?,?,?,?) "
            "ON CONFLICT(job_id) DO NOTHING",
            (
                int(job_id),
                int(matter_id),
                int(dispatch_id),
                day,
                model,
                cost_usd,
                cost_source,
                int(now_ms),
            ),
        )
        conn.commit()
        return cursor.rowcount == 1
    finally:
        conn.close()


def spent_today_usd(db_path: DbPath, local_day: str) -> float:
    """某个本地日所有行动项运行的花费之和。"""
    conn = _connect(db_path)
    try:
        row = conn.execute(
            "SELECT COALESCE(SUM(cost_usd), 0) FROM agent_job_cost WHERE local_day=?",
            (local_day,),
        ).fetchone()
        return float(row[0])
    finally:
        conn.close()


def dispatch_spent_usd(db_path: DbPath, dispatch_id: int) -> float:
    """一个派发跨所有轮次的花费之和。"""
    conn = _connect(db_path)
    try:
        row = conn.execute(
            "SELECT COALESCE(SUM(cost_usd), 0) FROM agent_job_cost WHERE dispatch_id=?",
            (int(dispatch_id),),
        ).fetchone()
        return float(row[0])
    finally:
        conn.close()


def cleanup(db_path: DbPath, now_ms: int) -> int:
    """删掉写入超过 90 天的行，返回删了几行。"""
    conn = _connect(db_path)
    try:
        deleted = conn.execute(
            "DELETE FROM agent_job_cost WHERE created_at < ?",
            (int(now_ms) - COST_RETENTION_MS,),
        ).rowcount
        conn.commit()
        return deleted
    finally:
        conn.close()
