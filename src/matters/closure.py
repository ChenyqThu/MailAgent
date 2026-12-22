"""收尾提议：结果已经采纳、之后没有动静的行动项，提议关闭（阶段 6 契约第 3 节）。

候选条件 C1 到 C6 只写在 `closure_candidates` 一处，决策读模型和作答接口共用；时间条件
（安静期、提议留多久）由读模型判，作答时不看。

作答只由界面经 REST 发起，聊天工具、MCP、Gateway 工具、主动循环都没有入口：关闭由模型或
后台代答，等于让它们决定一件事做没做完。关闭走现有的 `update_item`，和在事项页手动标完成
是同一条写路径，不发信、不入队、不派发后置任务；「不用了」只追加一条事件。

行动项标题和事项名是用户内容：原样返回，日志和错误提示里只写编号。
"""

from __future__ import annotations

import sqlite3
from typing import TYPE_CHECKING, Any, Sequence

from .events import ITEM_CLOSE_DECLINED
from .models import MatterActorKind, MatterItemExecProfile, MatterItemStatus
from .resource_identity import MatterError
from .service_common import Actor

if TYPE_CHECKING:
    from .service import MatterService

#: 结果被采纳之后要安静多久才提议关闭。
CLOSE_QUIET_MS = 24 * 60 * 60 * 1000
#: 结果被采纳多久之内还会提议；过了由用户自己关。
CLOSE_WINDOW_MS = 14 * 24 * 60 * 60 * 1000
#: 一张确认关闭卡、一次作答最多几条行动项。
CLOSE_ITEMS_PER_CARD = 10
CLOSURE_DECISIONS = ("close", "decline")

#: 等人审的结果只认用户在界面上点的采纳（C4）：对话里让助手代为采纳的操作者也记成 user，
#: 要靠事件来源才分得开。「自动采纳」档的结果交付时就由 system 采纳，没有这一步。
_SEEN_ON = "desktop_ui"

# 一行是一条可以提议关闭的行动项和它最新的那次派发。`seen_at` 是派发的 `ended_at`，采纳
# 事务里的事件都是这个时刻，所以 C5 用严格大于：等于的是采纳本身，不算之后的动静。
# 收集箱里的任务互不相干，别的任务的结果在等审不耽误这一条，所以 C6 在那里只看它自己的提案。
# 交出的是一封等用户发的回信时不提议关闭：发出去会自己完成，用户不用这封就说明事情还没办。
_CANDIDATES_SQL = """
    SELECT d.id AS dispatch_id, d.item_id, d.matter_id, d.ended_at AS seen_at,
           i.title AS item_title, m.public_id AS matter_public_id, m.title AS matter_title,
           m.priority AS matter_priority, m.builtin AS matter_builtin, m.version AS matter_version
    FROM matter_item_dispatch d
    JOIN matter_item i ON i.id = d.item_id
    JOIN matter m ON m.id = d.matter_id
    JOIN matter_event s ON s.dedupe_key = 'item_dispatch:' || d.id || ':settled'
    WHERE d.state = 'done'
      AND d.id = (SELECT MAX(x.id) FROM matter_item_dispatch x WHERE x.item_id = d.item_id)
      AND i.kind = 'action' AND i.deleted_at IS NULL
      AND COALESCE(i.status, 'open') IN ('open', 'in_progress')
      AND m.deleted_at IS NULL AND m.archived_at IS NULL
      AND m.status NOT IN ('done', 'canceled')
      AND ((s.actor_kind = ? AND s.source = ?) OR (s.actor_kind = ? AND d.exec_profile = ?))
      AND NOT EXISTS (
          SELECT 1 FROM matter_event e
          WHERE e.matter_id = d.matter_id AND e.happened_at > d.ended_at
            AND (e.item_id = d.item_id OR (e.kind = 'item_moved_in' AND EXISTS (
                SELECT 1 FROM json_each(e.payload_json, '$.item_ids') WHERE value = d.item_id))))
      AND NOT EXISTS (
          SELECT 1 FROM matter_update u
          WHERE u.matter_id = d.matter_id AND u.review_status = 'pending' AND u.is_stale = 0
            AND (m.builtin IS NULL OR u.item_dispatch_id IN (
                SELECT o.id FROM matter_item_dispatch o WHERE o.item_id = d.item_id)))
      AND NOT EXISTS (
          SELECT 1 FROM matter_item_draft r
          WHERE r.item_id = d.item_id
            AND (r.dispatch_id = d.id OR r.state IN ('ready', 'sending')))
"""


def closure_candidates(
    conn: sqlite3.Connection,
    *,
    since_ms: int | None = None,
    matter_id: int | None = None,
    limit: int | None = None,
) -> list[dict[str, Any]]:
    """满足 C1 到 C6 的行动项，按 `seen_at`、行动项编号升序。

    `since_ms` 只留结果在这个时刻或之后被采纳的；`matter_id` 只留这一件事项的。
    """
    sql = _CANDIDATES_SQL
    params: list[Any] = [
        MatterActorKind.USER.value,
        _SEEN_ON,
        MatterActorKind.SYSTEM.value,
        MatterItemExecProfile.AUTONOMOUS.value,
    ]
    if since_ms is not None:
        # `updated_at` 的条件让查询从 idx_item_dispatch_state 的时间范围进：`done` 的行
        # `updated_at` 等于 `ended_at`。
        sql += " AND d.updated_at >= ? AND d.ended_at >= ?"
        params += [int(since_ms), int(since_ms)]
    if matter_id is not None:
        sql += " AND d.matter_id = ?"
        params.append(int(matter_id))
    sql += " ORDER BY d.ended_at, d.item_id"
    if limit is not None:
        sql += " LIMIT ?"
        params.append(int(limit))
    return [dict(row) for row in conn.execute(sql, params)]


def _close_key(item_id: int, dispatch_id: int) -> str:
    return f"item_close:{item_id}:{dispatch_id}"


def _decline_key(item_id: int, dispatch_id: int) -> str:
    return f"item_close_declined:{item_id}:{dispatch_id}"


def answer_item_closures(
    service: MatterService,
    public_id: str,
    decision: str,
    items: Sequence[tuple[int, int]],
    *,
    source: str,
    actor: Actor = Actor(),
    expected_version: int | None = None,
) -> dict[str, Any]:
    """对确认关闭卡作答。`items` 是 `(行动项编号, 派发编号)`，行动项编号不重复。

    每一条都重新核对：此刻满足 C1 到 C6，并且它最新的派发就是带来的那一次。不满足的跳过，
    卡片带来的编号不能让不符合条件的行动项被关闭。同一条行动项对同一次派发已经答过的，按
    原来的结果返回，不再写。一条都没处理成时报 `E_INVALID_STATE`。

    返回 ``{"closed", "declined", "skipped", "version"}``，各项按 `items` 的顺序。
    """
    service._validate_actor(actor)
    service._require_value("decision", decision, CLOSURE_DECISIONS)
    pairs = [(int(item_id), int(dispatch_id)) for item_id, dispatch_id in items]
    if len({item_id for item_id, _ in pairs}) != len(pairs):
        raise MatterError("E_INVALID_ARG", "items must not repeat an item_id")
    now = service.clock_ms()
    outcome: dict[int, str] = {}
    to_close: list[tuple[int, int]] = []
    with service._transaction() as conn:
        matter = service._require_matter(conn, public_id)
        matter_id = int(matter["id"])
        latest = {
            int(row["item_id"]): int(row["dispatch_id"])
            for row in closure_candidates(conn, matter_id=matter_id)
        }
        for item_id, dispatch_id in pairs:
            answered = _answered(service, conn, matter_id, item_id, dispatch_id)
            if answered is not None:
                outcome[item_id] = answered
            elif latest.get(item_id) != dispatch_id:
                outcome[item_id] = "not_candidate"
            elif decision == "close":
                to_close.append((item_id, dispatch_id))
            else:
                # 只追加事件，不动事项版本和 last_activity_at：这条事件让 C5 不再成立，
                # 这条行动项到有新的被采纳结果之前不会再被提议。
                service._append_event(
                    conn,
                    matter_id=matter_id,
                    kind=ITEM_CLOSE_DECLINED,
                    actor=actor,
                    source=source,
                    dedupe_key=_decline_key(item_id, dispatch_id),
                    reason=None,
                    item_id=item_id,
                    payload={"dispatch_id": dispatch_id},
                    happened_at=now,
                )
                outcome[item_id] = "declined"
    version = int(matter["version"])
    # 以核对时的版本为锚：核对之后这条行动项又被改过的，在这里撞版本冲突，不会被关掉。
    anchor = service._anchor_version(matter, expected_version)
    for item_id, dispatch_id in to_close:
        try:
            result = service.update_item(
                public_id,
                item_id,
                {"status": MatterItemStatus.DONE.value, "completed_at": now},
                expected_version=anchor,
                idempotency_key=_close_key(item_id, dispatch_id),
                source=source,
                actor=actor,
            )
        except MatterError as exc:
            if exc.code != "E_VERSION_CONFLICT":
                raise
            outcome[item_id] = "conflict"
        else:
            outcome[item_id] = "closed"
            version = int(result["version"])
    closed = [item_id for item_id, code in outcome.items() if code == "closed"]
    declined = [item_id for item_id, code in outcome.items() if code == "declined"]
    if not closed and not declined:
        raise MatterError(
            "E_INVALID_STATE",
            "none of the items can be closed now",
            hint="Reload the matter — these tasks have changed since they were proposed.",
        )
    return {
        "closed": closed,
        "declined": declined,
        "skipped": [
            {"item_id": item_id, "code": code}
            for item_id, code in outcome.items()
            if code in ("not_candidate", "conflict")
        ],
        "version": version,
    }


def _answered(
    service: MatterService,
    conn: sqlite3.Connection,
    matter_id: int,
    item_id: int,
    dispatch_id: int,
) -> str | None:
    """这条行动项对这次派发已经答过什么：`closed`、`declined`，没答过是 `None`。"""
    for code, key in (
        ("closed", _close_key(item_id, dispatch_id)),
        ("declined", _decline_key(item_id, dispatch_id)),
    ):
        event = service.repository.find_event(conn, key)
        if event is not None and int(event["matter_id"]) == matter_id:
            return code
    return None
