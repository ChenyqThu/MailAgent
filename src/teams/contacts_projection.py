"""Teams interaction density & contact identity suggestions projection (M5).

- Computes per-email Teams interaction density (``message_count``,
  ``last_message_at_ms``, ``conversation_count``) from ``teams_person_cache`` +
  ``teams_message``.
- Matches live ``contact`` / ``contact_email`` rows in ``sync_store.db`` without
  altering ``sync_store.db`` schema (``DB_VERSION`` untouched).
- Inserts idempotent ``status='pending'`` rows into ``contact_suggestion`` with
  ``type='identity'`` (from ``CONTACT_SUGGESTION_TYPE_VALUES``) for missing and
  unlocked ``department``, ``role_title`` (plus ``derive_function`` /
  ``derive_seniority``), or ``organization`` (``company_name``), respecting
  ``contact.identity_locks_json`` and never directly overwriting contact fields.
"""

from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import time
import urllib.parse
from typing import Any, Optional

from src.contacts.service import parse_identity_locks
from src.contacts.taxonomy import (
    CONTACT_SUGGESTION_TYPE_VALUES,
    derive_function,
    derive_seniority,
)
from src.teams.repository import TeamsRepository

assert "identity" in CONTACT_SUGGESTION_TYPE_VALUES


def _now_ms() -> int:
    return int(time.time() * 1000)


def _json_compact(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def _fallback_chat_title(chat_type: str) -> str:
    if chat_type == "notes":
        return "个人备忘"
    if chat_type == "meeting":
        return "未命名会议"
    if chat_type == "channel":
        return "未命名频道"
    if chat_type == "oneOnOne":
        return "私聊会话"
    return "未命名群聊"


def _clean_human_display_name(
    display_name: Any,
    topic: Any,
    chat_type: str,
) -> str:
    for candidate in (display_name, topic):
        text = str(candidate or "").strip()
        if text and not text.lower().startswith(("8:", "19:", "28:", "48:")):
            return text
    return _fallback_chat_title(chat_type)


def _extract_orgid_guid(mri: Optional[str]) -> Optional[str]:
    if not mri:
        return None
    s = str(mri).strip().lower()
    if s.startswith("8:orgid:"):
        guid = s[len("8:orgid:") :].strip()
        return guid or None
    return None


class TeamsContactProjection:
    """Computes Teams communication density and projects identity suggestions."""

    def __init__(
        self,
        repo: TeamsRepository,
        sync_store_db_path: Optional[str] = None,
    ) -> None:
        self.repo = repo
        if sync_store_db_path:
            self.sync_store_db_path = os.path.abspath(sync_store_db_path)
        else:
            self.sync_store_db_path = os.path.join(
                os.path.dirname(os.path.abspath(repo.db.db_path)),
                "sync_store.db",
            )

    def get_interaction_density(
        self,
        *,
        email: Optional[str] = None,
        limit: int = 200,
    ) -> list[dict[str, Any]]:
        """Aggregate per-email Teams interaction density from ``teams_person_cache`` + ``teams_message``."""
        target_email = str(email or "").strip().lower() or None
        conn = self.repo.db.connect()
        try:
            where_extra = " AND LOWER(TRIM(pc.email)) = ?" if target_email else ""
            params: list[Any] = [target_email] if target_email else []
            params.append(max(1, int(limit)))

            rows = conn.execute(
                f"""
                SELECT LOWER(TRIM(pc.email))           AS email_normalized,
                       MIN(pc.mri)                     AS mri,
                       MAX(pc.display_name)            AS display_name,
                       MAX(pc.job_title)               AS job_title,
                       MAX(pc.department)              AS department,
                       MAX(pc.company_name)            AS company_name,
                       MAX(pc.is_external)             AS is_external,
                       COUNT(m.id)                     AS message_count,
                       MAX(m.sent_at_ms)               AS last_message_at_ms,
                       COUNT(DISTINCT m.conversation_id) AS conversation_count
                  FROM teams_person_cache pc
                  LEFT JOIN teams_message m
                    ON LOWER(TRIM(m.sender_mri)) = LOWER(TRIM(pc.mri))
                   AND m.deleted_at_ms IS NULL
                   AND m.kind NOT IN ('system', 'call')
                 WHERE pc.email IS NOT NULL
                   AND TRIM(pc.email) != ''
                   {where_extra}
                 GROUP BY LOWER(TRIM(pc.email))
                 ORDER BY message_count DESC,
                          COALESCE(last_message_at_ms, 0) DESC,
                          email_normalized ASC
                 LIMIT ?
                """,
                params,
            ).fetchall()

            return [
                {
                    "email": str(r["email_normalized"]),
                    "mri": str(r["mri"] or ""),
                    "display_name": r["display_name"],
                    "job_title": r["job_title"],
                    "department": r["department"],
                    "company_name": r["company_name"],
                    "is_external": bool(r["is_external"]),
                    "message_count": int(r["message_count"] or 0),
                    "last_message_at_ms": (
                        int(r["last_message_at_ms"])
                        if r["last_message_at_ms"] is not None
                        else None
                    ),
                    "conversation_count": int(r["conversation_count"] or 0),
                }
                for r in rows
            ]
        finally:
            conn.close()

    def _connect_sync_store_rw(self) -> Optional[sqlite3.Connection]:
        if not self.sync_store_db_path or not os.path.exists(self.sync_store_db_path):
            return None
        conn = sqlite3.connect(self.sync_store_db_path, timeout=30.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 30000")
        has_table = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='contact_suggestion'"
        ).fetchone()
        if has_table is None:
            conn.close()
            return None
        return conn

    def sync_contact_suggestions(
        self,
        *,
        email: Optional[str] = None,
        now_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        """Project missing/unlocked profile fields from Teams into ``contact_suggestion`` (`type='identity'`)."""
        ts = _now_ms() if now_ms is None else int(now_ms)
        density_rows = self.get_interaction_density(email=email, limit=5000)
        if not density_rows:
            return {
                "scanned_profiles": 0,
                "matched_contacts": 0,
                "suggestions_created": 0,
                "suggestions_skipped": 0,
                "suggestions": [],
            }

        conn = self._connect_sync_store_rw()
        if conn is None:
            return {
                "scanned_profiles": len(density_rows),
                "matched_contacts": 0,
                "suggestions_created": 0,
                "suggestions_skipped": 0,
                "suggestions": [],
            }

        matched_contacts = 0
        created = 0
        skipped = 0
        suggestions: list[dict[str, Any]] = []

        try:
            conn.execute("BEGIN IMMEDIATE")
            for row in density_rows:
                email_norm = row["email"]
                contact = conn.execute(
                    """
                    SELECT c.*
                      FROM contact_email ce
                      JOIN contact c ON c.id = ce.contact_id
                     WHERE LOWER(TRIM(ce.email_normalized)) = ?
                       AND c.merged_into IS NULL
                       AND c.hidden_at IS NULL
                     ORDER BY ce.is_primary DESC, c.id ASC
                     LIMIT 1
                    """,
                    (email_norm,),
                ).fetchone()
                if contact is None:
                    continue

                matched_contacts += 1
                contact_id = int(contact["id"])
                locks = parse_identity_locks(contact["identity_locks_json"])

                dept = str(row.get("department") or "").strip() or None
                role_title = str(row.get("job_title") or "").strip() or None
                org = str(row.get("company_name") or "").strip() or None
                can_derive_from_teams_title = bool(
                    role_title
                    and "role_title" not in locks
                    and not str(contact["role_title"] or "").strip()
                )
                derived_func = derive_function(role_title) if can_derive_from_teams_title else None
                derived_sen = derive_seniority(role_title) if can_derive_from_teams_title else None

                candidates: list[tuple[str, str]] = []
                if dept:
                    candidates.append(("department", dept))
                if role_title:
                    candidates.append(("role_title", role_title))
                if org:
                    candidates.append(("organization", org))
                if derived_func:
                    candidates.append(("function", derived_func))
                if derived_sen:
                    candidates.append(("seniority", derived_sen))

                if not candidates:
                    continue

                mri = row["mri"]
                fingerprint = hashlib.sha256(
                    f"msteams:person:{mri}:{email_norm}".encode("utf-8")
                ).hexdigest()
                ids_json = _json_compact([contact_id])
                evidence = [
                    {
                        "source": "msteams",
                        "mri": mri,
                        "email": email_norm,
                        "message_count": row["message_count"],
                        "last_message_at_ms": row["last_message_at_ms"],
                        "conversation_count": row["conversation_count"],
                        "quote": (
                            f"Teams profile ({mri}): "
                            + ", ".join(f"{k}={v}" for k, v in candidates)
                        )[:500],
                    }
                ]
                evidence_json = _json_compact(evidence)

                for field, value in candidates:
                    if field in locks:
                        skipped += 1
                        continue
                    current_val = str(contact[field] or "").strip()
                    if current_val:
                        # Never overwrite existing/curated contact fields.
                        skipped += 1
                        continue

                    dup = conn.execute(
                        """
                        SELECT id, status
                          FROM contact_suggestion
                         WHERE type = 'identity'
                           AND contact_ids_json = ?
                           AND evidence_fingerprint = ?
                           AND status IN ('pending', 'ignored', 'blocked')
                           AND json_extract(payload_json, '$.field') = ?
                         ORDER BY id DESC
                         LIMIT 1
                        """,
                        (ids_json, fingerprint, field),
                    ).fetchone()
                    if dup is not None:
                        skipped += 1
                        continue

                    payload = {
                        "field": field,
                        "value": value,
                        "source": "msteams",
                        "mri": mri,
                    }
                    cur = conn.execute(
                        """
                        INSERT INTO contact_suggestion (
                            type, contact_ids_json, payload_json, evidence_json,
                            evidence_fingerprint, confidence, status, created_at
                        ) VALUES ('identity', ?, ?, ?, ?, ?, 'pending', ?)
                        """,
                        (
                            ids_json,
                            _json_compact(payload),
                            evidence_json,
                            fingerprint,
                            0.85,
                            ts,
                        ),
                    )
                    created += 1
                    suggestions.append(
                        {
                            "id": int(cur.lastrowid),
                            "contact_id": contact_id,
                            "email": email_norm,
                            "type": "identity",
                            "field": field,
                            "value": value,
                            "status": "pending",
                            "evidence_fingerprint": fingerprint,
                        }
                    )
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

        if created > 0:
            from src.contacts.governance import auto_adopt_pending_suggestions
            from src.contacts.governance_config import get_contact_governance_agent_config

            if get_contact_governance_agent_config(self.sync_store_db_path).auto_adopt:
                auto_adopt_pending_suggestions(self.sync_store_db_path)

        return {
            "scanned_profiles": len(density_rows),
            "matched_contacts": matched_contacts,
            "suggestions_created": created,
            "suggestions_skipped": skipped,
            "suggestions": suggestions,
        }

    def _connect_sync_store_ro(self) -> Optional[sqlite3.Connection]:
        if not self.sync_store_db_path or not os.path.exists(self.sync_store_db_path):
            return None
        quoted = urllib.parse.quote(self.sync_store_db_path)
        conn = sqlite3.connect(f"file:{quoted}?mode=ro", uri=True, timeout=5.0)
        conn.row_factory = sqlite3.Row
        has_table = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='contact_email'"
        ).fetchone()
        if has_table is None:
            conn.close()
            return None
        return conn

    def _read_contact_emails_ro(self, contact_id: int) -> list[str]:
        conn = self._connect_sync_store_ro()
        if conn is None:
            return []
        try:
            rows = conn.execute(
                """
                SELECT LOWER(TRIM(email_normalized)) AS email_norm
                  FROM contact_email
                 WHERE contact_id = ?
                   AND email_normalized IS NOT NULL
                   AND TRIM(email_normalized) != ''
                 ORDER BY is_primary DESC, id ASC
                """,
                (int(contact_id),),
            ).fetchall()
            return list(
                dict.fromkeys(
                    str(r["email_norm"]) for r in rows if str(r["email_norm"] or "").strip()
                )
            )
        finally:
            conn.close()

    def get_contact_activity(self, contact_id: int) -> dict[str, Any]:
        """Return Teams activity summary & shared conversations for a contact."""
        emails = self._read_contact_emails_ro(contact_id)
        if not emails:
            return {
                "contactId": int(contact_id),
                "emails": [],
                "primaryMri": None,
                "totalMessageCount": 0,
                "lastMessageAtMs": None,
                "oneOnOneConversationId": None,
                "conversations": [],
            }

        placeholders = ", ".join("?" for _ in emails)
        conn = self.repo.db.connect()
        try:
            pc_rows = conn.execute(
                f"""
                SELECT LOWER(TRIM(mri)) AS mri, LOWER(TRIM(email)) AS email
                  FROM teams_person_cache
                 WHERE LOWER(TRIM(email)) IN ({placeholders})
                   AND mri IS NOT NULL AND TRIM(mri) != ''
                 ORDER BY resolved_at_ms DESC
                """,
                emails,
            ).fetchall()

            mem_rows = conn.execute(
                f"""
                SELECT LOWER(TRIM(mri)) AS mri, LOWER(TRIM(email)) AS email
                  FROM teams_conversation_member
                 WHERE LOWER(TRIM(email)) IN ({placeholders})
                   AND mri IS NOT NULL AND TRIM(mri) != ''
                 ORDER BY resolved_at_ms DESC
                """,
                emails,
            ).fetchall()

            mri_by_email: dict[str, str] = {}
            matched_mris: list[str] = []
            for r in [*pc_rows, *mem_rows]:
                mri_val = str(r["mri"] or "").strip().lower()
                email_val = str(r["email"] or "").strip().lower()
                if mri_val and mri_val not in matched_mris:
                    matched_mris.append(mri_val)
                if email_val and mri_val and email_val not in mri_by_email:
                    mri_by_email[email_val] = mri_val

            primary_mri: Optional[str] = None
            for em in emails:
                if em in mri_by_email:
                    primary_mri = mri_by_email[em]
                    break
            if primary_mri is None and matched_mris:
                primary_mri = matched_mris[0]

            mri_clauses: list[str] = []
            mri_params: list[Any] = []
            if matched_mris:
                mri_ph = ", ".join("?" for _ in matched_mris)
                mri_clauses.append(f"LOWER(TRIM(m.sender_mri)) IN ({mri_ph})")
                mri_params.extend(matched_mris)

            total_message_count = 0
            last_message_at_ms: Optional[int] = None
            if mri_clauses:
                agg = conn.execute(
                    f"""
                    SELECT COUNT(*) AS cnt, MAX(m.sent_at_ms) AS max_ts
                      FROM teams_message m
                     WHERE ({' OR '.join(mri_clauses)})
                       AND m.deleted_at_ms IS NULL
                       AND m.kind NOT IN ('system', 'call')
                    """,
                    mri_params,
                ).fetchone()
                if agg is not None:
                    total_message_count = int(agg["cnt"] or 0)
                    last_message_at_ms = (
                        int(agg["max_ts"]) if agg["max_ts"] is not None else None
                    )

            # Find all conversations via membership (email or MRI) or sent messages
            conv_where_parts: list[str] = [
                f"""EXISTS (
                    SELECT 1 FROM teams_conversation_member cm
                     WHERE cm.account_id = c.account_id
                       AND cm.conversation_id = c.conversation_id
                       AND (LOWER(TRIM(cm.email)) IN ({placeholders})
                """
            ]
            conv_params: list[Any] = [*emails]
            if matched_mris:
                mri_ph = ", ".join("?" for _ in matched_mris)
                conv_where_parts[0] += f" OR LOWER(TRIM(cm.mri)) IN ({mri_ph})"
                conv_params.extend(matched_mris)
            conv_where_parts[0] += "))"

            if matched_mris:
                mri_ph = ", ".join("?" for _ in matched_mris)
                conv_where_parts.append(
                    f"""EXISTS (
                        SELECT 1 FROM teams_message tm
                         WHERE tm.account_id = c.account_id
                           AND tm.conversation_id = c.conversation_id
                           AND LOWER(TRIM(tm.sender_mri)) IN ({mri_ph})
                           AND tm.deleted_at_ms IS NULL
                    )"""
                )
                conv_params.extend(matched_mris)

            guid = _extract_orgid_guid(primary_mri)
            if guid:
                conv_where_parts.append(
                    "(c.chat_type = 'oneOnOne' AND LOWER(c.conversation_id) LIKE ?)"
                )
                conv_params.append(f"%{guid}%")

            conv_rows = conn.execute(
                f"""
                SELECT c.account_id,
                       c.conversation_id,
                       c.chat_type,
                       c.topic,
                       c.display_name,
                       c.tenant_id,
                       c.team_id,
                       c.member_count,
                       c.last_message_at_ms,
                       c.updated_at_ms
                  FROM teams_conversation c
                 WHERE {' OR '.join(conv_where_parts)}
                 ORDER BY COALESCE(c.last_message_at_ms, c.updated_at_ms, 0) DESC,
                          c.conversation_id ASC
                """,
                conv_params,
            ).fetchall()

            # Per-conversation counts & previews
            conversations: list[dict[str, Any]] = []
            one_on_one_conv_id: Optional[str] = None
            seen_conv_ids: set[str] = set()

            for cr in conv_rows:
                cid = str(cr["conversation_id"])
                if cid in seen_conv_ids:
                    continue
                seen_conv_ids.add(cid)
                chat_type = str(cr["chat_type"] or "group")
                if chat_type == "oneOnOne" and one_on_one_conv_id is None:
                    one_on_one_conv_id = cid

                msg_count = 0
                conv_last_ts = (
                    int(cr["last_message_at_ms"])
                    if cr["last_message_at_ms"] is not None
                    else None
                )
                if matched_mris:
                    mri_ph = ", ".join("?" for _ in matched_mris)
                    c_agg = conn.execute(
                        f"""
                        SELECT COUNT(*) AS cnt, MAX(sent_at_ms) AS max_ts
                          FROM teams_message
                         WHERE account_id = ?
                           AND conversation_id = ?
                           AND LOWER(TRIM(sender_mri)) IN ({mri_ph})
                           AND deleted_at_ms IS NULL
                           AND kind NOT IN ('system', 'call')
                        """,
                        [cr["account_id"], cid, *matched_mris],
                    ).fetchone()
                    if c_agg is not None:
                        msg_count = int(c_agg["cnt"] or 0)
                        if c_agg["max_ts"] is not None and conv_last_ts is None:
                            conv_last_ts = int(c_agg["max_ts"])

                preview_row = conn.execute(
                    """
                    SELECT content_text
                      FROM teams_message
                     WHERE account_id = ?
                       AND conversation_id = ?
                       AND deleted_at_ms IS NULL
                       AND kind NOT IN ('system', 'call')
                     ORDER BY message_id DESC
                     LIMIT 1
                    """,
                    (cr["account_id"], cid),
                ).fetchone()
                preview = (
                    str(preview_row["content_text"] or "").strip()[:160]
                    if preview_row and preview_row["content_text"]
                    else None
                )

                conversations.append(
                    {
                        "conversationId": cid,
                        "displayName": _clean_human_display_name(
                            cr["display_name"], cr["topic"], chat_type
                        ),
                        "chatType": chat_type,
                        "tenantId": cr["tenant_id"],
                        "teamId": cr["team_id"],
                        "messageCount": msg_count,
                        "lastMessageAtMs": conv_last_ts,
                        "lastMessagePreview": preview,
                        "memberCount": int(cr["member_count"] or 0),
                    }
                )

            return {
                "contactId": int(contact_id),
                "emails": emails,
                "primaryMri": primary_mri,
                "totalMessageCount": total_message_count,
                "lastMessageAtMs": last_message_at_ms,
                "oneOnOneConversationId": one_on_one_conv_id,
                "conversations": conversations,
            }
        finally:
            conn.close()

    def resolve_one_on_one_target(
        self,
        *,
        contact_id: Optional[int] = None,
        mri: Optional[str] = None,
        email: Optional[str] = None,
    ) -> tuple[Optional[str], Optional[str]]:
        """Resolve a bare ``8:orgid:...`` MRI and human display name for 1:1 chat creation."""
        clean_mri = str(mri or "").strip().lower() or None
        emails: list[str] = []
        if email and str(email).strip():
            emails.append(str(email).strip().lower())
        if contact_id is not None:
            for em in self._read_contact_emails_ro(int(contact_id)):
                if em not in emails:
                    emails.append(em)

        conn = self.repo.db.connect()
        try:
            display_name: Optional[str] = None
            if clean_mri:
                row = conn.execute(
                    "SELECT display_name FROM teams_person_cache WHERE LOWER(TRIM(mri)) = ? LIMIT 1",
                    (clean_mri,),
                ).fetchone()
                if row and row["display_name"]:
                    display_name = str(row["display_name"]).strip() or None
                return clean_mri, display_name

            if emails:
                ph = ", ".join("?" for _ in emails)
                pc = conn.execute(
                    f"""
                    SELECT LOWER(TRIM(mri)) AS mri, display_name
                      FROM teams_person_cache
                     WHERE LOWER(TRIM(email)) IN ({ph})
                       AND mri IS NOT NULL AND TRIM(mri) != ''
                     ORDER BY resolved_at_ms DESC
                     LIMIT 1
                    """,
                    emails,
                ).fetchone()
                if pc is not None:
                    return str(pc["mri"]), (str(pc["display_name"]).strip() or None if pc["display_name"] else None)

                cm = conn.execute(
                    f"""
                    SELECT LOWER(TRIM(mri)) AS mri, display_name
                      FROM teams_conversation_member
                     WHERE LOWER(TRIM(email)) IN ({ph})
                       AND mri IS NOT NULL AND TRIM(mri) != ''
                     ORDER BY resolved_at_ms DESC
                     LIMIT 1
                    """,
                    emails,
                ).fetchone()
                if cm is not None:
                    return str(cm["mri"]), (str(cm["display_name"]).strip() or None if cm["display_name"] else None)

            return None, None
        finally:
            conn.close()
