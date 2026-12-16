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
            if anchor_kind == "conv":
                conv = conn.execute(
                    "SELECT conversation_id, display_name, topic, chat_type "
                    "FROM teams_conversation WHERE conversation_id = ? LIMIT 1",
                    (conv_id,),
                ).fetchone()
                if conv is None:
                    return None
                if not with_text:
                    return dict(conv)
                recent = conn.execute(
                    """
                    SELECT sender_name, content_text
                      FROM teams_message
                     WHERE conversation_id = ?
                       AND kind NOT IN ('system', 'call')
                       AND deleted_at_ms IS NULL
                     ORDER BY message_id DESC
                     LIMIT 10
                    """,
                    (conv_id,),
                ).fetchall()
                lines = [
                    f"{r['sender_name'] or 'User'}: {r['content_text']}"
                    for r in reversed(recent)
                    if r["content_text"]
                ]
                title = conv["display_name"] or conv["topic"] or conv_id
                return {
                    **dict(conv),
                    "summary": f"Teams {conv['chat_type']}: {title}",
                    "text": "\n".join(lines),
                }

            if anchor_kind == "thread":
                assert msg_id is not None
                row = conn.execute(
                    """
                    SELECT id, conversation_id, message_id, sender_name, subject, content_text
                      FROM teams_message
                     WHERE conversation_id = ?
                       AND (message_id = ? OR thread_root_id = ?)
                       AND deleted_at_ms IS NULL
                     ORDER BY message_id ASC
                     LIMIT 1
                    """,
                    (conv_id, msg_id, msg_id),
                ).fetchone()
                if row is None:
                    return None
                if not with_text:
                    return dict(row)
                thread_rows = conn.execute(
                    """
                    SELECT sender_name, content_text
                      FROM teams_message
                     WHERE conversation_id = ?
                       AND (message_id = ? OR thread_root_id = ?)
                       AND kind NOT IN ('system', 'call')
                       AND deleted_at_ms IS NULL
                     ORDER BY message_id ASC
                     LIMIT 20
                    """,
                    (conv_id, msg_id, msg_id),
                ).fetchall()
                lines = [
                    f"{r['sender_name'] or 'User'}: {r['content_text']}"
                    for r in thread_rows
                    if r["content_text"]
                ]
                return {
                    **dict(row),
                    "summary": row["subject"] or (lines[0][:300] if lines else None),
                    "text": "\n".join(lines),
                }

            # anchor_kind == "msg"
            assert msg_id is not None
            msg = conn.execute(
                """
                SELECT id, conversation_id, message_id, sender_name, subject, content_text
                  FROM teams_message
                 WHERE conversation_id = ? AND message_id = ? AND deleted_at_ms IS NULL
                 LIMIT 1
                """,
                (conv_id, msg_id),
            ).fetchone()
            if msg is None:
                return None
            if not with_text:
                return dict(msg)
            text = f"{msg['sender_name'] or 'User'}: {msg['content_text'] or ''}".strip()
            return {
                **dict(msg),
                "summary": msg["subject"] or text[:300],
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
