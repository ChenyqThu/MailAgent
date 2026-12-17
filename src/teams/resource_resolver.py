"""Process-level ``msteams`` resource resolver for ``src/matters/`` (Contract 2 §2.5)."""

from __future__ import annotations

import logging
import sqlite3
from pathlib import Path
from typing import Any, Callable, Mapping, Optional

from src.matters.resource_identity import (
    parse_msteams_resource_key,
    set_teams_resource_resolver,
)
from src.teams.db import resolve_teams_db_path, teams_db_for
from src.teams.public_sanitize import clean_teams_public_label, redact_teams_sensitive_urls

logger = logging.getLogger(__name__)


def make_teams_resource_resolver(
    db_path_or_factory: str | Path | Callable[[], str | Path],
):
    """Return a resolver callback ``(kind, external_key, *, with_text=False) -> Mapping | None``."""

    def _resolve(
        kind: str, external_key: str, *, with_text: bool = False
    ) -> Optional[Mapping[str, Any]]:
        try:
            anchor_kind, conv_id, msg_id = parse_msteams_resource_key(external_key)
        except ValueError:
            return None

        if kind == "thread" and anchor_kind not in ("conv", "thread"):
            return None
        if kind == "doc" and anchor_kind != "msg":
            return None

        raw_path = db_path_or_factory() if callable(db_path_or_factory) else db_path_or_factory
        db_file = Path(str(raw_path))
        if not db_file.is_file():
            return None

        conn = sqlite3.connect(str(db_file), timeout=10.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout = 10000")
        try:
            acct_row = conn.execute(
                """
                SELECT account_id
                  FROM teams_account
                 WHERE auth_state != 'disconnected'
                 ORDER BY updated_at_ms DESC
                 LIMIT 1
                """
            ).fetchone()
            if acct_row is None or not acct_row["account_id"]:
                return None
            active_account_id = str(acct_row["account_id"])

            has_state = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='teams_sync_state'"
            ).fetchone()
            if has_state is not None:
                en_row = conn.execute(
                    "SELECT value FROM teams_sync_state WHERE key = 'teams.enabled' LIMIT 1"
                ).fetchone()
                if en_row is not None and str(en_row["value"]).strip().lower() in (
                    "0",
                    "false",
                    "no",
                    "off",
                ):
                    return None

            if anchor_kind == "conv":
                conv = conn.execute(
                    """
                    SELECT conversation_id, display_name, topic, chat_type
                      FROM teams_conversation
                     WHERE account_id = ?
                       AND conversation_id = ?
                       AND ai_policy != 'disabled'
                     LIMIT 1
                    """,
                    (active_account_id, conv_id),
                ).fetchone()
                if conv is None:
                    return None
                conv_dict = dict(conv)
                title = (
                    clean_teams_public_label(conv_dict.get("display_name"))
                    or clean_teams_public_label(conv_dict.get("topic"))
                    or f"Teams {conv_dict.get('chat_type') or 'chat'}"
                )
                conv_dict["display_name"] = title
                if conv_dict.get("topic"):
                    conv_dict["topic"] = clean_teams_public_label(conv_dict.get("topic"))
                if not with_text:
                    return conv_dict
                recent = conn.execute(
                    """
                    SELECT sender_name, content_text
                      FROM teams_message
                     WHERE account_id = ?
                       AND conversation_id = ?
                       AND kind NOT IN ('system', 'call')
                       AND deleted_at_ms IS NULL
                     ORDER BY message_id DESC
                     LIMIT 10
                    """,
                    (active_account_id, conv_id),
                ).fetchall()
                lines = [
                    f"{clean_teams_public_label(r['sender_name'], fallback='User')}: "
                    f"{redact_teams_sensitive_urls(r['content_text'])}"
                    for r in reversed(recent)
                    if r["content_text"]
                ]
                return {
                    **conv_dict,
                    "summary": f"Teams {conv['chat_type']}: {title}",
                    "text": "\n".join(lines),
                }

            if anchor_kind == "thread":
                assert msg_id is not None
                row = conn.execute(
                    """
                    SELECT m.id, m.conversation_id, m.message_id, m.sender_name, m.subject, m.content_text
                      FROM teams_message m
                      JOIN teams_conversation c
                        ON c.account_id = m.account_id AND c.conversation_id = m.conversation_id
                     WHERE m.account_id = ?
                       AND m.conversation_id = ?
                       AND (m.message_id = ? OR m.thread_root_id = ?)
                       AND m.deleted_at_ms IS NULL
                       AND c.ai_policy != 'disabled'
                     ORDER BY m.message_id ASC
                     LIMIT 1
                    """,
                    (active_account_id, conv_id, msg_id, msg_id),
                ).fetchone()
                if row is None:
                    return None
                row_dict = dict(row)
                row_dict["sender_name"] = clean_teams_public_label(row_dict.get("sender_name"), fallback="User")
                if row_dict.get("subject"):
                    row_dict["subject"] = redact_teams_sensitive_urls(row_dict.get("subject"))
                row_dict["content_text"] = redact_teams_sensitive_urls(row_dict.get("content_text"))
                if not with_text:
                    return row_dict
                thread_rows = conn.execute(
                    """
                    SELECT m.sender_name, m.content_text
                      FROM teams_message m
                      JOIN teams_conversation c
                        ON c.account_id = m.account_id AND c.conversation_id = m.conversation_id
                     WHERE m.account_id = ?
                       AND m.conversation_id = ?
                       AND (m.message_id = ? OR m.thread_root_id = ?)
                       AND m.kind NOT IN ('system', 'call')
                       AND m.deleted_at_ms IS NULL
                       AND c.ai_policy != 'disabled'
                     ORDER BY m.message_id ASC
                     LIMIT 20
                    """,
                    (active_account_id, conv_id, msg_id, msg_id),
                ).fetchall()
                lines = [
                    f"{clean_teams_public_label(r['sender_name'], fallback='User')}: "
                    f"{redact_teams_sensitive_urls(r['content_text'])}"
                    for r in thread_rows
                    if r["content_text"]
                ]
                return {
                    **row_dict,
                    "summary": row_dict.get("subject") or (lines[0][:300] if lines else None),
                    "text": "\n".join(lines),
                }

            # anchor_kind == "msg"
            assert msg_id is not None
            msg = conn.execute(
                """
                SELECT m.id, m.conversation_id, m.message_id, m.sender_name, m.subject, m.content_text
                  FROM teams_message m
                  JOIN teams_conversation c
                    ON c.account_id = m.account_id AND c.conversation_id = m.conversation_id
                 WHERE m.account_id = ?
                   AND m.conversation_id = ?
                   AND m.message_id = ?
                   AND m.deleted_at_ms IS NULL
                   AND c.ai_policy != 'disabled'
                 LIMIT 1
                """,
                (active_account_id, conv_id, msg_id),
            ).fetchone()
            if msg is None:
                return None
            msg_dict = dict(msg)
            msg_dict["sender_name"] = clean_teams_public_label(msg_dict.get("sender_name"), fallback="User")
            if msg_dict.get("subject"):
                msg_dict["subject"] = redact_teams_sensitive_urls(msg_dict.get("subject"))
            msg_dict["content_text"] = redact_teams_sensitive_urls(msg_dict.get("content_text"))
            if not with_text:
                return msg_dict
            text = f"{msg_dict['sender_name']}: {msg_dict['content_text']}".strip()
            return {
                **msg_dict,
                "summary": msg_dict.get("subject") or text[:300],
                "text": text,
            }
        except sqlite3.Error as exc:
            logger.warning(f"[teams] resource resolver failed for {external_key!r}: {exc}")
            return None
        finally:
            conn.close()

    return _resolve


def install_teams_resolver(sync_store_db_path: Optional[str] = None) -> None:
    """Register the process-level ``msteams`` matter resource resolver."""
    target = (
        teams_db_for(sync_store_db_path)
        if sync_store_db_path
        else resolve_teams_db_path()
    )
    set_teams_resource_resolver(make_teams_resource_resolver(target))
