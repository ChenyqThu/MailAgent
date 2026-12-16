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

        return {
            "scanned_profiles": len(density_rows),
            "matched_contacts": matched_contacts,
            "suggestions_created": created,
            "suggestions_skipped": skipped,
            "suggestions": suggestions,
        }
