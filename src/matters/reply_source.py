"""行动项要回的那封邮件或那条 Teams 消息：现在该回哪一条、我回过没有、对方又说了什么没有。

「回过没有」不在这里另判：邮件用今日页「待回邮件」和报告共用的 `is_replied_in_thread`，Teams 用
`TeamsRepository.is_answered`。只读。
"""

from __future__ import annotations

import sqlite3
from dataclasses import dataclass
from typing import Any, Mapping

from src.mail.mailbox_semantics import DRAFT_LABEL_VARIANTS, SENT_LABEL_VARIANTS
from src.reports.data import _parse_dt, is_replied_in_thread, thread_history

from .models import MatterItemDraftChannel

EXCERPT_MAX_CHARS = 280


@dataclass(frozen=True)
class ReplySource:
    """要回的那一条。`sender`、`excerpt`、`conversation_name` 是别人写的文字，不可信。"""

    channel: str
    #: `email:{internal_id}` 或 `msg:{会话}/{消息}`，和资源表的 `external_key` 同一种写法。
    ref: str
    sender: str | None
    excerpt: str | None
    conversation_name: str | None = None


def is_reply_ref(external_key: str | None) -> bool:
    return str(external_key or "").startswith(("email:", "msg:"))


def item_reply_ref(conn: sqlite3.Connection, item: Mapping[str, Any]) -> str | None:
    """任务来源的那一条；来源不是邮件或 Teams 消息时为空。"""
    row = conn.execute(
        "SELECT external_key FROM resource WHERE id=?", (item.get("source_resource_id"),)
    ).fetchone()
    return str(row[0]) if row is not None and is_reply_ref(row[0]) else None


def split_message_ref(ref: str) -> tuple[str, int]:
    conversation_id, message_id = ref.removeprefix("msg:").rsplit("/", 1)
    return conversation_id, int(message_id)


def teams_repository(db_path: Any) -> Any:
    """Teams 没启用时为空。"""
    from src.skills.context import is_teams_runtime_enabled_for_sync_db

    enabled, teams_db_path = is_teams_runtime_enabled_for_sync_db(str(db_path))
    if not enabled or not teams_db_path:
        return None
    from src.teams.repository import TeamsRepository

    return TeamsRepository(teams_db_path, sync_store_db_path=str(db_path))


def _excerpt(text: Any) -> str | None:
    return " ".join(str(text or "").split())[:EXCERPT_MAX_CHARS] or None


def _email_row(conn: sqlite3.Connection, ref: str) -> sqlite3.Row | None:
    return conn.execute(
        "SELECT internal_id, thread_id, date_received, sender, sender_name, snippet "
        "FROM email_metadata WHERE internal_id=?",
        (int(ref.removeprefix("email:")),),
    ).fetchone()


def newest_reply_source(
    conn: sqlite3.Connection, db_path: Any, ref: str, *, before_ms: int
) -> ReplySource | None:
    """`ref` 所在会话里 `before_ms` 之前已经入库的最新一条来信，就是该回的那一条。

    `before_ms` 是写回信那一轮开始的时刻：之后才到的，写的时候没看见，不能算回了它。
    原消息不在了时为空。
    """
    if ref.startswith("email:"):
        source = _email_row(conn, ref)
        if source is None:
            return None
        newest = source
        if source["thread_id"]:
            skip = (*SENT_LABEL_VARIANTS, *DRAFT_LABEL_VARIANTS)
            rows = conn.execute(
                "SELECT internal_id, thread_id, date_received, sender, sender_name, snippet "
                "FROM email_metadata WHERE thread_id=? AND created_at<=? "
                f"AND (mailbox IS NULL OR mailbox NOT IN ({','.join('?' for _ in skip)}))",
                (source["thread_id"], before_ms / 1000, *skip),
            ).fetchall()
            for row in rows:
                at, best = _parse_dt(row["date_received"]), _parse_dt(newest["date_received"])
                if at is not None and (best is None or at > best):
                    newest = row
        return ReplySource(
            channel=MatterItemDraftChannel.EMAIL.value,
            ref=f"email:{newest['internal_id']}",
            sender=newest["sender_name"] or newest["sender"],
            excerpt=_excerpt(newest["snippet"]),
        )
    teams = teams_repository(db_path)
    if teams is None:
        return None
    from src.teams.public_sanitize import clean_teams_public_label, redact_teams_sensitive_urls

    conversation_id, message_id = split_message_ref(ref)
    newest_id = teams.newest_inbound_after(conversation_id, message_id, before_ms=before_ms)
    message = teams.get_message(conversation_id, newest_id or message_id)
    conversation = teams.get_conversation(conversation_id)
    if message is None or conversation is None:
        return None
    name = conversation.get("display_name") or conversation.get("topic")
    return ReplySource(
        channel=MatterItemDraftChannel.TEAMS.value,
        ref=f"msg:{conversation_id}/{newest_id or message_id}",
        sender=clean_teams_public_label(message.get("sender_name")) or None,
        excerpt=_excerpt(redact_teams_sensitive_urls(message.get("content_text"))),
        conversation_name=clean_teams_public_label(name) or None,
    )


def replied_since(conn: sqlite3.Connection, db_path: Any, ref: str) -> bool:
    """用户在这一条之后，在同一会话里回过没有。"""
    if ref.startswith("email:"):
        source = _email_row(conn, ref)
        if source is None or not source["thread_id"]:
            return False
        thread_id = str(source["thread_id"])
        return is_replied_in_thread(
            thread_history(conn, [thread_id]), thread_id, source["date_received"]
        )
    teams = teams_repository(db_path)
    return teams is not None and teams.is_answered(*split_message_ref(ref))


def newer_inbound(conn: sqlite3.Connection, db_path: Any, ref: str) -> bool:
    """对方在这一条之后又来了新消息没有。"""
    if ref.startswith("email:"):
        source = _email_row(conn, ref)
        if source is None or not source["thread_id"]:
            return False
        thread_id = str(source["thread_id"])
        latest = thread_history(conn, [thread_id]).get(thread_id, (None, None))[1]
        received = _parse_dt(source["date_received"])
        return bool(latest and received and latest > received)
    teams = teams_repository(db_path)
    return teams is not None and teams.newest_inbound_after(*split_message_ref(ref)) is not None
