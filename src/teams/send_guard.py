"""Teams outbound double-guard & 10 Structural Security Floors (Contract 2 §2.6, Review Q6).

Mirrors ``src/services/send_guard.py`` so Electron AI Gateway (TS) and Python
``serve-api`` produce byte-identical ``teams-v1`` content hashes and HMAC-SHA256
approval tokens, then enforce all 10 structural security floors before reserving
a one-shot key in ``teams_send_ledger``.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import sqlite3
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping, Optional, Sequence

from loguru import logger

from src.teams.constants import TEAMS_OUTBOUND_CANONICAL_VERSION
from src.teams.db import TeamsDb
from src.teams.normalizer import canonical_conversation_id, normalize_mri

FORBIDDEN_AGENT_MENTION_TYPES = frozenset(("everyone", "team", "channel", "tag"))
MAX_AGENT_MENTIONS = 10
LARGE_AUDIENCE_THRESHOLD = 10
ROSTER_MAX_AGE_MS = 24 * 3600 * 1000
RATE_WINDOW_MS = 60_000
MAX_SENDS_PER_MINUTE_GLOBAL = 10
MAX_SENDS_PER_MINUTE_CONV = 5
DUPLICATE_WINDOW_MS = 120_000

_URL_RE = re.compile(r"https?://[^\s<>\"'\)\]]+", re.IGNORECASE)
_INLINE_MENTION_RE = re.compile(r"@\[([^\]]+)\]\(([^)]+)\)")
_STAGE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
_SHA256_HEX_RE = re.compile(r"^[0-9a-f]{64}$")


class TeamsSendApprovalError(Exception):
    """Raised when HMAC double-guard or any of the 10 structural security floors fail."""

    def __init__(self, code: str, message: str, *, http_status: int = 403) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.http_status = http_status


def _utf8_hex(value: Optional[str]) -> str:
    return (value or "").encode("utf-8").hex()


def _extract_mention_fields(m: Mapping[str, Any]) -> tuple[str, str, str]:
    mtype = str(m.get("mentionType") or m.get("mention_type") or "person").strip().lower()
    mri = str(m.get("mri") or m.get("target_mri") or "").strip().lower()
    display = str(m.get("displayName") or m.get("display_text") or mri)
    return mtype, mri, display


def _normalize_mention_target(mtype: str, raw_mri: str) -> str:
    s = (raw_mri or "").strip()
    if not s:
        return ""
    if mtype == "tag":
        return (s[4:].strip() if s.lower().startswith("tag:") else s).lower()
    if mtype in FORBIDDEN_AGENT_MENTION_TYPES:
        return mtype
    return (normalize_mri(s) or s).lower()


def validate_inline_mentions_match_structured(
    body_markdown: str,
    mentions: Sequence[Mapping[str, Any]],
    *,
    origin: str,
) -> None:
    """Reject inline ``@[Display](target)`` tokens absent from or mismatched with structured ``mentions`` (P1-02)."""
    structured_counts: dict[tuple[str, str, str], int] = {}
    for m in mentions or ():
        mtype, mri, display = _extract_mention_fields(m)
        norm = _normalize_mention_target(mtype, mri)
        if not norm:
            continue
        k = (mtype, norm, display.strip())
        structured_counts[k] = structured_counts.get(k, 0) + 1

    seen_counts: dict[tuple[str, str, str], int] = {}
    inline_total = 0
    for match in _INLINE_MENTION_RE.finditer(body_markdown or ""):
        inline_total += 1
        inline_display = (match.group(1) or "").strip()
        raw_target = match.group(2).strip()
        lower_target = raw_target.lower()
        if lower_target.startswith("tag:"):
            it_type = "tag"
            it_target = raw_target[4:].strip().lower()
        elif lower_target in FORBIDDEN_AGENT_MENTION_TYPES:
            it_type = lower_target
            it_target = lower_target
        else:
            it_type = "person"
            it_target = (normalize_mri(raw_target) or raw_target).lower()

        if origin == "agent" and it_type in FORBIDDEN_AGENT_MENTION_TYPES:
            raise TeamsSendApprovalError(
                "E_AGENT_MENTION_FORBIDDEN",
                f"agent messages cannot use @{it_type} mentions",
            )
        key = (it_type, it_target, inline_display)
        avail = structured_counts.get(key, 0)
        if it_type == "person":
            avail += structured_counts.get(("bot", it_target, inline_display), 0)
        if not it_target or not inline_display or avail <= 0:
            raise TeamsSendApprovalError(
                "E_UNAPPROVED_INLINE_MENTION",
                f"inline markdown mention {raw_target!r} is not in approved mentions",
                http_status=400,
            )
        used = seen_counts.get(key, 0)
        if used + 1 > avail:
            raise TeamsSendApprovalError(
                "E_MENTION_LIMIT_EXCEEDED",
                f"inline markdown mention {raw_target!r} exceeds approved mention count",
                http_status=400,
            )
        seen_counts[key] = used + 1

    if origin == "agent" and inline_total > MAX_AGENT_MENTIONS:
        raise TeamsSendApprovalError(
            "E_MENTION_LIMIT_EXCEEDED",
            f"agent mentions capped at {MAX_AGENT_MENTIONS}",
            http_status=400,
        )


def _check_active_account_and_runtime(
    conn: sqlite3.Connection,
    account_id: str,
    *,
    runtime_enabled: Optional[bool] = None,
) -> None:
    """Enforce runtime teams.enabled, !sync_paused, and active primary account_id inside transaction."""
    en_row = conn.execute(
        "SELECT value FROM teams_sync_state WHERE key = 'teams.enabled'"
    ).fetchone()
    if en_row is not None:
        val = str(en_row["value"]).strip().lower()
        if val not in ("1", "true", "yes", "on"):
            raise TeamsSendApprovalError(
                "E_DISABLED",
                "Teams integration is disabled",
                http_status=409,
            )
    elif runtime_enabled is False:
        raise TeamsSendApprovalError(
            "E_DISABLED",
            "Teams integration is disabled",
            http_status=409,
        )

    pause_row = conn.execute(
        "SELECT value FROM teams_sync_state WHERE key = 'teams.sync_paused'"
    ).fetchone()
    if pause_row is not None and str(pause_row["value"]).strip().lower() in ("1", "true", "yes", "on"):
        raise TeamsSendApprovalError(
            "E_INVALID_STATE",
            "Teams sync is paused",
            http_status=503,
        )

    acct_row = conn.execute(
        "SELECT account_id, auth_state FROM teams_account "
        "WHERE auth_state != 'disconnected' "
        "ORDER BY updated_at_ms DESC LIMIT 1"
    ).fetchone()
    if acct_row is None or str(acct_row["account_id"]) != str(account_id):
        raise TeamsSendApprovalError(
            "E_ACCOUNT_CHANGED",
            "active Teams account mismatch or disconnected",
            http_status=409,
        )


def _extract_attachment_fields(a: Mapping[str, Any]) -> tuple[str, str]:
    stage_id = str(a.get("stageId") or a.get("stage_id") or "").strip()
    sha256 = str(a.get("sha256") or "").strip().lower()
    return stage_id, sha256


def canonicalize_teams_outbound(
    conversation_id: str,
    reply_root_id: Optional[int],
    quoted_message_id: Optional[int],
    body_markdown: str,
    mentions: Optional[Sequence[Mapping[str, Any]]] = None,
    attachments: Optional[Sequence[Mapping[str, Any]]] = None,
) -> str:
    """Byte-identical ``teams-v1`` canonical string shared across TS Gateway & Python."""
    line_0 = TEAMS_OUTBOUND_CANONICAL_VERSION
    line_1 = (conversation_id or "").strip()
    line_2 = str(int(reply_root_id)) if reply_root_id is not None else ""
    line_3 = str(int(quoted_message_id)) if quoted_message_id is not None else ""
    line_4 = _utf8_hex(body_markdown or "")

    mention_parts: list[str] = []
    if mentions:
        for m in mentions:
            mtype, mri, display = _extract_mention_fields(m)
            mention_parts.append(f"{mtype}:{mri}:{_utf8_hex(display)}")
    line_5 = ",".join(mention_parts)

    att_parts: list[str] = []
    if attachments:
        for a in attachments:
            stage_id, sha256 = _extract_attachment_fields(a)
            att_parts.append(f"{stage_id}:{sha256}")
    line_6 = ",".join(att_parts)

    return "\n".join([line_0, line_1, line_2, line_3, line_4, line_5, line_6])


def hash_teams_outbound(
    conversation_id: str,
    reply_root_id: Optional[int],
    quoted_message_id: Optional[int],
    body_markdown: str,
    mentions: Optional[Sequence[Mapping[str, Any]]] = None,
    attachments: Optional[Sequence[Mapping[str, Any]]] = None,
) -> str:
    """SHA-256 hex digest of ``canonicalize_teams_outbound(...)``."""
    canonical = canonicalize_teams_outbound(
        conversation_id,
        reply_root_id,
        quoted_message_id,
        body_markdown,
        mentions,
        attachments,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def teams_approval_signing_message(
    content_hash: str,
    idempotency_key: str,
    expires_at: int,
    context_hash: Optional[str] = None,
) -> str:
    if context_hash:
        return f"{content_hash}.{idempotency_key}.{int(expires_at)}.{context_hash}"
    return f"{content_hash}.{idempotency_key}.{int(expires_at)}"


TEAMS_APPROVAL_CONTEXT_VERSION = "teams-ctx-v1"


def canonicalize_teams_approval_context(
    *,
    account_id: str,
    conversation_id: str,
    read_sources: Optional[Sequence[str]] = None,
    requires_audience_confirm: bool,
    audience_confirmed: bool,
    cross_conversation_warning: bool,
    cross_conversation_confirmed: bool,
) -> str:
    """Canonical approval-context string binding provenance, audience, and confirmations."""
    norm_sources = sorted(
        {
            cs
            for cs in (canonical_conversation_id(str(s)) for s in (read_sources or ()))
            if cs
        }
    )
    return "\n".join(
        [
            TEAMS_APPROVAL_CONTEXT_VERSION,
            (account_id or "").strip(),
            canonical_conversation_id(conversation_id),
            ",".join(norm_sources),
            "1" if requires_audience_confirm else "0",
            "1" if audience_confirmed else "0",
            "1" if cross_conversation_warning else "0",
            "1" if cross_conversation_confirmed else "0",
        ]
    )


def hash_teams_approval_context(
    *,
    account_id: str,
    conversation_id: str,
    read_sources: Optional[Sequence[str]] = None,
    requires_audience_confirm: bool,
    audience_confirmed: bool,
    cross_conversation_warning: bool,
    cross_conversation_confirmed: bool,
) -> str:
    """SHA-256 hex digest of ``canonicalize_teams_approval_context(...)``."""
    canonical = canonicalize_teams_approval_context(
        account_id=account_id,
        conversation_id=conversation_id,
        read_sources=read_sources,
        requires_audience_confirm=requires_audience_confirm,
        audience_confirmed=audience_confirmed,
        cross_conversation_warning=cross_conversation_warning,
        cross_conversation_confirmed=cross_conversation_confirmed,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def sign_teams_approval_token(
    secret: str,
    content_hash: str,
    idempotency_key: str,
    expires_at: int,
    context_hash: Optional[str] = None,
) -> str:
    msg = teams_approval_signing_message(
        content_hash, idempotency_key, expires_at, context_hash=context_hash
    )
    return hmac.new(
        secret.encode("utf-8"),
        msg.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()


def get_teams_approval_secret() -> str:
    """Shared HMAC secret = ``MAILAGENT_LOCAL_API_TOKEN`` (empty fails closed)."""
    return os.environ.get("MAILAGENT_LOCAL_API_TOKEN", "").strip()


def extract_urls(body_markdown: str) -> list[str]:
    """Extract deduplicated http(s) URLs in appearance order (Floor #6)."""
    seen: dict[str, None] = {}
    for match in _URL_RE.finditer(body_markdown or ""):
        url = match.group(0).rstrip(".,;:!?")
        if url:
            seen.setdefault(url, None)
    return list(seen)


def verify_teams_send_approval(
    *,
    token: str,
    content_hash: str,
    idempotency_key: str,
    expires_at: int,
    conversation_id: str,
    reply_root_id: Optional[int],
    quoted_message_id: Optional[int],
    body_markdown: str,
    mentions: Sequence[Mapping[str, Any]],
    attachments: Sequence[Mapping[str, Any]],
    secret: str,
    now_ms: int,
    approval_context_hash: Optional[str] = None,
) -> None:
    """Verify HMAC signature, expiry, and recomputed ``teams-v1`` payload hash (Floor #2)."""
    if not secret:
        raise TeamsSendApprovalError(
            "E_SEND_NO_SECRET",
            "send-approval secret not configured (MAILAGENT_LOCAL_API_TOKEN missing)",
        )
    if not (token and content_hash and idempotency_key):
        raise TeamsSendApprovalError(
            "E_SEND_INVALID",
            "approval token, content hash, and idempotency key are required",
            http_status=400,
        )
    expected = sign_teams_approval_token(
        secret,
        content_hash,
        idempotency_key,
        int(expires_at),
        context_hash=approval_context_hash,
    )
    if not hmac.compare_digest(expected, token):
        raise TeamsSendApprovalError(
            "E_SEND_BAD_SIGNATURE",
            "approval token signature is invalid",
        )
    if int(now_ms) >= int(expires_at):
        raise TeamsSendApprovalError(
            "E_SEND_EXPIRED",
            "approval token has expired — re-propose the send",
        )
    recomputed = hash_teams_outbound(
        conversation_id,
        reply_root_id,
        quoted_message_id,
        body_markdown,
        mentions,
        attachments,
    )
    if not hmac.compare_digest(recomputed, content_hash):
        raise TeamsSendApprovalError(
            "E_SEND_HASH_MISMATCH",
            "outbound payload does not match the approved teams-v1 content hash",
        )


class TeamsSendLedger:
    """Atomic one-shot reservation ledger backed by ``teams_store.db::teams_send_ledger``."""

    def __init__(self, db_or_path: str | Path | TeamsDb) -> None:
        if isinstance(db_or_path, TeamsDb):
            self.db = db_or_path
        else:
            self.db = TeamsDb(str(db_or_path))

    def reserve(
        self,
        idempotency_key: str,
        content_hash: str,
        *,
        now_ms: Optional[int] = None,
    ) -> None:
        ts = int(time.time() * 1000) if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            try:
                conn.execute(
                    """
                    INSERT INTO teams_send_ledger (idempotency_key, content_hash, reserved_at_ms)
                    VALUES (?, ?, ?)
                    """,
                    (idempotency_key, content_hash, ts),
                )
            except sqlite3.IntegrityError as exc:
                raise TeamsSendApprovalError(
                    "E_SEND_ALREADY_SENT",
                    "this send was already submitted (idempotency replay)",
                    http_status=409,
                ) from exc

    def mark_sent(
        self,
        idempotency_key: str,
        *,
        server_message_id: Optional[int] = None,
        client_message_id: Optional[str] = None,
        now_ms: Optional[int] = None,
    ) -> None:
        ts = int(time.time() * 1000) if now_ms is None else int(now_ms)
        try:
            with self.db.transaction() as conn:
                conn.execute(
                    """
                    UPDATE teams_send_ledger
                       SET sent_at_ms = ?,
                           server_message_id = COALESCE(?, server_message_id),
                           client_message_id = COALESCE(?, client_message_id)
                     WHERE idempotency_key = ?
                    """,
                    (ts, server_message_id, client_message_id, idempotency_key),
                )
        except sqlite3.Error as exc:
            logger.warning(f"[teams-send-ledger] mark_sent failed for {idempotency_key}: {exc}")

    def is_used(self, idempotency_key: str) -> bool:
        conn = self.db.connect()
        try:
            row = conn.execute(
                "SELECT 1 FROM teams_send_ledger WHERE idempotency_key = ?",
                (idempotency_key,),
            ).fetchone()
            return row is not None
        finally:
            conn.close()


@dataclass(frozen=True)
class TeamsSecurityEvaluation:
    conversation_id: str
    conversation_name: str
    chat_type: str
    member_count: int
    has_external_members: bool
    requires_audience_confirm: bool
    cross_conversation_warning: bool
    detected_urls: list[str]
    resolved_mentions: list[dict[str, Any]]
    content_hash: str
    roster_known: bool = True


SecurityFloorEvaluation = TeamsSecurityEvaluation


def is_effective_roster_known(
    conv: Mapping[str, Any] | sqlite3.Row,
    *,
    now_ms: Optional[int] = None,
) -> bool:
    """Return True only when roster membership is known and recently verified (<= 24h)."""
    keys = set(conv.keys()) if hasattr(conv, "keys") else set()
    chat_type = str((conv["chat_type"] if "chat_type" in keys else None) or "group")
    if chat_type == "notes":
        return True
    member_count = int((conv["member_count"] if "member_count" in keys else 0) or 0)
    if "roster_known" in keys and conv["roster_known"] is not None:
        rk = bool(conv["roster_known"])
    else:
        rk = member_count > 0
    if not rk:
        return False
    if "roster_verified_at_ms" in keys:
        verified_at = conv["roster_verified_at_ms"]
        ts = int(time.time() * 1000) if now_ms is None else int(now_ms)
        if verified_at is None or (ts - int(verified_at)) > ROSTER_MAX_AGE_MS:
            return False
    return True


def validate_security_floors(
    db: TeamsDb,
    *,
    account_id: str,
    conversation_id: str,
    reply_root_id: Optional[int],
    quoted_message_id: Optional[int],
    body_markdown: str,
    mentions: Sequence[Mapping[str, Any]],
    attachments: Sequence[Mapping[str, Any]],
    origin: str,
    read_sources: Optional[Sequence[str]] = None,
    audience_confirmed: bool = False,
    proposed_outbound_id: Optional[str] = None,
    check_rate_floor: bool = True,
    now_ms: Optional[int] = None,
    conn: Optional[sqlite3.Connection] = None,
) -> TeamsSecurityEvaluation:
    """Enforce Structural Security Floors #1 (when ``proposed_outbound_id`` is supplied) and #4-#10 against ``teams_store.db``.

    Floor #2 (``teams-v1`` hash + HMAC + expiry) is enforced by ``verify_teams_send_approval``;
    Floor #3 (explicit target card display) is enforced by the AI Gateway / ``TeamsSendApprovalCard.tsx`` UI.
    """
    ts = int(time.time() * 1000) if now_ms is None else int(now_ms)
    conv_id = canonical_conversation_id(conversation_id)
    if not conv_id:
        raise TeamsSendApprovalError("E_INVALID_INPUT", "conversation_id is required", http_status=400)
    if not (body_markdown or "").strip() and not attachments:
        raise TeamsSendApprovalError("E_INVALID_INPUT", "body_markdown is required", http_status=400)

    # Floor #7: Attachments must be stage_id-only; agent proposals/sends forbid attachments in v1
    if attachments:
        if origin == "agent":
            raise TeamsSendApprovalError(
                "E_AGENT_ATTACHMENTS_FORBIDDEN",
                "agent-originated Teams messages cannot include attachments in v1",
            )
        for att in attachments:
            stage_id, sha256 = _extract_attachment_fields(att)
            if not _STAGE_ID_RE.match(stage_id) or not _SHA256_HEX_RE.match(sha256):
                raise TeamsSendApprovalError(
                    "E_INVALID_ATTACHMENT_STAGE",
                    "attachments must reference a valid compose_staging stage_id and sha256",
                    http_status=400,
                )

    # Floor #5 (part 1): Cap mentions & forbid @everyone/@team/@channel & unapproved inline mentions
    if len(mentions) > MAX_AGENT_MENTIONS and origin == "agent":
        raise TeamsSendApprovalError(
            "E_MENTION_LIMIT_EXCEEDED",
            f"agent mentions capped at {MAX_AGENT_MENTIONS}",
            http_status=400,
        )
    validate_inline_mentions_match_structured(body_markdown, mentions, origin=origin)

    owns_conn = conn is None
    active_conn = db.connect() if owns_conn else conn
    try:
        conv_row = active_conn.execute(
            "SELECT * FROM teams_conversation WHERE account_id = ? AND conversation_id = ?",
            (account_id, conv_id),
        ).fetchone()
        if conv_row is None:
            raise TeamsSendApprovalError(
                "E_CONVERSATION_NOT_FOUND",
                f"conversation not found: {conv_id}",
                http_status=404,
            )

        # Floor #1: Target pinning & immutability against proposed row when provided
        prop: Optional[sqlite3.Row] = None
        if proposed_outbound_id:
            prop = active_conn.execute(
                "SELECT conversation_id, reply_root_id, quoted_message_id, origin, status, read_sources_json "
                "FROM teams_outbound WHERE outbound_id = ? AND account_id = ?",
                (proposed_outbound_id, account_id),
            ).fetchone()
            if prop is None:
                raise TeamsSendApprovalError(
                    "E_NOT_FOUND",
                    f"proposed outbound {proposed_outbound_id} not found",
                    http_status=404,
                )
            if str(prop["status"]) != "proposed":
                raise TeamsSendApprovalError(
                    "E_INVALID_STATE",
                    f"proposed outbound {proposed_outbound_id} is in status {prop['status']!r}, expected 'proposed'",
                    http_status=409,
                )
            if str(prop["origin"]) != str(origin):
                raise TeamsSendApprovalError(
                    "E_TARGET_PIN_MISMATCH",
                    "proposed outbound origin cannot be changed",
                )
            if (
                canonical_conversation_id(str(prop["conversation_id"])) != conv_id
                or prop["reply_root_id"] != (int(reply_root_id) if reply_root_id is not None else None)
                or prop["quoted_message_id"] != (int(quoted_message_id) if quoted_message_id is not None else None)
            ):
                raise TeamsSendApprovalError(
                    "E_TARGET_PIN_MISMATCH",
                    "target conversation/reply_root_id/quoted_message_id is pinned and cannot be changed",
                )

        # Floor #5 (part 2): Validate mention types & targets against teams_conversation_member
        member_rows = active_conn.execute(
            """
            SELECT tm.mri,
                   COALESCE(
                       NULLIF(tm.display_name, ''),
                       NULLIF(pc.display_name, '')
                   ) AS display_name
              FROM teams_conversation_member tm
              LEFT JOIN teams_person_cache pc ON LOWER(pc.mri) = LOWER(tm.mri)
             WHERE tm.account_id = ? AND tm.conversation_id = ?
            """,
            (account_id, conv_id),
        ).fetchall()
        member_map = {
            (normalize_mri(str(r["mri"])) or str(r["mri"]).strip().lower()): str(
                r["display_name"] or ""
            ).strip()
            for r in member_rows
        }
        resolved_mentions: list[dict[str, Any]] = []
        for m in mentions:
            mtype, mri, display = _extract_mention_fields(m)
            if origin == "agent" and mtype in FORBIDDEN_AGENT_MENTION_TYPES:
                raise TeamsSendApprovalError(
                    "E_AGENT_MENTION_FORBIDDEN",
                    f"agent messages cannot use @{mtype} mentions",
                )
            norm_mri = _normalize_mention_target(mtype, mri)
            if mtype in ("person", "bot"):
                if not norm_mri or norm_mri not in member_map:
                    raise TeamsSendApprovalError(
                        "E_MENTION_NOT_MEMBER",
                        f"mention target {mri!r} is not a member of {conv_id}",
                    )
                resolved_mri = norm_mri
            elif mtype == "tag":
                if origin == "agent":
                    # Agent @tag mentions are rejected unless verified against roster
                    if not norm_mri or (norm_mri not in member_map and mri not in member_map):
                        raise TeamsSendApprovalError(
                            "E_MENTION_NOT_MEMBER",
                            f"tag mention target {mri!r} is not verified against roster for {conv_id}",
                        )
                resolved_mri = mri
            else:
                resolved_mri = mri
            resolved_mentions.append(
                {
                    "mentionType": mtype,
                    "mri": resolved_mri,
                    "displayName": member_map.get(norm_mri) or display,
                }
            )
        if resolved_mentions:
            validate_inline_mentions_match_structured(
                body_markdown, resolved_mentions, origin=origin
            )

        # Floor #8: Large (>10), external-member, or unknown/stale membership requires confirmation
        chat_type = str(conv_row["chat_type"] or "group")
        member_count = int(conv_row["member_count"] or 0)
        has_external = bool(conv_row["has_external_members"])
        roster_known = is_effective_roster_known(conv_row, now_ms=ts)
        requires_audience_confirm = (
            member_count > LARGE_AUDIENCE_THRESHOLD
            or has_external
            or (not roster_known and chat_type != "notes")
        )
        if requires_audience_confirm and not audience_confirmed:
            raise TeamsSendApprovalError(
                "E_AUDIENCE_CONFIRM_REQUIRED",
                "explicit confirmation required for large (>10), external-member, or unknown-roster conversation",
            )

        # Floor #9: Rate & duplicate body floors (anchored to COALESCE(approved_at_ms, created_at_ms))
        if check_rate_floor:
            global_recent = active_conn.execute(
                """
                SELECT COUNT(*) FROM teams_outbound
                 WHERE account_id = ?
                   AND status IN ('queued','sending','sent','unknown')
                   AND COALESCE(approved_at_ms, created_at_ms) >= ?
                """,
                (account_id, ts - RATE_WINDOW_MS),
            ).fetchone()[0]
            if int(global_recent) >= MAX_SENDS_PER_MINUTE_GLOBAL:
                raise TeamsSendApprovalError(
                    "E_RATE_LIMIT_EXCEEDED",
                    "global per-minute Teams send rate limit exceeded",
                    http_status=429,
                )

            conv_recent = active_conn.execute(
                """
                SELECT COUNT(*) FROM teams_outbound
                 WHERE account_id = ? AND conversation_id = ?
                   AND status IN ('queued','sending','sent','unknown')
                   AND COALESCE(approved_at_ms, created_at_ms) >= ?
                """,
                (account_id, conv_id, ts - RATE_WINDOW_MS),
            ).fetchone()[0]
            if int(conv_recent) >= MAX_SENDS_PER_MINUTE_CONV:
                raise TeamsSendApprovalError(
                    "E_CONVERSATION_RATE_LIMIT",
                    "per-conversation Teams send rate limit exceeded",
                    http_status=429,
                )

            dup_row = active_conn.execute(
                """
                SELECT 1 FROM teams_outbound
                 WHERE account_id = ? AND conversation_id = ?
                   AND body_markdown = ?
                   AND status IN ('queued','sending','sent','unknown')
                   AND COALESCE(approved_at_ms, created_at_ms) >= ?
                 LIMIT 1
                """,
                (account_id, conv_id, body_markdown, ts - DUPLICATE_WINDOW_MS),
            ).fetchone()
            if dup_row is not None:
                raise TeamsSendApprovalError(
                    "E_DUPLICATE_CONTENT",
                    "identical message recently sent to this conversation",
                    http_status=409,
                )

        # Floor #4: Cross-conversation exfiltration warning (union caller + proposal sources)
        norm_sources: set[str] = set()
        for src in (read_sources or ()):
            cs = canonical_conversation_id(str(src))
            if cs:
                norm_sources.add(cs)
        if prop is not None and prop["read_sources_json"]:
            try:
                parsed_sources = json.loads(str(prop["read_sources_json"]))
                if isinstance(parsed_sources, list):
                    for src in parsed_sources:
                        cs = canonical_conversation_id(str(src))
                        if cs:
                            norm_sources.add(cs)
            except (TypeError, ValueError):
                pass
        cross_warning = bool(norm_sources and any(s != conv_id for s in norm_sources))

        # Floor #6: URLs in body
        detected_urls = extract_urls(body_markdown)
        content_hash = hash_teams_outbound(
            conv_id, reply_root_id, quoted_message_id, body_markdown, mentions, attachments
        )
        return TeamsSecurityEvaluation(
            conversation_id=conv_id,
            conversation_name=str(conv_row["display_name"] or conv_row["topic"] or conv_id),
            chat_type=chat_type,
            member_count=member_count,
            has_external_members=has_external,
            requires_audience_confirm=requires_audience_confirm,
            cross_conversation_warning=cross_warning,
            detected_urls=detected_urls,
            resolved_mentions=resolved_mentions,
            content_hash=content_hash,
            roster_known=roster_known,
        )
    finally:
        if owns_conn:
            active_conn.close()


def verify_and_enqueue_teams_send(
    store: Any,
    *,
    account_id: str,
    conversation_id: str,
    reply_root_id: Optional[int] = None,
    quoted_message_id: Optional[int] = None,
    body_markdown: str,
    mentions: Sequence[Mapping[str, Any]] = (),
    attachments: Sequence[Mapping[str, Any]] = (),
    token: str,
    content_hash: str,
    idempotency_key: str,
    expires_at: int,
    origin: str = "agent",
    origin_run_id: Optional[str] = None,
    read_sources: Optional[Sequence[str]] = None,
    audience_confirmed: bool = False,
    cross_conversation_confirmed: bool = False,
    require_cross_conversation_confirm: bool = False,
    approval_context_hash: Optional[str] = None,
    proposed_outbound_id: Optional[str] = None,
    delay_seconds: int = 10,
    durable_quota_actor: Optional[str] = None,
    durable_quota_hourly_limit: Optional[int] = None,
    runtime_enabled: Optional[bool] = None,
    secret: Optional[str] = None,
    now_ms: Optional[int] = None,
) -> tuple[dict[str, Any], TeamsSecurityEvaluation]:
    """Single ``BEGIN IMMEDIATE`` transaction: HMAC + 10 Floors + durable quota + proposal claim + ledger + enqueue."""
    from src.teams.outbound import (  # noqa: PLC0415
        MAX_DELAY_SECONDS,
        TeamsOutboundError,
        _normalize_staged_attachments,
        _row_to_dict,
        generate_client_message_id,
    )

    if isinstance(store, TeamsDb):
        db = store
    elif hasattr(store, "db") and isinstance(store.db, TeamsDb):
        db = store.db
    else:
        db = TeamsDb(str(store))

    eff_secret = get_teams_approval_secret() if secret is None else secret
    conv_id = canonical_conversation_id(conversation_id)
    clamped_delay = max(0, min(int(delay_seconds), MAX_DELAY_SECONDS))
    try:
        norm_attachments = _normalize_staged_attachments(list(attachments), origin=origin)
    except TeamsOutboundError as exc:
        raise TeamsSendApprovalError(exc.code, exc.message, http_status=exc.http_status) from exc

    with db.transaction() as conn:
        commit_ts = int(time.time() * 1000) if now_ms is None else int(now_ms)

        if origin == "agent" and not approval_context_hash:
            raise TeamsSendApprovalError(
                "E_SEND_INVALID",
                "approvalContextHash is required for agent sends",
                http_status=400,
            )

        # Floor #2: HMAC + expiry + teams-v1 payload hash
        verify_teams_send_approval(
            token=token,
            content_hash=content_hash,
            idempotency_key=idempotency_key,
            expires_at=expires_at,
            conversation_id=conv_id,
            reply_root_id=reply_root_id,
            quoted_message_id=quoted_message_id,
            body_markdown=body_markdown,
            mentions=mentions,
            attachments=attachments,
            secret=eff_secret,
            now_ms=commit_ts,
            approval_context_hash=approval_context_hash,
        )

        # Runtime & active primary account binding
        _check_active_account_and_runtime(conn, account_id, runtime_enabled=runtime_enabled)

        # Floors #1, #4-#10 on the same writer connection
        evaluation = validate_security_floors(
            db,
            account_id=account_id,
            conversation_id=conv_id,
            reply_root_id=reply_root_id,
            quoted_message_id=quoted_message_id,
            body_markdown=body_markdown,
            mentions=mentions,
            attachments=attachments,
            origin=origin,
            read_sources=read_sources,
            audience_confirmed=audience_confirmed,
            proposed_outbound_id=proposed_outbound_id,
            check_rate_floor=True,
            now_ms=commit_ts,
            conn=conn,
        )

        if approval_context_hash:
            # Verify signed provenance/audience context against live DB state & merged sources
            ctx_sources: set[str] = set()
            for src in (read_sources or ()):
                cs = canonical_conversation_id(str(src))
                if cs:
                    ctx_sources.add(cs)
            if proposed_outbound_id:
                p_row = conn.execute(
                    "SELECT read_sources_json FROM teams_outbound WHERE outbound_id = ? AND account_id = ?",
                    (proposed_outbound_id, account_id),
                ).fetchone()
                if p_row is not None and p_row["read_sources_json"]:
                    try:
                        parsed_rs = json.loads(str(p_row["read_sources_json"]))
                        if isinstance(parsed_rs, list):
                            for src in parsed_rs:
                                cs = canonical_conversation_id(str(src))
                                if cs:
                                    ctx_sources.add(cs)
                    except (TypeError, ValueError):
                        pass
            expected_ctx_hash = hash_teams_approval_context(
                account_id=account_id,
                conversation_id=conv_id,
                read_sources=sorted(ctx_sources),
                requires_audience_confirm=evaluation.requires_audience_confirm,
                audience_confirmed=audience_confirmed,
                cross_conversation_warning=evaluation.cross_conversation_warning,
                cross_conversation_confirmed=cross_conversation_confirmed,
            )
            if not hmac.compare_digest(expected_ctx_hash, approval_context_hash):
                raise TeamsSendApprovalError(
                    "E_APPROVAL_CONTEXT_CHANGED",
                    "approved audience, account, or provenance context changed before send",
                    http_status=409,
                )

        if (
            require_cross_conversation_confirm
            and evaluation.cross_conversation_warning
            and not cross_conversation_confirmed
        ):
            raise TeamsSendApprovalError(
                "E_CROSS_CONVERSATION_CONFIRM_REQUIRED",
                "explicit cross_conversation_confirmed=true required when sending to a conversation not in read_sources",
                http_status=403,
            )

        # Immutable append-only hourly quota check in teams_mcp_quota_ledger (P1-04)
        if durable_quota_actor and durable_quota_hourly_limit is not None and durable_quota_hourly_limit > 0:
            hourly_used = conn.execute(
                """
                SELECT COUNT(*) FROM teams_mcp_quota_ledger
                 WHERE actor_key = ?
                   AND operation = 'teams_send_message'
                   AND reserved_at_ms >= ?
                """,
                (durable_quota_actor, commit_ts - 3_600_000),
            ).fetchone()[0]
            if int(hourly_used) >= int(durable_quota_hourly_limit):
                raise TeamsSendApprovalError(
                    "E_RATE_LIMIT_EXCEEDED",
                    f"hourly Teams send quota ({durable_quota_hourly_limit}) exceeded for {durable_quota_actor}",
                    http_status=429,
                )
            conn.execute(
                """
                INSERT INTO teams_mcp_quota_ledger (actor_key, operation, reserved_at_ms)
                VALUES (?, 'teams_send_message', ?)
                """,
                (durable_quota_actor, commit_ts),
            )

        # Atomically claim proposed_outbound_id before consuming ledger / inserting queued item
        if proposed_outbound_id:
            cur = conn.execute(
                """
                UPDATE teams_outbound
                   SET status = 'discarded', updated_at_ms = ?
                 WHERE outbound_id = ? AND account_id = ? AND status = 'proposed'
                """,
                (commit_ts, proposed_outbound_id, account_id),
            )
            if cur.rowcount != 1:
                raise TeamsSendApprovalError(
                    "E_INVALID_STATE",
                    f"proposed outbound {proposed_outbound_id} could not be claimed",
                    http_status=409,
                )

        # Atomic one-shot ledger claim
        try:
            conn.execute(
                """
                INSERT INTO teams_send_ledger (idempotency_key, content_hash, reserved_at_ms)
                VALUES (?, ?, ?)
                """,
                (idempotency_key, content_hash, commit_ts),
            )
        except sqlite3.IntegrityError as exc:
            raise TeamsSendApprovalError(
                "E_SEND_ALREADY_SENT",
                "this send was already submitted (idempotency replay)",
                http_status=409,
            ) from exc

        # Recompute commit_ts at insert time if now_ms was not fixed (+500ms commit/dispatch buffer for 10s undo)
        insert_ts = int(time.time() * 1000) if now_ms is None else int(now_ms)
        undo_buffer_ms = 500 if (clamped_delay >= 10 and now_ms is None) else 0
        send_at_ms = insert_ts + clamped_delay * 1000 + undo_buffer_ms
        outbound_id = str(uuid.uuid4())
        client_message_id = generate_client_message_id(insert_ts)
        mentions_json = json.dumps(
            evaluation.resolved_mentions, ensure_ascii=False, separators=(",", ":")
        )
        attachments_json = json.dumps(
            norm_attachments, ensure_ascii=False, separators=(",", ":")
        )

        # Merge read_sources (caller + proposed) so provenance is never lost on the queued row
        merged_rs: list[str] = []
        seen_rs: set[str] = set()
        for src in (read_sources or ()):
            cs = canonical_conversation_id(str(src))
            if cs and cs not in seen_rs:
                seen_rs.add(cs)
                merged_rs.append(cs)
        if proposed_outbound_id:
            prop_rs_row = conn.execute(
                "SELECT read_sources_json FROM teams_outbound WHERE outbound_id = ?",
                (proposed_outbound_id,),
            ).fetchone()
            if prop_rs_row is not None and prop_rs_row["read_sources_json"]:
                try:
                    parsed_rs = json.loads(str(prop_rs_row["read_sources_json"]))
                    if isinstance(parsed_rs, list):
                        for src in parsed_rs:
                            cs = canonical_conversation_id(str(src))
                            if cs and cs not in seen_rs:
                                seen_rs.add(cs)
                                merged_rs.append(cs)
                except (TypeError, ValueError):
                    pass
        read_sources_json = json.dumps(merged_rs, ensure_ascii=False, separators=(",", ":"))

        outbound_cols = {
            str(r["name"])
            for r in conn.execute("PRAGMA table_info(teams_outbound)").fetchall()
        }
        try:
            if "promoted_from_id" in outbound_cols:
                row = conn.execute(
                    """
                    INSERT INTO teams_outbound (
                        outbound_id, account_id, client_message_id, conversation_id,
                        reply_root_id, quoted_message_id, body_markdown,
                        mentions_json, attachments_json, origin, origin_run_id,
                        read_sources_json, content_hash, promoted_from_id,
                        approved_at_ms, send_at_ms, status, created_at_ms, updated_at_ms
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)
                    RETURNING *
                    """,
                    (
                        outbound_id,
                        account_id,
                        client_message_id,
                        conv_id,
                        int(reply_root_id) if reply_root_id is not None else None,
                        int(quoted_message_id) if quoted_message_id is not None else None,
                        str(body_markdown),
                        mentions_json,
                        attachments_json,
                        origin,
                        origin_run_id,
                        read_sources_json,
                        evaluation.content_hash,
                        proposed_outbound_id,
                        insert_ts,
                        send_at_ms,
                        insert_ts,
                        insert_ts,
                    ),
                ).fetchone()
            else:
                row = conn.execute(
                    """
                    INSERT INTO teams_outbound (
                        outbound_id, account_id, client_message_id, conversation_id,
                        reply_root_id, quoted_message_id, body_markdown,
                        mentions_json, attachments_json, origin, origin_run_id,
                        read_sources_json, content_hash,
                        approved_at_ms, send_at_ms, status, created_at_ms, updated_at_ms
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?)
                    RETURNING *
                    """,
                    (
                        outbound_id,
                        account_id,
                        client_message_id,
                        conv_id,
                        int(reply_root_id) if reply_root_id is not None else None,
                        int(quoted_message_id) if quoted_message_id is not None else None,
                        str(body_markdown),
                        mentions_json,
                        attachments_json,
                        origin,
                        origin_run_id,
                        read_sources_json,
                        evaluation.content_hash,
                        insert_ts,
                        send_at_ms,
                        insert_ts,
                        insert_ts,
                    ),
                ).fetchone()
        except sqlite3.IntegrityError as exc:
            raise TeamsSendApprovalError(
                "E_INVALID_STATE",
                "proposed outbound already promoted",
                http_status=409,
            ) from exc

        return_row = _row_to_dict(row)
    if clamped_delay > 0 and now_ms is None:
        post_commit_ms = int(time.time() * 1000)
        post_send_at = max(
            int(return_row["send_at_ms"]),
            post_commit_ms + clamped_delay * 1000 + 250,
        )
        if post_send_at != int(return_row["send_at_ms"]):
            with db.transaction() as post_conn:
                post_conn.execute(
                    "UPDATE teams_outbound SET send_at_ms = ? WHERE outbound_id = ? AND status = 'queued'",
                    (post_send_at, return_row["outbound_id"]),
                )
            return_row["send_at_ms"] = post_send_at
    return return_row, evaluation


def verify_and_reserve_teams_send(
    db_or_path: str | Path | TeamsDb,
    *,
    account_id: str,
    conversation_id: str,
    reply_root_id: Optional[int],
    quoted_message_id: Optional[int],
    body_markdown: str,
    mentions: Sequence[Mapping[str, Any]] = (),
    attachments: Sequence[Mapping[str, Any]] = (),
    token: str,
    content_hash: str,
    idempotency_key: str,
    expires_at: int,
    origin: str = "agent",
    read_sources: Optional[Sequence[str]] = None,
    audience_confirmed: bool = False,
    proposed_outbound_id: Optional[str] = None,
    secret: Optional[str] = None,
    now_ms: Optional[int] = None,
) -> TeamsSecurityEvaluation:
    """Run full HMAC + teams-v1 hash + all 10 Security Floors + atomic ``TeamsSendLedger.reserve``."""
    db = db_or_path if isinstance(db_or_path, TeamsDb) else TeamsDb(str(db_or_path))
    ts = int(time.time() * 1000) if now_ms is None else int(now_ms)
    eff_secret = get_teams_approval_secret() if secret is None else secret

    # Floor #2: HMAC + expiry + teams-v1 payload hash
    verify_teams_send_approval(
        token=token,
        content_hash=content_hash,
        idempotency_key=idempotency_key,
        expires_at=expires_at,
        conversation_id=conversation_id,
        reply_root_id=reply_root_id,
        quoted_message_id=quoted_message_id,
        body_markdown=body_markdown,
        mentions=mentions,
        attachments=attachments,
        secret=eff_secret,
        now_ms=ts,
    )

    with db.transaction() as conn:
        # Floors #1 (when proposed_outbound_id supplied) & #4-#10 (Floor #3 is UI card display)
        evaluation = validate_security_floors(
            db,
            account_id=account_id,
            conversation_id=conversation_id,
            reply_root_id=reply_root_id,
            quoted_message_id=quoted_message_id,
            body_markdown=body_markdown,
            mentions=mentions,
            attachments=attachments,
            origin=origin,
            read_sources=read_sources,
            audience_confirmed=audience_confirmed,
            proposed_outbound_id=proposed_outbound_id,
            check_rate_floor=True,
            now_ms=ts,
            conn=conn,
        )

        # Atomic one-shot ledger claim (Floor #10: zero bypass)
        try:
            conn.execute(
                """
                INSERT INTO teams_send_ledger (idempotency_key, content_hash, reserved_at_ms)
                VALUES (?, ?, ?)
                """,
                (idempotency_key, content_hash, ts),
            )
        except sqlite3.IntegrityError as exc:
            raise TeamsSendApprovalError(
                "E_SEND_ALREADY_SENT",
                "this send was already submitted (idempotency replay)",
                http_status=409,
            ) from exc
    return evaluation
