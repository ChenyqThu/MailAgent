"""任务页的数据（`GET /api/matters/tasks`）：全部进行中事项里的行动项、阻塞、待解问题。

一次取齐，查询条数固定：派发、前置、来源、撤销都整批取回来再对上，不逐条任务查。只读。
"""

from __future__ import annotations

import json
import sqlite3
from typing import TYPE_CHECKING, Any, Mapping

from .item_deps import blocked_item_ids
from .resource_identity import EMAIL_PROVIDER, TEAMS_PROVIDER
from .update_undo import mark_undoable

if TYPE_CHECKING:
    from .service import MatterService

OPEN_TASK_LIMIT = 1000
ENDED_TASK_LIMIT = 100
ENDED_TASK_WINDOW_MS = 14 * 24 * 60 * 60 * 1000

_OPEN_MATTER = (
    "m.deleted_at IS NULL AND m.archived_at IS NULL AND m.status NOT IN ('done','canceled')"
)
# 种类和 `matterTasks.ts` 的 MATTER_TASK_KINDS 一致：其余的归在进展里。
_TASKS_SQL = f"""
    SELECT i.*, m.public_id AS matter_public_id, m.title AS matter_title,
           m.builtin AS matter_builtin, r.provider AS source_provider, r.kind AS source_type,
           COALESCE(w.display_name, w.email_normalized) AS waiting_on_name
    FROM matter_item i
    JOIN matter m ON m.id = i.matter_id
    LEFT JOIN resource r ON r.id = i.source_resource_id
    LEFT JOIN matter_stakeholder w ON w.id = i.waiting_on_stakeholder_id AND w.deleted_at IS NULL
    WHERE {_OPEN_MATTER} AND i.deleted_at IS NULL AND i.kind IN ('action','blocker','question')
"""
_OPEN_TASKS_SQL = (
    _TASKS_SQL + " AND COALESCE(i.status, 'open') NOT IN ('done','canceled') "
    "ORDER BY i.updated_at DESC, i.id DESC LIMIT ?"
)
# 取消的任务没有完成时刻，用最后一次改动的时刻。
_ENDED_TASKS_SQL = (
    _TASKS_SQL + " AND i.status IN ('done','canceled') "
    "AND COALESCE(i.completed_at, i.updated_at) >= ? "
    "ORDER BY COALESCE(i.completed_at, i.updated_at) DESC, i.id DESC LIMIT ?"
)
_LATEST_DISPATCH_SQL = """
    SELECT * FROM matter_item_dispatch WHERE id IN (
        SELECT MAX(id) FROM matter_item_dispatch
        WHERE item_id IN (SELECT value FROM json_each(?)) GROUP BY item_id)
"""
# 没有出现在结果里的，是新建时就写了在等谁。先走 `matter` 才用得上事件表的索引；换过事项的
# 任务，改动记在原来那件底下，所以不按所属事项筛。
_WAITING_SINCE_SQL = """
    SELECT e.item_id, MAX(e.happened_at) AS since
    FROM matter m JOIN matter_event e ON e.matter_id = m.id AND e.kind = 'item_updated'
    WHERE e.item_id IN (SELECT value FROM json_each(?)) AND EXISTS (
        SELECT 1 FROM json_each(e.payload_json, '$.fields')
        WHERE value = 'waiting_on_stakeholder_id')
    GROUP BY e.item_id
"""
_LATER_SQL = f"""
    SELECT s.*, m.public_id AS matter_public_id, m.title AS matter_title,
           m.builtin AS matter_builtin, NULL AS started_matter_public_id
    FROM matter_suggestion s LEFT JOIN matter m ON m.id = s.matter_id
    WHERE s.state = 'later' AND s.later_until > ?
      AND (s.kind = 'matter' OR (m.id IS NOT NULL AND {_OPEN_MATTER}))
    ORDER BY s.later_until, s.id
"""


def started_suggestions(conn: sqlite3.Connection) -> dict[int, sqlite3.Row]:
    """任务编号 → 它是由哪条建议开始的。整张表取一次：按任务查建议没有索引。"""
    rows = conn.execute(
        "SELECT id, started_item_id, source_kind FROM matter_suggestion "
        "WHERE state='started' AND started_item_id IS NOT NULL"
    ).fetchall()
    return {int(row["started_item_id"]): row for row in rows}


def undo_suggestion_id(item: Mapping[str, Any], suggestion: sqlite3.Row | None) -> int | None:
    """助手自己加进来的任务，撤销时用哪条建议；和 `MatterRepository.list_items` 的判法一致。"""
    if suggestion is None or item["created_by_kind"] != "system":
        return None
    return int(suggestion["id"])


def _source_kind(
    provider: str | None, kind: str | None, found_by: str | None, suggestion: sqlite3.Row | None
) -> str:
    if provider == TEAMS_PROVIDER:
        return "teams"
    if provider == EMAIL_PROVIDER and kind in ("email", "thread"):
        return "email"
    if provider == EMAIL_PROVIDER and kind == "event":
        return "calendar"
    if provider is not None:
        return "file" if kind == "file" else "link"
    if suggestion is not None:
        return str(suggestion["source_kind"])
    return "quick_add" if found_by == "quick_add" else "manual"


def list_tasks(service: MatterService) -> dict[str, Any]:
    """``later`` 是 `matter_suggestion` 的整行加事项的编号、标题、种类，由路由转成对外形状。"""
    now = service.clock_ms()
    repository = service.repository
    with repository.connect() as conn:
        open_rows = conn.execute(_OPEN_TASKS_SQL, (OPEN_TASK_LIMIT + 1,)).fetchall()
        ended_rows = conn.execute(
            _ENDED_TASKS_SQL, (now - ENDED_TASK_WINDOW_MS, ENDED_TASK_LIMIT)
        ).fetchall()
        rows = [*open_rows[:OPEN_TASK_LIMIT], *ended_rows]
        dispatches = {
            int(row["item_id"]): repository._dispatch_row(row)
            for row in conn.execute(
                _LATEST_DISPATCH_SQL, (json.dumps([int(row["id"]) for row in rows]),)
            )
        }
        mark_undoable(conn, dispatches.values())
        blocked = blocked_item_ids(conn)
        suggestions = started_suggestions(conn)
        waiting = [int(row["id"]) for row in rows if row["waiting_on_name"] is not None]
        waiting_since = {
            int(row["item_id"]): int(row["since"])
            for row in conn.execute(_WAITING_SINCE_SQL, (json.dumps(waiting),))
        }
        later = [dict(row) for row in conn.execute(_LATER_SQL, (now,))]

    items = []
    for row in rows:
        item = repository._item_row(row)
        item_id = int(item["id"])
        suggestion = suggestions.get(item_id)
        item["undo_suggestion_id"] = undo_suggestion_id(item, suggestion)
        item["source_kind"] = _source_kind(
            item.pop("source_provider"), item.pop("source_type"), item["found_by"], suggestion
        )
        item["latest_dispatch"] = dispatches.get(item_id)
        item["blocked"] = item_id in blocked
        item["waiting_since"] = (
            None
            if item["waiting_on_name"] is None
            else waiting_since.get(item_id, item["created_at"])
        )
        items.append(item)
    return {"items": items, "later": later, "truncated": len(open_rows) > OPEN_TASK_LIMIT}
