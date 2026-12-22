"""撤销助手自动写进任务的结果（「主动」档交付后由系统采纳的那一份提案）。

只还原采纳时写下、到现在还没人动过的部分：任务的字段还等于助手写进去的值才改回去，新建的
子任务、进展和资料没人动过才去掉。动过的留着，记进 `kept`。写好的回信、存下的草稿和派发
记录不动，提案本身仍然是 `accepted`。

采纳时逐项写的事件（`…:chg:N`）说明了新建过什么；任务字段和事项近况的完整旧值存在
`update_accepted` 事件的 `undo_snapshot` 里，因为事件里的 `from` 只有 120 字。没有这份旧值
的老记录，只在事件里的前像是完整的时候才能撤销。
"""

from __future__ import annotations

import json
import sqlite3
from typing import Any, Collection, Mapping

from .event_changes import truncated_text
from .events import (
    ITEM_CREATED,
    ITEM_UPDATED,
    PROGRESS_ADDED,
    RESOURCE_LINKED,
    UNDO_SNAPSHOT_KEY,
    UPDATE_UNDONE,
)
from .inbox import is_inbox
from .proposal_scope import MatterWriteScope
from .resource_identity import MatterError
from .service_common import Actor

_SUMMARY_COLUMNS = ("current_summary", "summary_at", "summary_by_kind", "summary_by_id")

# 任务移到别的事项之后，提案跟着走，采纳事件和新建的东西留在原事项：两边对不上就不能撤销。
# 逐项事件按编号取，同一个字段被改两次时先来的那条才是原值。
_AUTO_ACCEPTED_SQL = f"""
    SELECT u.id AS update_id, u.summary, d.item_id, e.id AS event_id, e.happened_at,
           json_extract(e.payload_json, '$.{UNDO_SNAPSHOT_KEY}') AS snapshot_json,
           m.builtin, m.latest_accepted_update_id,
           (SELECT json_group_array(json_object(
                       'kind', c.kind, 'item_id', c.item_id, 'resource_id', c.resource_id,
                       'payload', json(c.payload_json)))
            FROM (SELECT * FROM matter_event x
                  WHERE x.dedupe_key > e.dedupe_key || ':chg:'
                    AND x.dedupe_key < e.dedupe_key || ':chg;' ORDER BY x.id) c) AS writes_json
    FROM json_each(?) w
    JOIN matter_update u ON u.id = w.value
    JOIN matter_item_dispatch d ON d.id = u.item_dispatch_id
    JOIN matter_event e
        ON e.dedupe_key = 'item_dispatch:' || d.id || ':auto_accept:' || d.attempt_count
    JOIN matter_item i ON i.id = d.item_id AND i.matter_id = u.matter_id
    JOIN matter m ON m.id = u.matter_id
    WHERE e.kind = 'update_accepted' AND e.actor_kind = 'system'
      AND e.update_id = u.id AND e.matter_id = u.matter_id
      AND i.kind = 'action' AND i.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM matter_event z
                      WHERE z.dedupe_key = 'update_undone:' || u.id)
"""


def _undone_key(update_id: int) -> str:
    return f"update_undone:{update_id}"


def undoable_updates(
    conn: sqlite3.Connection, update_ids: Collection[int]
) -> dict[int, dict[str, Any]]:
    """这些提案里现在能撤销的那几份：编号 → 撤销要用的东西。查询只有一条，不随数量增加。

    能撤销 = 系统自动采纳的派发结果、写下过东西、没撤销过、任务还在原来的事项里、原值齐全。
    """
    result: dict[int, dict[str, Any]] = {}
    for row in conn.execute(_AUTO_ACCEPTED_SQL, (json.dumps([int(i) for i in update_ids]),)):
        record = dict(row)
        record["writes"] = json.loads(record.pop("writes_json"))
        snapshot = record.pop("snapshot_json")
        if not record["writes"] and not _wrote_summary(record):
            continue
        record["snapshot"] = json.loads(snapshot) if snapshot else _legacy_snapshot(record)
        if record["snapshot"] is not None:
            result[int(record["update_id"])] = record
    return result


def mark_undoable(conn: sqlite3.Connection, dispatches: Collection[dict[str, Any]]) -> None:
    """给派发补上 `update_undoable`：它的 `update_id` 那份结果现在能不能撤销。"""
    undoable = undoable_updates(
        conn, [row["update_id"] for row in dispatches if row["update_id"] is not None]
    )
    for row in dispatches:
        row["update_undoable"] = row["update_id"] in undoable


def _wrote_summary(record: Mapping[str, Any]) -> bool:
    """事项现在的近况就是这份结果写的。"""
    return (
        record["summary"] is not None
        and not record["builtin"]
        and record["latest_accepted_update_id"] == record["update_id"]
    )


def _legacy_snapshot(record: Mapping[str, Any]) -> dict[str, Any] | None:
    """没存旧值的老记录，从逐项事件里拼；有一处拼不出来就是 None。"""
    if _wrote_summary(record):
        return None
    item: dict[str, Any] = {}
    for write in record["writes"]:
        if write["kind"] != ITEM_UPDATED:
            continue
        for change in write["payload"].get("changes") or []:
            if change.get("from_truncated") or "from" not in change:
                return None
            item.setdefault(change["field"], change["from"])
    return {"item": item, "matter": None}


class _MatterUpdateUndoMixin:
    """Undo of assistant-accepted dispatch results for MatterService."""

    def _undo_snapshot(
        self, conn: sqlite3.Connection, matter: Mapping[str, Any], update: Mapping[str, Any]
    ) -> dict[str, Any] | None:
        """采纳之前的完整旧值；不是派发交付的提案没有。必须在写入之前取。"""
        dispatch_id = update.get("item_dispatch_id")
        if dispatch_id is None:
            return None
        dispatch = self.repository.get_dispatch(conn, int(dispatch_id))
        item = dispatch and self.repository.get_item(conn, matter["id"], int(dispatch["item_id"]))
        if not item:
            return None
        fields = set(self._written_item_values(update, int(item["id"])))
        if "status" in fields:
            fields.add("completed_at")
        return {
            "item": {field: item[field] for field in sorted(fields)},
            "matter": None
            if is_inbox(matter)
            else {
                column: matter[column]
                for column in (*_SUMMARY_COLUMNS, "latest_accepted_update_id")
            },
        }

    def _written_item_values(self, update: Mapping[str, Any], item_id: int) -> dict[str, Any]:
        """这份提案整份采纳时写进任务的值，同一个字段以最后一次为准。"""
        values: dict[str, Any] = {}
        for change in update["changes"] or []:
            target = change.get("target")
            if change.get("kind") == "action" and target and target.get("id") == item_id:
                values.update(self._action_item_patch(str(change.get("id")), change))
        return values

    def undo_auto_accepted(
        self,
        public_id: str,
        update_id: int,
        *,
        expected_version: int | None = None,
        idempotency_key: str,
        source: str,
        actor: Actor = Actor(),
        reason: str | None = None,
        reverses_event_id: int | None = None,
    ) -> dict[str, Any]:
        """撤销一份系统自动采纳的派发结果，整个在一个事务里。

        返回体的 `restored` 和 `kept` 形状相同：`fields` 是改回去的（留着的）字段，
        `item_ids`、`progress_ids`、`resource_ids` 是去掉的（留着的）子任务、进展和资料。
        一份提案只撤销一次，不管幂等键是不是同一个，再调用都返回第一次的结果。
        """
        self._validate_actor(actor)
        now = self.clock_ms()
        with self._transaction() as conn:
            # 键被别的操作用过就在这里报冲突；撤销自己的重放看下面那条固定的键。
            self._replay(conn, self._dedupe(idempotency_key), UPDATE_UNDONE)
            matter = self._require_matter(conn, public_id)
            matter_id = int(matter["id"])
            update = self._require_update(conn, matter, update_id)
            done = self.repository.find_event(conn, _undone_key(update_id))
            if done is not None:
                return self._undo_result(conn, matter_id, update_id, done)
            record = undoable_updates(conn, [update_id]).get(update_id)
            if record is None:
                raise MatterError(
                    "E_INVALID_STATE",
                    f"update {update_id} cannot be undone",
                    hint="Only results the assistant accepted on its own can be undone, and only "
                    "while the task is still in this matter and its previous values are known.",
                )
            item_id = int(record["item_id"])
            restored: dict[str, list[Any]] = {
                "fields": [], "item_ids": [], "progress_ids": [], "resource_ids": []
            }
            kept: dict[str, list[Any]] = {key: [] for key in restored}
            item = self.repository.get_item(conn, matter_id, item_id) or {}
            item_changes = self._undo_item_fields(item, update, record["snapshot"]["item"], kept)
            restored["fields"].extend(item_changes)
            if item_changes:
                self.repository.update_item(
                    conn, matter_id, item_id, {**item_changes, "updated_at": now}
                )
            for write in record["writes"]:
                self._undo_created(conn, matter_id, write, record["happened_at"], now, restored, kept)
            matter_changes = self._undo_summary(matter, record, restored, kept)
            self._cas_update_rebase(
                conn,
                matter,
                self._anchor_version(matter, expected_version),
                {**matter_changes, "updated_at": now, "last_activity_at": now},
                scope=MatterWriteScope(
                    fields=frozenset({"current_summary"} & set(matter_changes)),
                    item_ids=frozenset(
                        [*([item_id] if item_changes else []), *restored["item_ids"]]
                    ),
                    resource_ids=frozenset(restored["resource_ids"]),
                    progress_ids=frozenset(restored["progress_ids"]),
                ),
            )
            self.refresh_search_projection(conn, matter_id)
            self._append_event(
                conn,
                matter_id=matter_id,
                kind=UPDATE_UNDONE,
                actor=actor,
                source=source,
                dedupe_key=_undone_key(update_id),
                reason=reason,
                item_id=item_id,
                update_id=update_id,
                payload={
                    "via_update_id": update_id,
                    "title": truncated_text(item_changes.get("title", item.get("title"))),
                    "restored": restored,
                    "kept": kept,
                },
                happened_at=now,
                reverses_event_id=reverses_event_id or int(record["event_id"]),
            )
            event = self.repository.find_event(conn, _undone_key(update_id))
            return self._undo_result(conn, matter_id, update_id, event)

    def _undo_result(
        self, conn: sqlite3.Connection, matter_id: int, update_id: int, event: Mapping[str, Any]
    ) -> dict[str, Any]:
        return self._mutation(
            self.repository.get_matter_by_id(conn, matter_id),
            [int(event["id"])],
            update=self._get_update_row(conn, update_id),
            item=self.repository.get_item(conn, matter_id, int(event["item_id"])),
            restored=event["payload"]["restored"],
            kept=event["payload"]["kept"],
        )

    def _undo_item_fields(
        self,
        item: Mapping[str, Any],
        update: Mapping[str, Any],
        before: Mapping[str, Any],
        kept: dict[str, list[Any]],
    ) -> dict[str, Any]:
        written = self._written_item_values(update, int(item["id"]))
        changes: dict[str, Any] = {}
        for field, old in before.items():
            new = written.get(field, old)
            if new == old or item[field] == old:
                continue
            if item[field] == new:
                changes[field] = old
            else:
                kept["fields"].append(field)
        # 状态和完成时刻是一件事：状态改回去了，完成时刻不管后来有没有被改过都跟着回去。
        if (
            "status" in changes
            and "completed_at" in before
            and item["completed_at"] != before["completed_at"]
        ):
            changes["completed_at"] = before["completed_at"]
            kept["fields"] = [field for field in kept["fields"] if field != "completed_at"]
        return changes

    def _undo_created(
        self,
        conn: sqlite3.Connection,
        matter_id: int,
        write: Mapping[str, Any],
        accepted_at: int,
        now: int,
        restored: dict[str, list[Any]],
        kept: dict[str, list[Any]],
    ) -> None:
        """去掉采纳时新建的一样东西；已经没了的跳过，动过的留着。"""
        kind = write["kind"]
        if kind == ITEM_CREATED:
            key, target_id = "item_ids", int(write["item_id"])
            row = conn.execute(
                "SELECT deleted_at, matter_id = ? AND version = 1 "
                "AND NOT EXISTS (SELECT 1 FROM matter_item_dispatch d WHERE d.item_id = i.id) "
                "AND NOT EXISTS (SELECT 1 FROM matter_item_dep p WHERE p.deleted_at IS NULL "
                "                AND i.id IN (p.item_id, p.depends_on_item_id)) AS untouched "
                "FROM matter_item i WHERE i.id = ?",
                (matter_id, target_id),
            ).fetchone()
        elif kind == PROGRESS_ADDED:
            key, target_id = "progress_ids", int(write["payload"]["progress_id"])
            row = conn.execute(
                "SELECT deleted_at, version = 1 AS untouched FROM matter_progress WHERE id = ?",
                (target_id,),
            ).fetchone()
        elif kind == RESOURCE_LINKED:
            key, target_id = "resource_ids", int(write["resource_id"])
            row = conn.execute(
                "SELECT deleted_at, updated_at = ? AS untouched FROM matter_resource WHERE id = ?",
                (accepted_at, int(write["payload"]["link_id"])),
            ).fetchone()
        else:
            return
        if row is None or row["deleted_at"] is not None:
            return
        if not row["untouched"]:
            kept[key].append(target_id)
            return
        deleted = {"deleted_at": now, "updated_at": now}
        if kind == ITEM_CREATED:
            self.repository.update_item(conn, matter_id, target_id, deleted)
        elif kind == PROGRESS_ADDED:
            self.repository.update_progress(conn, matter_id, target_id, deleted)
        else:
            conn.execute(
                "UPDATE matter_resource SET deleted_at=?, updated_at=? WHERE id=?",
                (now, now, int(write["payload"]["link_id"])),
            )
        restored[key].append(target_id)

    @staticmethod
    def _undo_summary(
        matter: Mapping[str, Any],
        record: Mapping[str, Any],
        restored: dict[str, list[Any]],
        kept: dict[str, list[Any]],
    ) -> dict[str, Any]:
        """采纳会把结果摘要写成事项的近况，这里一起还原；后来又有新的近况就不动。"""
        before = record["snapshot"]["matter"]
        if is_inbox(matter):
            return {}
        if matter["latest_accepted_update_id"] != record["update_id"]:
            if record["summary"] is not None:
                kept["fields"].append("current_summary")
            return {}
        if before is None:
            return {}
        changes = {"latest_accepted_update_id": before["latest_accepted_update_id"]}
        if record["summary"] is not None:
            changes.update({column: before[column] for column in _SUMMARY_COLUMNS})
            restored["fields"].append("current_summary")
        return changes

