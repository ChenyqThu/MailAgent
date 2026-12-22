"""晨间简报：触发判断、确定性聚合、读取时的重新取值（契约 6.2、9.4）。

🔴 简报不调模型（契约第 0 节第 7 条）。`output_json` 只存编号、代码和数字；后端不拼给人看
的句子（`tests/api/test_display_prose_contract.py`），读的时候按编号重新取当前的标题和状态。
本文件对事项表只读。
"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Mapping, Optional, Union

from src.matters.repository import MatterRepository
from src.proactive import runs
from src.proactive.clock import brief_due_at, local_day, settings_zone, zone_state
from src.proactive.deliver import day_bounds_ms

DbPath = Union[str, Path]

BRIEF_VERSION = 1
BRIEF_TOP_MAX = 3

_OPEN_MATTER = (
    "m.deleted_at IS NULL AND m.archived_at IS NULL AND m.status NOT IN ('done','canceled')"
)
_LIVE_MATTER = "m.deleted_at IS NULL AND m.archived_at IS NULL"
_OPEN_ITEM = "i.kind='action' AND i.deleted_at IS NULL AND COALESCE(i.status,'open') NOT IN ('done','canceled')"
# 读模型此刻会列出的建议（`src/decisions/read_model.py` 的 `_SUGGESTION_SQL`，阶段 2 契约 9.3）。
_LISTED_SUGGESTION = (
    "(s.state = 'pending' OR (s.state = 'later' AND s.later_until <= :now)) "
    f"AND (s.kind = 'matter' OR (m.id IS NOT NULL AND {_OPEN_MATTER}))"
)
# 决策读模型的三条只读 SQL 的读法（`read_model.py` 的 `_PROPOSAL_SQL`、`_ATTENTION_SQL`、
# `_DISPATCH_SQL`），加上它在 D1 去掉的「同一事项已有待审提案的 needs_review 提醒」。
_PENDING_PROPOSAL = f"u.review_status = 'pending' AND u.is_stale = 0 AND {_LIVE_MATTER}"
_AWAITING_DISPATCH = (
    "d.state = 'awaiting_input' "
    "AND d.id = (SELECT MAX(x.id) FROM matter_item_dispatch x WHERE x.item_id = d.item_id) "
    f"AND {_LIVE_MATTER} AND i.deleted_at IS NULL"
)


def brief_slot_key(day: str) -> str:
    return f"brief:{day}"


def brief_due_day(now_ms: int, settings: Mapping[str, Any]) -> Optional[str]:
    """现在该不该生成简报；该的话返回本地日（契约 6.2 的触发窗口）。

    本地日属于 `work_days`、不早于简报时刻、早于 `work_end`、不在免打扰里。这一天是否已经
    有行由调用方抢占 `slot_key` 判断。窗口外返回 None：错过的不补，也不写记录。
    """
    zone = settings_zone(settings)
    day = local_day(now_ms, zone)
    wall = datetime.fromtimestamp(now_ms / 1000, tz=timezone.utc).astimezone(zone)
    if wall.isoweekday() not in settings["work_days"]:
        return None
    if now_ms < brief_due_at(day, settings):
        return None
    h, m = settings["work_end"].split(":")
    if wall.hour * 60 + wall.minute >= int(h) * 60 + int(m):
        return None
    if zone_state(now_ms, settings) == "quiet":
        return None
    return day


def _connect(db_path: DbPath) -> sqlite3.Connection:
    conn = MatterRepository(db_path).connect()
    conn.execute("PRAGMA query_only = ON")
    return conn


def _count(conn: sqlite3.Connection, sql: str, params: Mapping[str, Any]) -> int:
    return int(conn.execute(sql, params).fetchone()[0])


def _due_rows(conn: sqlite3.Connection, before_ms: int) -> list[dict[str, Any]]:
    """`due_at < before_ms` 的进行中事项和未完成行动项，`p0` 在前、先到期的在前。
    行动项没有自己的优先级时取所属事项的。"""
    rows = [
        {"public_id": r[0], "item_id": None, "due_at": int(r[1]), "priority": r[2]}
        for r in conn.execute(
            f"SELECT m.public_id, m.due_at, m.priority FROM matter m WHERE {_OPEN_MATTER} "
            "AND m.due_at IS NOT NULL AND m.due_at < :before",
            {"before": before_ms},
        )
    ] + [
        {"public_id": r[0], "item_id": int(r[1]), "due_at": int(r[2]), "priority": r[3]}
        for r in conn.execute(
            "SELECT m.public_id, i.id, i.due_at, COALESCE(i.priority, m.priority) FROM matter_item i "
            f"JOIN matter m ON m.id = i.matter_id WHERE {_OPEN_ITEM} AND {_OPEN_MATTER} "
            "AND i.due_at IS NOT NULL AND i.due_at < :before",
            {"before": before_ms},
        )
    ]
    rows.sort(key=lambda r: (r["priority"] != "p0", r["due_at"], r["item_id"] or 0))
    return rows


def build_brief_output(
    db_path: DbPath, settings: Mapping[str, Any], *, now_ms: int, day: str, deferred: int
) -> dict:
    """确定性聚合出 `output_json`（契约 6.2）。``deferred`` 由调用方按上一份简报之后的
    日间查看和事件直达行算好（`runs.deferred_since_last_brief`）。"""
    day_start, day_end = day_bounds_ms(day, settings)
    params = {"now": now_ms}
    conn = _connect(db_path)
    try:
        proposals = _count(
            conn,
            "SELECT COUNT(*) FROM matter_update u JOIN matter m ON m.id = u.matter_id "
            f"WHERE {_PENDING_PROPOSAL}",
            params,
        )
        reminders = _count(
            conn,
            "SELECT COUNT(*) FROM matter_attention a JOIN matter m ON m.id = a.matter_id "
            f"WHERE a.state = 'open' AND {_LIVE_MATTER} AND NOT (a.kind = 'needs_review' "
            "AND EXISTS (SELECT 1 FROM matter_update u WHERE u.matter_id = a.matter_id "
            "AND u.review_status = 'pending' AND u.is_stale = 0))",
            params,
        )
        dispatches = _count(
            conn,
            "SELECT COUNT(*) FROM matter_item_dispatch d JOIN matter m ON m.id = d.matter_id "
            f"JOIN matter_item i ON i.id = d.item_id WHERE {_AWAITING_DISPATCH}",
            params,
        )
        suggestions = conn.execute(
            "SELECT s.id, s.urgency FROM matter_suggestion s LEFT JOIN matter m ON m.id = s.matter_id "
            f"WHERE {_LISTED_SUGGESTION} "
            "ORDER BY CASE s.state WHEN 'later' THEN s.later_until ELSE s.created_at END, s.id",
            params,
        ).fetchall()
        due = _due_rows(conn, day_end)
        waiting = [
            (int(r[0]), f"proposal:{r[1]}")
            for r in conn.execute(
                "SELECT u.created_at, u.id FROM matter_update u JOIN matter m ON m.id = u.matter_id "
                f"WHERE {_PENDING_PROPOSAL}"
            )
        ] + [
            (int(r[0]), f"dispatch:{r[1]}")
            for r in conn.execute(
                "SELECT COALESCE(d.awaiting_since, d.updated_at), d.id FROM matter_item_dispatch d "
                "JOIN matter m ON m.id = d.matter_id JOIN matter_item i ON i.id = d.item_id "
                f"WHERE {_AWAITING_DISPATCH}"
            )
        ]
    finally:
        conn.close()
    waiting.sort()

    # 四个顺位，同一顺位内先旧后新（契约 6.2）。四段各取不同的行（建议按紧急程度分开），
    # 所以不会重复。
    top: list[dict[str, Any]] = (
        [
            {"type": "suggestion", "suggestion_id": int(s["id"])}
            for s in suggestions
            if s["urgency"] == "now"
        ]
        + [
            {"type": "due", "matter_public_id": r["public_id"], "item_id": r["item_id"]}
            for r in due
        ]
        + [{"type": "decision", "card_id": card_id} for _, card_id in waiting]
        + [
            {"type": "suggestion", "suggestion_id": int(s["id"])}
            for s in suggestions
            if s["urgency"] == "today"
        ]
    )[:BRIEF_TOP_MAX]

    return {
        "v": BRIEF_VERSION,
        "local_day": day,
        "counts": {
            "decisions_waiting": proposals + reminders + dispatches,
            "suggestions_open": len(suggestions),
            "due_today": sum(1 for r in due if r["due_at"] >= day_start),
            "overdue": sum(1 for r in due if r["due_at"] < day_start),
            "deferred": int(deferred),
        },
        "top": top,
    }


# ── 读取（GET /api/assistant/brief）────────────────────────────────────────


def _entry(type_: str, ref: str, title: str, **values: Any) -> dict[str, Any]:
    out = {
        "type": type_,
        "ref": ref,
        "title": title,
        "next_step": None,
        "matter_public_id": None,
        "matter_title": None,
        "matter_builtin": None,
        "due_at_ms": None,
        "urgency": None,
    }
    out.update(values)
    return out


def _resolve(
    conn: sqlite3.Connection, entry: Mapping[str, Any], now_ms: int
) -> Optional[dict[str, Any]]:
    """按编号重新取当前的标题和状态；来源已经没了（建议已处理、提案已审、派发已答、行动项
    已完成或删掉、事项已结束）返回 None。"""
    kind = entry.get("type")
    if kind == "suggestion":
        sid = int(entry["suggestion_id"])
        row = conn.execute(
            "SELECT s.title, s.next_step, s.urgency, m.public_id, m.title AS matter_title, m.builtin "
            f"FROM matter_suggestion s LEFT JOIN matter m ON m.id = s.matter_id "
            f"WHERE s.id = :id AND {_LISTED_SUGGESTION}",
            {"id": sid, "now": now_ms},
        ).fetchone()
        if row is None:
            return None
        return _entry(
            "suggestion",
            f"suggestion:{sid}",
            row["title"],
            next_step=row["next_step"],
            matter_public_id=row["public_id"],
            matter_title=row["matter_title"],
            matter_builtin=row["builtin"],
            urgency=row["urgency"],
        )
    if kind == "decision":
        card_id = str(entry["card_id"])
        prefix, _, raw_id = card_id.partition(":")
        if prefix == "proposal":
            row = conn.execute(
                "SELECT u.summary, m.public_id, m.title AS matter_title, m.builtin FROM matter_update u "
                f"JOIN matter m ON m.id = u.matter_id WHERE u.id = :id AND {_PENDING_PROPOSAL}",
                {"id": int(raw_id)},
            ).fetchone()
            title = (row["summary"] or row["matter_title"]) if row else None
        elif prefix == "dispatch":
            row = conn.execute(
                "SELECT i.title AS item_title, m.public_id, m.title AS matter_title, m.builtin "
                "FROM matter_item_dispatch d JOIN matter m ON m.id = d.matter_id "
                f"JOIN matter_item i ON i.id = d.item_id WHERE d.id = :id AND {_AWAITING_DISPATCH}",
                {"id": int(raw_id)},
            ).fetchone()
            title = row["item_title"] if row else None
        else:
            return None
        if row is None:
            return None
        return _entry(
            "decision",
            card_id,
            title,
            matter_public_id=row["public_id"],
            matter_title=row["matter_title"],
            matter_builtin=row["builtin"],
        )
    if kind == "due":
        public_id = str(entry["matter_public_id"])
        item_id = entry.get("item_id")
        if item_id is None:
            row = conn.execute(
                f"SELECT m.title, m.due_at FROM matter m WHERE m.public_id = :pid AND {_OPEN_MATTER} "
                "AND m.due_at IS NOT NULL",
                {"pid": public_id},
            ).fetchone()
            if row is None:
                return None
            return _entry(
                "due",
                f"matter:{public_id}",
                row["title"],
                matter_public_id=public_id,
                matter_title=row["title"],
                due_at_ms=int(row["due_at"]),
            )
        row = conn.execute(
            "SELECT i.title, i.due_at, m.title AS matter_title, m.builtin FROM matter_item i "
            f"JOIN matter m ON m.id = i.matter_id WHERE i.id = :id AND m.public_id = :pid "
            f"AND {_OPEN_ITEM} AND {_OPEN_MATTER} AND i.due_at IS NOT NULL",
            {"id": int(item_id), "pid": public_id},
        ).fetchone()
        if row is None:
            return None
        return _entry(
            "due",
            f"item:{public_id}:{int(item_id)}",
            row["title"],
            matter_public_id=public_id,
            matter_title=row["matter_title"],
            matter_builtin=row["builtin"],
            due_at_ms=int(row["due_at"]),
        )
    return None


def read_brief(db_path: DbPath, day: str, *, now_ms: int) -> dict[str, Any]:
    """`BriefData`（契约 9.4）。这一天没有生成好的简报（没有行、还在生成、生成失败）时
    `run_id` 等为 null、`top` 为空。"""
    run = runs.get_slot_run(db_path, brief_slot_key(day))
    if run is None or run["status"] != "ok" or not isinstance(run["output"], dict):
        return {
            "local_day": day,
            "run_id": None,
            "generated_at_ms": None,
            "seen_at_ms": None,
            "counts": None,
            "top": [],
        }
    output = run["output"]
    conn = _connect(db_path)
    try:
        top = [
            resolved
            for entry in output.get("top") or []
            if isinstance(entry, dict) and (resolved := _resolve(conn, entry, now_ms)) is not None
        ]
    finally:
        conn.close()
    return {
        "local_day": day,
        "run_id": run["id"],
        "generated_at_ms": run["finished_at"],
        "seen_at_ms": run["seen_at"],
        "counts": output.get("counts"),
        "top": top,
    }
