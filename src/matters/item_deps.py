"""同一事项里两条行动项之间的前置依赖（阶段 3 契约第 9 节）。

依赖只由界面经 REST 建和解除；聊天工具、MCP、助手的计划都没有入口（Q8）：依赖决定什么
能开跑，由模型建等于让模型影响调度。

「前置完成」= 前置行动项的 `status` 是 `done`。前置被取消不算完成，要用户自己解除；前置
被删除的依赖不再计入（读取、计数、阻塞都不算它）。前置完成之后只解除阻塞，不自动派发
（Q7）：自动派发等于无人值守地开跑。

行动项标题是用户内容：接口原样返回，日志和错误提示里只写编号。
"""

from __future__ import annotations

import sqlite3
from typing import TYPE_CHECKING, Any

from .events import ITEM_DEP_ADDED, ITEM_DEP_REMOVED
from .models import MatterItemKind, MatterItemStatus
from .proposal_scope import SCOPE_NOTHING
from .resource_identity import MatterError
from .service_common import Actor

if TYPE_CHECKING:
    from .service import MatterService

#: 一条行动项最多几个前置（契约 9.1）。
MAX_DEPS_PER_ITEM = 8

# 活着的依赖：依赖本身没解除，后置和前置都没删。前置被删除的依赖不再计入。
_LIVE_DEPS_SQL = """
    SELECT d.id AS dep_id, d.item_id, d.depends_on_item_id,
           p.title AS depends_on_title, p.status AS depends_on_status, d.created_at
    FROM matter_item_dep d
    JOIN matter_item s ON s.id = d.item_id AND s.deleted_at IS NULL
    JOIN matter_item p ON p.id = d.depends_on_item_id AND p.deleted_at IS NULL
    WHERE d.deleted_at IS NULL
"""


def blocked_by(conn: sqlite3.Connection, item_id: int) -> list[dict[str, Any]]:
    """这条行动项没完成的前置，按依赖建立的先后排。空 = 没被挡住。"""
    rows = conn.execute(
        _LIVE_DEPS_SQL + " AND d.item_id = ? AND p.status <> ? ORDER BY d.id",
        (int(item_id), MatterItemStatus.DONE.value),
    ).fetchall()
    return [
        {
            "item_id": int(row["depends_on_item_id"]),
            "title": row["depends_on_title"],
            "status": row["depends_on_status"],
        }
        for row in rows
    ]


def blocked_item_ids(conn: sqlite3.Connection) -> set[int]:
    """全部被没完成的前置挡住的行动项，判法同 `blocked_by`。"""
    rows = conn.execute(_LIVE_DEPS_SQL + " AND p.status <> ?", (MatterItemStatus.DONE.value,))
    return {int(row["item_id"]) for row in rows}


def require_not_blocked(conn: sqlite3.Connection, item_id: int) -> None:
    """派发、继续的闸门：有没完成的前置就 409 `E_DEP_BLOCKED`，提示里只写前置的编号。"""
    blockers = blocked_by(conn, item_id)
    if blockers:
        ids = ", ".join(str(b["item_id"]) for b in blockers)
        raise MatterError(
            "E_DEP_BLOCKED",
            f"item {int(item_id)} is waiting on unfinished prerequisite items: {ids}",
            hint="Finish the prerequisite tasks or remove the dependency first.",
        )


def list_item_deps(service: MatterService, public_id: str) -> list[dict[str, Any]]:
    """本事项全部活着的依赖，带前置的标题和状态。"""
    with service.repository.connect() as conn:
        matter = service._require_matter(conn, public_id)
        return _live_deps(conn, int(matter["id"]))


def add_item_dep(
    service: MatterService,
    public_id: str,
    item_id: int,
    depends_on_item_id: int,
    *,
    expected_version: int | None,
    idempotency_key: str,
    source: str,
    actor: Actor = Actor(),
    reason: str | None = None,
    reverses_event_id: int | None = None,
) -> dict[str, Any]:
    """让 `item_id`（后置）依赖 `depends_on_item_id`（前置）。返回带 `dep` 的写结果。

    已有同一对活着的依赖时原样返回那一行，不落事件、不推进版本（幂等，不报错）。
    """
    service._validate_actor(actor)
    item_id = int(item_id)
    depends_on_item_id = int(depends_on_item_id)
    if item_id == depends_on_item_id:
        raise MatterError("E_INVALID_ARG", "an action item cannot depend on itself")
    now = service.clock_ms()
    dedupe_key = service._dedupe(idempotency_key)
    with service._transaction() as conn:
        replay = service._replay(conn, dedupe_key, ITEM_DEP_ADDED)
        if replay:
            event = service.repository.find_event(conn, dedupe_key) or {}
            dep_id = (event.get("payload") or {}).get("dep_id")
            return {**replay, "dep": _dep_row(conn, int(event["matter_id"]), dep_id)}
        matter = service._require_matter(conn, public_id)
        matter_id = int(matter["id"])
        _require_action_item(service, conn, matter_id, item_id)
        _require_action_item(service, conn, matter_id, depends_on_item_id)
        existing = conn.execute(
            "SELECT id FROM matter_item_dep "
            "WHERE item_id=? AND depends_on_item_id=? AND deleted_at IS NULL",
            (item_id, depends_on_item_id),
        ).fetchone()
        if existing is not None:
            return service._mutation(matter, [], dep=_dep_row(conn, matter_id, existing["id"]))
        count = conn.execute(
            "SELECT COUNT(*) FROM (" + _LIVE_DEPS_SQL + " AND d.item_id = ?)", (item_id,)
        ).fetchone()[0]
        if count >= MAX_DEPS_PER_ITEM:
            raise MatterError(
                "E_INVALID_STATE",
                f"item {item_id} already has {MAX_DEPS_PER_ITEM} prerequisite items",
            )
        if _reaches(conn, matter_id, start=depends_on_item_id, target=item_id):
            raise MatterError(
                "E_DEP_CYCLE",
                f"item {depends_on_item_id} already depends on item {item_id}",
                hint="Adding this dependency would create a cycle.",
            )
        service._cas_update_rebase(
            conn,
            matter,
            service._anchor_version(matter, expected_version),
            {"updated_at": now, "last_activity_at": now},
            # 纯追加，没有改任何既有对象 ⇒ 不作废待审提案（同派发）。
            scope=SCOPE_NOTHING,
        )
        dep_id = int(
            conn.execute(
                "INSERT INTO matter_item_dep "
                "(matter_id, item_id, depends_on_item_id, created_by_kind, created_by_id, created_at) "
                "VALUES (?, ?, ?, ?, ?, ?)",
                (matter_id, item_id, depends_on_item_id, actor.kind, actor.actor_id, now),
            ).lastrowid
        )
        event_id = service._append_event(
            conn,
            matter_id=matter_id,
            kind=ITEM_DEP_ADDED,
            actor=actor,
            source=source,
            dedupe_key=dedupe_key,
            reason=reason,
            item_id=item_id,
            payload={"dep_id": dep_id, "depends_on_item_id": depends_on_item_id},
            happened_at=now,
            reverses_event_id=reverses_event_id,
        )
        after = service.repository.get_matter_by_id(conn, matter_id)
        return service._mutation(after, [event_id], dep=_dep_row(conn, matter_id, dep_id))


def remove_item_dep(
    service: MatterService,
    public_id: str,
    dep_id: int,
    *,
    expected_version: int | None,
    idempotency_key: str,
    source: str,
    actor: Actor = Actor(),
    reason: str | None = None,
    reverses_event_id: int | None = None,
) -> dict[str, Any]:
    """解除一条依赖（软删）。解除之后同一对可以再加。"""
    service._validate_actor(actor)
    dep_id = int(dep_id)
    now = service.clock_ms()
    dedupe_key = service._dedupe(idempotency_key)
    with service._transaction() as conn:
        replay = service._replay(conn, dedupe_key, ITEM_DEP_REMOVED)
        if replay:
            return replay
        matter = service._require_matter(conn, public_id)
        matter_id = int(matter["id"])
        dep = conn.execute(
            "SELECT item_id, depends_on_item_id FROM matter_item_dep "
            "WHERE id=? AND matter_id=? AND deleted_at IS NULL",
            (dep_id, matter_id),
        ).fetchone()
        if dep is None:
            raise MatterError("E_CHILD_NOT_FOUND", f"dependency {dep_id} not found")
        service._cas_update_rebase(
            conn,
            matter,
            service._anchor_version(matter, expected_version),
            {"updated_at": now, "last_activity_at": now},
            scope=SCOPE_NOTHING,
        )
        conn.execute(
            "UPDATE matter_item_dep SET deleted_at=? WHERE id=? AND deleted_at IS NULL",
            (now, dep_id),
        )
        event_id = service._append_event(
            conn,
            matter_id=matter_id,
            kind=ITEM_DEP_REMOVED,
            actor=actor,
            source=source,
            dedupe_key=dedupe_key,
            reason=reason,
            item_id=int(dep["item_id"]),
            payload={"dep_id": dep_id, "depends_on_item_id": int(dep["depends_on_item_id"])},
            happened_at=now,
            reverses_event_id=reverses_event_id,
        )
        after = service.repository.get_matter_by_id(conn, matter_id)
        return service._mutation(after, [event_id])


def _require_action_item(
    service: MatterService, conn: sqlite3.Connection, matter_id: int, item_id: int
) -> None:
    item = service.repository.get_item(conn, matter_id, item_id)
    if not item or item.get("deleted_at") is not None:
        raise MatterError("E_CHILD_NOT_FOUND", f"item {item_id} not found")
    if str(item.get("kind")) != MatterItemKind.ACTION.value:
        raise MatterError("E_INVALID_ARG", f"item {item_id} is not an action item")


def _reaches(conn: sqlite3.Connection, matter_id: int, *, start: int, target: int) -> bool:
    """从 `start` 沿依赖往上（往前置方向）走，能不能走到 `target`。

    只走本事项里没解除的依赖；不看两端行动项删没删（删了的行动项可以恢复，恢复后环就
    真的出现了）。已有数据理论上无环，访问过的集合防的是万一。
    """
    seen = {start}
    frontier = [start]
    while frontier:
        current = frontier.pop()
        for row in conn.execute(
            "SELECT depends_on_item_id FROM matter_item_dep "
            "WHERE matter_id=? AND item_id=? AND deleted_at IS NULL",
            (matter_id, current),
        ):
            upstream = int(row[0])
            if upstream == target:
                return True
            if upstream not in seen:
                seen.add(upstream)
                frontier.append(upstream)
    return False


def _live_deps(
    conn: sqlite3.Connection, matter_id: int, dep_id: int | None = None
) -> list[dict[str, Any]]:
    sql = _LIVE_DEPS_SQL + " AND d.matter_id = ?"
    params: list[Any] = [matter_id]
    if dep_id is not None:
        sql += " AND d.id = ?"
        params.append(int(dep_id))
    return [dict(row) for row in conn.execute(sql + " ORDER BY d.id", params)]


def _dep_row(conn: sqlite3.Connection, matter_id: int, dep_id: Any) -> dict[str, Any] | None:
    if not isinstance(dep_id, int) or isinstance(dep_id, bool):
        return None
    rows = _live_deps(conn, matter_id, dep_id)
    return rows[0] if rows else None
