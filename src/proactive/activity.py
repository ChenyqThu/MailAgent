"""今日页开头和「已替你做的」（`GET /api/assistant/activity`）：看过多少、没有先问就做了什么。

只读，只给编号、代码、数字和原始标题，句子由前端组织。用户撤销过、改过状态的不列；同一条
任务一天里只列最后一件。
"""

from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any, Collection, Mapping, Union

from loguru import logger

from src.chat.db import ChatDb
from src.matters.repository import MatterRepository
from src.matters.task_list import started_suggestions, undo_suggestion_id
from src.matters.update_undo import undoable_updates
from src.proactive.clock import local_day, previous_work_end_at, settings_zone
from src.proactive.deliver import day_bounds_ms

DbPath = Union[str, Path]

# 归入事项但没有挂上资料：积压满了，或者用户拒绝过同一条线索。
_NOT_ATTACHED = ("backlog_capped", "rejected_same_evidence")

_ITEM_COLUMNS = """
    i.id AS item_id, i.title, i.status, i.created_by_kind,
    m.public_id AS matter_public_id, m.title AS matter_title, m.builtin AS matter_builtin
"""
_ADDED_SQL = f"""
    SELECT {_ITEM_COLUMNS}, i.created_at AS at_ms, 0 AS event_id, NULL AS reason
    FROM matter_item i JOIN matter m ON m.id = i.matter_id
    WHERE i.created_by_kind = 'system' AND i.found_by = 'triage' AND i.created_at >= ?
      AND i.deleted_at IS NULL AND m.deleted_at IS NULL
"""
# 用户自己把写好的回信发出去之后，收尾也记成 `item_replied`；那是用户办的，不列。
_FINISHED_SQL = f"""
    SELECT {_ITEM_COLUMNS}, e.happened_at AS at_ms, e.id AS event_id,
           json_extract(e.payload_json, '$.reason') AS reason
    FROM matter_event e
    JOIN matter_item i ON i.id = e.item_id
    JOIN matter m ON m.id = i.matter_id
    WHERE e.dedupe_key GLOB 'item_replied:*' AND e.happened_at >= ?
      AND i.status = 'done' AND i.deleted_at IS NULL AND m.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM matter_item_draft r WHERE r.item_id = i.id AND r.state = 'sent')
"""
# 写好回信等用户发的那次交付还没办完，它在「等你决定」里，不列。
_DELIVERED_SQL = f"""
    SELECT {_ITEM_COLUMNS}, e.happened_at AS at_ms, e.id AS event_id, NULL AS reason,
           u.id AS update_id
    FROM matter_event e
    JOIN matter_update u ON u.id = e.update_id
    JOIN matter_item_dispatch d ON d.id = u.item_dispatch_id
    JOIN matter_item i ON i.id = d.item_id
    JOIN matter m ON m.id = i.matter_id
    WHERE e.dedupe_key GLOB 'item_dispatch:*:auto_accept:*' AND e.kind = 'update_accepted'
      AND e.happened_at >= ?
      AND i.deleted_at IS NULL AND m.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM matter_event z WHERE z.dedupe_key = 'update_undone:' || u.id)
      AND NOT EXISTS (SELECT 1 FROM matter_item_draft r WHERE r.dispatch_id = d.id)
"""
# 事件表只有以事项开头的索引，所以从事项表逐个事项找当天的事件，不扫整张事件表。
_USER_SET_STATUS_SQL = """
    SELECT e.item_id, MAX(e.id) AS event_id
    FROM matter m
    CROSS JOIN matter_event e
        ON e.matter_id = m.id AND e.kind = 'item_updated' AND e.happened_at >= ?
    CROSS JOIN json_each(e.payload_json, '$.fields') f
    WHERE e.actor_kind = 'user' AND e.item_id IS NOT NULL AND f.value = 'status'
    GROUP BY e.item_id
"""


def _looked(conn: sqlite3.Connection, since_ms: int) -> dict[str, dict[str, int]]:
    """已经有结论的信号。邮件一封算一个，Teams 一个会话算一个。

    三个数单位相同，`tasks` 和 `attached` 不重叠，相减就是不用管的：一个 Teams 会话里既有
    变成任务的、又有归进事项的，只算在 `tasks` 里。
    """
    seen: dict[str, set[str]] = {"email": set(), "teams": set()}
    tasks: dict[str, set[str]] = {"email": set(), "teams": set()}
    attached: dict[str, set[str]] = {"email": set(), "teams": set()}
    for row in conn.execute(
        "SELECT source_kind, source_ref, verdict, suggestion_id, downgrade_code "
        "FROM matter_intake WHERE state='done' AND decided_at >= ? "
        "AND source_kind IN ('email','teams')",
        (since_ms,),
    ):
        source, ref = row["source_kind"], str(row["source_ref"])
        if source == "teams":
            ref = ref.rsplit("|", 1)[0]
        seen[source].add(ref)
        if row["suggestion_id"] is not None:
            tasks[source].add(ref)
        elif row["verdict"] == "attach" and row["downgrade_code"] not in _NOT_ATTACHED:
            attached[source].add(ref)
    return {
        source: {
            "seen": len(seen[source]),
            "tasks": len(tasks[source]),
            "attached": len(attached[source] - tasks[source]),
        }
        for source in seen
    }


def _undo(
    kind: str, row: sqlite3.Row, suggestion: sqlite3.Row | None, undoable: Collection[int]
) -> dict[str, Any] | None:
    if kind == "task_finished":
        return {"type": "reopen", "item_id": row["item_id"]}
    if kind == "task_delivered":
        if row["update_id"] not in undoable:
            return None
        return {
            "type": "update",
            "matter_public_id": row["matter_public_id"],
            "update_id": row["update_id"],
        }
    suggestion_id = undo_suggestion_id(row, suggestion)
    if suggestion_id is None:
        return None
    return {"type": "suggestion", "suggestion_id": suggestion_id}


def _entry(key: str, kind: str, at_ms: int, **fields: Any) -> dict[str, Any]:
    return {
        "key": key,
        "kind": kind,
        "at_ms": at_ms,
        "title": None,
        "matter_public_id": None,
        "matter_title": None,
        "matter_builtin": None,
        "item_id": None,
        "undo": None,
        "reason": None,
        "agent_id": None,
        "agent_name": None,
        "tool_name": None,
        "count": None,
        **fields,
    }


def _task_entries(conn: sqlite3.Connection, start_ms: int) -> list[dict[str, Any]]:
    user_set = {
        int(row["item_id"]): int(row["event_id"])
        for row in conn.execute(_USER_SET_STATUS_SQL, (start_ms,))
    }
    suggestions = started_suggestions(conn)
    latest: dict[int, tuple[str, sqlite3.Row]] = {}
    for kind, sql in (
        ("task_added", _ADDED_SQL),
        ("task_finished", _FINISHED_SQL),
        ("task_delivered", _DELIVERED_SQL),
    ):
        for row in conn.execute(sql, (start_ms,)):
            item_id = int(row["item_id"])
            if user_set.get(item_id, -1) > row["event_id"]:
                continue
            current = latest.get(item_id)
            if current is None or row["event_id"] > current[1]["event_id"]:
                latest[item_id] = (kind, row)
    undoable = undoable_updates(
        conn, [row["update_id"] for kind, row in latest.values() if kind == "task_delivered"]
    )
    return [
        _entry(
            f"{kind}:{item_id}",
            kind,
            row["at_ms"],
            title=row["title"],
            matter_public_id=row["matter_public_id"],
            matter_title=row["matter_title"],
            matter_builtin=row["matter_builtin"],
            item_id=item_id,
            undo=_undo(kind, row, suggestions.get(item_id), undoable),
            reason=row["reason"],
        )
        for item_id, (kind, row) in latest.items()
    ]


def _agent_entries(
    conn: sqlite3.Connection, chat_db_path: DbPath, start_ms: int
) -> list[dict[str, Any]]:
    writes = ChatDb(str(chat_db_path)).list_autonomy_writes(start_ms)
    if writes is None:
        logger.warning("[activity] agent writes left out: chat db missing or unreadable")
        return []
    names = dict(conn.execute("SELECT id, title FROM report_agent").fetchall()) if writes else {}
    return [
        _entry(
            f"agent_write:{write['agent_id']}:{write['tool_name']}",
            "agent_write",
            write["last_at"],
            agent_id=write["agent_id"],
            agent_name=names.get(write["agent_id"]),
            tool_name=write["tool_name"],
            count=write["count"],
        )
        for write in writes
    ]


def build_activity(
    db_path: DbPath, chat_db_path: DbPath, settings: Mapping[str, Any], *, now_ms: int
) -> dict[str, Any]:
    since_ms = previous_work_end_at(now_ms, settings)
    start_ms, _ = day_bounds_ms(local_day(now_ms, settings_zone(settings)), settings)
    with MatterRepository(db_path).connect() as conn:
        looked = _looked(conn, since_ms)
        done = _task_entries(conn, start_ms) + _agent_entries(conn, chat_db_path, start_ms)
    done.sort(key=lambda entry: (-entry["at_ms"], entry["key"]))
    return {"since_ms": since_ms, "looked": looked, "done": done}
