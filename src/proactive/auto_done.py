"""用户已经办完的任务，自动标成完成：消息在原会话里回过了，邀请回应过了，会议不再冲突了。

🔴 这是系统唯一能自己完成任务的地方，条件必须全部满足：主动档；任务是助手自己加进清单的、归
用户、没做完、没有正在跑的派发；并且是下面两种之一：
- 来源是一封邮件或一条 Teams 消息，分诊判过回一句就算办完（`closes_on_reply`，回了「收到，
  周三给你」但活还没干的不算），那之后用户在同一会话里回过；
- 来源是日程，建议背后的每条信号说的都是没回的邀请或时间冲突，而且都已经不在了。
每个任务只做一次，用户改过状态的不碰，所以撤销之后不会再被标上。

办没办完不在这里判：邮件用今日页「待回邮件」和报告共用的 `is_replied_in_thread`，Teams 用回看
共用的 `TeamsRepository.is_answered`，日程用 `handled_reasons`。不调模型，日志只写编号。
"""

from __future__ import annotations

import sqlite3
from typing import Any

from loguru import logger

from src.matters.calendar_signals import handled_reasons
from src.matters.intake import calendar_enabled
from src.matters.service import Actor, MatterError
from src.matters.suggestions import MatterSuggestionService
from src.proactive.settings import AUTONOMY_PROACTIVE, load_autonomy
from src.reports.data import is_replied_in_thread, thread_history
from src.skills.context import is_teams_runtime_enabled_for_sync_db

#: 写进事件 payload 的 `reason`，界面按它显示原因（`matters.narrative.*`）；日程的两个在
#: `calendar_signals.py`。
REASON_EMAIL = "replied_email"
REASON_TEAMS = "replied_teams"

_MAY_FINISH = """
      i.created_by_kind = 'system' AND i.found_by = 'triage' AND i.owner_kind = 'user'
      AND i.kind = 'action' AND i.deleted_at IS NULL
      AND COALESCE(i.status, 'open') NOT IN ('done', 'canceled')
      AND m.deleted_at IS NULL AND m.archived_at IS NULL AND m.status NOT IN ('done', 'canceled')
      AND NOT EXISTS (SELECT 1 FROM matter_item_dispatch d
                      WHERE d.item_id = i.id AND d.ended_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM matter_event e
                      WHERE e.dedupe_key = 'item_replied:' || i.id)
"""

_ITEMS_SQL = f"""
    SELECT i.id, m.public_id, m.version, r.external_key
    FROM matter_item i
    JOIN matter m ON m.id = i.matter_id
    JOIN resource r ON r.id = i.source_resource_id
    WHERE {_MAY_FINISH}
      AND EXISTS (SELECT 1 FROM matter_suggestion s
                  WHERE s.started_item_id = i.id AND s.closes_on_reply = 1)
      AND (r.external_key LIKE 'email:%' OR r.external_key LIKE 'msg:%')
    ORDER BY i.id
"""

_CALENDAR_ITEMS_SQL = f"""
    SELECT i.id, m.public_id, m.version, a.source_kind, a.source_ref
    FROM matter_item i
    JOIN matter m ON m.id = i.matter_id
    JOIN matter_suggestion s ON s.started_item_id = i.id AND s.source_kind = 'calendar'
    JOIN matter_intake a ON a.suggestion_id = s.id
    WHERE {_MAY_FINISH}
    ORDER BY i.id, a.id
"""

# 事件表按任务查没有索引，所以只对已经判为回过的那几条查。
_USER_SET_STATUS_SQL = """
    SELECT 1 FROM matter_event e, json_each(e.payload_json, '$.fields') f
    WHERE e.item_id = ? AND e.kind = 'item_updated' AND e.actor_kind = 'user' AND f.value = 'status'
    LIMIT 1
"""


def _replied_emails(conn: sqlite3.Connection, internal_ids: list[int]) -> set[int]:
    if not internal_ids:
        return set()
    marks = ",".join("?" for _ in internal_ids)
    mails = conn.execute(
        "SELECT internal_id, thread_id, date_received FROM email_metadata "
        f"WHERE thread_id IS NOT NULL AND internal_id IN ({marks})",
        internal_ids,
    ).fetchall()
    history = thread_history(conn, sorted({str(mail["thread_id"]) for mail in mails}))
    return {
        int(mail["internal_id"])
        for mail in mails
        if is_replied_in_thread(history, str(mail["thread_id"]), mail["date_received"])
    }


def _teams_repository(db_path: Any) -> Any:
    enabled, teams_db_path = is_teams_runtime_enabled_for_sync_db(str(db_path))
    if not enabled or not teams_db_path:
        return None
    from src.teams.repository import TeamsRepository

    return TeamsRepository(teams_db_path, sync_store_db_path=str(db_path))


def _handled_calendar_items(service: MatterSuggestionService) -> list[tuple[sqlite3.Row, str]]:
    if not calendar_enabled():
        return []
    with service.repository.connect() as conn:
        rows = conn.execute(_CALENDAR_ITEMS_SQL).fetchall()
    signals = [row for row in rows if row["source_kind"] == "calendar"]
    reasons = dict(
        zip(
            (row["source_ref"] for row in signals),
            handled_reasons(service.repository.db_path, [row["source_ref"] for row in signals]),
        )
    )
    by_item: dict[int, list[sqlite3.Row]] = {}
    for row in rows:
        by_item.setdefault(int(row["id"]), []).append(row)
    out = []
    for members in by_item.values():
        # 并进来的邮件、Teams 消息在 `reasons` 里没有，有一条就不算办完。
        found = [reasons.get(row["source_ref"]) for row in members]
        if all(found):
            out.append((members[0], str(found[0])))
    return out


def _handled_items(service: MatterSuggestionService) -> list[tuple[sqlite3.Row, str]]:
    db_path = service.repository.db_path
    with service.repository.connect() as conn:
        items = conn.execute(_ITEMS_SQL).fetchall()
        emails = {
            int(item["id"]): int(item["external_key"].removeprefix("email:"))
            for item in items
            if item["external_key"].startswith("email:")
        }
        replied = _replied_emails(conn, sorted(set(emails.values())))
    out = [(item, REASON_EMAIL) for item in items if emails.get(int(item["id"])) in replied]
    messages = [item for item in items if item["external_key"].startswith("msg:")]
    teams = _teams_repository(db_path) if messages else None
    if teams is not None:
        for item in messages:
            conversation_id, message_id = (
                item["external_key"].removeprefix("msg:").rsplit("/", 1)
            )
            if teams.is_answered(conversation_id, int(message_id)):
                out.append((item, REASON_TEAMS))
    out.extend(_handled_calendar_items(service))
    with service.repository.connect() as conn:
        return [
            (item, reason)
            for item, reason in out
            if conn.execute(_USER_SET_STATUS_SQL, (item["id"],)).fetchone() is None
        ]


def finish_handled_items(service: MatterSuggestionService, now_ms: int) -> int:
    """把已经办完的任务标成完成，返回条数。谨慎档什么都不做。"""
    if load_autonomy(service.repository.db_path) != AUTONOMY_PROACTIVE:
        return 0
    done = 0
    for item, reason in _handled_items(service):
        try:
            service.update_item(
                str(item["public_id"]),
                int(item["id"]),
                {"status": "done", "completed_at": now_ms},
                expected_version=int(item["version"]),
                idempotency_key=f"item_replied:{item['id']}",
                source="assistant_auto",
                actor=Actor(kind="system"),
                reason=reason,
            )
        except MatterError as exc:
            logger.warning(f"[proactive] auto-done failed item={item['id']} code={exc.code}")
            continue
        done += 1
        logger.info(f"[proactive] auto-done item={item['id']} reason={reason}")
    return done
