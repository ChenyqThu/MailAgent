"""`proactive_run` 的读写（阶段 2 契约 2.4、2.10、7.1）。

这张表同时是主动作业的记录和费用账本。🔴 全仓只有本文件拼它的写 SQL：分诊、简报、
日间查看、事件直达、快速添加都经这里的函数写，预算的口径（7.1）也只在这里算一次。
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any, Mapping, Optional, Union

DbPath = Union[str, Path]

#: 只有分诊计入主动预算；其余几种照样记费用或记录，但不占预算（契约 2.4、7.1，Q10）。
BUDGET_KINDS = ("triage",)


def _connect(db_path: DbPath) -> sqlite3.Connection:
    conn = sqlite3.connect(str(db_path), timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout = 30000")
    return conn


def _dump(value: Optional[Mapping[str, Any]]) -> Optional[str]:
    return None if value is None else json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def start_run(
    db_path: DbPath,
    *,
    kind: str,
    local_day: str,
    now_ms: int,
    slot_key: Optional[str] = None,
    model: Optional[str] = None,
    intake_count: int = 0,
) -> Optional[int]:
    """插入一行 `status='running'`，返回它的 id。

    带 ``slot_key`` 时就是「抢占这个时刻」：撞上唯一索引（这一份已经有人生成过）返回
    None，调用方据此结束（契约 6.2 第 1 步、6.3）。
    """
    conn = _connect(db_path)
    try:
        cursor = conn.execute(
            "INSERT OR IGNORE INTO proactive_run (kind, local_day, slot_key, status, model, "
            "counts_toward_budget, intake_count, started_at) VALUES (?,?,?,'running',?,?,?,?)",
            (
                kind,
                local_day,
                slot_key,
                model,
                1 if kind in BUDGET_KINDS else 0,
                int(intake_count),
                int(now_ms),
            ),
        )
        conn.commit()
        return int(cursor.lastrowid) if cursor.rowcount == 1 else None
    finally:
        conn.close()


def finish_run(
    db_path: DbPath,
    run_id: int,
    *,
    status: str,
    now_ms: int,
    reason: Optional[str] = None,
    error_code: Optional[str] = None,
    cost_usd: Optional[float] = None,
    cost_source: Optional[str] = None,
    input_tokens: Optional[int] = None,
    output_tokens: Optional[int] = None,
    cache_read_tokens: Optional[int] = None,
    cache_write_tokens: Optional[int] = None,
    output: Optional[Mapping[str, Any]] = None,
    watermark: Optional[Mapping[str, Any]] = None,
) -> bool:
    """把一行 `running` 收尾成终态。只改还在 `running` 的行（被每日清理判成孤儿的不回写），
    返回是否改到了。"""
    conn = _connect(db_path)
    try:
        updated = conn.execute(
            "UPDATE proactive_run SET status=?, reason=?, error_code=?, cost_usd=?, cost_source=?, "
            "input_tokens=?, output_tokens=?, cache_read_tokens=?, cache_write_tokens=?, "
            "output_json=?, watermark_json=?, finished_at=? WHERE id=? AND status='running'",
            (
                status,
                reason,
                error_code,
                cost_usd,
                cost_source,
                input_tokens,
                output_tokens,
                cache_read_tokens,
                cache_write_tokens,
                _dump(output),
                _dump(watermark),
                int(now_ms),
                int(run_id),
            ),
        ).rowcount
        conn.commit()
        return updated == 1
    finally:
        conn.close()


def record_blocked_once(
    db_path: DbPath, *, kind: str, local_day: str, reason: str, now_ms: int
) -> bool:
    """写一行 `status='blocked'`，同一本地日、同一种作业只写一行（契约 6.7）。返回是否新写了。

    查和插在同一个 `BEGIN IMMEDIATE` 里：两个调用方同时被拦也只留一行。
    """
    conn = _connect(db_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        exists = conn.execute(
            "SELECT 1 FROM proactive_run WHERE local_day=? AND kind=? AND status='blocked' LIMIT 1",
            (local_day, kind),
        ).fetchone()
        if exists is None:
            conn.execute(
                "INSERT INTO proactive_run (kind, local_day, status, reason, counts_toward_budget, "
                "started_at, finished_at) VALUES (?,?,'blocked',?,?,?,?)",
                (kind, local_day, reason, 1 if kind in BUDGET_KINDS else 0, int(now_ms), int(now_ms)),
            )
        conn.commit()
        return exists is None
    finally:
        conn.close()


def spent_today_usd(db_path: DbPath, local_day: str) -> float:
    """当天计入主动预算的花费（契约 7.1）。"""
    conn = _connect(db_path)
    try:
        row = conn.execute(
            "SELECT COALESCE(SUM(cost_usd), 0) FROM proactive_run "
            "WHERE local_day=? AND counts_toward_budget=1",
            (local_day,),
        ).fetchone()
        return float(row[0])
    finally:
        conn.close()
