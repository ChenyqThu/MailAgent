"""`proactive_run` 的读写（阶段 2 契约 2.4、2.10、7.1）。

这张表同时是主动作业的记录和费用账本。🔴 全仓只有本文件拼它的写 SQL：分诊、简报、
日间查看、事件直达、快速添加都经这里的函数写，预算的口径（7.1）也只在这里算一次。
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any, Mapping, Optional, Sequence, Union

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


# ── 主动节律要的读写（契约 6.2 到 6.7、11）──────────────────────────────────

#: `status='running'` 超过这么久还没收尾，视为进程被杀留下的孤儿（契约 6.6）。
ORPHAN_AFTER_MS = 30 * 60 * 1000
#: 保留期（契约 2.10）。
RUN_RETENTION_MS = 90 * 24 * 60 * 60 * 1000
E_ORPHANED = "E_ORPHANED"

# 坏 JSON 不进 json_extract（那会让整条查询报错）。
_DEFERRED_SQL = (
    "COALESCE(SUM(CASE WHEN json_valid(output_json) "
    "THEN json_extract(output_json, '$.deferred') END), 0)"
)


def _row(row: Optional[sqlite3.Row]) -> Optional[dict]:
    if row is None:
        return None
    out = dict(row)
    for column in ("output_json", "watermark_json"):
        raw = out.pop(column)
        out[column[: -len("_json")]] = json.loads(raw) if raw else None
    return out


def get_run(db_path: DbPath, run_id: int) -> Optional[dict]:
    """一行，`output_json`、`watermark_json` 解成 ``output``、``watermark``。"""
    conn = _connect(db_path)
    try:
        return _row(conn.execute("SELECT * FROM proactive_run WHERE id=?", (int(run_id),)).fetchone())
    finally:
        conn.close()


def get_slot_run(db_path: DbPath, slot_key: str) -> Optional[dict]:
    """某个时刻（`brief:{day}`、`check_in:{day}T{HH:MM}`）的那一行。"""
    conn = _connect(db_path)
    try:
        return _row(
            conn.execute("SELECT * FROM proactive_run WHERE slot_key=?", (slot_key,)).fetchone()
        )
    finally:
        conn.close()


def latest_run(db_path: DbPath, kind: str) -> Optional[dict]:
    conn = _connect(db_path)
    try:
        return _row(
            conn.execute(
                "SELECT * FROM proactive_run WHERE kind=? ORDER BY id DESC LIMIT 1", (kind,)
            ).fetchone()
        )
    finally:
        conn.close()


def triage_failed_since(db_path: DbPath, since_ms: int) -> bool:
    """最近一次有结果的分诊是失败的，并且开始于 ``since_ms`` 之后（契约 3.4 的失败退避）。

    按开始时刻算：被清理成孤儿的行，`finished_at` 是清理那一刻，不是失败那一刻。
    """
    conn = _connect(db_path)
    try:
        row = conn.execute(
            "SELECT status, started_at FROM proactive_run WHERE kind='triage' "
            "AND status IN ('ok','failed') ORDER BY id DESC LIMIT 1"
        ).fetchone()
        return row is not None and row["status"] == "failed" and row["started_at"] > int(since_ms)
    finally:
        conn.close()


def mark_brief_seen(db_path: DbPath, run_id: int, now_ms: int) -> Optional[int]:
    """用户收起简报条。重复调用保留第一次的时刻；不是简报行返回 None。"""
    conn = _connect(db_path)
    try:
        conn.execute(
            "UPDATE proactive_run SET seen_at=COALESCE(seen_at, ?) WHERE id=? AND kind='brief'",
            (int(now_ms), int(run_id)),
        )
        conn.commit()
        row = conn.execute(
            "SELECT seen_at FROM proactive_run WHERE id=? AND kind='brief'", (int(run_id),)
        ).fetchone()
        return None if row is None else int(row[0])
    finally:
        conn.close()


def deferred_since_last_brief(db_path: DbPath) -> int:
    """最近一份简报之后，日间查看和事件直达延后的条数（契约 6.2 `counts.deferred`）。

    生成新简报时在写它自己那一行之前调用，所以「最近一份」就是上一份。按 id 切：id 随插入
    单调增，比按时刻切不受时钟回拨影响。
    """
    conn = _connect(db_path)
    try:
        prev = conn.execute("SELECT MAX(id) FROM proactive_run WHERE kind='brief'").fetchone()[0]
        row = conn.execute(
            f"SELECT {_DEFERRED_SQL} FROM proactive_run "
            "WHERE kind IN ('check_in','direct') AND id > ?",
            (int(prev or 0),),
        ).fetchone()
        return int(row[0] or 0)
    finally:
        conn.close()


def latest_check_in_watermark(db_path: DbPath, local_day: str) -> Optional[dict]:
    """同一本地日上一次 `ok` 或 `skipped` 的日间查看的水位（契约 6.3）。"""
    conn = _connect(db_path)
    try:
        row = conn.execute(
            "SELECT watermark_json FROM proactive_run WHERE kind='check_in' AND local_day=? "
            "AND status IN ('ok','skipped') AND watermark_json IS NOT NULL "
            "ORDER BY id DESC LIMIT 1",
            (local_day,),
        ).fetchone()
        return json.loads(row[0]) if row else None
    finally:
        conn.close()


def direct_decided(db_path: DbPath, dedupe_key: str) -> bool:
    """这个事件直达的去重键是否已经有过投递决定（发出或延后都算，契约 6.4）。"""
    conn = _connect(db_path)
    try:
        row = conn.execute(
            "SELECT 1 FROM proactive_run WHERE kind='direct' AND json_valid(output_json) "
            "AND json_extract(output_json, '$.dedupe_key')=? LIMIT 1",
            (dedupe_key,),
        ).fetchone()
        return row is not None
    finally:
        conn.close()


def triage_day_summary(db_path: DbPath, local_day: str) -> dict:
    """状态接口要的当天分诊数字：花费、是否被拦、失败次数、按兜底价计费的次数。"""
    conn = _connect(db_path)
    try:
        row = conn.execute(
            "SELECT COALESCE(SUM(cost_usd), 0), "
            "COALESCE(SUM(status='blocked'), 0), COALESCE(SUM(status='failed'), 0), "
            "COALESCE(SUM(cost_source='fallback'), 0) "
            "FROM proactive_run WHERE local_day=? AND counts_toward_budget=1",
            (local_day,),
        ).fetchone()
        return {
            "spent_usd": float(row[0]),
            "blocked": bool(row[1]),
            "failed": int(row[2]),
            "fallback_charged_calls": int(row[3]),
        }
    finally:
        conn.close()


def daily_rollup(db_path: DbPath, days: Sequence[str]) -> dict[str, dict]:
    """度量要的按天聚合（契约 11）：主动费用、快速添加费用、兜底计价次数、日间查看的两种计数。"""
    out = {
        day: {
            "proactive_cost_usd": 0.0,
            "quick_add_cost_usd": 0.0,
            "fallback_charged_calls": 0,
            "check_ins": 0,
            "check_ins_skipped_no_change": 0,
        }
        for day in days
    }
    if not days:
        return out
    marks = ",".join("?" for _ in days)
    conn = _connect(db_path)
    try:
        rows = conn.execute(
            "SELECT local_day, "
            "COALESCE(SUM(CASE WHEN counts_toward_budget=1 THEN cost_usd END), 0), "
            "COALESCE(SUM(CASE WHEN kind='quick_add' THEN cost_usd END), 0), "
            "COALESCE(SUM(counts_toward_budget=1 AND cost_source='fallback'), 0), "
            "COALESCE(SUM(kind='check_in' AND (status='ok' "
            "OR (status='skipped' AND reason='no_change'))), 0), "
            "COALESCE(SUM(kind='check_in' AND status='skipped' AND reason='no_change'), 0) "
            f"FROM proactive_run WHERE local_day IN ({marks}) GROUP BY local_day",
            tuple(days),
        ).fetchall()
    finally:
        conn.close()
    for day, cost, quick_add, fallback, check_ins, skipped in rows:
        out[day] = {
            "proactive_cost_usd": float(cost),
            "quick_add_cost_usd": float(quick_add),
            "fallback_charged_calls": int(fallback),
            "check_ins": int(check_ins),
            "check_ins_skipped_no_change": int(skipped),
        }
    return out


def cleanup_runs(db_path: DbPath, now_ms: int) -> dict[str, int]:
    """每日清理的 `proactive_run` 部分（契约 6.6）：孤儿 `running` 转 `failed`，删 90 天前的行。"""
    conn = _connect(db_path)
    try:
        orphaned = conn.execute(
            "UPDATE proactive_run SET status='failed', error_code=?, finished_at=? "
            "WHERE status='running' AND started_at < ?",
            (E_ORPHANED, int(now_ms), int(now_ms) - ORPHAN_AFTER_MS),
        ).rowcount
        deleted = conn.execute(
            "DELETE FROM proactive_run WHERE started_at < ?", (int(now_ms) - RUN_RETENTION_MS,)
        ).rowcount
        conn.commit()
        return {"runs_orphaned": orphaned, "runs_deleted": deleted}
    finally:
        conn.close()
