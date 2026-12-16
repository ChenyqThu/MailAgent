"""Teams outbound double-guard & 10 Structural Security Floors (Contract 2 §2.6, Review Q6).

Mirrors ``src/services/send_guard.py`` so Electron AI Gateway (TS) and Python
``serve-api`` produce byte-identical ``teams-v1`` content hashes and HMAC-SHA256
approval tokens, then enforce all 10 structural security floors before reserving
a one-shot key in ``teams_send_ledger``.
"""

from __future__ import annotations

import hashlib
import hmac
import os
import re
import sqlite3
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Mapping, Optional, Sequence

from loguru import logger

from src.teams.constants import TEAMS_OUTBOUND_CANONICAL_VERSION
from src.teams.db import TeamsDb
from src.teams.normalizer import canonical_conversation_id

FORBIDDEN_AGENT_MENTION_TYPES = frozenset(("everyone", "team", "channel"))
MAX_AGENT_MENTIONS = 10
LARGE_AUDIENCE_THRESHOLD = 10
RATE_WINDOW_MS = 60_000
MAX_SENDS_PER_MINUTE_GLOBAL = 10
MAX_SENDS_PER_MINUTE_CONV = 5
DUPLICATE_WINDOW_MS = 120_000

_URL_RE = re.compile(r"https?://[^\s<>\"'\)\]]+", re.IGNORECASE)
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
    content_hash: str, idempotency_key: str, expires_at: int
) -> str:
    return f"{content_hash}.{idempotency_key}.{int(expires_at)}"


def sign_teams_approval_token(
    secret: str, content_hash: str, idempotency_key: str, expires_at: int
) -> str:
    msg = teams_approval_signing_message(content_hash, idempotency_key, expires_at)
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
        secret, content_hash, idempotency_key, int(expires_at)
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

    # Floor #5 (part 1): Cap mentions & forbid @everyone/@team/@channel for agent origin
    if len(mentions) > MAX_AGENT_MENTIONS and origin == "agent":
        raise TeamsSendApprovalError(
            "E_MENTION_LIMIT_EXCEEDED",
            f"agent mentions capped at {MAX_AGENT_MENTIONS}",
            http_status=400,
        )

    conn = db.connect()
    try:
        conv_row = conn.execute(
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
        effective_read_sources = read_sources
        if proposed_outbound_id:
            prop = conn.execute(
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
            if effective_read_sources is None and prop["read_sources_json"]:
                import json

                try:
                    parsed_sources = json.loads(str(prop["read_sources_json"]))
                    if isinstance(parsed_sources, list):
                        effective_read_sources = [str(s) for s in parsed_sources if s]
                except (TypeError, ValueError):
                    effective_read_sources = None

        # Floor #5 (part 2): Validate mention types & targets against teams_conversation_member
        member_rows = conn.execute(
            "SELECT mri, display_name FROM teams_conversation_member "
            "WHERE account_id = ? AND conversation_id = ?",
            (account_id, conv_id),
        ).fetchall()
        member_map = {str(r["mri"]).lower(): (r["display_name"] or r["mri"]) for r in member_rows}
        resolved_mentions: list[dict[str, Any]] = []
        for m in mentions:
            mtype, mri, display = _extract_mention_fields(m)
            if origin == "agent" and mtype in FORBIDDEN_AGENT_MENTION_TYPES:
                raise TeamsSendApprovalError(
                    "E_AGENT_MENTION_FORBIDDEN",
                    f"agent messages cannot use @{mtype} mentions",
                )
            if mtype in ("person", "bot"):
                if not mri or (origin == "agent" and mri not in member_map):
                    raise TeamsSendApprovalError(
                        "E_MENTION_NOT_MEMBER",
                        f"mention target {mri!r} is not a member of {conv_id}",
                    )
            resolved_mentions.append(
                {
                    "mentionType": mtype,
                    "mri": mri,
                    "displayName": member_map.get(mri, display),
                }
            )

        # Floor #8: Large (>10) or external-member audience confirmation
        member_count = int(conv_row["member_count"] or 0)
        has_external = bool(conv_row["has_external_members"])
        requires_audience_confirm = member_count > LARGE_AUDIENCE_THRESHOLD or has_external
        if requires_audience_confirm and not audience_confirmed:
            raise TeamsSendApprovalError(
                "E_AUDIENCE_CONFIRM_REQUIRED",
                "explicit confirmation required for large (>10) or external-member conversation",
            )

        # Floor #9: Rate & duplicate body floors
        if check_rate_floor:
            global_recent = conn.execute(
                """
                SELECT COUNT(*) FROM teams_outbound
                 WHERE account_id = ?
                   AND status IN ('queued','sending','sent','unknown')
                   AND created_at_ms >= ?
                """,
                (account_id, ts - RATE_WINDOW_MS),
            ).fetchone()[0]
            if int(global_recent) >= MAX_SENDS_PER_MINUTE_GLOBAL:
                raise TeamsSendApprovalError(
                    "E_RATE_LIMIT_EXCEEDED",
                    "global per-minute Teams send rate limit exceeded",
                    http_status=429,
                )

            conv_recent = conn.execute(
                """
                SELECT COUNT(*) FROM teams_outbound
                 WHERE account_id = ? AND conversation_id = ?
                   AND status IN ('queued','sending','sent','unknown')
                   AND created_at_ms >= ?
                """,
                (account_id, conv_id, ts - RATE_WINDOW_MS),
            ).fetchone()[0]
            if int(conv_recent) >= MAX_SENDS_PER_MINUTE_CONV:
                raise TeamsSendApprovalError(
                    "E_CONVERSATION_RATE_LIMIT",
                    "per-conversation Teams send rate limit exceeded",
                    http_status=429,
                )

            dup_row = conn.execute(
                """
                SELECT 1 FROM teams_outbound
                 WHERE account_id = ? AND conversation_id = ?
                   AND body_markdown = ?
                   AND status IN ('queued','sending','sent','unknown')
                   AND created_at_ms >= ?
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

        # Floor #4: Cross-conversation exfiltration warning
        cross_warning = False
        if effective_read_sources is not None:
            norm_sources = {canonical_conversation_id(s) for s in effective_read_sources if s}
            if norm_sources and conv_id not in norm_sources:
                cross_warning = True

        # Floor #6: URLs in body
        detected_urls = extract_urls(body_markdown)
        content_hash = hash_teams_outbound(
            conv_id, reply_root_id, quoted_message_id, body_markdown, mentions, attachments
        )
        return TeamsSecurityEvaluation(
            conversation_id=conv_id,
            conversation_name=str(conv_row["display_name"] or conv_row["topic"] or conv_id),
            chat_type=str(conv_row["chat_type"]),
            member_count=member_count,
            has_external_members=has_external,
            requires_audience_confirm=requires_audience_confirm,
            cross_conversation_warning=cross_warning,
            detected_urls=detected_urls,
            resolved_mentions=resolved_mentions,
            content_hash=content_hash,
        )
    finally:
        conn.close()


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
    )

    # Atomic one-shot ledger claim (Floor #10: zero bypass)
    TeamsSendLedger(db).reserve(idempotency_key, content_hash, now_ms=ts)
    return evaluation
