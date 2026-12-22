"""整理收集箱的提议：同一个主题攒够几条没做完的任务，就提议归成一个事项。

主题名是分诊写在建议上的 `new_matter_title`，任务经 `matter_suggestion.started_item_id` 找到它。
这里只决定提不提、收不收回；接受、拒绝、撤销在 `MatterSuggestionService`。不调模型。

🔴 主题名来自外部消息，只当数据存和比对；日志里只写编号和条数。
"""

from __future__ import annotations

import sqlite3
from typing import TYPE_CHECKING, Any

from .item_move import require_movable
from .models import MatterSuggestionFoundBy, MatterSuggestionKind
from .resource_identity import MatterError

if TYPE_CHECKING:
    from .suggestions import MatterSuggestionService

DAY_MS = 24 * 60 * 60 * 1000
#: 同一个主题有这么多条没做完的任务才提议。
ORGANIZE_MIN_ITEMS = 3
#: 用户拒绝、接受、撤销或放到过期之后，这个主题多久内不再提。
ORGANIZE_SUPPRESS_MS = 30 * DAY_MS

_TOPIC_ROWS = """
    FROM matter_item i
    JOIN matter m ON m.id = i.matter_id AND m.builtin = 'inbox'
    JOIN matter_suggestion s ON s.started_item_id = i.id AND s.kind <> 'organize'
    WHERE s.new_matter_title IS NOT NULL AND i.deleted_at IS NULL
      AND COALESCE(i.status, 'open') NOT IN ('done', 'canceled')
"""


def topic_items(conn: sqlite3.Connection, topic: str) -> list[dict[str, Any]]:
    """收集箱里这个主题没做完的任务，先加进来的在前。"""
    return [
        dict(row)
        for row in conn.execute(
            f"SELECT i.id AS item_id, i.title AS item_title, s.source_kind {_TOPIC_ROWS} "
            "AND s.new_matter_title = ? ORDER BY i.id",
            (topic,),
        )
    ]


def _settled_lately(conn: sqlite3.Connection, dedupe_key: str, now: int) -> bool:
    """这个主题开着一条提议，或者用户最近已经有过态度。

    一直没理、放到过期的也算态度；条数不够由系统收回的不算，它开着的时间短于过期期限。
    """
    from .suggestions import SUGGESTION_STALE_MS

    return (
        conn.execute(
            "SELECT 1 FROM matter_suggestion WHERE dedupe_key = ? AND (state IN ('pending','later') "
            "OR (resolved_at >= ? AND (state IN ('declined','started') "
            "OR (state = 'expired' AND resolved_at - created_at >= ?)))) LIMIT 1",
            (dedupe_key, now - ORGANIZE_SUPPRESS_MS, SUGGESTION_STALE_MS),
        ).fetchone()
        is not None
    )


def refresh_organize_suggestions(service: MatterSuggestionService) -> dict[str, int]:
    """按此刻收集箱里的任务提出新的整理提议、收回条数已经不够的。返回各自的条数。"""
    now = service.clock_ms()
    with service.repository.connect() as conn:
        counts = {
            str(row["topic"]): int(row["n"])
            for row in conn.execute(
                f"SELECT s.new_matter_title AS topic, COUNT(DISTINCT i.id) AS n {_TOPIC_ROWS} "
                "GROUP BY s.new_matter_title HAVING n >= ? ORDER BY MIN(i.id)",
                (ORGANIZE_MIN_ITEMS,),
            )
        }
        stale = [
            int(row["id"])
            for row in conn.execute(
                "SELECT id, new_matter_title FROM matter_suggestion "
                "WHERE kind = 'organize' AND state IN ('pending','later')"
            )
            if row["new_matter_title"] not in counts
        ]
        inbox = service.repository.get_inbox(conn)
        due = []
        for topic in counts:
            key = f"organize:{topic}"
            if inbox is None or _settled_lately(conn, key, now):
                continue
            items = topic_items(conn, topic)
            try:
                require_movable(conn, int(inbox["id"]), [int(i["item_id"]) for i in items])
            except MatterError:
                continue  # 接受了也移不走，等助手做完再提。
            due.append((topic, key, items))
    for suggestion_id in stale:
        service.withdraw_suggestion(suggestion_id)
    for topic, key, items in due:
        service.create_or_merge_suggestion(
            kind=MatterSuggestionKind.ORGANIZE.value,
            found_by=MatterSuggestionFoundBy.TRIAGE.value,
            source_kind=str(items[0]["source_kind"]),
            dedupe_key=key,
            title=f"把「{topic}」的任务归成一个事项",
            new_matter_title=topic,
        )
    return {"proposed": len(due), "withdrawn": len(stale)}
