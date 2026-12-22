"""把行动项移到另一个事项，包括收集箱。

行动项自己带着的东西跟着走：子任务、派发、步骤、计划、费用、派发交付的提案、写好的回信、提醒。历史事件
留在原事项，两边各记一条「移出」「移入」。前置依赖只在同一个事项里成立，所以一头移走、一头
留下的依赖要去掉。

多条一起移时要么都成、要么都不成。撤销就是反方向再移一次，凭「移出」事件的载荷把去掉的依赖、
原来的排序和等待对象补回来。
"""

from __future__ import annotations

import sqlite3
from typing import TYPE_CHECKING, Any, Mapping, Sequence

from .event_changes import truncated_text
from .events import ITEM_MOVED_IN, ITEM_MOVED_OUT
from .inbox import ensure_inbox
from .item_deps import MAX_DEPS_PER_ITEM, _reaches
from .models import MatterItemDispatchState, MatterItemKind
from .proposal_scope import SCOPE_NOTHING, proposal_scope, scope_from_items
from .resource_identity import MatterError
from .service_common import Actor

if TYPE_CHECKING:
    from .service import MatterService

#: 一次最多移几条。
MAX_ITEMS_PER_MOVE = 100

#: 移不了的原因，放在 `E_ITEM_MOVE_BLOCKED` 的 `data.items[].reason` 里，界面按它写文案。
MOVE_BLOCKED_RUNNING = "running"
MOVE_BLOCKED_AWAITING = "awaiting_input"
MOVE_BLOCKED_REVIEW = "pending_review"

_REASON_BY_STATE = {
    MatterItemDispatchState.QUEUED.value: MOVE_BLOCKED_RUNNING,
    MatterItemDispatchState.RUNNING.value: MOVE_BLOCKED_RUNNING,
    MatterItemDispatchState.AWAITING_INPUT.value: MOVE_BLOCKED_AWAITING,
    MatterItemDispatchState.PROPOSED.value: MOVE_BLOCKED_REVIEW,
}


def move_items(
    service: MatterService,
    public_id: str,
    item_ids: Sequence[int],
    target_public_id: str | None,
    *,
    expected_version: int | None,
    idempotency_key: str,
    source: str,
    actor: Actor = Actor(),
    reason: str | None = None,
    reverses_event_id: int | None = None,
) -> dict[str, Any]:
    """把 `public_id` 里的行动项移到 `target_public_id`；后者为空就是移进收集箱。

    `reverses_event_id` 是要撤销的那次移动的「移出」事件。返回里的 `matter` 是原事项，
    `target` 是目标事项。
    """
    service._validate_actor(actor)
    ids = list(dict.fromkeys(int(item_id) for item_id in item_ids))
    if not ids or len(ids) > MAX_ITEMS_PER_MOVE:
        raise MatterError("E_INVALID_ARG", f"item_ids must hold 1 to {MAX_ITEMS_PER_MOVE} items")
    now = service.clock_ms()
    dedupe_key = service._dedupe(idempotency_key)
    repository = service.repository
    with service._transaction() as conn:
        replay = service._replay(conn, dedupe_key, ITEM_MOVED_OUT)
        if replay:
            return _replayed(service, conn, dedupe_key, replay)
        matter = service._require_matter(conn, public_id)
        matter_id = int(matter["id"])
        if target_public_id is None:
            target = ensure_inbox(service, conn, source=source, actor=actor)
        else:
            target = service._require_matter(conn, target_public_id)
        target_id = int(target["id"])
        if target_id == matter_id:
            raise MatterError("E_INVALID_ARG", "the items are already in this matter")
        if target["deleted_at"] is not None or target["archived_at"] is not None:
            raise MatterError("E_INVALID_STATE", "the target matter is archived or deleted")
        items = [_require_action_item(service, conn, matter_id, item_id) for item_id in ids]
        require_movable(conn, matter_id, ids)
        undone = _undone_move(service, conn, reverses_event_id, target_id, ids)

        service._cas_update_rebase(
            conn,
            matter,
            service._anchor_version(matter, expected_version),
            {"updated_at": now, "last_activity_at": now},
            scope=scope_from_items(ids),
        )
        if not service._cas_update(
            conn,
            target_id,
            int(target["version"]),
            {"updated_at": now, "last_activity_at": now},
            scope=SCOPE_NOTHING,
        ):
            raise service._version_conflict()

        warnings: list[str] = []
        before = {str(item["id"]): _kept_fields(item) for item in items}
        for item in items:
            restored = undone.get("before", {}).get(str(item["id"]))
            changes = _placement(conn, item, target_id, restored)
            if item["waiting_on_stakeholder_id"] and not changes["waiting_on_stakeholder_id"]:
                warnings.append("waiting_on_cleared")
            repository.update_item(conn, matter_id, int(item["id"]), changes)
        _move_owned_rows(conn, ids, target_id)
        removed_deps = _detach_dependencies(conn, ids, target_id, now)
        restored_deps = _restore_dependencies(conn, undone.get("removed_dep_ids") or [], target_id)
        linked = _link_sources(service, conn, items, target_id, actor=actor, now=now)
        _unlink_sources(conn, undone.get("linked_link_ids") or [], matter_id, now)
        service.refresh_search_projection(conn, matter_id)
        service.refresh_search_projection(conn, target_id)

        shared = {
            "item_ids": ids,
            "items": [{"id": i["id"], "title": truncated_text(i["title"])} for i in items],
        }
        single = ids[0] if len(ids) == 1 else None
        moved_out = service._append_event(
            conn,
            matter_id=matter_id,
            kind=ITEM_MOVED_OUT,
            actor=actor,
            source=source,
            dedupe_key=dedupe_key,
            reason=reason,
            item_id=single,
            payload={
                **shared,
                **_other_side(target),
                "before": before,
                "removed_dep_ids": removed_deps,
                "restored_dep_ids": restored_deps,
                "linked_link_ids": linked,
                "warnings": warnings,
            },
            happened_at=now,
            reverses_event_id=reverses_event_id,
        )
        moved_in = service._append_event(
            conn,
            matter_id=target_id,
            kind=ITEM_MOVED_IN,
            actor=actor,
            source=source,
            dedupe_key=f"{dedupe_key}:in",
            reason=reason,
            item_id=single,
            payload={**shared, **_other_side(matter)},
            happened_at=now,
        )
        return _result(
            service, conn, matter_id, target_id, ids, [moved_out, moved_in],
            removed=len(removed_deps), restored=len(restored_deps), warnings=warnings,
        )


def _result(
    service: MatterService,
    conn: sqlite3.Connection,
    matter_id: int,
    target_id: int,
    ids: Sequence[int],
    event_ids: list[int],
    *,
    removed: int,
    restored: int,
    warnings: Sequence[str],
) -> dict[str, Any]:
    matter = service.repository.get_matter_by_id(conn, matter_id)
    target = service.repository.get_matter_by_id(conn, target_id)
    assert matter is not None and target is not None
    result = service._mutation(
        matter,
        event_ids,
        target=target,
        item_ids=list(ids),
        removed_dependency_count=removed,
        restored_dependency_count=restored,
        # 撤销从任务现在所在的事项发起，版本也是那一边的。
        undo=service._undo_descriptor(
            "matter_item_mutate",
            "撤销移动任务",
            {
                "public_id": target["public_id"],
                "operation": "move",
                "item_ids": list(ids),
                "target_public_id": matter["public_id"],
            },
            target,
            event_ids[0],
        ),
    )
    result["warnings"].extend(warnings)
    return result


def _replayed(
    service: MatterService, conn: sqlite3.Connection, dedupe_key: str, replay: dict[str, Any]
) -> dict[str, Any]:
    event = service.repository.find_event(conn, dedupe_key) or {}
    payload = event.get("payload") or {}
    target = service.repository.get_matter(conn, str(payload.get("matter_public_id") or ""))
    return {
        **replay,
        "target": target,
        "item_ids": payload.get("item_ids") or [],
        "removed_dependency_count": len(payload.get("removed_dep_ids") or []),
        "restored_dependency_count": len(payload.get("restored_dep_ids") or []),
        "warnings": list(payload.get("warnings") or []),
    }


def _other_side(matter: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "matter_public_id": matter["public_id"],
        "matter_title": truncated_text(matter["title"]),
        "matter_builtin": matter["builtin"],
    }


def _kept_fields(item: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "position": item["position"],
        "waiting_on_stakeholder_id": item["waiting_on_stakeholder_id"],
    }


def _require_action_item(
    service: MatterService, conn: sqlite3.Connection, matter_id: int, item_id: int
) -> dict[str, Any]:
    item = service.repository.get_item(conn, matter_id, item_id)
    if not item or item.get("deleted_at") is not None:
        raise MatterError("E_CHILD_NOT_FOUND", f"item {item_id} not found")
    if str(item["kind"]) != MatterItemKind.ACTION.value:
        raise MatterError("E_INVALID_ARG", f"item {item_id} is not an action item")
    return item


def require_movable(conn: sqlite3.Connection, matter_id: int, ids: Sequence[int]) -> None:
    """有一条现在不能移就抛 `E_ITEM_MOVE_BLOCKED`，`data.items` 列出每条的原因。"""
    blocked: dict[int, str] = {}
    marks = ",".join("?" for _ in ids)
    # 没审的提案可能来自这条任务自己的派发，也可能是事项跟进顺带改到了它。
    for row in conn.execute(
        "SELECT changes_json FROM matter_update "
        "WHERE matter_id=? AND review_status='pending' AND is_stale=0",
        (matter_id,),
    ):
        # 「新建资料关联」碰不到行动项，这里不需要查它落在哪一行。
        touched = proposal_scope(row["changes_json"], resolve_new_resource=lambda _spec: None)
        for item_id in touched.item_ids & set(ids):
            blocked[item_id] = MOVE_BLOCKED_REVIEW
    for row in conn.execute(
        f"SELECT item_id, state FROM matter_item_dispatch "
        f"WHERE item_id IN ({marks}) AND ended_at IS NULL",
        tuple(ids),
    ):
        blocked[int(row["item_id"])] = _REASON_BY_STATE.get(
            str(row["state"]), MOVE_BLOCKED_RUNNING
        )
    if blocked:
        raise MatterError(
            "E_ITEM_MOVE_BLOCKED",
            "items cannot be moved while the assistant is working on them, waiting for an "
            "answer, or has changes to review: " + ", ".join(str(i) for i in sorted(blocked)),
            hint="Finish, answer, review, or cancel the assistant's work first.",
            data={
                "items": [
                    {"item_id": item_id, "reason": blocked[item_id]} for item_id in sorted(blocked)
                ]
            },
        )


def _undone_move(
    service: MatterService,
    conn: sqlite3.Connection,
    event_id: int | None,
    target_id: int,
    ids: Sequence[int],
) -> dict[str, Any]:
    """要撤销的那次移动的载荷。它必须是从现在的目标事项移出这几条任务的那一次。"""
    if event_id is None:
        return {}
    row = conn.execute("SELECT * FROM matter_event WHERE id=?", (int(event_id),)).fetchone()
    event = service.repository._event_row(row) if row else None
    payload = (event or {}).get("payload") or {}
    if (
        event is None
        or event["kind"] != ITEM_MOVED_OUT
        or int(event["matter_id"]) != target_id
        or not set(ids) <= set(payload.get("item_ids") or [])
    ):
        raise MatterError("E_INVALID_ARG", f"event {event_id} did not move these items out")
    return payload


def _placement(
    conn: sqlite3.Connection,
    item: Mapping[str, Any],
    target_id: int,
    restored: Mapping[str, Any] | None,
) -> dict[str, Any]:
    """这条任务在目标事项里的落点。不动 `updated_at`：「已经等了几天」是从它算的。"""
    waiting_on = None
    if restored and restored.get("waiting_on_stakeholder_id"):
        row = conn.execute(
            "SELECT id FROM matter_stakeholder WHERE id=? AND matter_id=? AND deleted_at IS NULL",
            (restored["waiting_on_stakeholder_id"], target_id),
        ).fetchone()
        waiting_on = row["id"] if row else None
    if waiting_on is None and item["waiting_on_stakeholder_id"]:
        # 干系人按事项记，换事项要换成那边的同一个人；那边没有这个人就清空。
        row = conn.execute(
            "SELECT t.id FROM matter_stakeholder s JOIN matter_stakeholder t "
            "ON t.person_key = s.person_key AND t.matter_id = ? AND t.deleted_at IS NULL "
            "WHERE s.id = ?",
            (target_id, item["waiting_on_stakeholder_id"]),
        ).fetchone()
        waiting_on = row["id"] if row else None
    return {
        "matter_id": target_id,
        "position": int(restored["position"]) if restored else 0,
        "waiting_on_stakeholder_id": waiting_on,
    }


def _move_owned_rows(conn: sqlite3.Connection, ids: Sequence[int], target_id: int) -> None:
    marks = ",".join("?" for _ in ids)
    dispatches = f"SELECT id FROM matter_item_dispatch WHERE item_id IN ({marks})"
    updates = f"SELECT id FROM matter_update WHERE item_dispatch_id IN ({dispatches})"
    args = (target_id, *ids)
    conn.execute(f"UPDATE matter_step SET matter_id=? WHERE item_id IN ({marks})", args)
    for table in ("matter_plan_step", "agent_job_cost"):
        conn.execute(f"UPDATE {table} SET matter_id=? WHERE dispatch_id IN ({dispatches})", args)
    conn.execute(
        f"UPDATE matter_update SET matter_id=? WHERE item_dispatch_id IN ({dispatches})", args
    )
    conn.execute(
        "UPDATE matter_attention SET matter_id=? WHERE subject_key IN "
        f"(SELECT 'item:' || id FROM matter_item WHERE id IN ({marks}))",
        args,
    )
    conn.execute(
        "UPDATE matter_attention SET matter_id=? WHERE subject_key IN "
        f"(SELECT 'update:' || id FROM ({updates}))",
        args,
    )
    conn.execute(
        f"UPDATE matter_suggestion SET started_matter_id=? WHERE started_item_id IN ({marks})", args
    )
    for table in ("matter_item_draft", "matter_item_dispatch"):
        conn.execute(f"UPDATE {table} SET matter_id=? WHERE item_id IN ({marks})", args)


def _detach_dependencies(
    conn: sqlite3.Connection, ids: Sequence[int], target_id: int, now: int
) -> list[int]:
    """两头都移的依赖跟着走，只移一头的去掉。返回去掉的依赖编号。"""
    marks = ",".join("?" for _ in ids)
    conn.execute(
        "UPDATE matter_item_dep SET matter_id=? "
        f"WHERE item_id IN ({marks}) AND depends_on_item_id IN ({marks})",
        (target_id, *ids, *ids),
    )
    split = (
        "FROM matter_item_dep WHERE deleted_at IS NULL "
        f"AND (item_id IN ({marks})) <> (depends_on_item_id IN ({marks}))"
    )
    removed = [int(row[0]) for row in conn.execute(f"SELECT id {split} ORDER BY id", (*ids, *ids))]
    if removed:
        conn.execute(
            f"UPDATE matter_item_dep SET deleted_at=? WHERE id IN ({','.join('?' for _ in removed)})",
            (now, *removed),
        )
    return removed


def _restore_dependencies(
    conn: sqlite3.Connection, dep_ids: Sequence[int], target_id: int
) -> list[int]:
    """把撤销掉的那次移动去掉的依赖补回来。移走期间情况变了、补回来会重复或成环的不补。"""
    restored: list[int] = []
    for dep_id in dep_ids:
        row = conn.execute(
            "SELECT d.item_id, d.depends_on_item_id FROM matter_item_dep d "
            "JOIN matter_item s ON s.id = d.item_id AND s.matter_id = :matter "
            "JOIN matter_item p ON p.id = d.depends_on_item_id AND p.matter_id = :matter "
            "WHERE d.id = :dep AND d.deleted_at IS NOT NULL AND NOT EXISTS ("
            "  SELECT 1 FROM matter_item_dep x WHERE x.item_id = d.item_id "
            "  AND x.depends_on_item_id = d.depends_on_item_id AND x.deleted_at IS NULL)",
            {"dep": int(dep_id), "matter": target_id},
        ).fetchone()
        if row is None:
            continue
        item_id, upstream = int(row["item_id"]), int(row["depends_on_item_id"])
        count = conn.execute(
            "SELECT COUNT(*) FROM matter_item_dep WHERE item_id=? AND deleted_at IS NULL",
            (item_id,),
        ).fetchone()[0]
        if count >= MAX_DEPS_PER_ITEM or _reaches(
            conn, target_id, start=upstream, target=item_id
        ):
            continue
        conn.execute(
            "UPDATE matter_item_dep SET deleted_at=NULL, matter_id=? WHERE id=?",
            (target_id, int(dep_id)),
        )
        restored.append(int(dep_id))
    return restored


def _link_sources(
    service: MatterService,
    conn: sqlite3.Connection,
    items: Sequence[Mapping[str, Any]],
    target_id: int,
    *,
    actor: Actor,
    now: int,
) -> list[int]:
    """任务的来源资料在目标事项里也关联上。返回这次新增或恢复的关联编号。"""
    linked: list[int] = []
    for resource_id in dict.fromkeys(i["source_resource_id"] for i in items):
        if resource_id is None:
            continue
        existing = conn.execute(
            "SELECT id, deleted_at FROM matter_resource WHERE matter_id=? AND resource_id=? "
            "ORDER BY deleted_at IS NOT NULL, id DESC LIMIT 1",
            (target_id, resource_id),
        ).fetchone()
        if existing is not None and existing["deleted_at"] is None:
            continue
        if existing is not None:
            conn.execute(
                "UPDATE matter_resource SET deleted_at=NULL, confirmed_at=?, added_by_kind=?, "
                "added_by_id=?, updated_at=? WHERE id=?",
                (now, actor.kind, actor.actor_id, now, existing["id"]),
            )
            linked.append(int(existing["id"]))
            continue
        linked.append(
            service.repository.insert_resource_link(
                conn,
                {
                    "matter_id": target_id,
                    "resource_id": resource_id,
                    "added_by_kind": actor.kind,
                    "added_by_id": actor.actor_id,
                    "provenance_json": service._dump({"via": "item_move"}),
                    "confirmed_at": now,
                    "created_at": now,
                    "updated_at": now,
                },
            )
        )
    return linked


def _unlink_sources(
    conn: sqlite3.Connection, link_ids: Sequence[int], matter_id: int, now: int
) -> None:
    """撤销移动时，把那次移动带过去的资料关联也收回来；还有别的任务在用就留着。"""
    for link_id in link_ids:
        conn.execute(
            "UPDATE matter_resource SET deleted_at=?, updated_at=? "
            "WHERE id=? AND matter_id=? AND deleted_at IS NULL AND NOT EXISTS ("
            "  SELECT 1 FROM matter_item i WHERE i.matter_id = matter_resource.matter_id "
            "  AND i.source_resource_id = matter_resource.resource_id AND i.deleted_at IS NULL)",
            (now, now, int(link_id), matter_id),
        )
