"""一份派发结果最后落成了什么：写进了哪些、哪些没写进去、有没有备好回信、撤销过没有。

写进去的以采纳时逐项写的事件（`…:chg:N`）为准，不看提案，因为提案里的内容不一定都落了库。
没写进去的在交付时和原提案一起存成 `dropped`；没存过的老记录拿原提案和校验后的内容比，只说得出
少了哪几样，说不出原因。
"""

from __future__ import annotations

import json
import sqlite3
from typing import TYPE_CHECKING, Any, Mapping

from .event_changes import truncated_text
from .inbox import is_inbox
from .update_undo import _undone_key

if TYPE_CHECKING:
    from .repository import MatterRepository


def update_outcome(
    conn: sqlite3.Connection, repository: MatterRepository, update: Mapping[str, Any]
) -> dict[str, Any] | None:
    """不是派发交付的提案没有这一份，返回 None。"""
    dispatch_id = update["item_dispatch_id"]
    if dispatch_id is None:
        return None
    undone = repository.find_event(conn, _undone_key(update["id"]))
    return {
        "writes": _writes(conn, repository, update, int(dispatch_id)),
        "dropped": _dropped(conn, update),
        "reply_drafted": conn.execute(
            "SELECT 1 FROM matter_item_draft WHERE matter_id=? AND dispatch_id=? LIMIT 1",
            (update["matter_id"], dispatch_id),
        ).fetchone()
        is not None,
        "undone_kept": undone["payload"]["kept"] if undone else None,
    }


def _writes(
    conn: sqlite3.Connection,
    repository: MatterRepository,
    update: Mapping[str, Any],
    dispatch_id: int,
) -> list[dict[str, Any]]:
    # 任务移到别的事项后，提案跟着走，采纳事件留在原事项：自动采纳的按固定的键找得到。
    accepted = conn.execute(
        "SELECT e.matter_id, e.dedupe_key FROM matter_event e WHERE e.id = COALESCE("
        " (SELECT x.id FROM matter_item_dispatch d JOIN matter_event x ON x.dedupe_key ="
        "   'item_dispatch:' || d.id || ':auto_accept:' || d.attempt_count"
        "  WHERE d.id = ? AND x.update_id = ?),"
        " (SELECT x.id FROM matter_event x"
        "  WHERE x.matter_id = ? AND x.kind = 'update_accepted' AND x.update_id = ?))",
        (dispatch_id, update["id"], update["matter_id"], update["id"]),
    ).fetchone()
    if accepted is None:
        return []
    key = accepted["dedupe_key"]
    writes = []
    for row in conn.execute(
        "SELECT kind, item_id, resource_id, payload_json FROM matter_event "
        "WHERE dedupe_key > ? AND dedupe_key < ? ORDER BY id",
        (f"{key}:chg:", f"{key}:chg;"),
    ):
        payload = json.loads(row["payload_json"])
        writes.append(
            {
                "kind": row["kind"],
                "title": payload.get("title"),
                "fields": payload.get("fields") or [],
                "item_id": row["item_id"],
                "resource_id": row["resource_id"],
            }
        )
    # 总结同时成了事项的当前状态，这一处没有单独的事件。
    edited = (update["reviewed_result"] or {}).get("edited_summary")
    summary = edited if edited is not None else update["summary"]
    if summary and not is_inbox(repository.get_matter_by_id(conn, accepted["matter_id"])):
        writes.append(
            {
                "kind": "summary",
                "title": None,
                "fields": [],
                "item_id": None,
                "resource_id": None,
            }
        )
    return writes


def _dropped(conn: sqlite3.Connection, update: Mapping[str, Any]) -> list[dict[str, Any]]:
    original = update["original_proposal"]
    by_id = {
        str(change["id"]): change
        for change in original.get("changes") or []
        if isinstance(change, Mapping) and change.get("id")
    }
    if "dropped" in original:
        return [
            {
                "kind": entry["kind"],
                "reason": entry["reason"],
                "label": _label(conn, update, by_id.get(entry["id"], {})),
            }
            for entry in original["dropped"]
        ]
    kept = {str(change.get("id")) for change in update["changes"]}
    missing = [
        {
            "kind": str(change.get("kind") or ""),
            "reason": None,
            "label": _label(conn, update, change),
        }
        for change_id, change in by_id.items()
        if change_id not in kept
    ]
    return [entry for entry in missing if entry["label"]]


def _label(
    conn: sqlite3.Connection, update: Mapping[str, Any], change: Mapping[str, Any]
) -> str | None:
    """这条内容说的是什么。模型写的，按纯文本显示。"""
    for part in ("resource", "progress", "after"):
        spec = change.get(part)
        if isinstance(spec, Mapping) and spec.get("title"):
            return truncated_text(spec["title"])
    if change.get("text"):
        return truncated_text(change["text"])
    target = change.get("target")
    target_id = target.get("id") if isinstance(target, Mapping) else None
    if change.get("kind") == "action" and isinstance(target_id, int):
        row = conn.execute(
            "SELECT title FROM matter_item WHERE id=? AND matter_id=?",
            (target_id, update["matter_id"]),
        ).fetchone()
        return truncated_text(row["title"]) if row else None
    return None
