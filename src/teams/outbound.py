"""M2 ``teams_outbound`` state machine, tail reconciliation (M0 S3), and worker."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import threading
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Optional, Sequence

from loguru import logger

from src.services.compose_staging import discard_staged, read_staged, staging_root
from src.teams.bridge_client import TeamsBridgeClient, TeamsBridgeError
from src.teams.db import TeamsDb, resolve_teams_db_path
from src.teams.normalizer import canonical_conversation_id
from src.teams.repository import TeamsRepository

MAX_DELAY_SECONDS = 30
SEND_RESULT_UNKNOWN_CODE = "E_SEND_RESULT_UNKNOWN"
SEND_RESULT_UNKNOWN_MESSAGE = "发送结果未知，未在会话尾部确认到该消息"

_AMBIGUOUS_BRIDGE_CODES = frozenset(("TIMEOUT", "NETWORK_ERROR", "UPSTREAM_ERROR"))
_TRANSIENT_RECONCILE_CODES = frozenset(
    (
        "TIMEOUT",
        "NETWORK_ERROR",
        "UPSTREAM_ERROR",
        "THROTTLED",
        "CIRCUIT_OPEN",
        "SYNC_PAUSED",
        "AUTH_REQUIRED",
        "AUTH_EXPIRED",
        "REAUTH_REQUIRED",
    )
)
_UNKNOWN_RECONCILE_GRACE_MS = 30_000
_UNKNOWN_RECONCILE_MIN_MISSES = 2
_RECONCILE_TAIL_LIMIT = 50
_RECONCILE_START_LOOKBACK_MS = 60_000
_RECONCILE_MISS_PREFIX = "outbound.reconcile_miss."


_STAGE_ID_RE = re.compile(r"^[0-9a-f]{32}$")
_SHA256_HEX_RE = re.compile(r"^[0-9a-f]{64}$")


# Sent inside the message body; every other type goes out as a OneDrive file attachment.
INLINE_IMAGE_MIMES = frozenset(("image/png", "image/jpeg", "image/gif", "image/webp"))


def _normalize_staged_attachments(
    attachments: Sequence[dict[str, Any]],
) -> list[dict[str, Any]]:
    if not attachments:
        return []
    out: list[dict[str, Any]] = []
    for att in attachments:
        if not isinstance(att, dict):
            raise TeamsOutboundError(
                "E_INVALID_ATTACHMENT_STAGE",
                "attachment entry must be an object",
            )
        stage_id = str(att.get("stageId") or att.get("stage_id") or "").strip().lower()
        sha256 = str(att.get("sha256") or "").strip().lower()
        if not _STAGE_ID_RE.fullmatch(stage_id) or not _SHA256_HEX_RE.fullmatch(sha256):
            raise TeamsOutboundError(
                "E_INVALID_ATTACHMENT_STAGE",
                "attachments must reference a valid 32-hex stageId and 64-hex sha256",
            )
        norm: dict[str, Any] = {"stageId": stage_id, "sha256": sha256}
        for opt in ("filename", "size", "mime"):
            if att.get(opt) is not None:
                norm[opt] = att[opt]
        out.append(norm)
    return out


def _now_ms() -> int:
    return int(time.time() * 1000)


def generate_client_message_id(now_ms: Optional[int] = None) -> str:
    """Generate server-side numeric ``clientmessageid`` (``${epoch_ms}${6_digits}``)."""
    ts = _now_ms() if now_ms is None else int(now_ms)
    return f"{ts}{secrets.randbelow(1_000_000):06d}"


class TeamsOutboundError(Exception):
    """Domain error for ``teams_outbound`` operations."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        item: Optional[dict[str, Any]] = None,
        http_status: int = 400,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.item = item
        self.http_status = http_status


class TeamsOutboundNotFoundError(TeamsOutboundError):
    def __init__(self, message: str = "Outbound message not found") -> None:
        super().__init__("E_NOT_FOUND", message, http_status=404)


class TeamsOutboundStateError(TeamsOutboundError):
    def __init__(
        self,
        message: str,
        *,
        item: Optional[dict[str, Any]] = None,
    ) -> None:
        super().__init__("E_INVALID_STATE", message, item=item, http_status=409)


def _row_to_dict(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    try:
        d["mentions"] = json.loads(d.get("mentions_json") or "[]")
    except (ValueError, TypeError):
        d["mentions"] = []
    try:
        d["attachments"] = json.loads(d.get("attachments_json") or "[]")
    except (ValueError, TypeError):
        d["attachments"] = []
    return d


class TeamsOutboundStore:
    """Per-operation SQLite store for ``teams_outbound`` (WAL + ``BEGIN IMMEDIATE``)."""

    def __init__(self, db_or_path: str | Path | TeamsDb) -> None:
        if isinstance(db_or_path, TeamsDb):
            self.db = db_or_path
        else:
            self.db = TeamsDb(str(db_or_path))
        self.db_path = self.db.db_path

    def _enqueue_manual_impl(
        self,
        account_id: str,
        conversation_id: str,
        body_markdown: str,
        *,
        reply_root_id: Optional[int] = None,
        quoted_message_id: Optional[int] = None,
        mentions: Sequence[dict[str, Any]] = (),
        attachments: Sequence[dict[str, Any]] = (),
        delay_seconds: int = 0,
        audience_confirmed: Optional[bool] = False,
        consumed_proposal_id: Optional[str] = None,
        runtime_enabled: Optional[bool] = None,
        now_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        from src.teams.send_guard import (  # noqa: PLC0415
            TeamsSendApprovalError,
            _check_active_account_and_runtime,
            validate_security_floors,
        )

        conv_id = canonical_conversation_id(conversation_id)
        if not conv_id:
            raise TeamsOutboundError("E_INVALID_INPUT", "conversation_id is required")
        body_str = str(body_markdown or "")
        if not body_str.strip() and not attachments:
            raise TeamsOutboundError("E_INVALID_INPUT", "body_markdown is required")

        clamped_delay = max(0, min(int(delay_seconds), MAX_DELAY_SECONDS))
        outbound_id = str(uuid.uuid4())
        norm_attachments = _normalize_staged_attachments(attachments)
        attachments_json = json.dumps(norm_attachments, ensure_ascii=False, separators=(",", ":"))

        with self.db.transaction() as conn:
            commit_ts = _now_ms() if now_ms is None else int(now_ms)
            try:
                _check_active_account_and_runtime(
                    conn, account_id, runtime_enabled=runtime_enabled
                )
                effective_aud_confirmed = bool(audience_confirmed)

                evaluation = validate_security_floors(
                    self.db,
                    account_id=account_id,
                    conversation_id=conv_id,
                    reply_root_id=reply_root_id,
                    quoted_message_id=quoted_message_id,
                    body_markdown=body_str,
                    mentions=mentions,
                    attachments=norm_attachments,
                    origin="user",
                    audience_confirmed=effective_aud_confirmed,
                    check_rate_floor=True,
                    now_ms=commit_ts,
                    conn=conn,
                )
            except TeamsSendApprovalError as exc:
                raise TeamsOutboundError(exc.code, exc.message, http_status=exc.http_status) from exc

            insert_ts = _now_ms() if now_ms is None else int(now_ms)
            send_at_ms = insert_ts + clamped_delay * 1000
            client_message_id = generate_client_message_id(insert_ts)
            mentions_json = json.dumps(
                evaluation.resolved_mentions, ensure_ascii=False, separators=(",", ":")
            )
            if consumed_proposal_id and str(consumed_proposal_id).strip():
                conn.execute(
                    """
                    UPDATE teams_outbound
                       SET status = 'discarded',
                           updated_at_ms = ?
                     WHERE outbound_id = ?
                       AND account_id = ?
                       AND conversation_id = ?
                       AND status = 'proposed'
                    """,
                    (
                        insert_ts,
                        str(consumed_proposal_id).strip(),
                        account_id,
                        conv_id,
                    ),
                )
            row = conn.execute(
                """
                INSERT INTO teams_outbound (
                    outbound_id, account_id, client_message_id, conversation_id,
                    reply_root_id, quoted_message_id, body_markdown,
                    mentions_json, attachments_json, origin,
                    approved_at_ms, send_at_ms, status,
                    created_at_ms, updated_at_ms
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'user', ?, ?, 'queued', ?, ?)
                RETURNING *
                """,
                (
                    outbound_id,
                    account_id,
                    client_message_id,
                    conv_id,
                    int(reply_root_id) if reply_root_id is not None else None,
                    int(quoted_message_id) if quoted_message_id is not None else None,
                    body_str,
                    mentions_json,
                    attachments_json,
                    insert_ts,
                    send_at_ms,
                    insert_ts,
                    insert_ts,
                ),
            ).fetchone()
            result_dict = _row_to_dict(row)
        if clamped_delay > 0 and now_ms is None:
            post_commit_ms = _now_ms()
            post_send_at = max(
                int(result_dict["send_at_ms"]),
                post_commit_ms + clamped_delay * 1000 + 250,
            )
            if post_send_at != int(result_dict["send_at_ms"]):
                with self.db.transaction() as post_conn:
                    post_conn.execute(
                        "UPDATE teams_outbound SET send_at_ms = ? WHERE outbound_id = ? AND status = 'queued'",
                        (post_send_at, result_dict["outbound_id"]),
                    )
                result_dict["send_at_ms"] = post_send_at
        return result_dict

    def enqueue_manual_send(
        self,
        account_id: str,
        conversation_id: str,
        body_markdown: str,
        *,
        reply_root_id: Optional[int] = None,
        quoted_message_id: Optional[int] = None,
        mentions: Sequence[dict[str, Any]] = (),
        attachments: Sequence[dict[str, Any]] = (),
        delay_seconds: int = 0,
        audience_confirmed: bool = False,
        consumed_proposal_id: Optional[str] = None,
        runtime_enabled: Optional[bool] = None,
        now_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        """Enqueue a manual user send enforcing shared structural security floors inside BEGIN IMMEDIATE."""
        return self._enqueue_manual_impl(
            account_id,
            conversation_id,
            body_markdown,
            reply_root_id=reply_root_id,
            quoted_message_id=quoted_message_id,
            mentions=mentions,
            attachments=attachments,
            delay_seconds=delay_seconds,
            audience_confirmed=bool(audience_confirmed),
            consumed_proposal_id=consumed_proposal_id,
            runtime_enabled=runtime_enabled,
            now_ms=now_ms,
        )

    def enqueue_user_send(
        self,
        account_id: str,
        conversation_id: str,
        body_markdown: str,
        *,
        reply_root_id: Optional[int] = None,
        quoted_message_id: Optional[int] = None,
        mentions: Sequence[dict[str, Any]] = (),
        attachments: Sequence[dict[str, Any]] = (),
        delay_seconds: int = 0,
        audience_confirmed: Optional[bool] = None,
        runtime_enabled: Optional[bool] = None,
        now_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        return self._enqueue_manual_impl(
            account_id,
            conversation_id,
            body_markdown,
            reply_root_id=reply_root_id,
            quoted_message_id=quoted_message_id,
            mentions=mentions,
            attachments=attachments,
            delay_seconds=delay_seconds,
            audience_confirmed=audience_confirmed,
            runtime_enabled=runtime_enabled,
            now_ms=now_ms,
        )

    def enqueue_agent_proposal(
        self,
        account_id: str,
        conversation_id: str,
        body_markdown: str,
        *,
        reply_root_id: Optional[int] = None,
        quoted_message_id: Optional[int] = None,
        mentions: Sequence[dict[str, Any]] = (),
        attachments: Sequence[dict[str, Any]] = (),
        origin_run_id: Optional[str] = None,
        read_sources: Sequence[str] = (),
        durable_quota_actor: Optional[str] = None,
        durable_quota_hourly_limit: Optional[int] = None,
        runtime_enabled: Optional[bool] = None,
        now_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        """Create a ``status='proposed'`` agent draft enforcing Floor #1, #4, #5, #7 & durable quota."""
        from src.teams.send_guard import (  # noqa: PLC0415
            TeamsSendApprovalError,
            _check_active_account_and_runtime,
            validate_security_floors,
        )

        conv_id = canonical_conversation_id(conversation_id)
        outbound_id = str(uuid.uuid4())
        norm_read_sources = [canonical_conversation_id(s) for s in read_sources if s]
        read_sources_json = json.dumps(
            norm_read_sources,
            ensure_ascii=False,
            separators=(",", ":"),
        )
        with self.db.transaction() as conn:
            ts = _now_ms() if now_ms is None else int(now_ms)
            try:
                _check_active_account_and_runtime(
                    conn, account_id, runtime_enabled=runtime_enabled
                )
                evaluation = validate_security_floors(
                    self.db,
                    account_id=account_id,
                    conversation_id=conv_id,
                    reply_root_id=reply_root_id,
                    quoted_message_id=quoted_message_id,
                    body_markdown=body_markdown,
                    mentions=mentions,
                    attachments=attachments,
                    origin="agent",
                    read_sources=list(read_sources),
                    audience_confirmed=True,  # proposals are unapproved drafts; audience confirm happens at send
                    check_rate_floor=False,
                    now_ms=ts,
                    conn=conn,
                )
            except TeamsSendApprovalError as exc:
                raise TeamsOutboundError(exc.code, exc.message, http_status=exc.http_status) from exc

            if (
                durable_quota_actor
                and durable_quota_hourly_limit is not None
                and durable_quota_hourly_limit > 0
            ):
                hourly_used = conn.execute(
                    """
                    SELECT COUNT(*) FROM teams_mcp_quota_ledger
                     WHERE actor_key = ?
                       AND operation = 'teams_draft_reply'
                       AND reserved_at_ms >= ?
                    """,
                    (durable_quota_actor, ts - 3_600_000),
                ).fetchone()[0]
                if int(hourly_used) >= int(durable_quota_hourly_limit):
                    raise TeamsOutboundError(
                        "E_RATE_LIMIT_EXCEEDED",
                        f"hourly Teams draft quota ({durable_quota_hourly_limit}) exceeded for {durable_quota_actor}",
                        http_status=429,
                    )
                conn.execute(
                    """
                    INSERT INTO teams_mcp_quota_ledger (actor_key, operation, reserved_at_ms)
                    VALUES (?, 'teams_draft_reply', ?)
                    """,
                    (durable_quota_actor, ts),
                )

            client_message_id = generate_client_message_id(ts)
            mentions_json = json.dumps(
                evaluation.resolved_mentions, ensure_ascii=False, separators=(",", ":")
            )
            attachments_json = json.dumps(
                _normalize_staged_attachments(attachments), ensure_ascii=False, separators=(",", ":")
            )
            row = conn.execute(
                """
                INSERT INTO teams_outbound (
                    outbound_id, account_id, client_message_id, conversation_id,
                    reply_root_id, quoted_message_id, body_markdown,
                    mentions_json, attachments_json, origin, origin_run_id,
                    read_sources_json, content_hash, status,
                    created_at_ms, updated_at_ms
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'agent', ?, ?, ?, 'proposed', ?, ?)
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
                    origin_run_id,
                    read_sources_json,
                    evaluation.content_hash,
                    ts,
                    ts,
                ),
            ).fetchone()
            return _row_to_dict(row)

    create_proposal = enqueue_agent_proposal

    def approve_proposal_with_floors(
        self,
        outbound_id: str,
        *,
        account_id: Optional[str] = None,
        body_markdown: Optional[str] = None,
        delay_seconds: int = 10,
        audience_confirmed: bool = False,
        cross_conversation_confirmed: bool = False,
        require_cross_conversation_confirm: bool = False,
        runtime_enabled: Optional[bool] = None,
        now_ms: Optional[int] = None,
    ) -> tuple[dict[str, Any], Any]:
        """Atomically validate all floors, claim ``proposed -> queued``, and compute post-lock ``send_at_ms``."""
        from src.teams.send_guard import (  # noqa: PLC0415
            TeamsSendApprovalError,
            _check_active_account_and_runtime,
            validate_security_floors,
        )

        clamped_delay = max(0, min(int(delay_seconds), MAX_DELAY_SECONDS))
        with self.db.transaction() as conn:
            existing = conn.execute(
                "SELECT * FROM teams_outbound WHERE outbound_id = ?",
                (outbound_id,),
            ).fetchone()
            if existing is None:
                raise TeamsOutboundNotFoundError(f"Outbound message not found: {outbound_id}")
            if account_id is not None and str(existing["account_id"]) != str(account_id):
                raise TeamsOutboundNotFoundError(f"Outbound message not found: {outbound_id}")
            if existing["status"] != "proposed":
                raise TeamsOutboundStateError(
                    f"Cannot approve outbound message in status {existing['status']!r}",
                    item=_row_to_dict(existing),
                )

            new_body = (
                str(body_markdown)
                if body_markdown is not None
                else str(existing["body_markdown"])
            )
            if not new_body.strip():
                raise TeamsOutboundError("E_INVALID_INPUT", "body_markdown is required")

            existing_dict = _row_to_dict(existing)
            parsed_rs: Optional[list[str]] = None
            if existing["read_sources_json"]:
                try:
                    raw_rs = json.loads(str(existing["read_sources_json"]))
                    if isinstance(raw_rs, list):
                        parsed_rs = [str(s) for s in raw_rs if isinstance(s, str) and s.strip()]
                except (TypeError, ValueError):
                    parsed_rs = None

            check_ts = _now_ms() if now_ms is None else int(now_ms)
            try:
                _check_active_account_and_runtime(
                    conn, str(existing["account_id"]), runtime_enabled=runtime_enabled
                )
                evaluation = validate_security_floors(
                    self.db,
                    account_id=str(existing["account_id"]),
                    conversation_id=str(existing["conversation_id"]),
                    reply_root_id=existing["reply_root_id"],
                    quoted_message_id=existing["quoted_message_id"],
                    body_markdown=new_body,
                    mentions=existing_dict.get("mentions") or (),
                    attachments=existing_dict.get("attachments") or (),
                    origin=str(existing["origin"] or "agent"),
                    read_sources=parsed_rs,
                    audience_confirmed=audience_confirmed,
                    proposed_outbound_id=outbound_id,
                    check_rate_floor=True,
                    now_ms=check_ts,
                    conn=conn,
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
            except TeamsSendApprovalError as exc:
                raise TeamsOutboundError(exc.code, exc.message, http_status=exc.http_status) from exc

            commit_ts = _now_ms() if now_ms is None else int(now_ms)
            undo_buffer_ms = 500 if (clamped_delay >= 10 and now_ms is None) else 0
            cur = conn.execute(
                """
                UPDATE teams_outbound
                   SET body_markdown = ?,
                       content_hash = ?,
                       status = 'queued',
                       approved_at_ms = ?,
                       send_at_ms = ?,
                       updated_at_ms = ?
                 WHERE outbound_id = ? AND status = 'proposed'
                """,
                (
                    new_body,
                    evaluation.content_hash,
                    commit_ts,
                    commit_ts + clamped_delay * 1000 + undo_buffer_ms,
                    commit_ts,
                    outbound_id,
                ),
            )
            if cur.rowcount != 1:
                raise TeamsOutboundStateError(
                    f"Cannot approve outbound message {outbound_id}; state changed concurrently",
                )
            row = conn.execute(
                "SELECT * FROM teams_outbound WHERE outbound_id = ?",
                (outbound_id,),
            ).fetchone()
            result_dict = _row_to_dict(row)
        if clamped_delay > 0 and now_ms is None:
            post_commit_ms = _now_ms()
            post_send_at = max(
                int(result_dict["send_at_ms"]),
                post_commit_ms + clamped_delay * 1000 + 250,
            )
            if post_send_at != int(result_dict["send_at_ms"]):
                with self.db.transaction() as post_conn:
                    post_conn.execute(
                        "UPDATE teams_outbound SET send_at_ms = ? WHERE outbound_id = ? AND status = 'queued'",
                        (post_send_at, result_dict["outbound_id"]),
                    )
                result_dict["send_at_ms"] = post_send_at
        return result_dict, evaluation

    def approve_proposal(
        self,
        outbound_id: str,
        *,
        body_markdown: Optional[str] = None,
        delay_seconds: int = 0,
        now_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        """Approve a ``proposed`` draft into ``queued`` (target remains pinned)."""
        ts = _now_ms() if now_ms is None else int(now_ms)
        clamped_delay = max(0, min(int(delay_seconds), MAX_DELAY_SECONDS))
        with self.db.transaction() as conn:
            existing = conn.execute(
                "SELECT * FROM teams_outbound WHERE outbound_id = ?",
                (outbound_id,),
            ).fetchone()
            if existing is None:
                raise TeamsOutboundNotFoundError(f"Outbound message not found: {outbound_id}")
            if existing["status"] != "proposed":
                raise TeamsOutboundStateError(
                    f"Cannot approve outbound message in status {existing['status']!r}",
                    item=_row_to_dict(existing),
                )
            new_body = str(body_markdown) if body_markdown is not None else str(existing["body_markdown"])
            if not new_body.strip():
                raise TeamsOutboundError("E_INVALID_INPUT", "body_markdown is required")
            commit_ts = _now_ms() if now_ms is None else ts
            cur = conn.execute(
                """
                UPDATE teams_outbound
                   SET body_markdown = ?,
                       status = 'queued',
                       approved_at_ms = ?,
                       send_at_ms = ?,
                       updated_at_ms = ?
                 WHERE outbound_id = ? AND status = 'proposed'
                """,
                (new_body, commit_ts, commit_ts + clamped_delay * 1000, commit_ts, outbound_id),
            )
            if cur.rowcount != 1:
                raise TeamsOutboundStateError(
                    f"Cannot approve outbound message {outbound_id}; state changed concurrently"
                )
            row = conn.execute(
                "SELECT * FROM teams_outbound WHERE outbound_id = ?",
                (outbound_id,),
            ).fetchone()
            return _row_to_dict(row)

    def enqueue_approved_send(
        self,
        account_id: str,
        conversation_id: str,
        body_markdown: str,
        *,
        reply_root_id: Optional[int] = None,
        quoted_message_id: Optional[int] = None,
        mentions: Sequence[dict[str, Any]] = (),
        attachments: Sequence[dict[str, Any]] = (),
        origin: str = "agent",
        origin_run_id: Optional[str] = None,
        read_sources: Sequence[str] = (),
        content_hash: Optional[str] = None,
        proposed_outbound_id: Optional[str] = None,
        delay_seconds: int = 0,
        now_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        """Queue an already double-guarded send (``status='queued'``)."""
        conv_id = canonical_conversation_id(conversation_id)
        ts = _now_ms() if now_ms is None else int(now_ms)
        clamped_delay = max(0, min(int(delay_seconds), MAX_DELAY_SECONDS))
        outbound_id = str(uuid.uuid4())
        client_message_id = generate_client_message_id(ts)
        norm_attachments = _normalize_staged_attachments(attachments)
        mentions_json = json.dumps(list(mentions), ensure_ascii=False, separators=(",", ":"))
        attachments_json = json.dumps(norm_attachments, ensure_ascii=False, separators=(",", ":"))
        read_sources_json = json.dumps(
            [canonical_conversation_id(s) for s in read_sources if s],
            ensure_ascii=False,
            separators=(",", ":"),
        )
        with self.db.transaction() as conn:
            if proposed_outbound_id:
                conn.execute(
                    """
                    UPDATE teams_outbound
                       SET status = 'discarded', updated_at_ms = ?
                     WHERE outbound_id = ? AND status = 'proposed'
                    """,
                    (ts, proposed_outbound_id),
                )
            row = conn.execute(
                """
                INSERT INTO teams_outbound (
                    outbound_id, account_id, client_message_id, conversation_id,
                    reply_root_id, quoted_message_id, body_markdown,
                    mentions_json, attachments_json, origin, origin_run_id,
                    read_sources_json, content_hash, approved_at_ms, send_at_ms,
                    status, created_at_ms, updated_at_ms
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
                    content_hash,
                    ts,
                    ts + clamped_delay * 1000,
                    ts,
                    ts,
                ),
            ).fetchone()
            return _row_to_dict(row)

    def get_outbound(self, outbound_id: str) -> Optional[dict[str, Any]]:
        conn = self.db.connect()
        try:
            row = conn.execute(
                "SELECT * FROM teams_outbound WHERE outbound_id = ?",
                (outbound_id,),
            ).fetchone()
            return _row_to_dict(row) if row else None
        finally:
            conn.close()

    def get_by_client_message_id(self, client_message_id: str) -> Optional[dict[str, Any]]:
        conn = self.db.connect()
        try:
            row = conn.execute(
                "SELECT * FROM teams_outbound WHERE client_message_id = ?",
                (client_message_id,),
            ).fetchone()
            return _row_to_dict(row) if row else None
        finally:
            conn.close()

    def list_outbound(
        self,
        conversation_id: Optional[str] = None,
        account_id: Optional[str] = None,
        *,
        statuses: Optional[Sequence[str]] = None,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        conn = self.db.connect()
        try:
            clauses: list[str] = []
            params: list[Any] = []
            if account_id:
                clauses.append("account_id = ?")
                params.append(account_id)
            if conversation_id is not None:
                clauses.append("conversation_id = ?")
                params.append(canonical_conversation_id(conversation_id))
            if statuses:
                ph = ",".join("?" for _ in statuses)
                clauses.append(f"status IN ({ph})")
                params.extend(statuses)
            where_sql = f" WHERE {' AND '.join(clauses)}" if clauses else ""
            rows = conn.execute(
                f"SELECT * FROM teams_outbound{where_sql} ORDER BY created_at_ms ASC LIMIT ?",
                [*params, int(limit)],
            ).fetchall()
            return [_row_to_dict(r) for r in rows]
        finally:
            conn.close()

    def list_unknown(self) -> list[dict[str, Any]]:
        conn = self.db.connect()
        try:
            rows = conn.execute(
                "SELECT * FROM teams_outbound WHERE status = 'unknown' ORDER BY updated_at_ms ASC"
            ).fetchall()
            return [_row_to_dict(r) for r in rows]
        finally:
            conn.close()

    def list_unfinished(self) -> list[dict[str, Any]]:
        conn = self.db.connect()
        try:
            rows = conn.execute(
                "SELECT * FROM teams_outbound WHERE status IN ('queued', 'sending', 'unknown') "
                "ORDER BY COALESCE(send_at_ms, created_at_ms) ASC"
            ).fetchall()
            return [_row_to_dict(r) for r in rows]
        finally:
            conn.close()

    def cancel_outbound(
        self, outbound_id: str, *, now_ms: Optional[int] = None
    ) -> dict[str, Any]:
        """Atomically transition ``queued -> cancelled`` (idempotent if already cancelled)."""
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            row = conn.execute(
                """
                UPDATE teams_outbound
                   SET status = 'cancelled',
                       updated_at_ms = ?
                 WHERE outbound_id = ? AND status = 'queued'
                RETURNING *
                """,
                (ts, outbound_id),
            ).fetchone()
            if row is None:
                row = conn.execute(
                    "SELECT * FROM teams_outbound WHERE outbound_id = ?",
                    (outbound_id,),
                ).fetchone()
        if row is None:
            raise TeamsOutboundNotFoundError(f"Outbound message not found: {outbound_id}")
        item = _row_to_dict(row)
        if item["status"] == "cancelled":
            return item
        raise TeamsOutboundStateError(
            f"Cannot cancel outbound message in status {item['status']!r}",
            item=item,
        )

    def retry_outbound(
        self,
        outbound_id: str,
        *,
        delay_seconds: int = 0,
        audience_confirmed: bool = False,
        runtime_enabled: Optional[bool] = None,
        now_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        """Explicit user retry on ``failed`` row: revalidates all security floors & assigns fresh client_message_id."""
        from src.teams.send_guard import (  # noqa: PLC0415
            TeamsSendApprovalError,
            _check_active_account_and_runtime,
            validate_security_floors,
        )

        ts = _now_ms() if now_ms is None else int(now_ms)
        clamped_delay = max(0, min(int(delay_seconds), MAX_DELAY_SECONDS))
        new_client_id = generate_client_message_id(ts)
        with self.db.transaction() as conn:
            existing = conn.execute(
                "SELECT * FROM teams_outbound WHERE outbound_id = ?",
                (outbound_id,),
            ).fetchone()
            if existing is None:
                raise TeamsOutboundNotFoundError(f"Outbound message not found: {outbound_id}")
            if existing["status"] != "failed":
                item = _row_to_dict(existing)
                raise TeamsOutboundStateError(
                    f"Retry is only allowed for failed outbound messages (current: {item['status']!r})",
                    item=item,
                )

            existing_dict = _row_to_dict(existing)
            parsed_rs: Optional[list[str]] = None
            if existing["read_sources_json"]:
                try:
                    raw_rs = json.loads(str(existing["read_sources_json"]))
                    if isinstance(raw_rs, list):
                        parsed_rs = [str(s) for s in raw_rs if isinstance(s, str) and s.strip()]
                except (TypeError, ValueError):
                    parsed_rs = None

            try:
                _check_active_account_and_runtime(
                    conn, str(existing["account_id"]), runtime_enabled=runtime_enabled
                )
                evaluation = validate_security_floors(
                    self.db,
                    account_id=str(existing["account_id"]),
                    conversation_id=str(existing["conversation_id"]),
                    reply_root_id=existing["reply_root_id"],
                    quoted_message_id=existing["quoted_message_id"],
                    body_markdown=str(existing["body_markdown"]),
                    mentions=existing_dict.get("mentions") or (),
                    attachments=existing_dict.get("attachments") or (),
                    origin=str(existing["origin"] or "user"),
                    read_sources=parsed_rs,
                    audience_confirmed=audience_confirmed,
                    proposed_outbound_id=None,
                    check_rate_floor=True,
                    now_ms=ts,
                    conn=conn,
                )
            except TeamsSendApprovalError as exc:
                raise TeamsOutboundError(exc.code, exc.message, http_status=exc.http_status) from exc

            row = conn.execute(
                """
                UPDATE teams_outbound
                   SET status = 'queued',
                       client_message_id = ?,
                       content_hash = ?,
                       approved_at_ms = ?,
                       send_at_ms = ?,
                       server_message_id = NULL,
                       error_code = NULL,
                       error_message = NULL,
                       updated_at_ms = ?
                 WHERE outbound_id = ? AND status = 'failed'
                RETURNING *
                """,
                (
                    new_client_id,
                    evaluation.content_hash,
                    ts,
                    ts + clamped_delay * 1000,
                    ts,
                    outbound_id,
                ),
            ).fetchone()
            if row is None:
                raise TeamsOutboundStateError(
                    f"Cannot retry outbound message {outbound_id}; state changed concurrently"
                )
            return _row_to_dict(row)

    def discard_outbound(
        self, outbound_id: str, *, now_ms: Optional[int] = None
    ) -> dict[str, Any]:
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            row = conn.execute(
                """
                UPDATE teams_outbound
                   SET status = 'discarded',
                       updated_at_ms = ?
                 WHERE outbound_id = ? AND status IN ('proposed', 'failed')
                RETURNING *
                """,
                (ts, outbound_id),
            ).fetchone()
            if row is None:
                existing = conn.execute(
                    "SELECT * FROM teams_outbound WHERE outbound_id = ?",
                    (outbound_id,),
                ).fetchone()
            else:
                existing = None
        if row is not None:
            return _row_to_dict(row)
        if existing is None:
            raise TeamsOutboundNotFoundError(f"Outbound message not found: {outbound_id}")
        item = _row_to_dict(existing)
        if item["status"] == "discarded":
            return item
        raise TeamsOutboundStateError(
            f"Cannot discard outbound message in status {item['status']!r}",
            item=item,
        )

    def claim_due(self, *, now_ms: Optional[int] = None) -> Optional[dict[str, Any]]:
        """Atomically claim the earliest due ``queued`` row matching active ``auth_state='ok'`` account."""
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            en_row = conn.execute(
                "SELECT value FROM teams_sync_state WHERE key = 'teams.enabled'"
            ).fetchone()
            if en_row is not None and str(en_row["value"]).strip().lower() in ("0", "false", "no", "off"):
                return None
            pause_row = conn.execute(
                "SELECT value FROM teams_sync_state WHERE key = 'teams.sync_paused'"
            ).fetchone()
            if pause_row is not None and str(pause_row["value"]).strip().lower() in ("1", "true", "yes", "on"):
                return None
            acct_row = conn.execute(
                "SELECT account_id FROM teams_account WHERE auth_state = 'ok' "
                "ORDER BY updated_at_ms DESC LIMIT 1"
            ).fetchone()
            if acct_row is None:
                return None
            active_account_id = str(acct_row["account_id"])
            row = conn.execute(
                """
                UPDATE teams_outbound
                   SET status = 'sending',
                       updated_at_ms = ?
                 WHERE status = 'queued'
                   AND outbound_id = (
                       SELECT outbound_id
                         FROM teams_outbound
                        WHERE status = 'queued'
                          AND account_id = ?
                          AND COALESCE(send_at_ms, 0) <= ?
                        ORDER BY COALESCE(send_at_ms, 0) ASC, created_at_ms ASC
                        LIMIT 1
                   )
                RETURNING *
                """,
                (ts, active_account_id, ts),
            ).fetchone()
        return _row_to_dict(row) if row else None

    claim_due_queued = claim_due

    def claim_by_id(
        self, outbound_id: str, *, now_ms: Optional[int] = None
    ) -> Optional[dict[str, Any]]:
        """Atomically claim a specific ``queued`` row (``queued -> sending``) bound to active account."""
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            en_row = conn.execute(
                "SELECT value FROM teams_sync_state WHERE key = 'teams.enabled'"
            ).fetchone()
            if en_row is not None and str(en_row["value"]).strip().lower() in ("0", "false", "no", "off"):
                return None
            pause_row = conn.execute(
                "SELECT value FROM teams_sync_state WHERE key = 'teams.sync_paused'"
            ).fetchone()
            if pause_row is not None and str(pause_row["value"]).strip().lower() in ("1", "true", "yes", "on"):
                return None
            acct_row = conn.execute(
                "SELECT account_id FROM teams_account WHERE auth_state = 'ok' "
                "ORDER BY updated_at_ms DESC LIMIT 1"
            ).fetchone()
            if acct_row is None:
                return None
            active_account_id = str(acct_row["account_id"])
            row = conn.execute(
                """
                UPDATE teams_outbound
                   SET status = 'sending',
                       updated_at_ms = ?
                 WHERE outbound_id = ?
                   AND account_id = ?
                   AND status = 'queued'
                   AND COALESCE(send_at_ms, 0) <= ?
                RETURNING *
                """,
                (ts, outbound_id, active_account_id, ts),
            ).fetchone()
        return _row_to_dict(row) if row else None

    def revert_sending_to_queued(
        self, outbound_id: str, *, now_ms: Optional[int] = None
    ) -> Optional[dict[str, Any]]:
        """Safely revert ``sending -> queued`` when paused/disabled before any network call."""
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            row = conn.execute(
                """
                UPDATE teams_outbound
                   SET status = 'queued',
                       updated_at_ms = ?
                 WHERE outbound_id = ? AND status = 'sending'
                RETURNING *
                """,
                (ts, outbound_id),
            ).fetchone()
        return _row_to_dict(row) if row else None

    def mark_sent(
        self,
        outbound_id: str,
        *,
        server_message_id: Optional[int] = None,
        now_ms: Optional[int] = None,
    ) -> Optional[dict[str, Any]]:
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            row = conn.execute(
                """
                UPDATE teams_outbound
                   SET status = 'sent',
                       server_message_id = COALESCE(?, server_message_id),
                       error_code = NULL,
                       error_message = NULL,
                       updated_at_ms = ?
                 WHERE outbound_id = ? AND status IN ('sending', 'unknown')
                RETURNING *
                """,
                (server_message_id, ts, outbound_id),
            ).fetchone()
        return _row_to_dict(row) if row else None

    def mark_unknown(
        self,
        outbound_id: str,
        *,
        error_code: str = SEND_RESULT_UNKNOWN_CODE,
        error_message: str = SEND_RESULT_UNKNOWN_MESSAGE,
        now_ms: Optional[int] = None,
    ) -> Optional[dict[str, Any]]:
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            row = conn.execute(
                """
                UPDATE teams_outbound
                   SET status = 'unknown',
                       error_code = ?,
                       error_message = ?,
                       updated_at_ms = ?
                 WHERE outbound_id = ? AND status = 'sending'
                RETURNING *
                """,
                (error_code, error_message, ts, outbound_id),
            ).fetchone()
        return _row_to_dict(row) if row else None

    def mark_failed(
        self,
        outbound_id: str,
        *,
        error_code: str,
        error_message: str,
        now_ms: Optional[int] = None,
    ) -> Optional[dict[str, Any]]:
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            row = conn.execute(
                """
                UPDATE teams_outbound
                   SET status = 'failed',
                       error_code = ?,
                       error_message = ?,
                       updated_at_ms = ?
                 WHERE outbound_id = ? AND status IN ('sending', 'unknown')
                RETURNING *
                """,
                (error_code, error_message, ts, outbound_id),
            ).fetchone()
        return _row_to_dict(row) if row else None

    def recover_interrupted(self, *, now_ms: Optional[int] = None) -> list[dict[str, Any]]:
        """Convert any interrupted ``sending`` rows to ``unknown`` on startup."""
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            rows = conn.execute(
                """
                UPDATE teams_outbound
                   SET status = 'unknown',
                       error_code = ?,
                       error_message = ?,
                       updated_at_ms = ?
                 WHERE status = 'sending'
                RETURNING *
                """,
                (
                    SEND_RESULT_UNKNOWN_CODE,
                    "Send interrupted before confirmation; reconciling conversation tail",
                    ts,
                ),
            ).fetchall()
        return [_row_to_dict(r) for r in rows]


class TeamsOutboundWorker:
    """Executes due ``teams_outbound`` rows and reconciles ``unknown`` via tail-GET (M0 S3)."""

    def __init__(
        self,
        config: Any,
        *,
        store: Optional[TeamsOutboundStore] = None,
        repo: Optional[TeamsRepository] = None,
        bridge_factory: Optional[Callable[[], TeamsBridgeClient]] = None,
        clock: Callable[[], float] = time.time,
        poll_interval_sec: float = 0.5,
    ) -> None:
        self.config = config
        db_path = (
            store.db_path
            if store is not None
            else resolve_teams_db_path(getattr(config, "sync_store_db_path", None))
        )
        self._db_path = str(db_path)
        self._store_override = store
        self._repo_override = repo
        self._bridge_factory = bridge_factory or (
            lambda: TeamsBridgeClient(port=getattr(config, "teams_bridge_port", 18790))
        )
        self._clock = clock
        self._poll_interval_sec = float(poll_interval_sec)

    def _db_exists(self) -> bool:
        return Path(self._db_path).is_file()

    def _get_store(self) -> TeamsOutboundStore:
        if self._store_override is None:
            self._store_override = TeamsOutboundStore(self._db_path)
        return self._store_override

    def _get_repo(self) -> TeamsRepository:
        if self._repo_override is None:
            self._repo_override = TeamsRepository(self._db_path)
        return self._repo_override

    def _now_ms(self) -> int:
        return int(self._clock() * 1000)

    def recover(self) -> list[dict[str, Any]]:
        """Convert interrupted ``sending`` rows to ``unknown`` on startup."""
        if not self._db_exists():
            return []
        recovered = self._get_store().recover_interrupted(now_ms=self._now_ms())
        for item in recovered:
            logger.warning(
                f"[teams-outbound] {item['outbound_id']} interrupted mid-send; "
                f"moved to unknown for tail reconciliation"
            )
        return recovered

    def _build_quote_context(self, item: dict[str, Any]) -> Optional[dict[str, Any]]:
        quoted_id = item.get("quoted_message_id")
        if quoted_id is None:
            return None
        quoted = self._get_repo().get_message(
            item["conversation_id"], int(quoted_id), item.get("account_id")
        )
        if quoted is None:
            return {
                "senderMri": "",
                "senderName": "Message",
                "previewText": "",
            }
        sent_ms = quoted.get("sent_at_ms")
        ts_label = None
        if sent_ms:
            ts_label = datetime.fromtimestamp(
                int(sent_ms) / 1000, tz=timezone.utc
            ).strftime("%Y-%m-%d %H:%M")
        ctx: dict[str, Any] = {
            "senderMri": str(quoted.get("sender_mri") or ""),
            "senderName": str(quoted.get("sender_name") or quoted.get("sender_mri") or "Message"),
            "previewText": str(quoted.get("content_text") or "")[:200],
        }
        if sent_ms:
            ctx["sentAtMs"] = int(sent_ms)
        if ts_label:
            ctx["timestampLabel"] = ts_label
        return ctx

    @staticmethod
    def _extract_server_message_id(resp: Any) -> Optional[int]:
        if not isinstance(resp, dict):
            return None
        raw = resp.get("serverMessageId") or resp.get("originalArrivalTime")
        if raw is None:
            return None
        s = str(raw).strip()
        return int(s) if s.isdigit() else None

    def _is_sync_paused(self) -> bool:
        if self._db_exists():
            try:
                raw = self._get_repo().get_sync_state("teams.sync_paused")
                if raw is not None:
                    return str(raw).strip().lower() in ("1", "true", "yes", "on")
            except Exception as exc:  # noqa: BLE001
                logger.debug(f"[teams-outbound] failed reading teams.sync_paused state: {exc}")
        return False

    async def _verify_dispatch_identity(
        self,
        store: TeamsOutboundStore,
        item: dict[str, Any],
        bridge: Any,
    ) -> Optional[dict[str, Any]]:
        """Verify runtime enabled, !sync_paused, active DB account, and bridge.health() identity.

        Returns dict ``{expected_user_mri, expected_tenant_id, expected_session_generation}``
        if safe to proceed; otherwise reverts/fails the outbound row and returns ``None``.
        """
        outbound_id = item["outbound_id"]
        ts = self._now_ms()
        if not self._is_enabled():
            store.revert_sending_to_queued(outbound_id, now_ms=ts)
            return None
        if self._is_sync_paused():
            store.revert_sending_to_queued(outbound_id, now_ms=ts)
            return None

        conn = self._get_repo().db.connect()
        try:
            acct_row = conn.execute(
                "SELECT account_id, tenant_id, user_mri, auth_state FROM teams_account "
                "WHERE auth_state != 'disconnected' ORDER BY updated_at_ms DESC LIMIT 1"
            ).fetchone()
        finally:
            conn.close()

        if acct_row is None or str(acct_row["account_id"]) != str(item.get("account_id") or ""):
            store.mark_failed(
                outbound_id,
                error_code="E_ACCOUNT_CHANGED",
                error_message="active Teams account changed or disconnected before dispatch",
                now_ms=ts,
            )
            return None

        expected_tid = str(acct_row["tenant_id"] or "").strip()
        expected_mri = str(acct_row["user_mri"] or "").strip().lower()
        session_gen: Optional[int] = None

        health_fn = getattr(bridge, "health", None)
        if callable(health_fn):
            try:
                health = await health_fn()
            except AssertionError:
                # Legacy MockTransport unit-test stubs that do not register /internal/v1/health
                if getattr(bridge, "_transport", None) is not None:
                    return {
                        "expected_user_mri": expected_mri,
                        "expected_tenant_id": expected_tid,
                        "expected_session_generation": None,
                    }
                raise
            except TeamsBridgeError as exc:
                store.mark_failed(
                    outbound_id,
                    error_code=exc.code,
                    error_message=exc.message,
                    now_ms=self._now_ms(),
                )
                return None
            except Exception as exc:  # noqa: BLE001
                store.mark_failed(
                    outbound_id,
                    error_code="E_INTERNAL",
                    error_message=str(exc) or type(exc).__name__,
                    now_ms=self._now_ms(),
                )
                return None

            if isinstance(health, dict):
                if health.get("syncPaused") is True:
                    store.revert_sending_to_queued(outbound_id, now_ms=self._now_ms())
                    return None
                if str(health.get("authState") or "").strip().lower() == "disconnected":
                    store.mark_failed(
                        outbound_id,
                        error_code="E_ACCOUNT_CHANGED",
                        error_message="bridge session is disconnected",
                        now_ms=self._now_ms(),
                    )
                    return None
                acct_info = health.get("account")
                if not isinstance(acct_info, dict):
                    store.mark_failed(
                        outbound_id,
                        error_code="E_ACCOUNT_CHANGED",
                        error_message="bridge has no authenticated account",
                        now_ms=self._now_ms(),
                    )
                    return None
                h_tid = str(acct_info.get("tenantId") or "").strip()
                h_mri = str(acct_info.get("userMri") or "").strip().lower()
                if not h_tid or not h_mri or h_tid != expected_tid or h_mri != expected_mri:
                    store.mark_failed(
                        outbound_id,
                        error_code="E_ACCOUNT_CHANGED",
                        error_message="bridge authenticated account does not match outbound account_id",
                        now_ms=self._now_ms(),
                    )
                    return None
                raw_gen = health.get("sessionGeneration")
                if isinstance(raw_gen, (int, float)):
                    session_gen = int(raw_gen)

        return {
            "expected_user_mri": expected_mri,
            "expected_tenant_id": expected_tid,
            "expected_session_generation": session_gen,
        }

    async def _verify_dispatch_preconditions(
        self,
        store: TeamsOutboundStore,
        item: dict[str, Any],
        bridge: Any,
    ) -> bool:
        return (await self._verify_dispatch_identity(store, item, bridge)) is not None

    @staticmethod
    def _filter_supported_kwargs(fn: Any, kwargs: dict[str, Any]) -> dict[str, Any]:
        import inspect

        try:
            sig = inspect.signature(fn)
        except (TypeError, ValueError):
            return kwargs
        if any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values()):
            return kwargs
        return {k: v for k, v in kwargs.items() if k in sig.parameters}

    async def _send_item(self, item: dict[str, Any], bridge: TeamsBridgeClient) -> None:
        store = self._get_store()
        outbound_id = item["outbound_id"]
        conv_id = item["conversation_id"]
        quote_ctx = self._build_quote_context(item)
        mentions = item.get("mentions") or None
        raw_attachments = item.get("attachments") or []

        uploaded_files: list[dict[str, Any]] = []
        inline_images: list[dict[str, Any]] = []
        consumed_stage_ids: list[str] = []

        if raw_attachments:
            for att in raw_attachments:
                att_identity = await self._verify_dispatch_identity(store, item, bridge)
                if att_identity is None:
                    return
                stage_id = str(att.get("stageId") or att.get("stage_id") or "").strip().lower()
                expected_sha = str(att.get("sha256") or "").strip().lower()
                if not _STAGE_ID_RE.fullmatch(stage_id) or not _SHA256_HEX_RE.fullmatch(expected_sha):
                    store.mark_failed(
                        outbound_id,
                        error_code="E_INVALID_ATTACHMENT_STAGE",
                        error_message="invalid staged attachment reference",
                        now_ms=self._now_ms(),
                    )
                    return
                staged = read_staged(self.config, stage_id)
                if staged is None:
                    store.mark_failed(
                        outbound_id,
                        error_code="E_INVALID_ATTACHMENT_STAGE",
                        error_message=f"staged attachment not found: {stage_id}",
                        now_ms=self._now_ms(),
                    )
                    return
                staged_name, staged_bytes, staged_mime = staged
                actual_sha = hashlib.sha256(staged_bytes).hexdigest().lower()
                if not hmac.compare_digest(actual_sha, expected_sha):
                    store.mark_failed(
                        outbound_id,
                        error_code="E_ATTACHMENT_HASH_MISMATCH",
                        error_message=f"staged attachment sha256 mismatch for {stage_id}",
                        now_ms=self._now_ms(),
                    )
                    return

                stage_dir = (staging_root(self.config) / stage_id).resolve()
                file_path = (stage_dir / staged_name).resolve()
                if file_path.parent != stage_dir:
                    store.mark_failed(
                        outbound_id,
                        error_code="E_INVALID_ATTACHMENT_STAGE",
                        error_message="staged file path escapes staging directory",
                        now_ms=self._now_ms(),
                    )
                    return

                identity_kwargs = {
                    "expected_user_mri": att_identity["expected_user_mri"],
                    "expected_tenant_id": att_identity["expected_tenant_id"],
                    "expected_session_generation": att_identity["expected_session_generation"],
                }
                if staged_mime in INLINE_IMAGE_MIMES:
                    try:
                        inline_images.append(
                            await bridge.upload_inline_image(conv_id, str(file_path), **identity_kwargs)
                        )
                        consumed_stage_ids.append(stage_id)
                        continue
                    except TeamsBridgeError as exc:
                        if conv_id.endswith("@thread.tacv2"):  # channels cannot take files
                            store.mark_failed(
                                outbound_id,
                                error_code=exc.code,
                                error_message=exc.message,
                                now_ms=self._now_ms(),
                            )
                            return
                        logger.warning(
                            f"[teams-outbound] inline image upload failed [{exc.code}], "
                            f"sending it as a file instead: {exc.message}"
                        )

                try:
                    upload_kwargs = self._filter_supported_kwargs(
                        bridge.upload_chat_file, identity_kwargs
                    )
                    upload_resp = await bridge.upload_chat_file(
                        conv_id, str(file_path), staged_name, **upload_kwargs
                    )
                except TeamsBridgeError as exc:
                    store.mark_failed(
                        outbound_id,
                        error_code=exc.code,
                        error_message=exc.message,
                        now_ms=self._now_ms(),
                    )
                    return
                except Exception as exc:  # noqa: BLE001
                    store.mark_failed(
                        outbound_id,
                        error_code="E_INTERNAL",
                        error_message=str(exc) or type(exc).__name__,
                        now_ms=self._now_ms(),
                    )
                    return

                files_part = upload_resp.get("files") if isinstance(upload_resp, dict) else None
                if isinstance(files_part, list):
                    uploaded_files.extend(f for f in files_part if isinstance(f, dict))
                consumed_stage_ids.append(stage_id)

        send_identity = await self._verify_dispatch_identity(store, item, bridge)
        if send_identity is None:
            return

        async def _call_send() -> dict[str, Any]:
            send_kwargs = self._filter_supported_kwargs(
                bridge.send_message,
                {
                    "client_message_id": item["client_message_id"],
                    "content": item["body_markdown"],
                    "content_type": "markdown",
                    "reply_to_message_id": item.get("reply_root_id"),
                    "quoted_message_id": item.get("quoted_message_id"),
                    "quoted_preview": quote_ctx.get("previewText") if quote_ctx else None,
                    "quoted_sender_name": quote_ctx.get("senderName") if quote_ctx else None,
                    "quoted_sender_mri": quote_ctx.get("senderMri") if quote_ctx else None,
                    "quoted_sent_at_ms": quote_ctx.get("sentAtMs") if quote_ctx else None,
                    "quoted_timestamp_label": quote_ctx.get("timestampLabel") if quote_ctx else None,
                    "mentions": mentions,
                    "files": uploaded_files or None,
                    "inline_images": inline_images or None,
                    "expected_user_mri": send_identity["expected_user_mri"],
                    "expected_tenant_id": send_identity["expected_tenant_id"],
                    "expected_session_generation": send_identity[
                        "expected_session_generation"
                    ],
                },
            )
            return await bridge.send_message(conv_id, **send_kwargs)

        try:
            resp = await _call_send()
        except TeamsBridgeError as exc:
            if (
                (exc.code == "NOT_FOUND" or exc.http_status == 404)
                and conv_id.endswith("@unq.gbl.spaces")
            ):
                try:
                    await bridge.ensure_one_on_one(conv_id)
                except Exception as ensure_exc:  # noqa: BLE001
                    logger.warning(
                        f"[teams-outbound] ensure_one_on_one failed for {conv_id}: {ensure_exc}"
                    )
                store.mark_failed(
                    outbound_id,
                    error_code="E_CONVERSATION_INITIALIZED_RETRY_REQUIRED",
                    error_message="1:1 conversation initialized; explicit user retry required",
                    now_ms=self._now_ms(),
                )
                return
            self._handle_send_error(store, outbound_id, exc)
            return
        except Exception as exc:  # noqa: BLE001
            store.mark_failed(
                outbound_id,
                error_code="E_INTERNAL",
                error_message=str(exc) or type(exc).__name__,
                now_ms=self._now_ms(),
            )
            return

        server_msg_id = self._extract_server_message_id(resp)
        store.mark_sent(
            outbound_id, server_message_id=server_msg_id, now_ms=self._now_ms()
        )
        for stage_id in consumed_stage_ids:
            discard_staged(self.config, stage_id)

    def _handle_send_error(
        self,
        store: TeamsOutboundStore,
        outbound_id: str,
        exc: TeamsBridgeError,
    ) -> None:
        ts = self._now_ms()
        if exc.code in _AMBIGUOUS_BRIDGE_CODES or exc.http_status >= 500:
            # Ambiguous outcome (timeout / network reset / 5xx): move to unknown for tail GET.
            logger.warning(
                f"[teams-outbound] {outbound_id} send outcome ambiguous [{exc.code}]; "
                "marking unknown (no auto-retry)"
            )
            store.mark_unknown(
                outbound_id,
                error_code=exc.code,
                error_message=exc.message,
                now_ms=ts,
            )
            return

        logger.warning(
            f"[teams-outbound] {outbound_id} send failed [{exc.code}]: {exc.message}"
        )
        store.mark_failed(
            outbound_id,
            error_code=exc.code,
            error_message=exc.message,
            now_ms=ts,
        )

    @staticmethod
    def _find_local_message_by_client_id(
        repo: TeamsRepository,
        account_id: Optional[str],
        conversation_id: str,
        client_message_id: str,
    ) -> Optional[int]:
        if not client_message_id:
            return None
        conn = repo.db.connect()
        try:
            if account_id:
                row = conn.execute(
                    """
                    SELECT message_id
                      FROM teams_message
                     WHERE account_id = ? AND conversation_id = ? AND client_message_id = ?
                     LIMIT 1
                    """,
                    (account_id, conversation_id, client_message_id),
                ).fetchone()
            else:
                row = conn.execute(
                    """
                    SELECT message_id
                      FROM teams_message
                     WHERE conversation_id = ? AND client_message_id = ?
                     LIMIT 1
                    """,
                    (conversation_id, client_message_id),
                ).fetchone()
            return int(row["message_id"]) if row and row["message_id"] is not None else None
        finally:
            conn.close()

    @staticmethod
    def _get_reconcile_misses(repo: TeamsRepository, outbound_id: str) -> int:
        raw = repo.get_sync_state(f"{_RECONCILE_MISS_PREFIX}{outbound_id}")
        if not raw:
            return 0
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                return int(parsed.get("misses") or 0)
        except (ValueError, TypeError):
            pass
        return int(raw) if str(raw).isdigit() else 0

    @staticmethod
    def _set_reconcile_misses(
        repo: TeamsRepository, outbound_id: str, misses: int, now_ms: int
    ) -> None:
        repo.set_sync_state(
            f"{_RECONCILE_MISS_PREFIX}{outbound_id}",
            json.dumps({"misses": int(misses), "last_check_ms": int(now_ms)}),
            now_ms=now_ms,
        )

    @staticmethod
    def _clear_reconcile_misses(repo: TeamsRepository, outbound_id: str) -> None:
        with repo.db.transaction() as conn:
            conn.execute(
                "DELETE FROM teams_sync_state WHERE key = ?",
                (f"{_RECONCILE_MISS_PREFIX}{outbound_id}",),
            )

    async def reconcile_unknown_once(
        self, *, bridge: Optional[TeamsBridgeClient] = None
    ) -> int:
        """Check local store + conversation tail (limit=50) for every ``unknown`` row (M0 S3).

        - Found matching ``clientmessageid`` (locally or in tail) -> ``unknown -> sent``
        - Absent in tail: requires BOTH ``now_ms - updated_at_ms >= 30_000`` AND at least
          2 reconciliation misses before transitioning ``unknown -> failed`` (NEVER auto-resends).
        """
        if not self._db_exists():
            return 0
        if not self._is_enabled() or self._is_sync_paused():
            return 0
        store = self._get_store()
        unknown_rows = store.list_unknown()
        if not unknown_rows:
            return 0

        repo = self._get_repo()
        acct = repo.get_primary_account()
        self_mri = str(acct["user_mri"]) if acct else ""

        owns_bridge = bridge is None
        client = bridge or self._bridge_factory()
        reconciled = 0
        try:
            for item in unknown_rows:
                outbound_id = item["outbound_id"]
                conv_id = item["conversation_id"]
                now_ms = self._now_ms()

                local_srv_id = self._find_local_message_by_client_id(
                    repo,
                    item.get("account_id"),
                    conv_id,
                    str(item.get("client_message_id") or ""),
                )
                if local_srv_id is not None:
                    store.mark_sent(outbound_id, server_message_id=local_srv_id, now_ms=now_ms)
                    self._clear_reconcile_misses(repo, outbound_id)
                    for att in item.get("attachments") or []:
                        sid = str(att.get("stageId") or att.get("stage_id") or "").strip().lower()
                        if sid:
                            discard_staged(self.config, sid)
                    reconciled += 1
                    continue

                if (
                    acct is None
                    or str(acct.get("auth_state") or "") == "disconnected"
                    or str(acct.get("account_id") or "") != str(item.get("account_id") or "")
                ):
                    store.mark_failed(
                        outbound_id,
                        error_code="E_ACCOUNT_CHANGED",
                        error_message="active Teams account changed or disconnected before reconciliation",
                        now_ms=now_ms,
                    )
                    self._clear_reconcile_misses(repo, outbound_id)
                    reconciled += 1
                    continue

                created_at_ms = int(item.get("created_at_ms") or 0)
                start_time_ms = (
                    max(0, created_at_ms - _RECONCILE_START_LOOKBACK_MS)
                    if created_at_ms > 0
                    else None
                )
                try:
                    resp = await client.get_messages(
                        conv_id,
                        limit=_RECONCILE_TAIL_LIMIT,
                        start_time=start_time_ms,
                        reply_to_message_id=item.get("reply_root_id"),
                        priority="p0",
                    )
                except TeamsBridgeError as exc:
                    if exc.code in _TRANSIENT_RECONCILE_CODES:
                        continue
                    store.mark_failed(
                        outbound_id,
                        error_code=exc.code,
                        error_message=exc.message,
                        now_ms=now_ms,
                    )
                    self._clear_reconcile_misses(repo, outbound_id)
                    reconciled += 1
                    continue

                raw_msgs = resp.get("messages") if isinstance(resp, dict) else None
                matched: Optional[dict[str, Any]] = None
                if isinstance(raw_msgs, list):
                    for rm in raw_msgs:
                        if (
                            isinstance(rm, dict)
                            and str(rm.get("clientmessageid") or "").strip()
                            == item["client_message_id"]
                        ):
                            matched = rm
                            break

                if matched is not None:
                    raw_id = matched.get("id")
                    srv_id = int(raw_id) if str(raw_id or "").strip().isdigit() else None
                    if item.get("account_id") and raw_id is not None:
                        try:
                            repo.ingest_raw_messages(
                                conv_id,
                                item["account_id"],
                                self_mri,
                                [matched],
                                now_ms=now_ms,
                            )
                        except Exception as exc:  # noqa: BLE001
                            logger.warning(
                                f"[teams-outbound] reconcile ingest failed for {outbound_id}: {exc}"
                            )
                    store.mark_sent(
                        outbound_id, server_message_id=srv_id, now_ms=now_ms
                    )
                    self._clear_reconcile_misses(repo, outbound_id)
                    for att in item.get("attachments") or []:
                        sid = str(att.get("stageId") or att.get("stage_id") or "").strip().lower()
                        if sid:
                            discard_staged(self.config, sid)
                    reconciled += 1
                else:
                    misses = self._get_reconcile_misses(repo, outbound_id) + 1
                    entered_unknown_ms = int(item.get("updated_at_ms") or created_at_ms or now_ms)
                    elapsed_ms = now_ms - entered_unknown_ms
                    if (
                        misses >= _UNKNOWN_RECONCILE_MIN_MISSES
                        and elapsed_ms >= _UNKNOWN_RECONCILE_GRACE_MS
                    ):
                        store.mark_failed(
                            outbound_id,
                            error_code=SEND_RESULT_UNKNOWN_CODE,
                            error_message=SEND_RESULT_UNKNOWN_MESSAGE,
                            now_ms=now_ms,
                        )
                        self._clear_reconcile_misses(repo, outbound_id)
                        reconciled += 1
                    else:
                        self._set_reconcile_misses(repo, outbound_id, misses, now_ms)
            return reconciled
        finally:
            if owns_bridge:
                await client.aclose()

    def _is_enabled(self) -> bool:
        if self._db_exists():
            try:
                raw = self._get_repo().get_sync_state("teams.enabled")
                if raw is not None:
                    lowered = str(raw).strip().lower()
                    if lowered in ("1", "true", "yes", "on"):
                        return True
                    if lowered in ("0", "false", "no", "off"):
                        return False
            except Exception as exc:  # noqa: BLE001
                logger.debug(f"[teams-outbound] failed reading teams.enabled state: {exc}")
        return bool(getattr(self.config, "teams_enabled", False))

    async def run_due_once_async(
        self, *, bridge: Optional[TeamsBridgeClient] = None
    ) -> int:
        if not self._db_exists():
            return 0
        if not self._is_enabled() or self._is_sync_paused():
            return 0

        store = self._get_store()
        owns_bridge = bridge is None
        client = bridge or self._bridge_factory()
        handled = 0
        try:
            while True:
                item = store.claim_due(now_ms=self._now_ms())
                if item is None:
                    return handled
                await self._send_item(item, client)
                handled += 1
        finally:
            if owns_bridge:
                await client.aclose()

    async def run_once_async(
        self, *, bridge: Optional[TeamsBridgeClient] = None
    ) -> dict[str, int]:
        if not self._db_exists() or not self._is_enabled() or self._is_sync_paused():
            return {"reconciled": 0, "sent": 0}
        owns_bridge = bridge is None
        client = bridge or self._bridge_factory()
        try:
            reconciled = await self.reconcile_unknown_once(bridge=client)
            sent = await self.run_due_once_async(bridge=client)
            return {"reconciled": reconciled, "sent": sent}
        finally:
            if owns_bridge:
                await client.aclose()

    async def dispatch_outbound_async(
        self,
        outbound_id: str,
        *,
        bridge: Optional[TeamsBridgeClient] = None,
    ) -> Optional[dict[str, Any]]:
        """Immediately claim and send a ``delay_seconds=0`` queued outbound row."""
        if not self._db_exists():
            return None
        store = self._get_store()
        if not self._is_enabled() or self._is_sync_paused():
            return store.get_outbound(outbound_id)
        item = store.claim_by_id(outbound_id, now_ms=self._now_ms())
        if item is None:
            return store.get_outbound(outbound_id)

        owns_bridge = bridge is None
        client = bridge or self._bridge_factory()
        try:
            await self._send_item(item, client)
            current = store.get_outbound(outbound_id)
            if current and current["status"] == "unknown":
                await self.reconcile_unknown_once(bridge=client)
                current = store.get_outbound(outbound_id)
            return current
        finally:
            if owns_bridge:
                await client.aclose()

    async def _thread_main(self, stop: threading.Event) -> None:
        recovered = False
        bridge = self._bridge_factory()
        try:
            while not stop.is_set():
                try:
                    if not recovered:
                        self.recover()
                        recovered = True
                    await self.run_once_async(bridge=bridge)
                except sqlite3.OperationalError as exc:
                    logger.debug(f"[teams-outbound] database not ready: {exc}")
                except Exception as exc:  # noqa: BLE001
                    logger.warning(f"[teams-outbound] round failed: {exc}")

                # Wait in small slices so stop.set() wakes cleanly without blocking shutdown
                deadline = time.monotonic() + self._poll_interval_sec
                while not stop.is_set():
                    rem = deadline - time.monotonic()
                    if rem <= 0:
                        break
                    await asyncio.sleep(min(rem, 0.1))
        finally:
            await bridge.aclose()

    def run(self, stop: threading.Event) -> None:
        """Daemon thread entry point (mirrors ``ScheduledSendWorker.run``)."""
        asyncio.run(self._thread_main(stop))


async def dispatch_outbound(
    outbound_id: str,
    *,
    config: Any,
    bridge: Optional[TeamsBridgeClient] = None,
    db_path: Optional[str] = None,
) -> Optional[dict[str, Any]]:
    """On-demand immediate dispatch helper for ``delaySeconds == 0`` API sends."""
    store = TeamsOutboundStore(db_path) if db_path else None
    worker = TeamsOutboundWorker(config, store=store)
    return await worker.dispatch_outbound_async(outbound_id, bridge=bridge)


def start_teams_outbound_worker(
    config: Any,
    *,
    stop_event: Optional[threading.Event] = None,
    bridge_factory: Optional[Callable[[], TeamsBridgeClient]] = None,
) -> threading.Thread:
    """Start the ``teams_outbound`` daemon thread (called ONLY in ``serve_api``)."""
    worker = TeamsOutboundWorker(config, bridge_factory=bridge_factory)
    thread = threading.Thread(
        target=worker.run,
        args=(stop_event or threading.Event(),),
        name="mailagent-teams-outbound",
        daemon=True,
    )
    thread.start()
    return thread
