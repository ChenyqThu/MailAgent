"""Repository layer for ``teams_store.db`` (CRUD, version-monotone ingest, D4 tombstones, 3-way FTS5)."""

from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import time
import urllib.parse
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Mapping, Optional, Sequence

from loguru import logger

from src.repository.cjk_bigram import extract_cjk_bigrams, is_cjk_char, is_pure_cjk_bigram
from src.repository.email_models import _quote_fts_token, smart_query_transform
from src.repository.search_query import escape_like_value
from src.teams.constants import (
    MEETING_ACCESS_STATUSES,
    MEETING_LINK_SOURCES,
    MS_PER_DAY,
    NON_FTS_KINDS,
    NORMALIZER_VERSION,
    TEAMS_MEDIA_DIRNAME,
    TRANSCRIPT_SOURCES,
)
from src.teams.db import TeamsDb, resolve_teams_media_dir
from src.teams.normalizer import (
    NormalizeResult,
    canonical_conversation_id,
    normalize_message,
    normalize_mri,
    parse_call_or_media_event,
    parse_system_event,
)
from src.teams.public_sanitize import redact_teams_sensitive_urls

_ONE_ON_ONE_M_RE = re.compile(
    r"^19:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})_"
    r"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})@unq\.gbl\.spaces$",
    re.IGNORECASE,
)

_UNSET = object()
_RRF_K = 60.0
_IN_CHUNK_SIZE = 900


def _now_ms() -> int:
    return int(time.time() * 1000)


def _unlink_quietly(path: Optional[str], *, media_root: Optional[Path] = None) -> bool:
    """Unlink a cached media file ONLY if it resolves strictly inside ``<DATA_ROOT>/teams_media``."""
    if not path:
        return False
    try:
        resolved_root = (
            media_root.resolve()
            if media_root is not None
            else Path(resolve_teams_media_dir()).resolve()
        )
        raw_p = Path(path)
        if raw_p.is_symlink():
            logger.warning(f"[teams-repo] refusing to unlink symlink media path: {path!r}")
            return False
        candidate = (raw_p if raw_p.is_absolute() else resolved_root / raw_p).resolve()
        if candidate == resolved_root or not candidate.is_relative_to(resolved_root):
            logger.warning(
                f"[teams-repo] refusing to unlink cached media outside teams_media root: {path!r}"
            )
            return False
        if candidate.is_file():
            candidate.unlink()
            return True
    except OSError as exc:
        logger.warning(f"[teams-repo] failed to unlink cached media {path!r}: {exc}")
    return False


def _unlink_silent(path: Optional[str], *, media_root: Optional[Path] = None) -> bool:
    return _unlink_quietly(path, media_root=media_root)


def compute_attachment_remote_key(
    att: Any,
    *,
    seen_keys: Optional[set[str]] = None,
) -> str:
    """Compute a deterministic remote identity key for an attachment."""
    if isinstance(att, Mapping):
        kind = str(att.get("kind") or "file")
        ordinal = int(att.get("ordinal") or 0)
        name = str(att.get("name") or "")
        raw_ref = att.get("remote_ref_json")
    else:
        kind = str(getattr(att, "kind", "file") or "file")
        ordinal = int(getattr(att, "ordinal", 0) or 0)
        name = str(getattr(att, "name", "") or "")
        raw_ref = getattr(att, "remote_ref_json", None)

    ref = _parse_json_safe(raw_ref, {}) if isinstance(raw_ref, str) else (raw_ref if isinstance(raw_ref, Mapping) else {})
    ident: Optional[str] = None
    if isinstance(ref, Mapping):
        sp_ids = ref.get("sharepointIds") if isinstance(ref.get("sharepointIds"), Mapping) else {}
        for key in ("id", "itemid", "itemId", "objectId", "objectUrl", "fileUrl", "url"):
            val = ref.get(key)
            if isinstance(val, str) and val.strip():
                ident = f"{key}:{val.strip()}"
                break
        if ident is None and isinstance(sp_ids, Mapping):
            sp_item = sp_ids.get("itemId")
            if isinstance(sp_item, str) and sp_item.strip():
                ident = f"sharepointItemId:{sp_item.strip()}"

    if ident is not None:
        digest = hashlib.sha256(f"{kind}:{ident}".encode("utf-8")).hexdigest()[:32]
        base_key = f"ref:{digest}"
    else:
        base_key = f"{kind}:{ordinal}:{name}"

    if seen_keys is not None:
        key = base_key
        if key in seen_keys:
            key = f"{base_key}#{ordinal}"
        seen_keys.add(key)
        return key
    return base_key


def _parse_json_safe(raw: Optional[str], default: Any) -> Any:
    if not raw:
        return default
    try:
        return json.loads(raw)
    except (ValueError, TypeError):
        return default


def _build_cjk_snippet(text: str, term: str, max_len: int = 160) -> str:
    if not text:
        return ""
    idx = text.find(term)
    if idx < 0:
        return text[:max_len] + ("..." if len(text) > max_len else "")
    start = max(0, idx - 40)
    end = min(len(text), idx + len(term) + 80)
    prefix = "..." if start > 0 else ""
    suffix = "..." if end < len(text) else ""
    mid = (
        text[start:idx]
        + f"<mark>{text[idx : idx + len(term)]}</mark>"
        + text[idx + len(term) : end]
    )
    return prefix + mid + suffix


@dataclass(frozen=True)
class TeamsSearchHit:
    message_rowid: int
    account_id: str
    conversation_id: str
    conversation_display_name: str
    chat_type: str
    message_id: int
    thread_root_id: Optional[int]
    sender_mri: Optional[str]
    sender_name: Optional[str]
    sent_at_ms: int
    subject: Optional[str]
    content_text: str
    snippet: str
    rank: float
    source: str = "local"
    ai_policy: str = "enabled"


@dataclass
class TeamsSearchResult:
    hits: list[TeamsSearchHit]
    query: str
    warnings: list[str] = field(default_factory=list)
    has_more: bool = False
    total_indexed: int = 0


def _clean_display_candidate(val: Any) -> Optional[str]:
    s = str(val or "").strip()
    if not s:
        return None
    lower = s.lower()
    if lower.startswith(("8:orgid:", "8:teamsvisitor:", "8:live:", "28:", "19:", "48:")):
        return None
    return s


def _clean_avatar_source_url(val: Any) -> Optional[str]:
    s = str(val or "").strip()
    if not s:
        return None
    if s.upper().startswith("URL@"):
        s = s[4:].strip()
    return s if s.lower().startswith("https://") else None


def _answered_sql(marks: str) -> str:
    """「我已经回过」的判据，`m`、`c` 是外层的消息和会话；``marks`` 是 `NON_FTS_KINDS` 的占位符。

    之后我在同一会话里说过话就算回过；频道按线程算，在一条帖子下回复不代表回了别的帖子。
    """
    return f"""EXISTS (
                         SELECT 1 FROM teams_message mine
                          WHERE mine.account_id = m.account_id
                            AND mine.conversation_id = m.conversation_id
                            AND mine.message_id > m.message_id
                            AND mine.is_from_me = 1 AND mine.deleted_at_ms IS NULL
                            AND mine.kind NOT IN ({marks})
                            AND (c.chat_type <> 'channel'
                                 OR COALESCE(mine.thread_root_id, mine.message_id)
                                    = COALESCE(m.thread_root_id, m.message_id)))"""


class TeamsRepository:
    """Data-access facade over ``teams_store.db``."""

    def __init__(
        self,
        db_or_path: str | Path | TeamsDb,
        *,
        sync_store_db_path: Optional[str | Path] = None,
    ) -> None:
        if isinstance(db_or_path, TeamsDb):
            self.db = db_or_path
        else:
            self.db = TeamsDb(str(db_or_path))
        if sync_store_db_path is not None:
            self.sync_store_db_path: Optional[str] = str(sync_store_db_path)
        else:
            sibling = Path(self.db.db_path).resolve().parent / "sync_store.db"
            self.sync_store_db_path = str(sibling) if sibling.is_file() else None

    def _resolve_media_root(self) -> Path:
        if self.sync_store_db_path:
            parent = Path(self.sync_store_db_path).resolve().parent
            base_root = parent.parent if parent.name == "data" else parent
            return base_root / TEAMS_MEDIA_DIRNAME
        if self.db.db_path and self.db.db_path != ":memory:":
            parent = Path(self.db.db_path).resolve().parent
            base_root = parent.parent if parent.name == "data" else parent
            return base_root / TEAMS_MEDIA_DIRNAME
        return Path(resolve_teams_media_dir()).resolve()

    # ------------------------------------------------------------------
    # Sync state & account
    # ------------------------------------------------------------------

    def get_sync_state(self, key: str) -> Optional[str]:
        conn = self.db.connect()
        try:
            row = conn.execute(
                "SELECT value FROM teams_sync_state WHERE key = ?",
                (key,),
            ).fetchone()
            return str(row["value"]) if row else None
        finally:
            conn.close()

    def set_sync_state(self, key: str, value: str, *, now_ms: Optional[int] = None) -> None:
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO teams_sync_state (key, value, updated_at_ms)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at_ms = excluded.updated_at_ms
                """,
                (key, str(value), ts),
            )

    def upsert_account(
        self,
        *,
        account_id: str,
        tenant_id: str,
        user_mri: str,
        email: Optional[str] = None,
        display_name: Optional[str] = None,
        region: Optional[str] = None,
        teams_base_url: Optional[str] = None,
        auth_state: str = "ok",
        last_refresh_at_ms: Optional[int] = None,
        now_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            if auth_state != "disconnected":
                conn.execute(
                    """
                    UPDATE teams_account
                       SET auth_state = 'disconnected',
                           updated_at_ms = ?
                     WHERE account_id != ?
                       AND auth_state != 'disconnected'
                    """,
                    (ts, account_id),
                )
            conn.execute(
                """
                INSERT INTO teams_account (
                    account_id, tenant_id, user_mri, email, display_name,
                    region, teams_base_url, auth_state, last_refresh_at_ms, updated_at_ms
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(account_id) DO UPDATE SET
                    tenant_id = excluded.tenant_id,
                    user_mri = excluded.user_mri,
                    email = COALESCE(excluded.email, teams_account.email),
                    display_name = COALESCE(excluded.display_name, teams_account.display_name),
                    region = COALESCE(excluded.region, teams_account.region),
                    teams_base_url = COALESCE(excluded.teams_base_url, teams_account.teams_base_url),
                    auth_state = excluded.auth_state,
                    last_refresh_at_ms = COALESCE(excluded.last_refresh_at_ms, teams_account.last_refresh_at_ms),
                    updated_at_ms = excluded.updated_at_ms
                """,
                (
                    account_id,
                    tenant_id,
                    user_mri,
                    email,
                    display_name,
                    region,
                    teams_base_url,
                    auth_state,
                    last_refresh_at_ms,
                    ts,
                ),
            )
            row = conn.execute(
                "SELECT * FROM teams_account WHERE account_id = ?",
                (account_id,),
            ).fetchone()
            return dict(row)

    def disconnect_all_accounts(self, *, now_ms: Optional[int] = None) -> int:
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            cur = conn.execute(
                """
                UPDATE teams_account
                   SET auth_state = 'disconnected',
                       updated_at_ms = ?
                 WHERE auth_state != 'disconnected'
                """,
                (ts,),
            )
            return int(cur.rowcount or 0)

    def cancel_queued_outbound(
        self,
        *,
        error_code: str = "E_DISABLED",
        error_message: str = "Teams integration is disabled",
        now_ms: Optional[int] = None,
    ) -> int:
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            cur = conn.execute(
                """
                UPDATE teams_outbound
                   SET status = 'cancelled',
                       error_code = ?,
                       error_message = ?,
                       updated_at_ms = ?
                 WHERE status = 'queued'
                """,
                (error_code, error_message, ts),
            )
            return int(cur.rowcount or 0)

    def get_account(self, account_id: str) -> Optional[dict[str, Any]]:
        conn = self.db.connect()
        try:
            row = conn.execute(
                "SELECT * FROM teams_account WHERE account_id = ?",
                (account_id,),
            ).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()

    def get_primary_account(self) -> Optional[dict[str, Any]]:
        conn = self.db.connect()
        try:
            row = conn.execute(
                "SELECT * FROM teams_account ORDER BY updated_at_ms DESC LIMIT 1"
            ).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()

    def get_active_primary_account(self) -> Optional[dict[str, Any]]:
        conn = self.db.connect()
        try:
            row = conn.execute(
                """
                SELECT * FROM teams_account
                 WHERE auth_state != 'disconnected'
                 ORDER BY updated_at_ms DESC
                 LIMIT 1
                """
            ).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()

    def update_account_auth_state(
        self,
        account_id: str,
        auth_state: str,
        *,
        last_refresh_at_ms: Optional[int] = None,
        now_ms: Optional[int] = None,
    ) -> None:
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            conn.execute(
                """
                UPDATE teams_account
                   SET auth_state = ?,
                       last_refresh_at_ms = COALESCE(?, last_refresh_at_ms),
                       updated_at_ms = ?
                 WHERE account_id = ?
                """,
                (auth_state, last_refresh_at_ms, ts, account_id),
            )

    def _resolve_account_id(self, conn: sqlite3.Connection, account_id: Optional[str]) -> Optional[str]:
        if account_id:
            return account_id
        row = conn.execute(
            """
            SELECT account_id
              FROM teams_account
             WHERE auth_state != 'disconnected'
             ORDER BY updated_at_ms DESC
             LIMIT 1
            """
        ).fetchone()
        return str(row["account_id"]) if row else None

    # ------------------------------------------------------------------
    # Person cache
    # ------------------------------------------------------------------

    def get_cached_persons(
        self,
        mris: Sequence[str],
        *,
        min_resolved_at_ms: Optional[int] = None,
    ) -> dict[str, dict[str, Any]]:
        cleaned = [m.strip().lower() for m in mris if m and m.strip()]
        if not cleaned:
            return {}
        conn = self.db.connect()
        try:
            result: dict[str, dict[str, Any]] = {}
            for i in range(0, len(cleaned), _IN_CHUNK_SIZE):
                chunk = cleaned[i : i + _IN_CHUNK_SIZE]
                placeholders = ",".join("?" for _ in chunk)
                params: list[Any] = list(chunk)
                sql = f"SELECT * FROM teams_person_cache WHERE mri IN ({placeholders})"
                if min_resolved_at_ms is not None:
                    sql += " AND resolved_at_ms >= ?"
                    params.append(int(min_resolved_at_ms))
                for row in conn.execute(sql, params).fetchall():
                    d = dict(row)
                    result[d["mri"]] = d
            return result
        finally:
            conn.close()

    def get_known_person_name(self, mri: str) -> Optional[str]:
        """Display name of someone seen in the directory cache or a synced roster, else None."""
        clean = normalize_mri(mri)
        if not clean:
            return None
        conn = self.db.connect()
        try:
            for table in ("teams_person_cache", "teams_conversation_member"):
                row = conn.execute(
                    f"SELECT COALESCE(NULLIF(TRIM(display_name), ''), NULLIF(TRIM(email), '')) AS name "
                    f"FROM {table} WHERE LOWER(mri) = ? ORDER BY name IS NULL LIMIT 1",
                    (clean,),
                ).fetchone()
                if row is not None and row["name"]:
                    return str(row["name"])
            return None
        finally:
            conn.close()

    def upsert_person_cache(self, entries: Sequence[dict[str, Any]], *, now_ms: Optional[int] = None) -> int:
        if not entries:
            return 0
        ts = _now_ms() if now_ms is None else int(now_ms)
        count = 0
        with self.db.transaction() as conn:
            for e in entries:
                mri = str(e.get("mri") or "").strip().lower()
                if not mri:
                    continue
                resolved_at = int(e.get("resolved_at_ms") or ts)
                conn.execute(
                    """
                    INSERT INTO teams_person_cache (
                        mri, object_id, display_name, email, job_title,
                        department, company_name, is_external, resolved_at_ms
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(mri) DO UPDATE SET
                        object_id = COALESCE(excluded.object_id, teams_person_cache.object_id),
                        display_name = COALESCE(excluded.display_name, teams_person_cache.display_name),
                        email = COALESCE(excluded.email, teams_person_cache.email),
                        job_title = COALESCE(excluded.job_title, teams_person_cache.job_title),
                        department = COALESCE(excluded.department, teams_person_cache.department),
                        company_name = COALESCE(excluded.company_name, teams_person_cache.company_name),
                        is_external = excluded.is_external,
                        resolved_at_ms = excluded.resolved_at_ms
                    """,
                    (
                        mri,
                        e.get("object_id"),
                        e.get("display_name"),
                        e.get("email"),
                        e.get("job_title"),
                        e.get("department"),
                        e.get("company_name"),
                        1 if e.get("is_external") else 0,
                        resolved_at,
                    ),
                )
                count += 1
        return count

    # ------------------------------------------------------------------
    # Attention & Conversations
    # ------------------------------------------------------------------

    def count_open_attention(self, account_id: Optional[str] = None) -> int:
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return 0
            row = conn.execute(
                "SELECT COUNT(*) AS cnt FROM teams_attention WHERE account_id = ? AND state = 'open'",
                (acct,),
            ).fetchone()
            return int(row["cnt"]) if row else 0
        finally:
            conn.close()

    def purge_virtual_streams(self, account_id: Optional[str] = None) -> int:
        """Remove persisted Teams internal 48:* virtual streams (keeping 48:notes)."""
        cond = "(LOWER(conversation_id) LIKE '48:%' AND LOWER(conversation_id) != '48:notes')"
        files_to_unlink: list[str] = []
        att_ids_to_purge: list[int] = []
        purged = 0
        with self.db.transaction() as conn:
            acct = self._resolve_account_id(conn, account_id) if account_id is None else account_id
            acct_filter = "account_id = ? AND " if acct else ""
            params: tuple[Any, ...] = (acct,) if acct else ()

            m_acct = "m.account_id = ? AND " if acct else ""
            att_rows = conn.execute(
                f"""
                SELECT a.id, a.cache_path
                  FROM teams_attachment a
                  JOIN teams_message m ON m.id = a.message_rowid
                 WHERE {m_acct}{cond.replace('conversation_id', 'm.conversation_id')}
                """,
                params,
            ).fetchall()
            att_ids_to_purge = [int(r["id"]) for r in att_rows]
            files_to_unlink = [str(r["cache_path"]) for r in att_rows if r["cache_path"]]

            msg_ids_sql = f"SELECT id FROM teams_message WHERE {acct_filter}{cond}"
            conn.execute(
                f"DELETE FROM teams_attachment WHERE message_rowid IN ({msg_ids_sql})",
                params,
            )
            conn.execute(
                f"DELETE FROM teams_message_mention WHERE message_rowid IN ({msg_ids_sql})",
                params,
            )
            conn.execute(
                f"DELETE FROM teams_message_raw WHERE message_rowid IN ({msg_ids_sql})",
                params,
            )
            conn.execute(f"DELETE FROM teams_message WHERE {acct_filter}{cond}", params)
            conn.execute(f"DELETE FROM teams_attention WHERE {acct_filter}{cond}", params)
            conn.execute(f"DELETE FROM teams_digest WHERE {acct_filter}{cond}", params)
            conn.execute(
                f"DELETE FROM teams_conversation_member WHERE {acct_filter}{cond}",
                params,
            )
            cur = conn.execute(f"DELETE FROM teams_conversation WHERE {acct_filter}{cond}", params)
            purged = int(cur.rowcount or 0)

        media_root = self._resolve_media_root()
        for path in files_to_unlink:
            _unlink_quietly(path, media_root=media_root)
        self._purge_library_attachments(att_ids_to_purge)
        return purged

    def upsert_conversation(self, conv: dict[str, Any], *, now_ms: Optional[int] = None) -> None:
        ts = _now_ms() if now_ms is None else int(now_ms)
        conv_id = canonical_conversation_id(conv["conversation_id"])
        account_id = conv["account_id"]
        chat_type = conv.get("chat_type", "group")
        avatar_source_url = _clean_avatar_source_url(conv.get("avatar_source_url"))
        roster_known = 1 if (conv.get("roster_known") or chat_type == "notes") else 0
        roster_verified_at_ms = (
            conv.get("roster_verified_at_ms")
            if "roster_verified_at_ms" in conv
            else (ts if roster_known == 1 else None)
        )
        delta_token = conv.get("delta_token")
        last_msg_id = conv.get("last_message_id")
        last_msg_at = conv.get("last_message_at_ms")
        ingested_last_id = conv.get("ingested_last_message_id")
        ingested_last_at = conv.get("ingested_last_message_at_ms")
        if "sync_dirty" in conv and conv.get("sync_dirty") is not None:
            sync_dirty = 1 if conv.get("sync_dirty") else 0
        else:
            sync_dirty = (
                1
                if (
                    delta_token is None
                    or (last_msg_id is not None and int(last_msg_id) > int(ingested_last_id or 0))
                    or (last_msg_at is not None and int(last_msg_at) > int(ingested_last_at or 0))
                )
                else 0
            )
        with self.db.transaction() as conn:
            conn.execute(
                """
                INSERT INTO teams_conversation (
                    account_id, conversation_id, chat_type, topic, display_name,
                    tenant_id, team_id, team_name, avatar_source_url,
                    has_external_members, member_count, roster_known, roster_verified_at_ms,
                    server_read_horizon_id, local_seen_through_id,
                    sync_policy_user, sync_policy_effective, ai_policy,
                    delta_token, backfill_cursor, backfill_floor_ms,
                    is_muted, is_pinned, is_favorite,
                    last_message_id, last_message_at_ms,
                    ingested_last_message_id, ingested_last_message_at_ms,
                    sync_dirty, last_synced_at_ms,
                    access_status, updated_at_ms
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(account_id, conversation_id) DO UPDATE SET
                    chat_type = excluded.chat_type,
                    topic = COALESCE(excluded.topic, teams_conversation.topic),
                    display_name = CASE
                        WHEN excluded.display_name != '' THEN excluded.display_name
                        ELSE teams_conversation.display_name
                    END,
                    tenant_id = COALESCE(excluded.tenant_id, teams_conversation.tenant_id),
                    team_id = COALESCE(excluded.team_id, teams_conversation.team_id),
                    team_name = COALESCE(excluded.team_name, teams_conversation.team_name),
                    avatar_source_url = COALESCE(
                        NULLIF(excluded.avatar_source_url, ''),
                        teams_conversation.avatar_source_url
                    ),
                    roster_known = CASE
                        WHEN excluded.roster_known = 1 THEN 1
                        ELSE teams_conversation.roster_known
                    END,
                    roster_verified_at_ms = COALESCE(
                        teams_conversation.roster_verified_at_ms,
                        excluded.roster_verified_at_ms
                    ),
                    has_external_members = CASE
                        WHEN excluded.roster_known = 1 THEN excluded.has_external_members
                        ELSE MAX(teams_conversation.has_external_members, excluded.has_external_members)
                    END,
                    member_count = CASE
                        WHEN excluded.roster_known = 1 THEN excluded.member_count
                        WHEN excluded.member_count > 0 THEN excluded.member_count
                        ELSE teams_conversation.member_count
                    END,
                    server_read_horizon_id = CASE
                        WHEN excluded.server_read_horizon_id IS NOT NULL
                             AND (teams_conversation.server_read_horizon_id IS NULL
                                  OR excluded.server_read_horizon_id > teams_conversation.server_read_horizon_id)
                            THEN excluded.server_read_horizon_id
                        ELSE teams_conversation.server_read_horizon_id
                    END,
                    sync_policy_effective = CASE
                        WHEN teams_conversation.sync_policy_user IS NOT NULL
                            THEN teams_conversation.sync_policy_user
                        ELSE excluded.sync_policy_effective
                    END,
                    is_muted = excluded.is_muted,
                    is_pinned = excluded.is_pinned,
                    is_favorite = excluded.is_favorite,
                    last_message_id = CASE
                        WHEN excluded.last_message_id IS NOT NULL
                             AND (teams_conversation.last_message_id IS NULL
                                  OR excluded.last_message_id > teams_conversation.last_message_id)
                            THEN excluded.last_message_id
                        ELSE teams_conversation.last_message_id
                    END,
                    last_message_at_ms = CASE
                        WHEN excluded.last_message_at_ms IS NOT NULL
                             AND (teams_conversation.last_message_at_ms IS NULL
                                  OR excluded.last_message_at_ms > teams_conversation.last_message_at_ms)
                            THEN excluded.last_message_at_ms
                        ELSE teams_conversation.last_message_at_ms
                    END,
                    sync_dirty = CASE
                        WHEN teams_conversation.sync_dirty = 1 THEN 1
                        WHEN teams_conversation.delta_token IS NULL THEN 1
                        WHEN excluded.last_message_id IS NOT NULL
                             AND excluded.last_message_id > COALESCE(teams_conversation.ingested_last_message_id, 0)
                            THEN 1
                        WHEN (excluded.last_message_id IS NULL OR COALESCE(teams_conversation.ingested_last_message_id, 0) = 0)
                             AND excluded.last_message_at_ms IS NOT NULL
                             AND excluded.last_message_at_ms > COALESCE(teams_conversation.ingested_last_message_at_ms, 0)
                            THEN 1
                        ELSE teams_conversation.sync_dirty
                    END,
                    updated_at_ms = excluded.updated_at_ms
                """,
                (
                    account_id,
                    conv_id,
                    chat_type,
                    conv.get("topic"),
                    conv.get("display_name") or "",
                    conv.get("tenant_id"),
                    conv.get("team_id"),
                    conv.get("team_name"),
                    avatar_source_url,
                    1 if conv.get("has_external_members") else 0,
                    int(conv.get("member_count") or 0),
                    roster_known,
                    roster_verified_at_ms,
                    conv.get("server_read_horizon_id"),
                    conv.get("local_seen_through_id"),
                    conv.get("sync_policy_user"),
                    conv.get("sync_policy_effective", "mentions_only"),
                    conv.get("ai_policy", "enabled"),
                    delta_token,
                    conv.get("backfill_cursor"),
                    conv.get("backfill_floor_ms"),
                    1 if conv.get("is_muted") else 0,
                    1 if conv.get("is_pinned") else 0,
                    1 if conv.get("is_favorite") else 0,
                    last_msg_id,
                    last_msg_at,
                    ingested_last_id,
                    ingested_last_at,
                    sync_dirty,
                    conv.get("last_synced_at_ms"),
                    conv.get("access_status", "ok"),
                    ts,
                ),
            )

    def _hydrate_conversation_rows(
        self,
        conn: sqlite3.Connection,
        account_id: str,
        rows: list[sqlite3.Row],
    ) -> list[dict[str, Any]]:
        """Enrich conversation rows with resolved fallback names, peer MRIs, and avatar members."""
        if not rows:
            return []
        acct_row = conn.execute(
            "SELECT user_mri FROM teams_account WHERE account_id = ?",
            (account_id,),
        ).fetchone()
        self_mri = (
            str(acct_row["user_mri"]).strip().lower()
            if acct_row and acct_row["user_mri"]
            else account_id.split(":", 1)[1].strip().lower()
        )
        cids = [str(r["conversation_id"]) for r in rows]

        # teams_person_cache.mri is stored lowercase; wrapping it in LOWER() would skip its
        # primary key and scan the whole directory once per message.
        members_by_conv: dict[str, list[dict[str, Any]]] = {cid: [] for cid in cids}
        senders_by_conv: dict[str, list[dict[str, Any]]] = {cid: [] for cid in cids}
        for i in range(0, len(cids), _IN_CHUNK_SIZE):
            chunk = cids[i : i + _IN_CHUNK_SIZE]
            ph = ",".join("?" for _ in chunk)
            for mr in conn.execute(
                f"""
                SELECT tm.conversation_id, tm.mri,
                       COALESCE(NULLIF(tm.display_name, ''), NULLIF(pc.display_name, '')) AS name
                  FROM teams_conversation_member tm
                  LEFT JOIN teams_person_cache pc ON pc.mri = LOWER(tm.mri)
                 WHERE tm.account_id = ? AND tm.conversation_id IN ({ph})
                 ORDER BY CASE WHEN COALESCE(NULLIF(tm.display_name, ''), NULLIF(pc.display_name, '')) IS NULL THEN 1 ELSE 0 END,
                          COALESCE(NULLIF(tm.display_name, ''), NULLIF(pc.display_name, ''), tm.mri) COLLATE NOCASE ASC
                """,
                [account_id, *chunk],
            ).fetchall():
                mri = str(mr["mri"] or "").strip().lower()
                if not mri or mri == self_mri or mri.startswith(("19:", "48:")):
                    continue
                members_by_conv[str(mr["conversation_id"])].append(
                    {"mri": mri, "display_name": _clean_display_candidate(mr["name"])}
                )

            for sr in conn.execute(
                f"""
                SELECT m.conversation_id, m.sender_mri AS mri,
                       MAX(COALESCE(NULLIF(m.sender_name, ''), NULLIF(pc.display_name, ''))) AS name,
                       MAX(m.message_id) AS last_mid
                  FROM teams_message m
                  LEFT JOIN teams_person_cache pc ON pc.mri = LOWER(m.sender_mri)
                 WHERE m.account_id = ? AND m.conversation_id IN ({ph})
                   AND m.is_from_me = 0
                   AND m.sender_mri IS NOT NULL
                   AND LOWER(m.sender_mri) NOT LIKE '19:%'
                   AND LOWER(m.sender_mri) NOT LIKE '48:%'
                 GROUP BY m.conversation_id, LOWER(m.sender_mri)
                 ORDER BY last_mid DESC
                """,
                [account_id, *chunk],
            ).fetchall():
                mri = str(sr["mri"] or "").strip().lower()
                if not mri or mri == self_mri:
                    continue
                senders_by_conv[str(sr["conversation_id"])].append(
                    {"mri": mri, "display_name": _clean_display_candidate(sr["name"])}
                )

        # Look up cached person names for 1:1 GUIDs if still missing
        person_by_mri: dict[str, Optional[str]] = {}
        needed_mris: set[str] = set()
        for r in rows:
            cid = str(r["conversation_id"])
            if r["chat_type"] == "oneOnOne":
                m_g = _ONE_ON_ONE_M_RE.match(cid)
                if m_g:
                    for g in (m_g.group(1), m_g.group(2)):
                        cand = f"8:orgid:{g.lower()}"
                        if cand != self_mri:
                            needed_mris.add(cand)
        if needed_mris:
            cached = self.get_cached_persons(sorted(needed_mris))
            for m_k, prof in cached.items():
                person_by_mri[m_k] = _clean_display_candidate(prof.get("display_name"))

        out: list[dict[str, Any]] = []
        for r in rows:
            d = dict(r)
            cid = str(d["conversation_id"])
            chat_type = str(d.get("chat_type") or "group")
            raw_disp = _clean_display_candidate(d.get("display_name"))
            raw_topic = _clean_display_candidate(d.get("topic"))
            team_name = _clean_display_candidate(d.get("team_name"))

            # Deduplicated ordered participant list (roster preferred, else recent non-self senders)
            combined_peers: list[dict[str, Any]] = []
            seen_peer_mris: set[str] = set()
            for entry in [*members_by_conv.get(cid, []), *senders_by_conv.get(cid, [])]:
                mri = entry["mri"]
                if mri not in seen_peer_mris:
                    seen_peer_mris.add(mri)
                    combined_peers.append(entry)

            peer_mri: Optional[str] = None
            if chat_type == "oneOnOne":
                if combined_peers:
                    peer_mri = combined_peers[0]["mri"]
                else:
                    m_g = _ONE_ON_ONE_M_RE.match(cid)
                    if m_g:
                        for g in (m_g.group(1), m_g.group(2)):
                            cand = f"8:orgid:{g.lower()}"
                            if cand != self_mri:
                                peer_mri = cand
                                break
            d["peer_mri"] = peer_mri
            d["avatar_members"] = (
                combined_peers[:4]
                if chat_type in ("group", "meeting", "channel") and not _clean_avatar_source_url(d.get("avatar_source_url"))
                else []
            )

            resolved = _clean_display_candidate(d.get("resolved_display_name"))
            if chat_type == "channel":
                ch_label = raw_disp or raw_topic
                if team_name and ch_label and team_name.lower() != ch_label.lower() and team_name.lower() not in ch_label.lower():
                    resolved = f"{team_name} · {ch_label}"
                else:
                    resolved = ch_label or team_name or resolved
            else:
                resolved = resolved or raw_disp or raw_topic

            if not resolved:
                if chat_type == "notes":
                    resolved = "Notes"
                elif chat_type == "oneOnOne" and peer_mri:
                    resolved = person_by_mri.get(peer_mri) or (
                        combined_peers[0].get("display_name") if combined_peers else None
                    )
                if not resolved and combined_peers:
                    peer_names = [
                        p["display_name"]
                        for p in combined_peers
                        if p.get("display_name")
                    ]
                    if peer_names:
                        if len(peer_names) > 4:
                            resolved = ", ".join(peer_names[:4]) + f" 等 {len(peer_names)} 人"
                        else:
                            resolved = ", ".join(peer_names[:4])

            d["resolved_display_name"] = resolved or ""
            out.append(d)
        return out

    def _conv_select_sql(self) -> str:
        return """
            SELECT c.*,
                   COALESCE(
                       NULLIF(c.display_name, ''),
                       CASE
                           WHEN c.chat_type = 'notes' THEN 'Notes'
                           WHEN c.chat_type = 'oneOnOne' THEN COALESCE(
                               (
                                   SELECT NULLIF(m.sender_name, '')
                                     FROM teams_message m
                                    WHERE m.account_id = c.account_id
                                      AND m.conversation_id = c.conversation_id
                                      AND m.is_from_me = 0
                                      AND m.sender_name IS NOT NULL
                                      AND m.sender_name != ''
                                    ORDER BY m.message_id DESC
                                    LIMIT 1
                               ),
                               (
                                   SELECT NULLIF(p.display_name, '')
                                     FROM teams_person_cache p
                                    WHERE p.mri != SUBSTR(c.account_id, INSTR(c.account_id, ':') + 1)
                                      AND INSTR(LOWER(c.conversation_id), LOWER(REPLACE(p.mri, '8:orgid:', ''))) > 0
                                    LIMIT 1
                               )
                           )
                       END,
                       ''
                   ) AS resolved_display_name,
                   CASE
                       WHEN c.last_message_id IS NOT NULL
                            AND c.last_message_id > MAX(COALESCE(c.local_seen_through_id, 0), COALESCE(c.server_read_horizon_id, 0))
                       THEN 1 ELSE 0
                   END AS is_unread,
                   (
                       SELECT COUNT(*)
                         FROM teams_attention a
                        WHERE a.account_id = c.account_id
                          AND a.conversation_id = c.conversation_id
                          AND a.state = 'open'
                   ) AS open_attention_count,
                   (
                       SELECT COUNT(*)
                         FROM teams_message m
                        WHERE m.account_id = c.account_id
                          AND m.conversation_id = c.conversation_id
                          AND m.mentions_me = 1
                          AND m.deleted_at_ms IS NULL
                          AND m.message_id > MAX(COALESCE(c.local_seen_through_id, 0), COALESCE(c.server_read_horizon_id, 0))
                   ) AS unread_mention_count,
                   (
                       SELECT m.content_text
                         FROM teams_message m
                        WHERE m.account_id = c.account_id
                          AND m.conversation_id = c.conversation_id
                          AND m.deleted_at_ms IS NULL
                          AND m.content_text != ''
                        ORDER BY m.message_id DESC
                        LIMIT 1
                   ) AS last_message_preview
              FROM teams_conversation c
        """

    def _build_conv_where(
        self,
        account_id: str,
        filter_kind: str,
        query: Optional[str],
    ) -> tuple[str, list[Any]]:
        clauses = [
            "c.account_id = ?",
            "(LOWER(c.conversation_id) = '48:notes' OR LOWER(c.conversation_id) NOT LIKE '48:%')",
            """NOT (
                c.chat_type = 'meeting'
                AND c.display_name = ''
                AND COALESCE(c.topic, '') = ''
                AND COALESCE(c.member_count, 0) = 0
                AND NOT EXISTS (
                    SELECT 1 FROM teams_conversation_member cm
                     WHERE cm.account_id = c.account_id
                       AND cm.conversation_id = c.conversation_id
                )
                AND NOT EXISTS (
                    SELECT 1 FROM teams_message m
                     WHERE m.account_id = c.account_id
                       AND m.conversation_id = c.conversation_id
                )
            )""",
        ]
        params: list[Any] = [account_id]

        if filter_kind == "attention":
            clauses.append(
                "EXISTS (SELECT 1 FROM teams_attention a "
                "WHERE a.account_id = c.account_id AND a.conversation_id = c.conversation_id AND a.state = 'open')"
            )
        elif filter_kind == "mentions":
            clauses.append(
                "EXISTS (SELECT 1 FROM teams_message m "
                "WHERE m.account_id = c.account_id AND m.conversation_id = c.conversation_id "
                "AND m.mentions_me = 1 AND m.deleted_at_ms IS NULL "
                "AND m.message_id > MAX(COALESCE(c.local_seen_through_id, 0), COALESCE(c.server_read_horizon_id, 0)))"
            )
        elif filter_kind == "unread":
            clauses.append(
                "c.last_message_id IS NOT NULL "
                "AND c.last_message_id > MAX(COALESCE(c.local_seen_through_id, 0), COALESCE(c.server_read_horizon_id, 0))"
            )
        elif filter_kind in ("oneOnOne", "group", "channel", "meeting", "notes"):
            clauses.append("c.chat_type = ?")
            params.append(filter_kind)

        if query and query.strip():
            like = f"%{escape_like_value(query.strip())}%"
            clauses.append(
                "(c.display_name LIKE ? ESCAPE '\\' OR COALESCE(c.topic, '') LIKE ? ESCAPE '\\' "
                "OR COALESCE(c.team_name, '') LIKE ? ESCAPE '\\' "
                "OR EXISTS (SELECT 1 FROM teams_conversation_member tm WHERE tm.account_id = c.account_id "
                "AND tm.conversation_id = c.conversation_id AND COALESCE(tm.display_name, '') LIKE ? ESCAPE '\\'))"
            )
            params.extend([like, like, like, like])

        return " WHERE " + " AND ".join(clauses), params

    def list_conversations(
        self,
        account_id: Optional[str] = None,
        *,
        filter_kind: str = "all",
        query: Optional[str] = None,
        limit: int = 50,
        offset: int = 0,
    ) -> list[dict[str, Any]]:
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return []
            where_sql, params = self._build_conv_where(acct, filter_kind, query)
            sql = (
                self._conv_select_sql()
                + where_sql
                + " ORDER BY c.is_pinned DESC, COALESCE(c.last_message_at_ms, 0) DESC, c.conversation_id ASC LIMIT ? OFFSET ?"
            )
            rows = conn.execute(sql, [*params, int(limit), int(offset)]).fetchall()
            return self._hydrate_conversation_rows(conn, acct, rows)
        finally:
            conn.close()

    def count_conversations(
        self,
        account_id: Optional[str] = None,
        *,
        filter_kind: str = "all",
        query: Optional[str] = None,
    ) -> int:
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return 0
            where_sql, params = self._build_conv_where(acct, filter_kind, query)
            row = conn.execute(
                f"SELECT COUNT(*) AS cnt FROM teams_conversation c{where_sql}",
                params,
            ).fetchone()
            return int(row["cnt"]) if row else 0
        finally:
            conn.close()

    def get_conversation(
        self,
        conversation_id: str,
        account_id: Optional[str] = None,
    ) -> Optional[dict[str, Any]]:
        conv_id = canonical_conversation_id(conversation_id)
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return None
            row = conn.execute(
                self._conv_select_sql()
                + " WHERE c.account_id = ? AND c.conversation_id = ?",
                (acct, conv_id),
            ).fetchone()
            if not row:
                return None
            return self._hydrate_conversation_rows(conn, acct, [row])[0]
        finally:
            conn.close()

    def get_conversation_members(
        self,
        conversation_id: str,
        account_id: Optional[str] = None,
    ) -> list[dict[str, Any]]:
        conv_id = canonical_conversation_id(conversation_id)
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return []
            rows = conn.execute(
                """
                SELECT * FROM teams_conversation_member
                 WHERE account_id = ? AND conversation_id = ?
                 ORDER BY COALESCE(display_name, mri) COLLATE NOCASE ASC
                """,
                (acct, conv_id),
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    def ensure_one_on_one_members(
        self,
        conversation_id: str,
        account_id: Optional[str] = None,
        *,
        now_ms: Optional[int] = None,
    ) -> list[dict[str, Any]]:
        """Synthesize and persist 2-participant roster for 1:1 chats when ``teams_conversation_member`` is empty."""
        conv_id = canonical_conversation_id(conversation_id)
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return []
            existing = conn.execute(
                """
                SELECT * FROM teams_conversation_member
                 WHERE account_id = ? AND conversation_id = ?
                 ORDER BY COALESCE(display_name, mri) COLLATE NOCASE ASC
                """,
                (acct, conv_id),
            ).fetchall()
            if existing:
                return [dict(r) for r in existing]

            conv = conn.execute(
                "SELECT chat_type, display_name FROM teams_conversation WHERE account_id = ? AND conversation_id = ?",
                (acct, conv_id),
            ).fetchone()
            if conv is None or str(conv["chat_type"]) != "oneOnOne":
                return []

            acct_row = conn.execute(
                "SELECT user_mri, email, display_name, tenant_id FROM teams_account WHERE account_id = ?",
                (acct,),
            ).fetchone()
            if acct_row is None:
                return []
            self_mri = normalize_mri(str(acct_row["user_mri"] or "")) or str(acct_row["user_mri"] or "").strip().lower()
            peer_mri: Optional[str] = None
            m_g = _ONE_ON_ONE_M_RE.match(conv_id)
            if m_g:
                for guid in (m_g.group(1), m_g.group(2)):
                    cand = f"8:orgid:{guid.lower()}"
                    if cand != self_mri:
                        peer_mri = cand
                        break
            if not peer_mri:
                sender_row = conn.execute(
                    """
                    SELECT sender_mri FROM teams_message
                     WHERE account_id = ? AND conversation_id = ? AND is_from_me = 0
                       AND sender_mri IS NOT NULL
                     ORDER BY message_id DESC LIMIT 1
                    """,
                    (acct, conv_id),
                ).fetchone()
                if sender_row:
                    peer_mri = normalize_mri(str(sender_row["sender_mri"]))

            if not self_mri or not peer_mri:
                return []

            ts = _now_ms() if now_ms is None else int(now_ms)
            person_rows = conn.execute(
                """
                SELECT LOWER(mri) AS mri_l, display_name, email, is_external
                  FROM teams_person_cache
                 WHERE LOWER(mri) IN (?, ?)
                """,
                (self_mri, peer_mri),
            ).fetchall()
            cached = {str(r["mri_l"]): dict(r) for r in person_rows}

            peer_msg = conn.execute(
                """
                SELECT sender_name FROM teams_message
                 WHERE account_id = ? AND conversation_id = ? AND LOWER(sender_mri) = ?
                   AND sender_name IS NOT NULL AND sender_name != ''
                 ORDER BY message_id DESC LIMIT 1
                """,
                (acct, conv_id, peer_mri),
            ).fetchone()
            peer_cache = cached.get(peer_mri) or {}
            peer_name = (
                _clean_display_candidate(peer_cache.get("display_name"))
                or _clean_display_candidate(peer_msg["sender_name"] if peer_msg else None)
                or _clean_display_candidate(conv["display_name"])
            )
            self_cache = cached.get(self_mri) or {}
            self_name = (
                _clean_display_candidate(acct_row["display_name"])
                or _clean_display_candidate(self_cache.get("display_name"))
            )
            members_payload = [
                {
                    "mri": self_mri,
                    "display_name": self_name,
                    "email": acct_row["email"] or self_cache.get("email"),
                    "role": "Admin",
                    "is_external": False,
                    "external_resolved": True,
                    "is_bot": False,
                    "resolved_at_ms": ts,
                },
                {
                    "mri": peer_mri,
                    "display_name": peer_name,
                    "email": peer_cache.get("email"),
                    "role": "Admin",
                    "is_external": bool(peer_cache.get("is_external")) if peer_cache else None,
                    "external_resolved": bool(peer_cache) or not peer_mri.startswith(("8:teamsvisitor:", "8:live:", "8:skypeid:")),
                    "is_bot": peer_mri.startswith("28:"),
                    "resolved_at_ms": ts,
                },
            ]
        finally:
            conn.close()

        self.replace_conversation_members(
            acct,
            conv_id,
            members_payload,
            all_external_resolved=True,
            now_ms=ts,
        )
        return self.get_conversation_members(conv_id, acct)

    def invalidate_conversation_roster(self, account_id: str, conversation_id: str) -> None:
        """Clear roster verification timestamp & cooldown so membership updates refresh incrementally."""
        conv_id = canonical_conversation_id(conversation_id)
        if not account_id or not conv_id:
            return
        with self.db.transaction() as conn:
            conn.execute(
                """
                UPDATE teams_conversation
                   SET roster_verified_at_ms = NULL
                 WHERE account_id = ? AND conversation_id = ?
                """,
                (account_id, conv_id),
            )
            conn.execute(
                "DELETE FROM teams_sync_state WHERE key = ?",
                (f"roster.checked.{account_id}.{conv_id}",),
            )

    def search_cached_persons(
        self,
        query: str,
        *,
        account_id: Optional[str] = None,
        limit: int = 15,
    ) -> list[dict[str, Any]]:
        """Search locally cached directory profiles and synced conversation members."""
        q = (query or "").strip()
        if not q:
            return []
        like = f"%{escape_like_value(q)}%"
        lim = max(1, min(int(limit), 50))
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            by_mri: dict[str, dict[str, Any]] = {}
            for row in conn.execute(
                """
                SELECT mri, display_name, email, job_title, department, company_name, is_external
                  FROM teams_person_cache
                 WHERE LOWER(mri) NOT LIKE '28:%'
                   AND (
                       COALESCE(display_name, '') LIKE ? ESCAPE '\\'
                       OR COALESCE(email, '') LIKE ? ESCAPE '\\'
                   )
                 ORDER BY COALESCE(display_name, email, mri) COLLATE NOCASE ASC
                 LIMIT ?
                """,
                (like, like, lim),
            ).fetchall():
                mri = normalize_mri(str(row["mri"] or ""))
                if not mri or mri in by_mri:
                    continue
                by_mri[mri] = {
                    "mri": mri,
                    "display_name": _clean_display_candidate(row["display_name"]) or str(row["email"] or mri),
                    "email": row["email"],
                    "job_title": row["job_title"],
                    "department": row["department"],
                    "company_name": row["company_name"],
                    "is_external": bool(row["is_external"]),
                }
            if acct and len(by_mri) < lim:
                for row in conn.execute(
                    """
                    SELECT DISTINCT LOWER(mri) AS mri_l, display_name, email, is_external
                      FROM teams_conversation_member
                     WHERE account_id = ?
                       AND is_bot = 0
                       AND LOWER(mri) NOT LIKE '28:%'
                       AND (
                           COALESCE(display_name, '') LIKE ? ESCAPE '\\'
                           OR COALESCE(email, '') LIKE ? ESCAPE '\\'
                       )
                     ORDER BY COALESCE(display_name, email, mri) COLLATE NOCASE ASC
                     LIMIT ?
                    """,
                    (acct, like, like, lim),
                ).fetchall():
                    mri = normalize_mri(str(row["mri_l"] or ""))
                    if not mri or mri in by_mri:
                        continue
                    by_mri[mri] = {
                        "mri": mri,
                        "display_name": _clean_display_candidate(row["display_name"]) or str(row["email"] or mri),
                        "email": row["email"],
                        "job_title": None,
                        "department": None,
                        "company_name": None,
                        "is_external": bool(row["is_external"]),
                    }
                    if len(by_mri) >= lim:
                        break
            return list(by_mri.values())[:lim]
        finally:
            conn.close()

    def replace_conversation_members(
        self,
        account_id: str,
        conversation_id: str,
        members: Sequence[dict[str, Any]],
        *,
        all_external_resolved: Optional[bool] = None,
        now_ms: Optional[int] = None,
    ) -> None:
        conv_id = canonical_conversation_id(conversation_id)
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            conn.execute(
                "DELETE FROM teams_conversation_member WHERE account_id = ? AND conversation_id = ?",
                (account_id, conv_id),
            )
            has_ext = 0
            count = 0
            unresolved_external = False
            acct_row = conn.execute(
                "SELECT tenant_id, user_mri FROM teams_account WHERE account_id = ?",
                (account_id,),
            ).fetchone()
            acct_tenant = str(acct_row["tenant_id"] or "").strip().lower() if acct_row else ""
            acct_self_mri = (
                normalize_mri(str(acct_row["user_mri"])) or str(acct_row["user_mri"] or "").strip().lower()
                if acct_row
                else ""
            )

            mris_lower: list[str] = []
            for m in members:
                mri = str(m.get("mri") or "").strip().lower()
                if mri:
                    mris_lower.append(mri)
            cached_ext: dict[str, int] = {}
            for idx in range(0, len(mris_lower), _IN_CHUNK_SIZE):
                chunk = mris_lower[idx : idx + _IN_CHUNK_SIZE]
                ph = ",".join("?" for _ in chunk)
                for row in conn.execute(
                    f"SELECT LOWER(mri) AS mri_l, is_external FROM teams_person_cache WHERE LOWER(mri) IN ({ph})",
                    chunk,
                ).fetchall():
                    cached_ext[str(row["mri_l"])] = int(row["is_external"] or 0)

            for m in members:
                mri = str(m.get("mri") or "").strip().lower()
                if not mri:
                    continue
                is_bot = bool(m.get("is_bot") or mri.startswith("28:"))
                explicit_ext = m.get("is_external")
                member_tenant = str(m.get("tenant_id") or m.get("tenantId") or "").strip().lower()
                member_email = str(m.get("email") or "").strip()
                user_type = str(m.get("user_type") or m.get("userType") or "").strip().lower()
                tenant_mismatch = bool(member_tenant and acct_tenant and member_tenant != acct_tenant)
                prefix_external = mri.startswith(("8:teamsvisitor:", "8:live:", "8:skypeid:"))
                email_external = "#ext#" in member_email.lower()
                guest_flag = bool(m.get("is_guest") or m.get("isGuest") or user_type == "guest")
                cached_flag = cached_ext.get(mri)

                if (
                    bool(explicit_ext)
                    or tenant_mismatch
                    or prefix_external
                    or email_external
                    or guest_flag
                    or cached_flag == 1
                ):
                    is_ext = 1
                elif explicit_ext is not None and not bool(explicit_ext):
                    is_ext = 0
                elif m.get("external_resolved") is False:
                    is_ext = 0
                    if not is_bot and mri != acct_self_mri:
                        unresolved_external = True
                else:
                    is_ext = 0

                if is_ext:
                    has_ext = 1
                conn.execute(
                    """
                    INSERT INTO teams_conversation_member (
                        account_id, conversation_id, mri, display_name, email,
                        role, is_external, is_bot, resolved_at_ms
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        account_id,
                        conv_id,
                        mri,
                        m.get("display_name"),
                        m.get("email"),
                        m.get("role"),
                        is_ext,
                        1 if is_bot else 0,
                        int(m.get("resolved_at_ms") or ts),
                    ),
                )
                count += 1
            eff_resolved = (
                bool(all_external_resolved)
                if all_external_resolved is not None
                else (count > 0 and not unresolved_external)
            )
            roster_known_val = 1 if (count > 0 and eff_resolved) else 0
            verified_at_val = ts if roster_known_val == 1 else None
            conn.execute(
                """
                UPDATE teams_conversation
                   SET member_count = ?,
                       has_external_members = ?,
                       roster_known = ?,
                       roster_verified_at_ms = ?,
                       updated_at_ms = ?
                 WHERE account_id = ? AND conversation_id = ?
                """,
                (count, has_ext, roster_known_val, verified_at_val, ts, account_id, conv_id),
            )

    def upsert_conversation_members(
        self,
        account_id: str,
        conversation_id: str,
        members: Sequence[dict[str, Any]],
        *,
        all_external_resolved: Optional[bool] = None,
        now_ms: Optional[int] = None,
    ) -> None:
        """Store conversation roster and mark ``roster_known = 1`` once external status is resolved."""
        self.replace_conversation_members(
            account_id,
            conversation_id,
            members,
            all_external_resolved=all_external_resolved,
            now_ms=now_ms,
        )

    def update_conversation_policy(
        self,
        conversation_id: str,
        account_id: Optional[str] = None,
        *,
        sync_policy_user: Any = _UNSET,
        sync_policy_effective: Optional[str] = None,
        ai_policy: Optional[str] = None,
        now_ms: Optional[int] = None,
    ) -> Optional[dict[str, Any]]:
        conv_id = canonical_conversation_id(conversation_id)
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return None
            existing = conn.execute(
                "SELECT * FROM teams_conversation WHERE account_id = ? AND conversation_id = ?",
                (acct, conv_id),
            ).fetchone()
            if not existing:
                return None

            new_user_policy = (
                existing["sync_policy_user"]
                if sync_policy_user is _UNSET
                else sync_policy_user
            )
            if sync_policy_effective is not None:
                new_effective = sync_policy_effective
            elif new_user_policy is not None:
                new_effective = new_user_policy
            else:
                new_effective = existing["sync_policy_effective"]

            new_ai = ai_policy if ai_policy is not None else existing["ai_policy"]
            conn.execute(
                """
                UPDATE teams_conversation
                   SET sync_policy_user = ?,
                       sync_policy_effective = ?,
                       ai_policy = ?,
                       updated_at_ms = ?
                 WHERE account_id = ? AND conversation_id = ?
                """,
                (new_user_policy, new_effective, new_ai, ts, acct, conv_id),
            )
        return self.get_conversation(conv_id, acct)

    def update_conversation_sync_progress(
        self,
        account_id: str,
        conversation_id: str,
        *,
        delta_token: Any = _UNSET,
        backfill_cursor: Any = _UNSET,
        backfill_floor_ms: Any = _UNSET,
        last_synced_at_ms: Optional[int] = None,
        ingested_last_message_id: Any = _UNSET,
        ingested_last_message_at_ms: Any = _UNSET,
        sync_dirty: Optional[int] = None,
        access_status: Optional[str] = None,
        now_ms: Optional[int] = None,
    ) -> None:
        conv_id = canonical_conversation_id(conversation_id)
        ts = _now_ms() if now_ms is None else int(now_ms)
        sets = ["updated_at_ms = ?"]
        params: list[Any] = [ts]
        if delta_token is not _UNSET:
            sets.append("delta_token = ?")
            params.append(delta_token)
        if backfill_cursor is not _UNSET:
            sets.append("backfill_cursor = ?")
            params.append(backfill_cursor)
        if backfill_floor_ms is not _UNSET:
            sets.append("backfill_floor_ms = ?")
            params.append(backfill_floor_ms)
        if last_synced_at_ms is not None:
            sets.append("last_synced_at_ms = ?")
            params.append(int(last_synced_at_ms))
        if ingested_last_message_id is not _UNSET and ingested_last_message_id is not None:
            sets.append(
                "ingested_last_message_id = MAX(COALESCE(ingested_last_message_id, 0), ?)"
            )
            params.append(int(ingested_last_message_id))
        if ingested_last_message_at_ms is not _UNSET and ingested_last_message_at_ms is not None:
            sets.append(
                "ingested_last_message_at_ms = MAX(COALESCE(ingested_last_message_at_ms, 0), ?)"
            )
            params.append(int(ingested_last_message_at_ms))
        if sync_dirty is not None:
            sets.append("sync_dirty = ?")
            params.append(1 if sync_dirty else 0)
        if access_status is not None:
            sets.append("access_status = ?")
            params.append(access_status)
        with self.db.transaction() as conn:
            conn.execute(
                f"UPDATE teams_conversation SET {', '.join(sets)} WHERE account_id = ? AND conversation_id = ?",
                [*params, account_id, conv_id],
            )

    def list_dirty_full_conversations(self, account_id: str) -> list[dict[str, Any]]:
        """Return all active ``full``-policy conversations with ``sync_dirty = 1``."""
        conn = self.db.connect()
        try:
            rows = conn.execute(
                """
                SELECT *
                  FROM teams_conversation
                 WHERE account_id = ?
                   AND sync_policy_effective = 'full'
                   AND access_status = 'ok'
                   AND sync_dirty = 1
                 ORDER BY COALESCE(last_message_at_ms, 0) DESC
                """,
                (account_id,),
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    def list_quiet_reconcile_candidates(
        self,
        account_id: str,
        *,
        exclude_ids: Sequence[str] = (),
        max_synced_at_ms: Optional[int] = None,
        limit: int = 3,
    ) -> list[dict[str, Any]]:
        """Return oldest-synced active ``full``-policy chats (including seeded rows with ``delta_token IS NULL``)."""
        conn = self.db.connect()
        try:
            clauses = [
                "account_id = ?",
                "sync_policy_effective = 'full'",
                "access_status = 'ok'",
                "(LOWER(conversation_id) = '48:notes' OR LOWER(conversation_id) NOT LIKE '48:%')",
            ]
            params: list[Any] = [account_id]
            if max_synced_at_ms is not None:
                clauses.append("COALESCE(last_synced_at_ms, 0) <= ?")
                params.append(int(max_synced_at_ms))
            excl = [canonical_conversation_id(c) for c in exclude_ids if c]
            if excl:
                ph = ",".join("?" for _ in excl)
                clauses.append(f"conversation_id NOT IN ({ph})")
                params.extend(excl)
            params.append(max(1, int(limit)))
            rows = conn.execute(
                f"""
                SELECT *
                  FROM teams_conversation
                 WHERE {' AND '.join(clauses)}
                 ORDER BY COALESCE(last_synced_at_ms, 0) ASC, conversation_id ASC
                 LIMIT ?
                """,
                params,
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    def mark_local_seen(
        self,
        conversation_id: str,
        message_id: int,
        account_id: Optional[str] = None,
        *,
        now_ms: Optional[int] = None,
    ) -> Optional[dict[str, Any]]:
        conv_id = canonical_conversation_id(conversation_id)
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return None
            conn.execute(
                """
                UPDATE teams_conversation
                   SET local_seen_through_id = MAX(COALESCE(local_seen_through_id, 0), ?),
                       updated_at_ms = ?
                 WHERE account_id = ? AND conversation_id = ?
                """,
                (int(message_id), ts, acct, conv_id),
            )
        return self.get_conversation(conv_id, acct)

    def update_server_read_horizon(
        self,
        conversation_id: str,
        message_id: int,
        account_id: Optional[str] = None,
        *,
        now_ms: Optional[int] = None,
    ) -> Optional[dict[str, Any]]:
        conv_id = canonical_conversation_id(conversation_id)
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return None
            conn.execute(
                """
                UPDATE teams_conversation
                   SET server_read_horizon_id = MAX(COALESCE(server_read_horizon_id, 0), ?),
                       updated_at_ms = ?
                 WHERE account_id = ? AND conversation_id = ?
                """,
                (int(message_id), ts, acct, conv_id),
            )
        return self.get_conversation(conv_id, acct)

    def save_composer_draft(
        self,
        conversation_id: str,
        draft: Optional[str],
        account_id: Optional[str] = None,
        *,
        now_ms: Optional[int] = None,
    ) -> Optional[dict[str, Any]]:
        """Persist or clear ``teams_conversation.composer_draft``."""
        conv_id = canonical_conversation_id(conversation_id)
        ts = _now_ms() if now_ms is None else int(now_ms)
        stored_draft = draft if (draft is not None and draft != "") else None
        with self.db.transaction() as conn:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return None
            conn.execute(
                """
                UPDATE teams_conversation
                   SET composer_draft = ?,
                       updated_at_ms = ?
                 WHERE account_id = ? AND conversation_id = ?
                """,
                (stored_draft, ts, acct, conv_id),
            )
        return self.get_conversation(conv_id, acct)

    def list_outbound(
        self,
        conversation_id: Optional[str] = None,
        account_id: Optional[str] = None,
        *,
        statuses: Optional[Sequence[str]] = None,
        sent_since_ms: Optional[int] = None,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        """List ``teams_outbound`` rows (optionally filtered by conversation and statuses)."""
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return []
            clauses = ["account_id = ?"]
            params: list[Any] = [acct]
            if conversation_id is not None:
                clauses.append("conversation_id = ?")
                params.append(canonical_conversation_id(conversation_id))
            if statuses:
                if sent_since_ms is not None and "sent" in statuses:
                    non_sent = [s for s in statuses if s != "sent"]
                    if non_sent:
                        ph = ",".join("?" for _ in non_sent)
                        clauses.append(f"(status IN ({ph}) OR (status = 'sent' AND updated_at_ms >= ?))")
                        params.extend(non_sent)
                        params.append(int(sent_since_ms))
                    else:
                        clauses.append("status = 'sent' AND updated_at_ms >= ?")
                        params.append(int(sent_since_ms))
                else:
                    ph = ",".join("?" for _ in statuses)
                    clauses.append(f"status IN ({ph})")
                    params.extend(statuses)
            sql = (
                "SELECT * FROM teams_outbound "
                f"WHERE {' AND '.join(clauses)} "
                "ORDER BY created_at_ms DESC, rowid DESC LIMIT ?"
            )
            params.append(int(limit))
            rows = list(reversed(conn.execute(sql, params).fetchall()))
            out: list[dict[str, Any]] = []
            for r in rows:
                d = dict(r)
                d["mentions"] = _parse_json_safe(d.get("mentions_json"), [])
                d["attachments"] = _parse_json_safe(d.get("attachments_json"), [])
                out.append(d)
            return out
        finally:
            conn.close()

    @staticmethod
    def _collect_attachment_cleanup_for_message(
        conn: sqlite3.Connection,
        message_rowid: int,
    ) -> tuple[list[int], list[str]]:
        rows = conn.execute(
            "SELECT id, cache_path FROM teams_attachment WHERE message_rowid = ?",
            (int(message_rowid),),
        ).fetchall()
        return (
            [int(r["id"]) for r in rows],
            [str(r["cache_path"]) for r in rows if r["cache_path"]],
        )

    def _purge_library_attachments(
        self,
        attachment_ids: Sequence[int],
        *,
        only_file_ids: Optional[Sequence[int]] = None,
    ) -> int:
        """Remove any ``msteams:attachment:<id>`` archive & FTS/vector rows from sibling ``library.db``."""
        unique_ids = list(dict.fromkeys(int(aid) for aid in attachment_ids if aid is not None))
        if not unique_ids:
            return 0
        only_id_set = (
            {int(fid) for fid in only_file_ids if fid is not None}
            if only_file_ids is not None
            else None
        )
        if only_id_set is not None and not only_id_set:
            return 0
        if self.sync_store_db_path:
            from src.library.db import library_db_for, library_root_for  # noqa: PLC0415

            lib_db_path = library_db_for(self.sync_store_db_path)
            lib_root = Path(library_root_for(self.sync_store_db_path)).resolve()
        else:
            db_parent = Path(self.db.db_path).resolve().parent
            lib_db_path = str(db_parent / "library.db")
            lib_root = (db_parent / "library").resolve()
        if not os.path.isfile(lib_db_path):
            return 0

        source_refs = [f"msteams:attachment:{aid}" for aid in unique_ids]
        file_ids: list[int] = []
        rel_paths: list[str] = []
        conn = sqlite3.connect(lib_db_path, timeout=5.0)
        conn.row_factory = sqlite3.Row
        try:
            tables = {
                str(r["name"])
                for r in conn.execute(
                    "SELECT name FROM sqlite_master WHERE type='table'"
                ).fetchall()
            }
            if "library_file" not in tables:
                return 0
            for idx in range(0, len(source_refs), _IN_CHUNK_SIZE):
                chunk = source_refs[idx : idx + _IN_CHUNK_SIZE]
                ph = ", ".join("?" for _ in chunk)
                rows = conn.execute(
                    f"SELECT id, rel_path FROM library_file WHERE source = 'chat' AND source_ref IN ({ph})",
                    chunk,
                ).fetchall()
                for r in rows:
                    fid = int(r["id"])
                    if only_id_set is not None and fid not in only_id_set:
                        continue
                    file_ids.append(fid)
                    if r["rel_path"]:
                        rel_paths.append(str(r["rel_path"]))
            if not file_ids:
                return 0
            with conn:
                for idx in range(0, len(file_ids), _IN_CHUNK_SIZE):
                    fid_chunk = file_ids[idx : idx + _IN_CHUNK_SIZE]
                    fph = ", ".join("?" for _ in fid_chunk)
                    for tbl in ("library_history", "library_chunk", "library_text"):
                        if tbl in tables:
                            conn.execute(
                                f"DELETE FROM {tbl} WHERE file_id IN ({fph})",
                                fid_chunk,
                            )
                    conn.execute(f"DELETE FROM library_file WHERE id IN ({fph})", fid_chunk)
        except sqlite3.Error as exc:
            logger.warning(f"[teams-repo] failed to purge library.db attachments: {exc}")
            return 0
        finally:
            conn.close()

        for rel in rel_paths:
            try:
                candidate = (lib_root / rel).resolve()
                if candidate.is_relative_to(lib_root) and candidate.is_file():
                    candidate.unlink()
            except OSError as exc:
                logger.warning(f"[teams-repo] failed to unlink library file {rel!r}: {exc}")
        for fid in file_ids:
            try:
                trash_candidate = (lib_root / ".trash" / str(fid)).resolve()
                if trash_candidate.is_relative_to(lib_root) and trash_candidate.is_file():
                    trash_candidate.unlink()
            except OSError:
                pass
        return len(file_ids)

    def mark_message_deleted_local(
        self,
        conversation_id: str,
        message_id: int,
        account_id: Optional[str] = None,
        *,
        deleted_at_ms: Optional[int] = None,
        now_ms: Optional[int] = None,
    ) -> Optional[dict[str, Any]]:
        """Apply D4 soft-delete tombstone locally (clears text, raw, mentions, media, FTS5)."""
        conv_id = canonical_conversation_id(conversation_id)
        ts = _now_ms() if now_ms is None else int(now_ms)
        del_ts = ts if deleted_at_ms is None else int(deleted_at_ms)
        files_to_unlink: list[str] = []
        att_ids_to_purge: list[int] = []

        with self.db.transaction() as conn:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return None
            existing = conn.execute(
                """
                SELECT id, version
                  FROM teams_message
                 WHERE account_id = ? AND conversation_id = ? AND message_id = ?
                """,
                (acct, conv_id, int(message_id)),
            ).fetchone()
            if existing is None:
                return None

            rowid = int(existing["id"])
            new_version = max(int(existing["version"]) + 1, del_ts)
            att_ids_to_purge, files_to_unlink = self._collect_attachment_cleanup_for_message(
                conn, rowid
            )

            conn.execute(
                """
                UPDATE teams_message
                   SET version = ?,
                       deleted_at_ms = ?,
                       content_text = '',
                       subject = NULL,
                       quoted_message_id = NULL,
                       quoted_preview = NULL,
                       mentions_me = 0,
                       has_attachments = 0,
                       reactions_json = NULL,
                       ingested_at_ms = ?
                 WHERE id = ?
                """,
                (new_version, del_ts, ts, rowid),
            )
            conn.execute("DELETE FROM teams_message_raw WHERE message_rowid = ?", (rowid,))
            conn.execute("DELETE FROM teams_message_mention WHERE message_rowid = ?", (rowid,))
            conn.execute(
                """
                UPDATE teams_attachment
                   SET cache_state = 'gone',
                       cache_path = NULL,
                       sha256 = NULL
                 WHERE message_rowid = ?
                """,
                (rowid,),
            )
            conn.execute("DELETE FROM teams_message_fts_cjk2 WHERE rowid = ?", (rowid,))

        media_root = self._resolve_media_root()
        for path in files_to_unlink:
            _unlink_quietly(path, media_root=media_root)
        self._purge_library_attachments(att_ids_to_purge)

        from src.teams.attention import TeamsAttentionEngine  # noqa: PLC0415

        TeamsAttentionEngine(self).process_ingested_message(
            acct, conv_id, int(message_id), now_ms=ts
        )

        return self.get_message(conv_id, int(message_id), acct)

    # ------------------------------------------------------------------
    # Message ingestion (version-monotone, D4 tombstone, 3-way FTS5)
    # ------------------------------------------------------------------

    @staticmethod
    def _sync_cjk2_row(
        conn: sqlite3.Connection,
        rowid: int,
        *,
        index_in_fts: bool,
        content_text: str,
        subject: Optional[str],
        sender_name: Optional[str],
    ) -> None:
        conn.execute("DELETE FROM teams_message_fts_cjk2 WHERE rowid = ?", (rowid,))
        if not index_in_fts:
            return
        content_bg = extract_cjk_bigrams(content_text)
        subject_bg = extract_cjk_bigrams(subject)
        sender_bg = extract_cjk_bigrams(sender_name)
        if content_bg or subject_bg or sender_bg:
            conn.execute(
                """
                INSERT INTO teams_message_fts_cjk2 (rowid, content_bg, subject_bg, sender_bg)
                VALUES (?, ?, ?, ?)
                """,
                (rowid, content_bg, subject_bg, sender_bg),
            )

    def ingest_normalized_message(
        self,
        account_id: str,
        conversation_id: str,
        result: NormalizeResult,
        *,
        now_ms: Optional[int] = None,
    ) -> str:
        """Persist a ``NormalizeResult`` atomically in a single ``BEGIN IMMEDIATE`` transaction.

        Returns one of: ``'inserted'``, ``'updated'``, ``'tombstoned'``,
        ``'ignored_stale_version'``, ``'skipped'``.
        """
        if result.action == "activity_pointer" or result.message is None:
            return "skipped"

        msg = result.message
        conv_id = canonical_conversation_id(conversation_id or msg.conversation_id)
        ts = _now_ms() if now_ms is None else int(now_ms)
        files_to_unlink: list[str] = []
        att_ids_to_purge: list[int] = []
        outcome: str

        with self.db.transaction() as conn:
            existing = conn.execute(
                """
                SELECT id, version, kind, deleted_at_ms
                  FROM teams_message
                 WHERE account_id = ? AND conversation_id = ? AND message_id = ?
                """,
                (account_id, conv_id, msg.message_id),
            ).fetchone()

            if existing is not None:
                existing_ver = int(existing["version"])
                is_equal_tombstone_promotion = (
                    result.action == "tombstone"
                    and msg.version == existing_ver
                    and existing["deleted_at_ms"] is None
                )
                if msg.version < existing_ver or (
                    msg.version == existing_ver and not is_equal_tombstone_promotion
                ):
                    return "ignored_stale_version"

            if result.action == "tombstone":
                if existing is not None:
                    rowid = int(existing["id"])
                    att_ids_to_purge, files_to_unlink = self._collect_attachment_cleanup_for_message(
                        conn, rowid
                    )

                    conn.execute(
                        """
                        UPDATE teams_message
                           SET version = ?,
                               deleted_at_ms = ?,
                               edited_at_ms = COALESCE(?, edited_at_ms),
                               content_text = '',
                               subject = NULL,
                               quoted_message_id = NULL,
                               quoted_preview = NULL,
                               mentions_me = 0,
                               has_attachments = 0,
                               reactions_json = NULL,
                               normalizer_version = ?,
                               ingested_at_ms = ?
                         WHERE id = ?
                        """,
                        (
                            msg.version,
                            msg.deleted_at_ms,
                            msg.edited_at_ms,
                            msg.normalizer_version,
                            ts,
                            rowid,
                        ),
                    )
                    conn.execute("DELETE FROM teams_message_raw WHERE message_rowid = ?", (rowid,))
                    conn.execute("DELETE FROM teams_message_mention WHERE message_rowid = ?", (rowid,))
                    conn.execute(
                        """
                        UPDATE teams_attachment
                           SET cache_state = 'gone',
                               cache_path = NULL,
                               sha256 = NULL
                         WHERE message_rowid = ?
                        """,
                        (rowid,),
                    )
                    conn.execute("DELETE FROM teams_message_fts_cjk2 WHERE rowid = ?", (rowid,))
                else:
                    conn.execute(
                        """
                        INSERT INTO teams_message (
                            account_id, conversation_id, message_id, version,
                            client_message_id, thread_root_id, kind, message_type,
                            sender_mri, sender_name, is_from_me, sent_at_ms,
                            edited_at_ms, deleted_at_ms, subject, importance,
                            content_text, quoted_message_id, quoted_preview,
                            mentions_me, has_attachments, reactions_json,
                            normalizer_version, ingested_at_ms
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, '', NULL, NULL, 0, 0, NULL, ?, ?)
                        """,
                        (
                            account_id,
                            conv_id,
                            msg.message_id,
                            msg.version,
                            msg.client_message_id,
                            msg.thread_root_id,
                            msg.kind,
                            msg.message_type,
                            msg.sender_mri,
                            msg.sender_name,
                            msg.is_from_me,
                            msg.sent_at_ms,
                            msg.edited_at_ms,
                            msg.deleted_at_ms,
                            msg.normalizer_version,
                            ts,
                        ),
                    )
                outcome = "tombstoned"
            else:
                if existing is None:
                    cur = conn.execute(
                        """
                        INSERT INTO teams_message (
                            account_id, conversation_id, message_id, version,
                            client_message_id, thread_root_id, kind, message_type,
                            sender_mri, sender_name, is_from_me, sent_at_ms,
                            edited_at_ms, deleted_at_ms, subject, importance,
                            content_text, quoted_message_id, quoted_preview,
                            mentions_me, has_attachments, reactions_json,
                            normalizer_version, ingested_at_ms
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            account_id,
                            conv_id,
                            msg.message_id,
                            msg.version,
                            msg.client_message_id,
                            msg.thread_root_id,
                            msg.kind,
                            msg.message_type,
                            msg.sender_mri,
                            msg.sender_name,
                            msg.is_from_me,
                            msg.sent_at_ms,
                            msg.edited_at_ms,
                            msg.deleted_at_ms,
                            msg.subject,
                            msg.importance,
                            msg.content_text,
                            msg.quoted_message_id,
                            msg.quoted_preview,
                            msg.mentions_me,
                            msg.has_attachments,
                            msg.reactions_json,
                            msg.normalizer_version,
                            ts,
                        ),
                    )
                    rowid = int(cur.lastrowid)
                    outcome = "inserted"
                else:
                    rowid = int(existing["id"])
                    conn.execute(
                        """
                        UPDATE teams_message
                           SET version = ?,
                               client_message_id = COALESCE(?, client_message_id),
                               thread_root_id = ?,
                               kind = ?,
                               message_type = ?,
                               sender_mri = ?,
                               sender_name = ?,
                               is_from_me = ?,
                               sent_at_ms = ?,
                               edited_at_ms = ?,
                               deleted_at_ms = NULL,
                               subject = ?,
                               importance = ?,
                               content_text = ?,
                               quoted_message_id = ?,
                               quoted_preview = ?,
                               mentions_me = ?,
                               has_attachments = ?,
                               reactions_json = ?,
                               normalizer_version = ?,
                               ingested_at_ms = ?
                         WHERE id = ?
                        """,
                        (
                            msg.version,
                            msg.client_message_id,
                            msg.thread_root_id,
                            msg.kind,
                            msg.message_type,
                            msg.sender_mri,
                            msg.sender_name,
                            msg.is_from_me,
                            msg.sent_at_ms,
                            msg.edited_at_ms,
                            msg.subject,
                            msg.importance,
                            msg.content_text,
                            msg.quoted_message_id,
                            msg.quoted_preview,
                            msg.mentions_me,
                            msg.has_attachments,
                            msg.reactions_json,
                            msg.normalizer_version,
                            ts,
                            rowid,
                        ),
                    )
                    outcome = "updated"

                if result.raw_record is not None:
                    raw_html, raw_props = result.raw_record
                    conn.execute(
                        """
                        INSERT INTO teams_message_raw (message_rowid, content_html, properties_json)
                        VALUES (?, ?, ?)
                        ON CONFLICT(message_rowid) DO UPDATE SET
                            content_html = excluded.content_html,
                            properties_json = excluded.properties_json
                        """,
                        (rowid, raw_html, raw_props),
                    )

                conn.execute("DELETE FROM teams_message_mention WHERE message_rowid = ?", (rowid,))
                for m in result.mentions:
                    conn.execute(
                        """
                        INSERT INTO teams_message_mention (
                            message_rowid, ordinal, mention_type, target_mri, display_text
                        ) VALUES (?, ?, ?, ?, ?)
                        """,
                        (rowid, m.ordinal, m.mention_type, m.target_mri, m.display_text),
                    )

                existing_att_rows = conn.execute(
                    """
                    SELECT id, ordinal, kind, name, mime, size_bytes, remote_ref_json,
                           remote_key, source_version, cache_state, cache_path, sha256,
                           last_accessed_at_ms
                      FROM teams_attachment
                     WHERE message_rowid = ?
                     ORDER BY ordinal ASC, id ASC
                    """,
                    (rowid,),
                ).fetchall()
                existing_by_key: dict[str, dict[str, Any]] = {}
                existing_seen_keys: set[str] = set()
                for r in existing_att_rows:
                    rd = dict(r)
                    rkey = str(rd.get("remote_key") or "").strip()
                    if not rkey:
                        rkey = compute_attachment_remote_key(rd, seen_keys=existing_seen_keys)
                    else:
                        existing_seen_keys.add(rkey)
                    rd["_resolved_remote_key"] = rkey
                    if rkey not in existing_by_key:
                        existing_by_key[rkey] = rd

                incoming_seen_keys: set[str] = set()
                incoming_with_keys: list[tuple[Any, str]] = []
                for a in result.attachments:
                    rkey = compute_attachment_remote_key(a, seen_keys=incoming_seen_keys)
                    incoming_with_keys.append((a, rkey))

                incoming_keys_set = {rkey for _, rkey in incoming_with_keys}
                removed_rows = [
                    rd
                    for rkey, rd in existing_by_key.items()
                    if rkey not in incoming_keys_set
                ]
                for rd in removed_rows:
                    att_ids_to_purge.append(int(rd["id"]))
                    if rd.get("cache_path"):
                        files_to_unlink.append(str(rd["cache_path"]))
                    conn.execute("DELETE FROM teams_attachment WHERE id = ?", (int(rd["id"]),))

                kept_ids = [
                    int(existing_by_key[rkey]["id"])
                    for _, rkey in incoming_with_keys
                    if rkey in existing_by_key
                ]
                for idx_k, kid in enumerate(kept_ids, start=1):
                    conn.execute(
                        "UPDATE teams_attachment SET ordinal = ? WHERE id = ?",
                        (-idx_k - 1000, kid),
                    )

                for a, rkey in incoming_with_keys:
                    prev = existing_by_key.get(rkey)
                    if prev is not None:
                        prev_id = int(prev["id"])
                        prev_src_ver = int(prev.get("source_version") or 1)
                        ref_changed = (
                            str(prev.get("remote_ref_json") or "") != str(a.remote_ref_json or "")
                            or str(prev.get("kind") or "") != str(a.kind)
                            or (
                                a.size_bytes is not None
                                and prev.get("size_bytes") is not None
                                and int(prev["size_bytes"]) != int(a.size_bytes)
                            )
                        )
                        if ref_changed:
                            if prev.get("cache_path"):
                                files_to_unlink.append(str(prev["cache_path"]))
                            att_ids_to_purge.append(prev_id)
                            conn.execute(
                                """
                                UPDATE teams_attachment
                                   SET ordinal = ?,
                                       kind = ?,
                                       name = ?,
                                       mime = ?,
                                       size_bytes = ?,
                                       remote_ref_json = ?,
                                       remote_key = ?,
                                       source_version = ?,
                                       cache_state = 'remote',
                                       cache_path = NULL,
                                       sha256 = NULL,
                                       last_accessed_at_ms = NULL
                                 WHERE id = ?
                                """,
                                (
                                    a.ordinal,
                                    a.kind,
                                    a.name,
                                    a.mime,
                                    a.size_bytes,
                                    a.remote_ref_json,
                                    rkey,
                                    prev_src_ver + 1,
                                    prev_id,
                                ),
                            )
                        else:
                            conn.execute(
                                """
                                UPDATE teams_attachment
                                   SET ordinal = ?,
                                       name = ?,
                                       mime = COALESCE(?, mime),
                                       size_bytes = COALESCE(?, size_bytes),
                                       remote_key = ?,
                                       source_version = ?
                                 WHERE id = ?
                                """,
                                (
                                    a.ordinal,
                                    a.name,
                                    a.mime,
                                    a.size_bytes,
                                    rkey,
                                    prev_src_ver,
                                    prev_id,
                                ),
                            )
                    else:
                        conn.execute(
                            """
                            INSERT INTO teams_attachment (
                                message_rowid, ordinal, kind, name, mime, size_bytes,
                                remote_ref_json, remote_key, source_version,
                                cache_state, cache_path, sha256, last_accessed_at_ms
                            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)
                            """,
                            (
                                rowid,
                                a.ordinal,
                                a.kind,
                                a.name,
                                a.mime,
                                a.size_bytes,
                                a.remote_ref_json,
                                rkey,
                                1,
                                a.cache_state,
                            ),
                        )

                self._sync_cjk2_row(
                    conn,
                    rowid,
                    index_in_fts=result.index_in_fts and msg.kind not in NON_FTS_KINDS,
                    content_text=msg.content_text,
                    subject=msg.subject,
                    sender_name=msg.sender_name,
                )

            conn.execute(
                """
                UPDATE teams_conversation
                   SET last_message_id = CASE
                           WHEN last_message_id IS NULL OR ? > last_message_id THEN ?
                           ELSE last_message_id
                       END,
                       last_message_at_ms = CASE
                           WHEN last_message_at_ms IS NULL OR ? > last_message_at_ms THEN ?
                           ELSE last_message_at_ms
                       END,
                       updated_at_ms = ?
                 WHERE account_id = ? AND conversation_id = ?
                """,
                (
                    msg.message_id,
                    msg.message_id,
                    msg.sent_at_ms,
                    msg.sent_at_ms,
                    ts,
                    account_id,
                    conv_id,
                ),
            )

        media_root = self._resolve_media_root()
        for path in files_to_unlink:
            _unlink_quietly(path, media_root=media_root)
        self._purge_library_attachments(att_ids_to_purge)

        if outcome in ("inserted", "updated") and msg.message_type in (
            "ThreadActivity/AddMember",
            "ThreadActivity/DeleteMember",
            "ThreadActivity/MemberJoined",
            "ThreadActivity/MemberLeft",
        ):
            self.invalidate_conversation_roster(account_id, conv_id)

        if outcome in ("inserted", "updated", "tombstoned"):
            from src.teams.attention import TeamsAttentionEngine  # noqa: PLC0415

            TeamsAttentionEngine(self).process_ingested_message(
                account_id, conv_id, msg.message_id, now_ms=ts
            )

        if outcome == "inserted":
            try:
                self._record_matter_intake(account_id, conv_id, int(msg.message_id))
            except Exception as exc:  # noqa: BLE001 — 事项信号写不进去不许影响消息入库
                logger.warning(
                    f"[teams] matter intake failed conversation={conv_id} "
                    f"message={msg.message_id}: {type(exc).__name__}"
                )

        return outcome

    def _record_matter_intake(self, account_id: str, conv_id: str, message_id: int) -> None:
        """给新入库的消息写一条事项信号（阶段 2 契约 3.1、3.2）。

        这里判 Teams 一侧的「不写入」：会话策略、已删除、系统类、自己发的、初次同步和
        基线之前（与 ``TeamsAttentionEngine`` 共用 ``is_before_onboarding_baseline``）。
        """
        if not self.sync_store_db_path:
            return
        conv = self.get_conversation(conv_id, account_id)
        msg = self.get_message(conv_id, message_id, account_id)
        if conv is None or msg is None:
            return
        if conv.get("ai_policy") != "enabled" or conv.get("sync_policy_effective") == "ignored":
            return
        if (
            msg.get("deleted_at_ms") is not None
            or msg.get("kind") in NON_FTS_KINDS
            or int(msg.get("is_from_me") or 0) == 1
        ):
            return
        sent_at_ms = int(msg.get("sent_at_ms") or 0)
        if self.is_before_onboarding_baseline(account_id, sent_at_ms):
            return

        from src.matters.intake import record_teams_intake  # noqa: PLC0415

        record_teams_intake(self.sync_store_db_path, **self._matter_intake_fields(conv, msg))

    def _matter_intake_fields(
        self, conv: Mapping[str, Any], msg: Mapping[str, Any]
    ) -> dict[str, Any]:
        """一条消息的事项信号字段（``record_teams_intake`` 除库路径之外的参数），新消息和回看共用。

        规则事实从 Teams 库算；``teams_trigger_reason`` 只取 ``TeamsTriggerEvaluator`` 的
        判定，不起任何运行。
        """
        from src.teams.triggers import TeamsTriggerEvaluator  # noqa: PLC0415

        account_id = str(msg["account_id"])
        conv_id = str(msg["conversation_id"])
        message_id = int(msg["message_id"])
        decision = TeamsTriggerEvaluator().evaluate_incoming_message(
            self, account_id=account_id, conversation_id=conv_id, message_id=message_id
        )
        root_id = msg.get("thread_root_id")
        return {
            "account_id": account_id,
            "conversation_id": conv_id,
            "message_id": message_id,
            "occurred_at": int(msg.get("sent_at_ms") or 0),
            "thread_key": f"teams:{conv_id}/{root_id}" if root_id else f"teams:{conv_id}",
            "facts": {
                "direct_to_me": conv.get("chat_type") == "oneOnOne",
                "mention": int(msg.get("mentions_me") or 0) == 1,
                "watched": self.get_conversation_watch(conv_id, account_id),
                "importance_high": str(msg.get("importance") or "").lower() in ("high", "urgent"),
                "teams_chat_type": conv.get("chat_type"),
                "teams_trigger_reason": decision.reason,
            },
        }

    def list_unanswered_intakes(self, *, since_ms: int, until_ms: int) -> list[dict[str, Any]]:
        """这段时间里提到我或单聊我、我还没回的会话，各取最新一条，返回事项信号字段。

        「还没回」= 那条消息之后我没在同一会话里说过话；频道按线程算，在一条帖子下回复不
        代表回了别的帖子。提醒列表里已经处理掉的（已答复、已忽略、稍后）不算。不能只读
        提醒列表：单聊里不带问号的消息不进那张表。
        """
        account = self.get_active_primary_account()
        if account is None:
            return []
        account_id = str(account["account_id"])
        kinds = tuple(sorted(NON_FTS_KINDS))
        marks = ",".join("?" for _ in kinds)
        conn = self.db.connect()
        try:
            rows = conn.execute(
                f"""
                SELECT m.conversation_id, MAX(m.message_id) AS message_id
                  FROM teams_message m
                  JOIN teams_conversation c
                    ON c.account_id = m.account_id AND c.conversation_id = m.conversation_id
                 WHERE m.account_id = ? AND m.sent_at_ms >= ? AND m.sent_at_ms <= ?
                   AND m.is_from_me = 0 AND m.deleted_at_ms IS NULL AND m.kind NOT IN ({marks})
                   AND (m.mentions_me = 1 OR c.chat_type = 'oneOnOne')
                   AND c.ai_policy = 'enabled' AND c.sync_policy_effective <> 'ignored'
                   AND NOT {_answered_sql(marks)}
                   AND NOT EXISTS (
                         SELECT 1 FROM teams_attention a
                          WHERE a.account_id = m.account_id
                            AND a.conversation_id = m.conversation_id
                            AND a.trigger_message_id = m.message_id
                            AND a.state <> 'open')
                 GROUP BY m.conversation_id,
                          CASE WHEN c.chat_type = 'channel'
                               THEN COALESCE(m.thread_root_id, m.message_id) END
                """,
                (account_id, int(since_ms), int(until_ms), *kinds, *kinds),
            ).fetchall()
        finally:
            conn.close()
        out: list[dict[str, Any]] = []
        for row in rows:
            conv = self.get_conversation(row["conversation_id"], account_id)
            msg = self.get_message(row["conversation_id"], int(row["message_id"]), account_id)
            if conv is None or msg is None:
                continue
            if self.is_before_onboarding_baseline(account_id, int(msg["sent_at_ms"])):
                continue
            out.append(self._matter_intake_fields(conv, msg))
        return out

    def is_answered(self, conversation_id: str, message_id: int) -> bool:
        """这条消息之后我在同一会话（频道按线程）里说过话没有，判据同 `list_unanswered_intakes`。"""
        account = self.get_active_primary_account()
        if account is None:
            return False
        kinds = tuple(sorted(NON_FTS_KINDS))
        conn = self.db.connect()
        try:
            row = conn.execute(
                "SELECT 1 FROM teams_message m JOIN teams_conversation c "
                "ON c.account_id = m.account_id AND c.conversation_id = m.conversation_id "
                "WHERE m.account_id = ? AND m.conversation_id = ? AND m.message_id = ? "
                f"AND {_answered_sql(','.join('?' for _ in kinds))}",
                (str(account["account_id"]), conversation_id, int(message_id), *kinds),
            ).fetchone()
        finally:
            conn.close()
        return row is not None

    def newest_inbound_after(
        self, conversation_id: str, message_id: int, *, before_ms: Optional[int] = None
    ) -> Optional[int]:
        """这条消息之后对方又说的最新一条，没有就是空。`before_ms` 只看这个时刻之前入库的。

        范围同 `is_answered`：频道按线程算。群聊里别人之间的闲聊不算，只看原来那位说的和
        提到我的。
        """
        account = self.get_active_primary_account()
        if account is None:
            return None
        kinds = tuple(sorted(NON_FTS_KINDS))
        conn = self.db.connect()
        try:
            row = conn.execute(
                "SELECT MAX(n.message_id) FROM teams_message m "
                "JOIN teams_conversation c "
                "ON c.account_id = m.account_id AND c.conversation_id = m.conversation_id "
                "JOIN teams_message n "
                "ON n.account_id = m.account_id AND n.conversation_id = m.conversation_id "
                "AND n.message_id > m.message_id "
                "WHERE m.account_id = ? AND m.conversation_id = ? AND m.message_id = ? "
                "AND n.is_from_me = 0 AND n.deleted_at_ms IS NULL "
                f"AND n.kind NOT IN ({','.join('?' for _ in kinds)}) "
                "AND (? IS NULL OR n.ingested_at_ms <= ?) "
                "AND CASE c.chat_type "
                "WHEN 'channel' THEN COALESCE(n.thread_root_id, n.message_id) "
                "= COALESCE(m.thread_root_id, m.message_id) "
                "WHEN 'oneOnOne' THEN 1 "
                "ELSE n.mentions_me = 1 OR n.sender_mri = m.sender_mri END",
                (
                    str(account["account_id"]),
                    conversation_id,
                    int(message_id),
                    *kinds,
                    before_ms,
                    before_ms,
                ),
            ).fetchone()
        finally:
            conn.close()
        return int(row[0]) if row[0] is not None else None

    def build_name_lookup(
        self,
        account_id: str,
        extra: Optional[Mapping[str, str]] = None,
    ) -> dict[str, str]:
        """Build lowercase MRI -> human display name map for system-event normalization."""
        conn = self.db.connect()
        lookup: dict[str, str] = {}
        try:
            acct = conn.execute(
                "SELECT user_mri, display_name FROM teams_account WHERE account_id = ?",
                (account_id,),
            ).fetchone()
            if acct:
                nm = _clean_display_candidate(acct["display_name"])
                mri = normalize_mri(acct["user_mri"])
                if nm and mri:
                    lookup[mri] = nm

            for row in conn.execute(
                "SELECT DISTINCT LOWER(sender_mri) AS mri, sender_name FROM teams_message "
                "WHERE account_id = ? AND sender_mri IS NOT NULL AND sender_name IS NOT NULL AND sender_name != ''",
                (account_id,),
            ).fetchall():
                nm = _clean_display_candidate(row["sender_name"])
                mri = normalize_mri(row["mri"])
                if nm and mri and mri not in lookup:
                    lookup[mri] = nm

            for row in conn.execute(
                "SELECT LOWER(mri) AS mri, display_name FROM teams_conversation_member "
                "WHERE account_id = ? AND display_name IS NOT NULL AND display_name != ''",
                (account_id,),
            ).fetchall():
                nm = _clean_display_candidate(row["display_name"])
                mri = normalize_mri(row["mri"])
                if nm and mri:
                    lookup[mri] = nm

            for row in conn.execute(
                "SELECT LOWER(mri) AS mri, display_name FROM teams_person_cache "
                "WHERE display_name IS NOT NULL AND display_name != ''"
            ).fetchall():
                nm = _clean_display_candidate(row["display_name"])
                mri = normalize_mri(row["mri"])
                if nm and mri:
                    lookup[mri] = nm
        finally:
            conn.close()

        if extra:
            for k, v in extra.items():
                mri = normalize_mri(k)
                nm = _clean_display_candidate(v)
                if mri and nm:
                    lookup[mri] = nm
        return lookup

    def renormalize_system_events(self, account_id: Optional[str] = None) -> set[str]:
        """Upgrade legacy/unresolved system event rows and return unresolved referenced MRIs."""
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return set()
        finally:
            conn.close()

        name_lookup = self.build_name_lookup(acct)
        unresolved_mris: set[str] = set()
        updates: list[tuple[str, str, int, int]] = []
        avatar_updates: list[tuple[str, str, int]] = []

        conn = self.db.connect()
        try:
            rows = conn.execute(
                """
                SELECT m.id, m.conversation_id, m.kind, m.message_type, m.content_text,
                       m.normalizer_version, m.sent_at_ms, r.content_html
                  FROM teams_message m
                  JOIN teams_message_raw r ON r.message_rowid = m.id
                 WHERE m.account_id = ?
                   AND m.deleted_at_ms IS NULL
                   AND (
                       m.kind IN ('system', 'call')
                       OR m.message_type LIKE 'ThreadActivity/%'
                       OR m.message_type LIKE 'Event/%'
                       OR m.message_type IN ('RichText/Media_CallRecording', 'RichText/Media_CallTranscript')
                   )
                   AND (
                       m.normalizer_version < ?
                       OR m.content_text IN ('成员加入会话', '成员离开会话', '成员加入会议', '成员离开会议')
                       OR m.content_text LIKE '%位成员%'
                       OR m.content_text LIKE '%8:orgid:%'
                       OR m.content_text LIKE '%28:%'
                       OR m.content_text LIKE '{%'
                   )
                """,
                (acct, NORMALIZER_VERSION),
            ).fetchall()
        finally:
            conn.close()

        ts = _now_ms()
        for row in rows:
            raw_html = str(row["content_html"] or "")
            msg_type = str(row["message_type"] or "")
            old_kind = str(row["kind"] or "system")
            if msg_type in ("Event/Call", "RichText/Media_CallRecording", "RichText/Media_CallTranscript"):
                new_kind = "call"
                new_text, ref_mris = parse_call_or_media_event(
                    msg_type,
                    raw_html,
                    name_lookup=name_lookup,
                )
                pic_url = None
            else:
                if not raw_html:
                    continue
                new_kind = "system"
                new_text, ref_mris, pic_url = parse_system_event(
                    msg_type,
                    raw_html,
                    name_lookup=name_lookup,
                )
            for mri in ref_mris:
                if mri not in name_lookup:
                    unresolved_mris.add(mri)
            if (
                new_kind != old_kind
                or new_text != str(row["content_text"] or "")
                or int(row["normalizer_version"]) < NORMALIZER_VERSION
            ):
                updates.append((new_kind, new_text, NORMALIZER_VERSION, int(row["id"])))
            if pic_url:
                avatar_updates.append((pic_url, str(row["conversation_id"]), ts))

        if updates or avatar_updates:
            with self.db.transaction() as wconn:
                for new_kind, new_text, norm_v, rowid in updates:
                    wconn.execute(
                        "UPDATE teams_message SET kind = ?, content_text = ?, normalizer_version = ? WHERE id = ?",
                        (new_kind, new_text, norm_v, rowid),
                    )
                for pic_url, cid, u_ts in avatar_updates:
                    wconn.execute(
                        """
                        UPDATE teams_conversation
                           SET avatar_source_url = COALESCE(NULLIF(avatar_source_url, ''), ?),
                               updated_at_ms = ?
                         WHERE account_id = ? AND conversation_id = ?
                        """,
                        (pic_url, u_ts, acct, cid),
                    )
        return unresolved_mris

    def backfill_conversation_title(
        self,
        conversation_id: str,
        title: str,
        *,
        chat_type: Optional[str] = None,
        account_id: Optional[str] = None,
        now_ms: Optional[int] = None,
    ) -> int:
        """Backfill empty `topic` / `display_name` (e.g. from linked calendar_event.summary)."""
        cid = canonical_conversation_id(conversation_id)
        clean_title = _clean_display_candidate(title)
        if not cid or not clean_title:
            return 0
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            acct = self._resolve_account_id(conn, account_id) if account_id else None
            if acct:
                cur = conn.execute(
                    """
                    UPDATE teams_conversation
                       SET topic = COALESCE(NULLIF(topic, ''), ?),
                           display_name = CASE WHEN display_name = '' THEN ? ELSE display_name END,
                           updated_at_ms = ?
                     WHERE account_id = ? AND conversation_id = ?
                       AND (display_name = '' OR COALESCE(topic, '') = '')
                    """,
                    (clean_title, clean_title, ts, acct, cid),
                )
                return int(cur.rowcount or 0)
            cur = conn.execute(
                """
                UPDATE teams_conversation
                   SET topic = COALESCE(NULLIF(topic, ''), ?),
                       display_name = CASE WHEN display_name = '' THEN ? ELSE display_name END,
                       updated_at_ms = ?
                 WHERE conversation_id = ?
                   AND (display_name = '' OR COALESCE(topic, '') = '')
                """,
                (clean_title, clean_title, ts, cid),
            )
            return int(cur.rowcount or 0)

    def has_channels(self, account_id: str) -> bool:
        conn = self.db.connect()
        try:
            row = conn.execute(
                "SELECT 1 FROM teams_conversation WHERE account_id = ? AND chat_type = 'channel' LIMIT 1",
                (account_id,),
            ).fetchone()
            return row is not None
        finally:
            conn.close()

    def has_unnamed_channels(self, account_id: str) -> bool:
        conn = self.db.connect()
        try:
            row = conn.execute(
                """
                SELECT 1 FROM teams_conversation
                 WHERE account_id = ? AND chat_type = 'channel'
                   AND (display_name = '' OR COALESCE(team_name, '') = '')
                 LIMIT 1
                """,
                (account_id,),
            ).fetchone()
            return row is not None
        finally:
            conn.close()

    def list_unnamed_roster_candidates(self, account_id: str, *, limit: int = 5) -> list[str]:
        """Return unnamed group/meeting conversation IDs missing local roster members."""
        conn = self.db.connect()
        try:
            rows = conn.execute(
                """
                SELECT c.conversation_id
                  FROM teams_conversation c
                 WHERE c.account_id = ?
                   AND c.chat_type IN ('group', 'meeting')
                   AND c.sync_policy_effective = 'full'
                   AND c.access_status = 'ok'
                   AND c.display_name = ''
                   AND COALESCE(c.topic, '') = ''
                   AND NOT EXISTS (
                       SELECT 1 FROM teams_conversation_member tm
                        WHERE tm.account_id = c.account_id
                          AND tm.conversation_id = c.conversation_id
                   )
                 ORDER BY COALESCE(c.last_message_at_ms, 0) DESC
                 LIMIT ?
                """,
                (account_id, int(limit)),
            ).fetchall()
            return [str(r["conversation_id"]) for r in rows]
        finally:
            conn.close()

    def list_unknown_roster_candidates(
        self,
        account_id: str,
        *,
        stale_before_ms: Optional[int] = None,
        limit: int = 5,
    ) -> list[str]:
        """Return active group/meeting/channel conversation IDs whose roster is unknown or stale."""
        conn = self.db.connect()
        try:
            if stale_before_ms is not None:
                rows = conn.execute(
                    """
                    SELECT c.conversation_id
                      FROM teams_conversation c
                     WHERE c.account_id = ?
                       AND c.chat_type IN ('group', 'meeting', 'channel')
                       AND c.sync_policy_effective = 'full'
                       AND c.access_status = 'ok'
                       AND (
                           c.roster_known = 0
                           OR COALESCE(c.roster_verified_at_ms, 0) <= ?
                       )
                     ORDER BY
                       CASE WHEN c.roster_known = 0 THEN 0 ELSE 1 END ASC,
                       CASE WHEN c.display_name = '' AND COALESCE(c.topic, '') = '' THEN 0 ELSE 1 END ASC,
                       COALESCE(c.roster_verified_at_ms, 0) ASC,
                       COALESCE(c.last_message_at_ms, 0) DESC
                     LIMIT ?
                    """,
                    (account_id, int(stale_before_ms), int(limit)),
                ).fetchall()
            else:
                rows = conn.execute(
                    """
                    SELECT c.conversation_id
                      FROM teams_conversation c
                     WHERE c.account_id = ?
                       AND c.chat_type IN ('group', 'meeting', 'channel')
                       AND c.sync_policy_effective = 'full'
                       AND c.access_status = 'ok'
                       AND c.roster_known = 0
                     ORDER BY
                       CASE WHEN c.display_name = '' AND COALESCE(c.topic, '') = '' THEN 0 ELSE 1 END ASC,
                       COALESCE(c.last_message_at_ms, 0) DESC
                     LIMIT ?
                    """,
                    (account_id, int(limit)),
                ).fetchall()
            return [str(r["conversation_id"]) for r in rows]
        finally:
            conn.close()

    def backfill_member_names_from_cache(self, account_id: str) -> int:
        ts = _now_ms()
        with self.db.transaction() as conn:
            cur = conn.execute(
                """
                UPDATE teams_conversation_member
                   SET display_name = COALESCE(
                           NULLIF(display_name, ''),
                           (SELECT NULLIF(pc.display_name, '') FROM teams_person_cache pc WHERE LOWER(pc.mri) = LOWER(teams_conversation_member.mri))
                       ),
                       email = COALESCE(
                           NULLIF(email, ''),
                           (SELECT NULLIF(pc.email, '') FROM teams_person_cache pc WHERE LOWER(pc.mri) = LOWER(teams_conversation_member.mri))
                       ),
                       is_external = CASE
                           WHEN is_external = 1 THEN 1
                           WHEN COALESCE((SELECT pc.is_external FROM teams_person_cache pc WHERE LOWER(pc.mri) = LOWER(teams_conversation_member.mri)), 0) = 1 THEN 1
                           ELSE is_external
                       END,
                       resolved_at_ms = ?
                 WHERE account_id = ?
                   AND (
                       display_name IS NULL OR display_name = ''
                       OR email IS NULL OR email = ''
                       OR (
                           is_external = 0
                           AND COALESCE((SELECT pc.is_external FROM teams_person_cache pc WHERE LOWER(pc.mri) = LOWER(teams_conversation_member.mri)), 0) = 1
                       )
                   )
                """,
                (ts, account_id),
            )
            conn.execute(
                """
                UPDATE teams_conversation
                   SET has_external_members = CASE
                           WHEN EXISTS (
                               SELECT 1 FROM teams_conversation_member m
                                WHERE m.account_id = teams_conversation.account_id
                                  AND m.conversation_id = teams_conversation.conversation_id
                                  AND m.is_external = 1
                           ) THEN 1
                           ELSE has_external_members
                       END,
                       roster_known = CASE
                           WHEN member_count > 0
                            AND (
                                SELECT COUNT(*) FROM teams_conversation_member m0
                                 WHERE m0.account_id = teams_conversation.account_id
                                   AND m0.conversation_id = teams_conversation.conversation_id
                            ) >= teams_conversation.member_count
                            AND NOT EXISTS (
                               SELECT 1 FROM teams_conversation_member m
                                WHERE m.account_id = teams_conversation.account_id
                                  AND m.conversation_id = teams_conversation.conversation_id
                                  AND m.is_bot = 0
                                  AND LOWER(m.mri) != LOWER(COALESCE((SELECT a.user_mri FROM teams_account a WHERE a.account_id = teams_conversation.account_id), ''))
                                  AND m.is_external = 0
                                  AND NOT EXISTS (
                                      SELECT 1 FROM teams_person_cache pc
                                       WHERE LOWER(pc.mri) = LOWER(m.mri)
                                  )
                           ) THEN 1
                           ELSE roster_known
                       END,
                       roster_verified_at_ms = CASE
                           WHEN roster_known = 1 THEN COALESCE(roster_verified_at_ms, ?)
                           WHEN member_count > 0
                            AND (
                                SELECT COUNT(*) FROM teams_conversation_member m0
                                 WHERE m0.account_id = teams_conversation.account_id
                                   AND m0.conversation_id = teams_conversation.conversation_id
                            ) >= teams_conversation.member_count
                            AND NOT EXISTS (
                               SELECT 1 FROM teams_conversation_member m
                                WHERE m.account_id = teams_conversation.account_id
                                  AND m.conversation_id = teams_conversation.conversation_id
                                  AND m.is_bot = 0
                                  AND LOWER(m.mri) != LOWER(COALESCE((SELECT a.user_mri FROM teams_account a WHERE a.account_id = teams_conversation.account_id), ''))
                                  AND m.is_external = 0
                                  AND NOT EXISTS (
                                      SELECT 1 FROM teams_person_cache pc
                                       WHERE LOWER(pc.mri) = LOWER(m.mri)
                                  )
                           ) THEN ?
                           ELSE roster_verified_at_ms
                       END
                 WHERE account_id = ?
                   AND chat_type IN ('group', 'meeting')
                """,
                (ts, ts, account_id),
            )
            return int(cur.rowcount or 0)

    def get_onboarding_baseline_ms(self, account_id: str) -> Optional[int]:
        raw = self.get_sync_state(f"onboarding.baseline_at_ms.{account_id}")
        if raw is None:
            return None
        try:
            val = int(str(raw).strip())
            return val if val > 0 else None
        except ValueError:
            return None

    def is_onboarding_in_progress(self, account_id: str) -> bool:
        return self.get_sync_state(f"onboarding.in_progress.{account_id}") == "1"

    def is_before_onboarding_baseline(self, account_id: str, sent_at_ms: int) -> bool:
        """初次同步还在进行，或消息不晚于封存的基线：属于历史积压，不开提醒、不写事项信号。
        提醒引擎和事项信号共用这一个判据。"""
        if self.is_onboarding_in_progress(account_id):
            return True
        baseline_ms = self.get_onboarding_baseline_ms(account_id)
        return baseline_ms is not None and sent_at_ms <= baseline_ms

    def seal_onboarding_baseline(
        self,
        account_id: str,
        *,
        baseline_ms: Optional[int] = None,
    ) -> dict[str, int]:
        """Seal initial onboarding baseline: clear initial group unreads/@ and pre-baseline attentions."""
        ts = _now_ms() if baseline_ms is None else int(baseline_ms)
        with self.db.transaction() as conn:
            conv_cur = conn.execute(
                """
                UPDATE teams_conversation
                   SET local_seen_through_id = MAX(
                           COALESCE(local_seen_through_id, 0),
                           COALESCE(server_read_horizon_id, 0),
                           COALESCE(last_message_id, 0),
                           COALESCE((
                               SELECT MAX(m.message_id)
                                 FROM teams_message m
                                WHERE m.account_id = teams_conversation.account_id
                                  AND m.conversation_id = teams_conversation.conversation_id
                           ), 0)
                       ),
                       updated_at_ms = ?
                 WHERE account_id = ?
                """,
                (ts, account_id),
            )
            att_cur = conn.execute(
                """
                UPDATE teams_attention
                   SET state = 'dismissed',
                       updated_at_ms = ?
                 WHERE account_id = ?
                   AND state IN ('open', 'snoozed')
                   AND (
                       EXISTS (
                           SELECT 1 FROM teams_message m
                            WHERE m.account_id = teams_attention.account_id
                              AND m.conversation_id = teams_attention.conversation_id
                              AND m.message_id = teams_attention.trigger_message_id
                              AND m.sent_at_ms <= ?
                       )
                       OR NOT EXISTS (
                           SELECT 1 FROM teams_message m
                            WHERE m.account_id = teams_attention.account_id
                              AND m.conversation_id = teams_attention.conversation_id
                              AND m.message_id = teams_attention.trigger_message_id
                       )
                   )
                """,
                (ts, account_id, ts),
            )
            conn.execute(
                """
                INSERT INTO teams_sync_state (key, value, updated_at_ms)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at_ms = excluded.updated_at_ms
                """,
                (f"onboarding.baseline_at_ms.{account_id}", str(ts), ts),
            )
            conn.execute(
                """
                INSERT INTO teams_sync_state (key, value, updated_at_ms)
                VALUES (?, '0', ?)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at_ms = excluded.updated_at_ms
                """,
                (f"onboarding.in_progress.{account_id}", ts),
            )
            return {
                "marked_conversations": int(conv_cur.rowcount or 0),
                "dismissed_attentions": int(att_cur.rowcount or 0),
            }

    def ingest_raw_messages(
        self,
        conversation_id: str,
        account_id: str,
        self_mri: str,
        raw_messages: Sequence[dict[str, Any]],
        *,
        backfill_cursor: Any = _UNSET,
        now_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        """Normalize and ingest a batch of raw bridge messages."""
        conv_id = canonical_conversation_id(conversation_id)
        counts = {
            "inserted": 0,
            "updated": 0,
            "tombstoned": 0,
            "ignored_stale_version": 0,
            "skipped": 0,
        }
        batch_names: dict[str, str] = {}
        for rm in raw_messages:
            if not isinstance(rm, dict):
                continue
            mri = normalize_mri(rm.get("from"))
            dn = _clean_display_candidate(rm.get("imdisplayname"))
            if mri and dn:
                batch_names[mri] = dn
        name_lookup = self.build_name_lookup(account_id, extra=batch_names)

        conv_before = self.get_conversation(conv_id, account_id)
        had_delta_before = bool(conv_before and conv_before.get("delta_token"))
        baseline_ms = self.get_onboarding_baseline_ms(account_id)
        max_prebaseline_id = 0

        observed_mris: set[str] = set()
        avatar_source_url: Optional[str] = None
        max_ingested_message_id: Optional[int] = None
        max_ingested_at_ms: Optional[int] = None
        for raw_msg in raw_messages:
            res = normalize_message(
                raw_msg,
                conversation_id=conv_id,
                account_id=account_id,
                self_mri=self_mri,
                name_lookup=name_lookup,
            )
            status = self.ingest_normalized_message(
                account_id, conv_id, res, now_ms=now_ms
            )
            counts[status] = counts.get(status, 0) + 1
            if res.message is not None:
                if res.message.sender_mri:
                    observed_mris.add(res.message.sender_mri)
                if status in ("inserted", "updated", "tombstoned", "ignored_stale_version"):
                    mid = int(res.message.message_id)
                    if max_ingested_message_id is None or mid > max_ingested_message_id:
                        max_ingested_message_id = mid
                    sat = res.message.sent_at_ms
                    if sat is not None:
                        sat_int = int(sat)
                        if max_ingested_at_ms is None or sat_int > max_ingested_at_ms:
                            max_ingested_at_ms = sat_int
                if (
                    baseline_ms is not None
                    and not had_delta_before
                    and int(res.message.sent_at_ms or 0) <= baseline_ms
                ):
                    max_prebaseline_id = max(max_prebaseline_id, int(res.message.message_id))
            for mention in res.mentions:
                if mention.mention_type in ("person", "bot") and mention.target_mri:
                    observed_mris.add(mention.target_mri)
            for ref_mri in res.referenced_mris:
                observed_mris.add(ref_mri)
            if res.avatar_source_url:
                avatar_source_url = res.avatar_source_url

        if avatar_source_url:
            ts = _now_ms() if now_ms is None else int(now_ms)
            with self.db.transaction() as conn:
                conn.execute(
                    """
                    UPDATE teams_conversation
                       SET avatar_source_url = ?, updated_at_ms = ?
                     WHERE account_id = ? AND conversation_id = ?
                    """,
                    (avatar_source_url, ts, account_id, conv_id),
                )

        if max_prebaseline_id > 0:
            self.mark_local_seen(conv_id, max_prebaseline_id, account_id, now_ms=now_ms)

        if backfill_cursor is not _UNSET:
            self.update_conversation_sync_progress(
                account_id, conv_id, backfill_cursor=backfill_cursor, now_ms=now_ms
            )

        return {
            **counts,
            "observed_mris": sorted(observed_mris),
            "max_ingested_message_id": max_ingested_message_id,
            "max_ingested_at_ms": max_ingested_at_ms,
        }

    # ------------------------------------------------------------------
    # Message queries (offline-first read API)
    # ------------------------------------------------------------------

    def _hydrate_messages(
        self,
        conn: sqlite3.Connection,
        rows: list[sqlite3.Row],
    ) -> list[dict[str, Any]]:
        if not rows:
            return []
        rowids = [int(r["id"]) for r in rows]
        mentions_by_msg: dict[int, list[dict[str, Any]]] = {rid: [] for rid in rowids}
        atts_by_msg: dict[int, list[dict[str, Any]]] = {rid: [] for rid in rowids}

        for i in range(0, len(rowids), _IN_CHUNK_SIZE):
            chunk = rowids[i : i + _IN_CHUNK_SIZE]
            ph = ",".join("?" for _ in chunk)
            for mr in conn.execute(
                f"SELECT * FROM teams_message_mention WHERE message_rowid IN ({ph}) ORDER BY ordinal ASC",
                chunk,
            ).fetchall():
                mentions_by_msg[int(mr["message_rowid"])].append(dict(mr))
            for ar in conn.execute(
                f"SELECT * FROM teams_attachment WHERE message_rowid IN ({ph}) ORDER BY ordinal ASC",
                chunk,
            ).fetchall():
                atts_by_msg[int(ar["message_rowid"])].append(dict(ar))

        missing_sender_mris: set[str] = set()
        for r in rows:
            clean_sn = _clean_display_candidate(r["sender_name"])
            if not clean_sn:
                mri_norm = normalize_mri(r["sender_mri"])
                if mri_norm and not mri_norm.startswith(("19:", "48:")):
                    missing_sender_mris.add(mri_norm)

        sender_fallback: dict[str, str] = {}
        if missing_sender_mris:
            mri_list = sorted(missing_sender_mris)
            for i in range(0, len(mri_list), _IN_CHUNK_SIZE):
                chunk = mri_list[i : i + _IN_CHUNK_SIZE]
                ph = ",".join("?" for _ in chunk)
                for mr in conn.execute(
                    f"""
                    SELECT LOWER(mri) AS mri_l, display_name
                      FROM teams_conversation_member
                     WHERE LOWER(mri) IN ({ph})
                       AND display_name IS NOT NULL AND display_name != ''
                    """,
                    chunk,
                ).fetchall():
                    nm = _clean_display_candidate(mr["display_name"])
                    if nm:
                        sender_fallback[str(mr["mri_l"])] = nm
                for pr in conn.execute(
                    f"""
                    SELECT LOWER(mri) AS mri_l, display_name
                      FROM teams_person_cache
                     WHERE LOWER(mri) IN ({ph})
                       AND display_name IS NOT NULL AND display_name != ''
                    """,
                    chunk,
                ).fetchall():
                    nm = _clean_display_candidate(pr["display_name"])
                    if nm:
                        sender_fallback[str(pr["mri_l"])] = nm

        out: list[dict[str, Any]] = []
        for r in rows:
            d = dict(r)
            rid = int(d["id"])
            clean_sn = _clean_display_candidate(d.get("sender_name"))
            if not clean_sn:
                mri_norm = normalize_mri(d.get("sender_mri"))
                if mri_norm and not mri_norm.startswith(("19:", "48:")):
                    clean_sn = sender_fallback.get(mri_norm)
            d["sender_name"] = clean_sn
            d["mentions"] = mentions_by_msg.get(rid, [])
            d["attachments"] = atts_by_msg.get(rid, [])
            d["reactions"] = _parse_json_safe(d.get("reactions_json"), [])
            d["replies"] = []
            d["reply_count"] = 0
            out.append(d)
        return out

    def get_message(
        self,
        conversation_id: str,
        message_id: int,
        account_id: Optional[str] = None,
    ) -> Optional[dict[str, Any]]:
        conv_id = canonical_conversation_id(conversation_id)
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return None
            row = conn.execute(
                """
                SELECT m.*, r.content_html
                  FROM teams_message m
                  LEFT JOIN teams_message_raw r ON r.message_rowid = m.id
                 WHERE m.account_id = ? AND m.conversation_id = ? AND m.message_id = ?
                """,
                (acct, conv_id, int(message_id)),
            ).fetchone()
            if not row:
                return None
            return self._hydrate_messages(conn, [row])[0]
        finally:
            conn.close()

    def list_messages(
        self,
        conversation_id: str,
        account_id: Optional[str] = None,
        *,
        before_id: Optional[int] = None,
        after_id: Optional[int] = None,
        around_id: Optional[int] = None,
        limit: int = 50,
    ) -> dict[str, Any]:
        """Return chronological messages for a conversation with cursor metadata and channel replies."""
        conv_id = canonical_conversation_id(conversation_id)
        lim = max(1, min(int(limit), 200))
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return {"items": [], "has_older": False, "has_newer": False}

            conv_row = conn.execute(
                "SELECT chat_type FROM teams_conversation WHERE account_id = ? AND conversation_id = ?",
                (acct, conv_id),
            ).fetchone()
            is_channel = bool(conv_row and conv_row["chat_type"] == "channel")

            root_filter = " AND m.thread_root_id IS NULL" if is_channel else ""
            base_select = (
                "SELECT m.*, r.content_html "
                "FROM teams_message m "
                "LEFT JOIN teams_message_raw r ON r.message_rowid = m.id "
                f"WHERE m.account_id = ? AND m.conversation_id = ?{root_filter}"
            )

            has_older = False
            has_newer = False

            if around_id is not None:
                half = max(1, lim // 2)
                older_rows = conn.execute(
                    f"{base_select} AND m.message_id <= ? ORDER BY m.message_id DESC LIMIT ?",
                    (acct, conv_id, int(around_id), half + 1),
                ).fetchall()
                has_older = len(older_rows) > half
                older_rows = list(reversed(older_rows[:half]))

                newer_limit = lim - len(older_rows)
                newer_rows = conn.execute(
                    f"{base_select} AND m.message_id > ? ORDER BY m.message_id ASC LIMIT ?",
                    (acct, conv_id, int(around_id), max(1, newer_limit) + 1),
                ).fetchall()
                has_newer = len(newer_rows) > max(1, newer_limit)
                rows = older_rows + list(newer_rows[: max(1, newer_limit)])
            elif after_id is not None:
                rows = conn.execute(
                    f"{base_select} AND m.message_id > ? ORDER BY m.message_id ASC LIMIT ?",
                    (acct, conv_id, int(after_id), lim + 1),
                ).fetchall()
                has_newer = len(rows) > lim
                rows = list(rows[:lim])
                if rows:
                    min_id = int(rows[0]["message_id"])
                    has_older = (
                        conn.execute(
                            "SELECT 1 FROM teams_message m WHERE m.account_id = ? AND m.conversation_id = ?"
                            + root_filter
                            + " AND m.message_id < ? LIMIT 1",
                            (acct, conv_id, min_id),
                        ).fetchone()
                        is not None
                    )
            elif before_id is not None:
                desc_rows = conn.execute(
                    f"{base_select} AND m.message_id < ? ORDER BY m.message_id DESC LIMIT ?",
                    (acct, conv_id, int(before_id), lim + 1),
                ).fetchall()
                has_older = len(desc_rows) > lim
                rows = list(reversed(desc_rows[:lim]))
                if rows:
                    max_id = int(rows[-1]["message_id"])
                    has_newer = (
                        conn.execute(
                            "SELECT 1 FROM teams_message m WHERE m.account_id = ? AND m.conversation_id = ?"
                            + root_filter
                            + " AND m.message_id > ? LIMIT 1",
                            (acct, conv_id, max_id),
                        ).fetchone()
                        is not None
                    )
            else:
                desc_rows = conn.execute(
                    f"{base_select} ORDER BY m.message_id DESC LIMIT ?",
                    (acct, conv_id, lim + 1),
                ).fetchall()
                has_older = len(desc_rows) > lim
                rows = list(reversed(desc_rows[:lim]))
                has_newer = False

            items = self._hydrate_messages(conn, rows)

            if is_channel and items:
                root_ids = [int(m["message_id"]) for m in items]
                replies_by_root: dict[int, list[dict[str, Any]]] = {rid: [] for rid in root_ids}
                for i in range(0, len(root_ids), _IN_CHUNK_SIZE):
                    chunk = root_ids[i : i + _IN_CHUNK_SIZE]
                    ph = ",".join("?" for _ in chunk)
                    reply_rows = conn.execute(
                        f"""
                        SELECT m.*, r.content_html
                          FROM teams_message m
                          LEFT JOIN teams_message_raw r ON r.message_rowid = m.id
                         WHERE m.account_id = ? AND m.conversation_id = ?
                           AND m.thread_root_id IN ({ph})
                         ORDER BY m.message_id ASC
                        """,
                        [acct, conv_id, *chunk],
                    ).fetchall()
                    for rep in self._hydrate_messages(conn, reply_rows):
                        t_root = rep.get("thread_root_id")
                        if t_root in replies_by_root:
                            replies_by_root[t_root].append(rep)
                for item in items:
                    reps = replies_by_root.get(int(item["message_id"]), [])
                    item["replies"] = reps
                    item["reply_count"] = len(reps)

            return {
                "items": items,
                "has_older": has_older,
                "has_newer": has_newer,
            }
        finally:
            conn.close()

    # ------------------------------------------------------------------
    # Attachments & LRU media cache
    # ------------------------------------------------------------------

    def get_attachment(self, attachment_id: int) -> Optional[dict[str, Any]]:
        conn = self.db.connect()
        try:
            row = conn.execute(
                """
                SELECT a.*, m.account_id, m.conversation_id, m.message_id, m.deleted_at_ms,
                       m.version AS message_version
                  FROM teams_attachment a
                  JOIN teams_message m ON m.id = a.message_rowid
                 WHERE a.id = ?
                """,
                (int(attachment_id),),
            ).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()

    def get_attachment_for_active_account(self, attachment_id: int) -> Optional[dict[str, Any]]:
        """Resolve an attachment strictly within the single active account and its conversation."""
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, None)
            if not acct:
                return None
            row = conn.execute(
                """
                SELECT a.*, m.account_id, m.conversation_id, m.message_id, m.deleted_at_ms,
                       m.version AS message_version, c.ai_policy AS conversation_ai_policy
                  FROM teams_attachment a
                  JOIN teams_message m ON m.id = a.message_rowid
                  JOIN teams_conversation c
                    ON c.account_id = m.account_id
                   AND c.conversation_id = m.conversation_id
                 WHERE a.id = ?
                   AND m.account_id = ?
                 LIMIT 1
                """,
                (int(attachment_id), acct),
            ).fetchone()
            return dict(row) if row else None
        finally:
            conn.close()

    def touch_attachment_accessed(
        self, attachment_id: int, accessed_at_ms: Optional[int] = None
    ) -> None:
        ts = _now_ms() if accessed_at_ms is None else int(accessed_at_ms)
        with self.db.transaction() as conn:
            conn.execute(
                "UPDATE teams_attachment SET last_accessed_at_ms = ? WHERE id = ?",
                (ts, int(attachment_id)),
            )

    def mark_attachment_cached(
        self,
        attachment_id: int,
        cache_path: str,
        sha256: str,
        *,
        size_bytes: Optional[int] = None,
        accessed_at_ms: Optional[int] = None,
    ) -> None:
        ts = _now_ms() if accessed_at_ms is None else int(accessed_at_ms)
        with self.db.transaction() as conn:
            conn.execute(
                """
                UPDATE teams_attachment
                   SET cache_state = 'cached',
                       cache_path = ?,
                       sha256 = ?,
                       size_bytes = COALESCE(?, size_bytes),
                       last_accessed_at_ms = ?
                 WHERE id = ?
                """,
                (cache_path, sha256, size_bytes, ts, int(attachment_id)),
            )

    def mark_attachment_cached_if_live(
        self,
        attachment_id: int,
        cache_path: str,
        sha256: str,
        *,
        expected_message_version: Optional[int] = None,
        expected_source_version: Optional[int] = None,
        size_bytes: Optional[int] = None,
        accessed_at_ms: Optional[int] = None,
        now_ms: Optional[int] = None,
    ) -> bool:
        """Atomically publish cached bytes ONLY if the attachment and message are still live."""
        ts = (
            int(accessed_at_ms)
            if accessed_at_ms is not None
            else (_now_ms() if now_ms is None else int(now_ms))
        )
        with self.db.transaction() as conn:
            row = conn.execute(
                """
                SELECT a.id, a.cache_state, a.source_version,
                       m.deleted_at_ms, m.version AS message_version
                  FROM teams_attachment a
                  JOIN teams_message m ON m.id = a.message_rowid
                 WHERE a.id = ?
                """,
                (int(attachment_id),),
            ).fetchone()
            if row is None:
                return False
            if row["deleted_at_ms"] is not None or str(row["cache_state"] or "") == "gone":
                return False
            if (
                expected_message_version is not None
                and int(row["message_version"]) != int(expected_message_version)
            ):
                return False
            if (
                expected_source_version is not None
                and int(row["source_version"] or 1) != int(expected_source_version)
            ):
                return False
            conn.execute(
                """
                UPDATE teams_attachment
                   SET cache_state = 'cached',
                       cache_path = ?,
                       sha256 = ?,
                       size_bytes = COALESCE(?, size_bytes),
                       last_accessed_at_ms = ?
                 WHERE id = ?
                """,
                (cache_path, sha256, size_bytes, ts, int(attachment_id)),
            )
            return True

    def mark_attachment_gone(
        self,
        attachment_id: int,
        *,
        expected_message_version: Optional[int] = None,
        expected_source_version: Optional[int] = None,
    ) -> bool:
        old_path: Optional[str] = None
        with self.db.transaction() as conn:
            row = conn.execute(
                """
                SELECT a.cache_path, a.source_version,
                       m.version AS message_version
                  FROM teams_attachment a
                  JOIN teams_message m ON m.id = a.message_rowid
                 WHERE a.id = ?
                """,
                (int(attachment_id),),
            ).fetchone()
            if row is None:
                return False
            if (
                expected_source_version is not None
                and int(row["source_version"] or 1) != int(expected_source_version)
            ):
                return False
            if (
                expected_message_version is not None
                and int(row["message_version"] or 0) != int(expected_message_version)
            ):
                return False
            if row["cache_path"]:
                old_path = str(row["cache_path"])
            conn.execute(
                """
                UPDATE teams_attachment
                   SET cache_state = 'gone',
                       cache_path = NULL,
                       sha256 = NULL
                 WHERE id = ?
                """,
                (int(attachment_id),),
            )
        _unlink_quietly(old_path, media_root=self._resolve_media_root())
        self._purge_library_attachments([int(attachment_id)])
        return True

    def evict_media_cache_lru(
        self,
        max_bytes: int,
        *,
        exclude_attachment_id: Optional[int] = None,
    ) -> int:
        """Evict oldest cached media files until total cached size <= ``max_bytes``."""
        to_unlink: list[str] = []
        evicted_count = 0
        with self.db.transaction() as conn:
            rows = conn.execute(
                """
                SELECT id, cache_path, COALESCE(size_bytes, 0) AS size_bytes
                  FROM teams_attachment
                 WHERE cache_state = 'cached'
                 ORDER BY COALESCE(last_accessed_at_ms, 0) ASC, id ASC
                """
            ).fetchall()

            def _file_size(r: sqlite3.Row) -> int:
                sz = int(r["size_bytes"] or 0)
                if sz > 0:
                    return sz
                p = r["cache_path"]
                if p and os.path.isfile(p):
                    try:
                        return os.path.getsize(p)
                    except OSError:
                        return 0
                return 0

            total_bytes = sum(_file_size(r) for r in rows)
            if total_bytes <= max_bytes:
                return 0

            for r in rows:
                if total_bytes <= max_bytes:
                    break
                att_id = int(r["id"])
                if exclude_attachment_id is not None and att_id == int(exclude_attachment_id):
                    continue
                sz = _file_size(r)
                if r["cache_path"]:
                    to_unlink.append(str(r["cache_path"]))
                conn.execute(
                    """
                    UPDATE teams_attachment
                       SET cache_state = 'remote',
                           cache_path = NULL,
                           sha256 = NULL
                     WHERE id = ?
                    """,
                    (att_id,),
                )
                total_bytes -= sz
                evicted_count += 1

        media_root = self._resolve_media_root()
        for path in to_unlink:
            _unlink_quietly(path, media_root=media_root)
        return evicted_count

    # ------------------------------------------------------------------
    # Retention pruning (Owner Decision D4)
    # ------------------------------------------------------------------

    def prune_retention(
        self,
        account_id: str,
        retention_days: int,
        *,
        now_ms: Optional[int] = None,
    ) -> dict[str, int]:
        """Delete messages older than ``retention_days`` and advance ``backfill_floor_ms``."""
        if retention_days <= 0:
            return {"deleted_messages": 0, "unlinked_files": 0}
        ts = _now_ms() if now_ms is None else int(now_ms)
        cutoff_ms = ts - int(retention_days) * MS_PER_DAY
        files_to_unlink: list[str] = []
        att_ids_to_purge: list[int] = []

        with self.db.transaction() as conn:
            att_rows = conn.execute(
                """
                SELECT a.id, a.cache_path
                  FROM teams_attachment a
                  JOIN teams_message m ON m.id = a.message_rowid
                 WHERE m.account_id = ? AND m.sent_at_ms < ?
                """,
                (account_id, cutoff_ms),
            ).fetchall()
            att_ids_to_purge = [int(r["id"]) for r in att_rows]
            files_to_unlink = [str(r["cache_path"]) for r in att_rows if r["cache_path"]]

            cur = conn.execute(
                "DELETE FROM teams_message WHERE account_id = ? AND sent_at_ms < ?",
                (account_id, cutoff_ms),
            )
            deleted_count = cur.rowcount

            conn.execute(
                """
                UPDATE teams_conversation
                   SET backfill_floor_ms = MAX(COALESCE(backfill_floor_ms, 0), ?),
                       updated_at_ms = ?
                 WHERE account_id = ?
                """,
                (cutoff_ms, ts, account_id),
            )

        media_root = self._resolve_media_root()
        unlinked = sum(1 for p in files_to_unlink if _unlink_quietly(p, media_root=media_root))
        self._purge_library_attachments(att_ids_to_purge)
        return {"deleted_messages": deleted_count, "unlinked_files": unlinked}

    # ------------------------------------------------------------------
    # 3-Way Parallel FTS5 Search (Owner Decision D5)
    # ------------------------------------------------------------------

    @staticmethod
    def _fts_match_ids(
        conn: sqlite3.Connection,
        table: str,
        fts_expr: str,
    ) -> list[int]:
        if not fts_expr:
            return []
        sql = f"SELECT rowid FROM {table} WHERE {table} MATCH ? ORDER BY bm25({table}) ASC"
        try:
            rows = conn.execute(sql, (fts_expr,)).fetchall()
            return [int(r["rowid"]) for r in rows]
        except sqlite3.OperationalError as exc:
            logger.warning(f"[teams-search] {table} MATCH {fts_expr!r} failed: {exc}")
            return []

    @staticmethod
    def _cjk2_match_ids(conn: sqlite3.Connection, bigram: str) -> list[int]:
        sql = """
            SELECT rowid,
                   CASE
                       WHEN instr(subject_bg, ?) > 0 THEN 0
                       WHEN instr(sender_bg, ?)  > 0 THEN 1
                       ELSE 2
                   END AS boost
              FROM teams_message_fts_cjk2
             WHERE teams_message_fts_cjk2 MATCH ?
             ORDER BY boost ASC, rowid DESC
        """
        try:
            rows = conn.execute(sql, (bigram, bigram, _quote_fts_token(bigram))).fetchall()
            return [int(r["rowid"]) for r in rows]
        except sqlite3.OperationalError as exc:
            logger.warning(f"[teams-search] cjk2 MATCH {bigram!r} failed: {exc}")
            return []

    @staticmethod
    def _trigram_like_ids(conn: sqlite3.Connection, term: str) -> list[int]:
        like = f"%{escape_like_value(term)}%"
        sql = """
            SELECT rowid,
                   CASE
                       WHEN subject     LIKE ? ESCAPE '\\' THEN 0
                       WHEN sender_name LIKE ? ESCAPE '\\' THEN 1
                       ELSE 2
                   END AS boost
              FROM teams_message_fts_trigram
             WHERE content_text LIKE ? ESCAPE '\\'
                OR subject      LIKE ? ESCAPE '\\'
                OR sender_name  LIKE ? ESCAPE '\\'
             ORDER BY boost ASC, rowid DESC
        """
        try:
            rows = conn.execute(sql, (like, like, like, like, like)).fetchall()
            return [int(r["rowid"]) for r in rows]
        except sqlite3.OperationalError as exc:
            logger.warning(f"[teams-search] trigram LIKE {term!r} failed: {exc}")
            return []

    def search_messages(
        self,
        query: str,
        *,
        account_id: Optional[str] = None,
        conversation_id: Optional[str] = None,
        ai_only: bool = False,
        limit: int = 30,
        offset: int = 0,
    ) -> TeamsSearchResult:
        """Execute 3-way parallel FTS5 search per Contract 2 §2.3 (porter + trigram + cjk2)."""
        q = (query or "").strip()
        if not q:
            return TeamsSearchResult(hits=[], query=query, warnings=[], has_more=False)

        terms = [t for t in q.split() if t]
        warnings: list[str] = []
        route_specs: list[tuple[str, str]] = []  # (kind, term)

        for term in terms:
            has_cjk = any(is_cjk_char(ch) for ch in term)
            if not has_cjk:
                if len(term) < 3:
                    route_specs.append(("latin_short", term))
                else:
                    route_specs.append(("latin_dual", term))
            else:
                if is_pure_cjk_bigram(term):
                    route_specs.append(("cjk2", term))
                elif len(term) == 1:
                    warnings.append(f"cjk_too_short:{term}")
                elif len(term) >= 3:
                    route_specs.append(("cjk_trigram", term))
                else:
                    route_specs.append(("cjk_mixed_2", term))

        if not route_specs:
            return TeamsSearchResult(hits=[], query=query, warnings=warnings, has_more=False)

        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return TeamsSearchResult(hits=[], query=query, warnings=warnings, has_more=False)

            total_indexed_row = conn.execute(
                "SELECT COUNT(*) AS cnt FROM teams_message WHERE account_id = ? AND kind NOT IN ('system','call') AND deleted_at_ms IS NULL",
                (acct,),
            ).fetchone()
            total_indexed = int(total_indexed_row["cnt"]) if total_indexed_row else 0

            term_id_sets: list[set[int]] = []
            rrf_scores: dict[int, float] = {}
            trigram_tokens: list[str] = []
            porter_tokens: list[str] = []
            cjk2_terms: list[str] = []

            for kind, term in route_specs:
                lanes: list[list[int]] = []
                if kind == "latin_short":
                    expr = smart_query_transform(term)
                    lanes.append(self._fts_match_ids(conn, "teams_message_fts", expr))
                    porter_tokens.append(expr)
                elif kind == "latin_dual":
                    expr = smart_query_transform(term)
                    lanes.append(self._fts_match_ids(conn, "teams_message_fts", expr))
                    lanes.append(
                        self._fts_match_ids(
                            conn, "teams_message_fts_trigram", _quote_fts_token(term)
                        )
                    )
                    porter_tokens.append(expr)
                    for tok in re.findall(r"[A-Za-z0-9]+", term):
                        if len(tok) >= 3:
                            trigram_tokens.append(tok)
                elif kind == "cjk2":
                    lanes.append(self._cjk2_match_ids(conn, term))
                    cjk2_terms.append(term)
                elif kind == "cjk_trigram":
                    lanes.append(
                        self._fts_match_ids(
                            conn, "teams_message_fts_trigram", _quote_fts_token(term)
                        )
                    )
                    trigram_tokens.append(term)
                elif kind == "cjk_mixed_2":
                    lanes.append(self._trigram_like_ids(conn, term))
                    cjk2_terms.append(term)

                group_ids: set[int] = set()
                for lane in lanes:
                    for pos, rid in enumerate(lane):
                        group_ids.add(rid)
                        rrf_scores[rid] = rrf_scores.get(rid, 0.0) + 1.0 / (_RRF_K + pos)
                if not group_ids:
                    return TeamsSearchResult(
                        hits=[],
                        query=query,
                        warnings=warnings,
                        has_more=False,
                        total_indexed=total_indexed,
                    )
                term_id_sets.append(group_ids)

            candidate_ids = set.intersection(*term_id_sets)
            if not candidate_ids:
                return TeamsSearchResult(
                    hits=[],
                    query=query,
                    warnings=warnings,
                    has_more=False,
                    total_indexed=total_indexed,
                )

            conv_filter = canonical_conversation_id(conversation_id) if conversation_id else None
            allowed_rows: dict[int, sqlite3.Row] = {}
            id_list = sorted(candidate_ids)
            for i in range(0, len(id_list), _IN_CHUNK_SIZE):
                chunk = id_list[i : i + _IN_CHUNK_SIZE]
                ph = ",".join("?" for _ in chunk)
                params: list[Any] = [*chunk, acct]
                sql = (
                    f"SELECT m.id, m.account_id, m.conversation_id, m.message_id, "
                    f"       m.thread_root_id, m.sender_mri, m.sender_name, "
                    f"       m.sent_at_ms, m.subject, m.content_text, "
                    f"       c.display_name AS conversation_display_name, c.chat_type, c.ai_policy "
                    f"  FROM teams_message m "
                    f"  JOIN teams_conversation c "
                    f"    ON c.account_id = m.account_id AND c.conversation_id = m.conversation_id "
                    f" WHERE m.id IN ({ph}) "
                    f"   AND m.account_id = ? "
                    f"   AND m.kind NOT IN ('system', 'call') "
                    f"   AND m.deleted_at_ms IS NULL"
                )
                if ai_only:
                    sql += " AND c.ai_policy = 'enabled'"
                if conv_filter:
                    sql += " AND m.conversation_id = ?"
                    params.append(conv_filter)
                for row in conn.execute(sql, params).fetchall():
                    allowed_rows[int(row["id"])] = row

            ordered = sorted(
                allowed_rows.keys(),
                key=lambda rid: (-rrf_scores.get(rid, 0.0), -int(allowed_rows[rid]["sent_at_ms"]), -rid),
            )
            start = max(0, int(offset))
            lim = max(1, int(limit))
            page_ids = ordered[start : start + lim]
            has_more = len(ordered) > start + lim

            snippets: dict[int, str] = {}
            if page_ids:
                if trigram_tokens:
                    trig_expr = " OR ".join(_quote_fts_token(t) for t in trigram_tokens)
                    ph = ",".join("?" for _ in page_ids)
                    try:
                        for sr in conn.execute(
                            f"SELECT rowid, snippet(teams_message_fts_trigram, 0, '<mark>', '</mark>', '...', 24) AS snip "
                            f"FROM teams_message_fts_trigram "
                            f"WHERE teams_message_fts_trigram MATCH ? AND rowid IN ({ph})",
                            [trig_expr, *page_ids],
                        ).fetchall():
                            if sr["snip"]:
                                snippets[int(sr["rowid"])] = str(sr["snip"])
                    except sqlite3.OperationalError:
                        pass
                if porter_tokens and len(snippets) < len(page_ids):
                    port_expr = " OR ".join(porter_tokens)
                    ph = ",".join("?" for _ in page_ids)
                    try:
                        for sr in conn.execute(
                            f"SELECT rowid, snippet(teams_message_fts, 0, '<mark>', '</mark>', '...', 24) AS snip "
                            f"FROM teams_message_fts "
                            f"WHERE teams_message_fts MATCH ? AND rowid IN ({ph})",
                            [port_expr, *page_ids],
                        ).fetchall():
                            rid = int(sr["rowid"])
                            if rid not in snippets and sr["snip"]:
                                snippets[rid] = str(sr["snip"])
                    except sqlite3.OperationalError:
                        pass

            hits: list[TeamsSearchHit] = []
            for rid in page_ids:
                r = allowed_rows[rid]
                raw_content = str(r["content_text"] or "")
                redacted_content = redact_teams_sensitive_urls(raw_content)
                snip = None if redacted_content != raw_content else snippets.get(rid)
                if snip:
                    plain_snip = snip.replace("<mark>", "").replace("</mark>", "")
                    redacted_plain = redact_teams_sensitive_urls(plain_snip)
                    if redacted_plain != plain_snip:
                        snip = redacted_plain
                    else:
                        snip = redact_teams_sensitive_urls(snip)
                else:
                    if cjk2_terms:
                        snip = _build_cjk_snippet(redacted_content, cjk2_terms[0])
                    else:
                        snip = redacted_content[:160] + ("..." if len(redacted_content) > 160 else "")
                hits.append(
                    TeamsSearchHit(
                        message_rowid=rid,
                        account_id=str(r["account_id"]),
                        conversation_id=str(r["conversation_id"]),
                        conversation_display_name=str(r["conversation_display_name"] or ""),
                        chat_type=str(r["chat_type"]),
                        message_id=int(r["message_id"]),
                        thread_root_id=r["thread_root_id"],
                        sender_mri=r["sender_mri"],
                        sender_name=r["sender_name"],
                        sent_at_ms=int(r["sent_at_ms"]),
                        subject=r["subject"],
                        content_text=redacted_content,
                        snippet=snip,
                        rank=-rrf_scores.get(rid, 0.0),
                        ai_policy=str(r["ai_policy"] or "enabled"),
                    )
                )

            return TeamsSearchResult(
                hits=hits,
                query=query,
                warnings=warnings,
                has_more=has_more,
                total_indexed=total_indexed,
            )
        finally:
            conn.close()

    # ------------------------------------------------------------------
    # M3 Derived AI Layer: Digests, Attention & Group Watch
    # ------------------------------------------------------------------

    @staticmethod
    def _hydrate_digest_row(row: sqlite3.Row) -> dict[str, Any]:
        d = dict(row)
        d["digest_kind"] = str(d.get("digest_kind") or "unread")
        d["member_message_ids"] = _parse_json_safe(d.get("member_message_ids_json"), [])
        d["ai_topics"] = _parse_json_safe(d.get("ai_topics_json"), [])
        d["citations"] = _parse_json_safe(d.get("citations_json"), [])
        return d

    def get_digest_by_key(
        self,
        account_id: str,
        conversation_id: str,
        last_message_id: int,
        segmenter_version: int,
        *,
        digest_kind: Optional[str] = None,
    ) -> Optional[dict[str, Any]]:
        conv_id = canonical_conversation_id(conversation_id)
        conn = self.db.connect()
        try:
            if digest_kind:
                row = conn.execute(
                    """
                    SELECT * FROM teams_digest
                     WHERE account_id = ? AND conversation_id = ?
                       AND last_message_id = ? AND segmenter_version = ?
                       AND digest_kind = ?
                    """,
                    (account_id, conv_id, int(last_message_id), int(segmenter_version), digest_kind),
                ).fetchone()
            else:
                row = conn.execute(
                    """
                    SELECT * FROM teams_digest
                     WHERE account_id = ? AND conversation_id = ?
                       AND last_message_id = ? AND segmenter_version = ?
                     ORDER BY CASE digest_kind WHEN 'unread' THEN 0 ELSE 1 END ASC
                     LIMIT 1
                    """,
                    (account_id, conv_id, int(last_message_id), int(segmenter_version)),
                ).fetchone()
            return self._hydrate_digest_row(row) if row else None
        finally:
            conn.close()

    def get_digest_by_kind(
        self,
        account_id: str,
        conversation_id: str,
        digest_kind: str = "unread",
    ) -> Optional[dict[str, Any]]:
        conv_id = canonical_conversation_id(conversation_id)
        kind = digest_kind if digest_kind in ("unread", "today") else "unread"
        conn = self.db.connect()
        try:
            row = conn.execute(
                """
                SELECT * FROM teams_digest
                 WHERE account_id = ? AND conversation_id = ? AND digest_kind = ?
                 LIMIT 1
                """,
                (account_id, conv_id, kind),
            ).fetchone()
            return self._hydrate_digest_row(row) if row else None
        finally:
            conn.close()

    def delete_digest_by_kind(
        self,
        account_id: str,
        conversation_id: str,
        digest_kind: str,
    ) -> int:
        conv_id = canonical_conversation_id(conversation_id)
        kind = digest_kind if digest_kind in ("unread", "today") else "unread"
        with self.db.transaction() as conn:
            cur = conn.execute(
                "DELETE FROM teams_digest WHERE account_id = ? AND conversation_id = ? AND digest_kind = ?",
                (account_id, conv_id, kind),
            )
            return int(cur.rowcount or 0)

    def upsert_digest(
        self,
        *,
        account_id: str,
        conversation_id: str,
        first_message_id: int,
        last_message_id: int,
        member_message_ids: Sequence[int],
        segmenter_version: int,
        status: str,
        digest_kind: str = "unread",
        ai_summary: Optional[str] = None,
        ai_topics: Optional[Sequence[dict[str, Any]]] = None,
        citations: Optional[Sequence[dict[str, Any]]] = None,
        now_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        conv_id = canonical_conversation_id(conversation_id)
        kind = digest_kind if digest_kind in ("unread", "today") else "unread"
        ts = _now_ms() if now_ms is None else int(now_ms)
        members_json = json.dumps([int(x) for x in member_message_ids], separators=(",", ":"))
        topics_json = json.dumps(list(ai_topics or []), ensure_ascii=False, separators=(",", ":"))
        citations_json = json.dumps(list(citations or []), ensure_ascii=False, separators=(",", ":"))
        with self.db.transaction() as conn:
            row = conn.execute(
                """
                INSERT INTO teams_digest (
                    account_id, conversation_id, first_message_id, last_message_id,
                    member_message_ids_json, segmenter_version, digest_kind, status,
                    ai_summary, ai_topics_json, citations_json,
                    created_at_ms, updated_at_ms
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(account_id, conversation_id, digest_kind) DO UPDATE SET
                    first_message_id = excluded.first_message_id,
                    last_message_id = excluded.last_message_id,
                    member_message_ids_json = excluded.member_message_ids_json,
                    segmenter_version = excluded.segmenter_version,
                    status = excluded.status,
                    ai_summary = COALESCE(excluded.ai_summary, teams_digest.ai_summary),
                    ai_topics_json = excluded.ai_topics_json,
                    citations_json = excluded.citations_json,
                    updated_at_ms = excluded.updated_at_ms
                RETURNING *
                """,
                (
                    account_id,
                    conv_id,
                    int(first_message_id),
                    int(last_message_id),
                    members_json,
                    int(segmenter_version),
                    kind,
                    status,
                    ai_summary,
                    topics_json,
                    citations_json,
                    ts,
                    ts,
                ),
            ).fetchone()
            return self._hydrate_digest_row(row)

    def list_digests(
        self,
        conversation_id: str,
        account_id: Optional[str] = None,
        *,
        limit: int = 20,
    ) -> list[dict[str, Any]]:
        conv_id = canonical_conversation_id(conversation_id)
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return []
            rows = conn.execute(
                """
                SELECT * FROM teams_digest
                 WHERE account_id = ? AND conversation_id = ?
                 ORDER BY CASE digest_kind WHEN 'unread' THEN 0 ELSE 1 END ASC,
                          last_message_id DESC, id DESC
                 LIMIT ?
                """,
                (acct, conv_id, int(limit)),
            ).fetchall()
            return [self._hydrate_digest_row(r) for r in rows]
        finally:
            conn.close()

    def upsert_attention_open(
        self,
        *,
        account_id: str,
        conversation_id: str,
        trigger_message_id: int,
        reason: str,
        now_ms: Optional[int] = None,
    ) -> bool:
        conv_id = canonical_conversation_id(conversation_id)
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            cur = conn.execute(
                """
                INSERT INTO teams_attention (
                    account_id, conversation_id, trigger_message_id,
                    reason, state, updated_at_ms
                ) VALUES (?, ?, ?, ?, 'open', ?)
                ON CONFLICT(account_id, conversation_id, trigger_message_id, reason) DO NOTHING
                """,
                (account_id, conv_id, int(trigger_message_id), reason, ts),
            )
            return cur.rowcount > 0

    def mark_attention_answered(
        self,
        attention_id: int,
        *,
        answered_by_message_id: int,
        account_id: Optional[str] = None,
        now_ms: Optional[int] = None,
    ) -> bool:
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return False
            cur = conn.execute(
                """
                UPDATE teams_attention
                   SET state = 'answered',
                       answered_by_message_id = ?,
                       updated_at_ms = ?
                 WHERE id = ? AND account_id = ? AND state IN ('open', 'snoozed')
                """,
                (int(answered_by_message_id), ts, int(attention_id), acct),
            )
            return cur.rowcount > 0

    def close_attention_for_deleted_message(
        self,
        account_id: str,
        conversation_id: str,
        trigger_message_id: int,
        *,
        now_ms: Optional[int] = None,
    ) -> int:
        conv_id = canonical_conversation_id(conversation_id)
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            cur = conn.execute(
                """
                UPDATE teams_attention
                   SET state = 'dismissed',
                       updated_at_ms = ?
                 WHERE account_id = ? AND conversation_id = ?
                   AND trigger_message_id = ? AND state IN ('open', 'snoozed')
                """,
                (ts, account_id, conv_id, int(trigger_message_id)),
            )
            return cur.rowcount

    def list_attention(
        self,
        account_id: Optional[str] = None,
        *,
        states: Sequence[str] = ("open",),
        conversation_id: Optional[str] = None,
        limit: int = 50,
        offset: int = 0,
    ) -> list[dict[str, Any]]:
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return []
            clauses = ["a.account_id = ?"]
            params: list[Any] = [acct]
            if states:
                ph = ",".join("?" for _ in states)
                clauses.append(f"a.state IN ({ph})")
                params.extend(states)
            if conversation_id is not None:
                clauses.append("a.conversation_id = ?")
                params.append(canonical_conversation_id(conversation_id))
            sql = (
                "SELECT a.*, "
                "       c.display_name AS conversation_display_name, "
                "       c.chat_type, "
                "       m.sender_mri AS trigger_sender_mri, "
                "       m.sender_name AS trigger_sender_name, "
                "       m.content_text AS trigger_preview, "
                "       m.sent_at_ms AS trigger_sent_at_ms, "
                "       m.thread_root_id AS trigger_thread_root_id "
                "  FROM teams_attention a "
                "  JOIN teams_conversation c "
                "    ON c.account_id = a.account_id AND c.conversation_id = a.conversation_id "
                "  LEFT JOIN teams_message m "
                "    ON m.account_id = a.account_id AND m.conversation_id = a.conversation_id "
                "   AND m.message_id = a.trigger_message_id "
                f" WHERE {' AND '.join(clauses)} "
                " ORDER BY a.updated_at_ms DESC, a.id DESC "
                " LIMIT ? OFFSET ?"
            )
            params.extend([int(limit), int(offset)])
            rows = conn.execute(sql, params).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    def dismiss_attention(
        self,
        attention_id: int,
        account_id: Optional[str] = None,
        *,
        now_ms: Optional[int] = None,
    ) -> Optional[dict[str, Any]]:
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return None
            row = conn.execute(
                """
                UPDATE teams_attention
                   SET state = 'dismissed',
                       updated_at_ms = ?
                 WHERE id = ? AND account_id = ?
                RETURNING *
                """,
                (ts, int(attention_id), acct),
            ).fetchone()
            out = dict(row) if row else None
        if out is not None:
            from src.teams.attention import resolve_attention_notification  # noqa: PLC0415

            resolve_attention_notification(
                self.sync_store_db_path,
                str(out["account_id"]),
                str(out["conversation_id"]),
                int(out["trigger_message_id"]),
            )
        return out

    def resolve_attention(
        self,
        attention_id: int,
        account_id: Optional[str] = None,
        *,
        now_ms: Optional[int] = None,
    ) -> Optional[dict[str, Any]]:
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return None
            row = conn.execute(
                """
                UPDATE teams_attention
                   SET state = 'answered',
                       updated_at_ms = ?
                 WHERE id = ? AND account_id = ?
                RETURNING *
                """,
                (ts, int(attention_id), acct),
            ).fetchone()
            out = dict(row) if row else None
        if out is not None:
            from src.teams.attention import resolve_attention_notification  # noqa: PLC0415

            resolve_attention_notification(
                self.sync_store_db_path,
                str(out["account_id"]),
                str(out["conversation_id"]),
                int(out["trigger_message_id"]),
            )
        return out

    def snooze_attention(
        self,
        attention_id: int,
        snoozed_until_ms: int,
        account_id: Optional[str] = None,
        *,
        now_ms: Optional[int] = None,
    ) -> Optional[dict[str, Any]]:
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return None
            row = conn.execute(
                """
                UPDATE teams_attention
                   SET state = 'snoozed',
                       snoozed_until_ms = ?,
                       updated_at_ms = ?
                 WHERE id = ? AND account_id = ?
                RETURNING *
                """,
                (int(snoozed_until_ms), ts, int(attention_id), acct),
            ).fetchone()
            return dict(row) if row else None

    def set_conversation_watch(
        self,
        conversation_id: str,
        watched: bool,
        account_id: Optional[str] = None,
        *,
        now_ms: Optional[int] = None,
    ) -> Optional[dict[str, Any]]:
        conv_id = canonical_conversation_id(conversation_id)
        ts = _now_ms() if now_ms is None else int(now_ms)
        with self.db.transaction() as conn:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return None
            conv = conn.execute(
                "SELECT sync_policy_effective FROM teams_conversation WHERE account_id = ? AND conversation_id = ?",
                (acct, conv_id),
            ).fetchone()
            if conv is None:
                return None
            key = f"watch.{acct}.{conv_id}"
            conn.execute(
                """
                INSERT INTO teams_sync_state (key, value, updated_at_ms)
                VALUES (?, ?, ?)
                ON CONFLICT(key) DO UPDATE SET
                    value = excluded.value,
                    updated_at_ms = excluded.updated_at_ms
                """,
                (key, "1" if watched else "0", ts),
            )
            eff_policy = str(conv["sync_policy_effective"])
            if watched and eff_policy != "full" and eff_policy != "ignored":
                conn.execute(
                    """
                    UPDATE teams_conversation
                       SET sync_policy_user = 'full',
                           sync_policy_effective = 'full',
                           updated_at_ms = ?
                     WHERE account_id = ? AND conversation_id = ?
                    """,
                    (ts, acct, conv_id),
                )
                eff_policy = "full"
            return {
                "conversation_id": conv_id,
                "watched": bool(watched),
                "sync_policy_effective": eff_policy,
            }

    def get_conversation_watch(
        self,
        conversation_id: str,
        account_id: Optional[str] = None,
    ) -> bool:
        conv_id = canonical_conversation_id(conversation_id)
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return False
            row = conn.execute(
                "SELECT value FROM teams_sync_state WHERE key = ?",
                (f"watch.{acct}.{conv_id}",),
            ).fetchone()
            return bool(row and row["value"] == "1")
        finally:
            conn.close()

    # ------------------------------------------------------------------
    # M4 Calendar Meeting Links & Structured Transcripts
    # ------------------------------------------------------------------

    def upsert_meeting_link(
        self,
        *,
        ical_uid: str,
        thread_id: str,
        link_source: str,
        root_message_id: Optional[int] = None,
        join_url: Optional[str] = None,
        access_status: str = "ok",
        now_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        """Insert or update a ``teams_meeting_link`` row preserving manual links and forbidden flags."""
        uid = str(ical_uid or "").strip()
        tid = canonical_conversation_id(thread_id)
        if not uid:
            raise ValueError("ical_uid is required")
        if not tid:
            raise ValueError("thread_id is required")
        if link_source not in MEETING_LINK_SOURCES:
            raise ValueError(f"invalid link_source: {link_source!r}")
        if access_status not in MEETING_ACCESS_STATUSES:
            raise ValueError(f"invalid access_status: {access_status!r}")
        ts = _now_ms() if now_ms is None else int(now_ms)
        clean_join = str(join_url).strip() if join_url else None
        clean_root = int(root_message_id) if root_message_id is not None else None

        with self.db.transaction() as conn:
            existing = conn.execute(
                "SELECT * FROM teams_meeting_link WHERE LOWER(ical_uid) = LOWER(?) AND thread_id = ? LIMIT 1",
                (uid, tid),
            ).fetchone()
            if existing is not None:
                target_uid = str(existing["ical_uid"])
                effective_source = (
                    "manual"
                    if existing["link_source"] == "manual" and link_source != "manual"
                    else link_source
                )
                # Passive scans must not reset an external_forbidden marker back to ok.
                if link_source == "manual":
                    effective_access = access_status
                elif access_status == "external_forbidden":
                    effective_access = "external_forbidden"
                else:
                    effective_access = str(existing["access_status"])
                row = conn.execute(
                    """
                    UPDATE teams_meeting_link
                       SET root_message_id = COALESCE(?, root_message_id),
                           join_url = COALESCE(?, join_url),
                           link_source = ?,
                           access_status = ?,
                           linked_at_ms = ?
                     WHERE ical_uid = ? AND thread_id = ?
                    RETURNING *
                    """,
                    (
                        clean_root,
                        clean_join,
                        effective_source,
                        effective_access,
                        ts,
                        target_uid,
                        tid,
                    ),
                ).fetchone()
                return dict(row)

            # Inherit forbidden status if the conversation is already marked forbidden.
            effective_access = access_status
            if effective_access == "ok":
                conv_forbidden = conn.execute(
                    "SELECT 1 FROM teams_conversation WHERE conversation_id = ? AND access_status = 'forbidden' LIMIT 1",
                    (tid,),
                ).fetchone()
                if conv_forbidden is not None:
                    effective_access = "external_forbidden"

            row = conn.execute(
                """
                INSERT INTO teams_meeting_link (
                    ical_uid, thread_id, root_message_id, join_url, link_source, access_status, linked_at_ms
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                RETURNING *
                """,
                (uid, tid, clean_root, clean_join, link_source, effective_access, ts),
            ).fetchone()
            return dict(row)

    def update_meeting_link_access(
        self,
        thread_id: str,
        access_status: str,
        *,
        ical_uid: Optional[str] = None,
    ) -> int:
        """Update ``access_status`` for links associated with ``thread_id``."""
        if access_status not in MEETING_ACCESS_STATUSES:
            raise ValueError(f"invalid access_status: {access_status!r}")
        tid = canonical_conversation_id(thread_id)
        if not tid:
            return 0
        with self.db.transaction() as conn:
            if ical_uid is not None:
                cur = conn.execute(
                    "UPDATE teams_meeting_link SET access_status = ? WHERE LOWER(ical_uid) = LOWER(?) AND thread_id = ?",
                    (access_status, str(ical_uid).strip(), tid),
                )
            else:
                cur = conn.execute(
                    "UPDATE teams_meeting_link SET access_status = ? WHERE thread_id = ?",
                    (access_status, tid),
                )
            return int(cur.rowcount)

    def get_links_by_event(self, ical_uid: str) -> list[dict[str, Any]]:
        uid = str(ical_uid or "").strip()
        if not uid:
            return []
        conn = self.db.connect()
        try:
            rows = conn.execute(
                """
                SELECT * FROM teams_meeting_link
                 WHERE LOWER(ical_uid) = LOWER(?)
                 ORDER BY CASE link_source
                              WHEN 'manual' THEN 0
                              WHEN 'ics_xprop' THEN 1
                              ELSE 2
                          END,
                          linked_at_ms DESC
                """,
                (uid,),
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    def get_links_for_thread(self, thread_id: str) -> list[dict[str, Any]]:
        tid = canonical_conversation_id(thread_id)
        if not tid:
            return []
        conn = self.db.connect()
        try:
            rows = conn.execute(
                "SELECT * FROM teams_meeting_link WHERE thread_id = ? ORDER BY linked_at_ms DESC",
                (tid,),
            ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    def list_meeting_links(
        self,
        *,
        access_status: Optional[str] = None,
        limit: int = 200,
    ) -> list[dict[str, Any]]:
        conn = self.db.connect()
        try:
            if access_status is not None:
                rows = conn.execute(
                    "SELECT * FROM teams_meeting_link WHERE access_status = ? ORDER BY linked_at_ms DESC LIMIT ?",
                    (access_status, int(limit)),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM teams_meeting_link ORDER BY linked_at_ms DESC LIMIT ?",
                    (int(limit),),
                ).fetchall()
            return [dict(r) for r in rows]
        finally:
            conn.close()

    def delete_meeting_link(self, ical_uid: str, thread_id: str) -> bool:
        uid = str(ical_uid or "").strip()
        tid = canonical_conversation_id(thread_id)
        if not uid or not tid:
            return False
        with self.db.transaction() as conn:
            cur = conn.execute(
                "DELETE FROM teams_meeting_link WHERE LOWER(ical_uid) = LOWER(?) AND thread_id = ?",
                (uid, tid),
            )
            return cur.rowcount > 0

    def upsert_transcript(
        self,
        *,
        account_id: str,
        thread_id: str,
        recording_start_ms: int,
        recording_end_ms: Optional[int] = None,
        meeting_title: Optional[str] = None,
        source: str = "working_set_files",
        drive_id: Optional[str] = None,
        meeting_call_id: Optional[str] = None,
        document_link: Optional[str] = None,
        entries: Sequence[dict[str, Any]] = (),
        speakers: Optional[Sequence[str]] = None,
        now_ms: Optional[int] = None,
    ) -> dict[str, Any]:
        """Idempotently upsert a transcript + replace its entries keyed by ``(account_id, thread_id, recording_start_ms)``."""
        if source not in TRANSCRIPT_SOURCES:
            raise ValueError(f"invalid transcript source: {source!r}")
        tid = canonical_conversation_id(thread_id)
        if not account_id or not tid:
            raise ValueError("account_id and thread_id are required")
        ts = _now_ms() if now_ms is None else int(now_ms)
        rec_start = int(recording_start_ms)
        rec_end = int(recording_end_ms) if recording_end_ms is not None else None

        norm_entries: list[tuple[int, int, int, str, str]] = []
        derived_speakers: list[str] = []
        seen_speakers: set[str] = set()
        for idx, item in enumerate(entries):
            ordinal = int(item.get("ordinal", idx))
            start_ms = int(item["start_offset_ms"])
            end_ms = int(item.get("end_offset_ms", start_ms))
            speaker = str(item.get("speaker_name") or "").strip()
            text = str(item.get("text") or "").strip()
            norm_entries.append((ordinal, start_ms, end_ms, speaker, text))
            if speaker and speaker not in seen_speakers:
                seen_speakers.add(speaker)
                derived_speakers.append(speaker)

        speaker_list = (
            [str(s).strip() for s in speakers if str(s).strip()]
            if speakers is not None
            else derived_speakers
        )
        speakers_json = json.dumps(speaker_list, ensure_ascii=False)
        entry_count = len(norm_entries)

        with self.db.transaction() as conn:
            existing = conn.execute(
                """
                SELECT id FROM teams_transcript
                 WHERE account_id = ? AND thread_id = ? AND recording_start_ms = ?
                """,
                (account_id, tid, rec_start),
            ).fetchone()
            is_new = existing is None
            if existing is None:
                row = conn.execute(
                    """
                    INSERT INTO teams_transcript (
                        account_id, thread_id, recording_start_ms, recording_end_ms,
                        meeting_title, source, drive_id, meeting_call_id, document_link,
                        speakers_json, entry_count, ingested_at_ms
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    RETURNING *
                    """,
                    (
                        account_id,
                        tid,
                        rec_start,
                        rec_end,
                        meeting_title,
                        source,
                        drive_id,
                        meeting_call_id,
                        document_link,
                        speakers_json,
                        entry_count,
                        ts,
                    ),
                ).fetchone()
            else:
                row = conn.execute(
                    """
                    UPDATE teams_transcript
                       SET recording_end_ms = COALESCE(?, recording_end_ms),
                           meeting_title = COALESCE(?, meeting_title),
                           source = ?,
                           drive_id = COALESCE(?, drive_id),
                           meeting_call_id = COALESCE(?, meeting_call_id),
                           document_link = COALESCE(?, document_link),
                           speakers_json = ?,
                           entry_count = ?,
                           ingested_at_ms = ?
                     WHERE id = ?
                    RETURNING *
                    """,
                    (
                        rec_end,
                        meeting_title,
                        source,
                        drive_id,
                        meeting_call_id,
                        document_link,
                        speakers_json,
                        entry_count,
                        ts,
                        int(existing["id"]),
                    ),
                ).fetchone()

            transcript_id = int(row["id"])
            conn.execute(
                "DELETE FROM teams_transcript_entry WHERE transcript_id = ?",
                (transcript_id,),
            )
            if norm_entries:
                conn.executemany(
                    """
                    INSERT INTO teams_transcript_entry (
                        transcript_id, ordinal, start_offset_ms, end_offset_ms, speaker_name, text
                    ) VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    [
                        (transcript_id, ordinal, start_ms, end_ms, speaker, text)
                        for ordinal, start_ms, end_ms, speaker, text in norm_entries
                    ],
                )
            out = dict(row)
            out["speakers"] = speaker_list
            out["is_new"] = is_new
            return out

    def list_transcripts_for_thread(
        self,
        thread_id: str,
        account_id: Optional[str] = None,
    ) -> list[dict[str, Any]]:
        tid = canonical_conversation_id(thread_id)
        if not tid:
            return []
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return []
            rows = conn.execute(
                """
                SELECT * FROM teams_transcript
                 WHERE thread_id = ? AND account_id = ?
                 ORDER BY recording_start_ms DESC, id DESC
                """,
                (tid, acct),
            ).fetchall()
            out: list[dict[str, Any]] = []
            for r in rows:
                d = dict(r)
                d["speakers"] = _parse_json_safe(d.get("speakers_json"), [])
                out.append(d)
            return out
        finally:
            conn.close()

    def get_transcript(
        self,
        transcript_id: int,
        account_id: Optional[str] = None,
    ) -> Optional[dict[str, Any]]:
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return None
            row = conn.execute(
                "SELECT * FROM teams_transcript WHERE id = ? AND account_id = ?",
                (int(transcript_id), acct),
            ).fetchone()
            if row is None:
                return None
            out = dict(row)
            out["speakers"] = _parse_json_safe(out.get("speakers_json"), [])
            return out
        finally:
            conn.close()

    def get_transcript_detail(
        self,
        transcript_id: int,
        account_id: Optional[str] = None,
    ) -> Optional[dict[str, Any]]:
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return None
            row = conn.execute(
                "SELECT * FROM teams_transcript WHERE id = ? AND account_id = ?",
                (int(transcript_id), acct),
            ).fetchone()
            if row is None:
                return None
            entries = conn.execute(
                """
                SELECT ordinal, start_offset_ms, end_offset_ms, speaker_name, text
                  FROM teams_transcript_entry
                 WHERE transcript_id = ?
                 ORDER BY ordinal ASC
                """,
                (int(transcript_id),),
            ).fetchall()
            out = dict(row)
            out["speakers"] = _parse_json_safe(out.get("speakers_json"), [])
            out["entries"] = [dict(e) for e in entries]
            return out
        finally:
            conn.close()

    def list_recent_transcript_candidates(
        self,
        account_id: str,
        *,
        since_ms: Optional[int] = None,
        now_ms: Optional[int] = None,
        limit: int = 2,
        cooldown_ms: int = 6 * 3600 * 1000,
    ) -> list[str]:
        """Return meeting conversation IDs that ended in ``[since_ms, now_ms]`` and lack a transcript.

        Eligible conversations have ``chat_type == 'meeting'``, ``access_status == 'ok'``,
        zero ``teams_transcript`` rows, no ``external_forbidden`` link, are outside check
        cooldown in ``teams_sync_state`` (``transcript.checked.<acct>.<conv>``), and show
        at least one post-meeting signal in ``[since_ms, now_ms]``:
          - ``RichText/Media_CallTranscript`` message
          - ``Event/Call`` ended message
          - linked ``calendar_event.dtend_utc`` in ``sync_store.db`` (read-only)
        """
        ts = _now_ms() if now_ms is None else int(now_ms)
        window_since = ts - 48 * 3600 * 1000 if since_ms is None else int(since_ms)
        cooldown_cutoff = ts - max(0, int(cooldown_ms))
        cap = max(1, int(limit))

        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return []

            rows = conn.execute(
                """
                SELECT c.conversation_id,
                       COALESCE(c.last_message_at_ms, 0) AS last_msg_ms,
                       (
                           SELECT MAX(m.sent_at_ms)
                             FROM teams_message m
                            WHERE m.account_id = c.account_id
                              AND m.conversation_id = c.conversation_id
                              AND m.deleted_at_ms IS NULL
                              AND m.sent_at_ms >= ?
                              AND m.sent_at_ms <= ?
                              AND (
                                  m.message_type = 'RichText/Media_CallTranscript'
                                  OR (
                                      m.message_type = 'Event/Call'
                                      AND (
                                          m.content_text LIKE '通话已结束%'
                                          OR EXISTS (
                                              SELECT 1
                                                FROM teams_message_raw r
                                               WHERE r.message_rowid = m.id
                                                 AND (
                                                     LOWER(COALESCE(r.content_html, '')) LIKE '%<ended%'
                                                     OR LOWER(COALESCE(r.content_html, '')) LIKE '%type="ended"%'
                                                     OR LOWER(COALESCE(r.content_html, '')) LIKE '%type=''ended''%'
                                                 )
                                          )
                                      )
                                  )
                              )
                       ) AS signal_ms
                  FROM teams_conversation c
                 WHERE c.account_id = ?
                   AND c.chat_type = 'meeting'
                   AND c.access_status = 'ok'
                   AND NOT EXISTS (
                       SELECT 1
                         FROM teams_transcript t
                        WHERE t.account_id = c.account_id
                          AND t.thread_id = c.conversation_id
                   )
                   AND NOT EXISTS (
                       SELECT 1
                         FROM teams_meeting_link ml
                        WHERE ml.thread_id = c.conversation_id
                          AND ml.access_status = 'external_forbidden'
                   )
                   AND NOT EXISTS (
                       SELECT 1
                         FROM teams_sync_state s
                        WHERE s.key = ('transcript.checked.' || c.account_id || '.' || c.conversation_id)
                          AND CAST(s.value AS INTEGER) > ?
                   )
                """,
                (window_since, ts, acct, cooldown_cutoff),
            ).fetchall()

            if not rows:
                return []

            # Fetch calendar_event.dtend_utc links read-only when sync_store.db is present
            calendar_dtend_by_thread: dict[str, int] = {}
            sync_db = self.sync_store_db_path
            if sync_db and os.path.isfile(sync_db):
                link_rows = conn.execute(
                    """
                    SELECT LOWER(ical_uid) AS uid_l, thread_id
                      FROM teams_meeting_link
                     WHERE access_status != 'external_forbidden'
                    """
                ).fetchall()
                if link_rows:
                    threads_by_uid: dict[str, list[str]] = {}
                    for lr in link_rows:
                        threads_by_uid.setdefault(str(lr["uid_l"]), []).append(str(lr["thread_id"]))
                    try:
                        quoted = urllib.parse.quote(os.path.abspath(sync_db))
                        sconn = sqlite3.connect(f"file:{quoted}?mode=ro", uri=True, timeout=5.0)
                        sconn.row_factory = sqlite3.Row
                        try:
                            has_cal = sconn.execute(
                                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='calendar_event'"
                            ).fetchone()
                            if has_cal is not None:
                                ev_rows = sconn.execute(
                                    """
                                    SELECT LOWER(ical_uid) AS uid_l, dtend_utc
                                      FROM calendar_event
                                     WHERE deleted_at IS NULL
                                       AND dtend_utc IS NOT NULL
                                       AND (dtend_utc * 1000.0) >= ?
                                       AND (dtend_utc * 1000.0) <= ?
                                    """,
                                    (float(window_since), float(ts)),
                                ).fetchall()
                                for er in ev_rows:
                                    dtend_ms = int(float(er["dtend_utc"]) * 1000)
                                    for tid in threads_by_uid.get(str(er["uid_l"]), []):
                                        prev = calendar_dtend_by_thread.get(tid)
                                        if prev is None or dtend_ms > prev:
                                            calendar_dtend_by_thread[tid] = dtend_ms
                        finally:
                            sconn.close()
                    except sqlite3.Error as exc:
                        logger.debug(f"[teams-repo] calendar_event RO check skipped: {exc}")

            scored: list[tuple[int, str]] = []
            for r in rows:
                cid = str(r["conversation_id"])
                sig_ms = r["signal_ms"]
                cal_ms = calendar_dtend_by_thread.get(cid)
                if sig_ms is None and cal_ms is None:
                    continue
                best_ts = max(
                    int(sig_ms) if sig_ms is not None else 0,
                    int(cal_ms) if cal_ms is not None else 0,
                    int(r["last_msg_ms"] or 0),
                )
                scored.append((best_ts, cid))

            scored.sort(key=lambda item: (-item[0], item[1]))
            return [cid for _, cid in scored[:cap]]
        finally:
            conn.close()

    # ------------------------------------------------------------------
    # M5 Channel Coverage & Follow Controls
    # ------------------------------------------------------------------

    @staticmethod
    def _decorate_channel_row(row: sqlite3.Row | Mapping[str, Any]) -> dict[str, Any]:
        d = dict(row)
        d["is_favorite"] = bool(d.get("is_favorite"))
        d["followed"] = bool(
            d["is_favorite"] or d.get("sync_policy_effective") == "full"
        )
        return d

    def list_channels(
        self,
        account_id: Optional[str] = None,
        *,
        limit: int = 200,
    ) -> list[dict[str, Any]]:
        """List Teams channels (`chat_type='channel'`) with follow & sync policy status."""
        conn = self.db.connect()
        try:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return []
            rows = conn.execute(
                """
                SELECT *
                  FROM teams_conversation
                 WHERE account_id = ?
                   AND chat_type = 'channel'
                 ORDER BY COALESCE(team_name, '') ASC,
                          is_favorite DESC,
                          COALESCE(last_message_at_ms, 0) DESC,
                          display_name ASC
                 LIMIT ?
                """,
                (acct, max(1, int(limit))),
            ).fetchall()
            return [self._decorate_channel_row(r) for r in rows]
        finally:
            conn.close()

    def set_channel_follow(
        self,
        conversation_id: str,
        followed: bool,
        account_id: Optional[str] = None,
        *,
        now_ms: Optional[int] = None,
    ) -> Optional[dict[str, Any]]:
        """Toggle channel follow (`sync_policy_user='full'` vs `'mentions_only'`)."""
        conv_id = canonical_conversation_id(conversation_id)
        if not conv_id:
            return None
        ts = _now_ms() if now_ms is None else int(now_ms)
        policy = "full" if followed else "mentions_only"
        fav = 1 if followed else 0

        with self.db.transaction() as conn:
            acct = self._resolve_account_id(conn, account_id)
            if not acct:
                return None
            existing = conn.execute(
                """
                SELECT chat_type
                  FROM teams_conversation
                 WHERE account_id = ? AND conversation_id = ?
                """,
                (acct, conv_id),
            ).fetchone()
            if existing is None:
                return None
            if existing["chat_type"] != "channel":
                raise ValueError(
                    f"conversation {conv_id!r} is chat_type={existing['chat_type']!r}, expected 'channel'"
                )
            row = conn.execute(
                """
                UPDATE teams_conversation
                   SET is_favorite = ?,
                       sync_policy_user = ?,
                       sync_policy_effective = ?,
                       updated_at_ms = ?
                 WHERE account_id = ? AND conversation_id = ?
                RETURNING *
                """,
                (fav, policy, policy, ts, acct, conv_id),
            ).fetchone()
            return self._decorate_channel_row(row) if row else None

    def upsert_csa_channels(
        self,
        account_id: str,
        csa_payload: Mapping[str, Any],
        *,
        now_ms: Optional[int] = None,
    ) -> list[dict[str, Any]]:
        """Upsert channels discovered via ``GET /internal/v1/csa/teams``."""
        ts = _now_ms() if now_ms is None else int(now_ms)
        teams = csa_payload.get("teams")
        if not isinstance(teams, Sequence) or isinstance(teams, (str, bytes)):
            return []

        results: list[dict[str, Any]] = []
        with self.db.transaction() as conn:
            for team in teams:
                if not isinstance(team, Mapping):
                    continue
                team_id = str(team.get("id") or "").strip() or None
                team_name = str(team.get("displayName") or team.get("name") or "").strip() or None
                team_pic = _clean_avatar_source_url(
                    team.get("pictureUrl") or team.get("picture") or team.get("threadPictureUrl")
                )
                channels = team.get("channels")
                if not isinstance(channels, Sequence) or isinstance(channels, (str, bytes)):
                    continue
                for ch in channels:
                    if not isinstance(ch, Mapping):
                        continue
                    cid = canonical_conversation_id(ch.get("id") or ch.get("conversationId"))
                    if not cid:
                        continue
                    display_name = str(ch.get("displayName") or ch.get("name") or "").strip()
                    topic = str(ch.get("topic") or "").strip() or None
                    ch_pic = _clean_avatar_source_url(
                        ch.get("pictureUrl") or ch.get("picture")
                    ) or team_pic
                    is_fav = bool(ch.get("isFavorite"))
                    default_policy = "full" if is_fav else "mentions_only"
                    existing = conn.execute(
                        "SELECT sync_policy_user, is_favorite FROM teams_conversation WHERE account_id = ? AND conversation_id = ?",
                        (account_id, cid),
                    ).fetchone()
                    if existing is None:
                        row = conn.execute(
                            """
                            INSERT INTO teams_conversation (
                                account_id, conversation_id, chat_type, topic, display_name,
                                team_id, team_name, avatar_source_url, sync_policy_effective, is_favorite, updated_at_ms
                            ) VALUES (?, ?, 'channel', ?, ?, ?, ?, ?, ?, ?, ?)
                            RETURNING *
                            """,
                            (
                                account_id,
                                cid,
                                topic,
                                display_name,
                                team_id,
                                team_name,
                                ch_pic,
                                default_policy,
                                1 if is_fav else 0,
                                ts,
                            ),
                        ).fetchone()
                    else:
                        user_policy = existing["sync_policy_user"]
                        eff = str(user_policy) if user_policy else default_policy
                        fav_val = (
                            1
                            if (existing["is_favorite"] or (user_policy is None and is_fav))
                            else 0
                        )
                        row = conn.execute(
                            """
                            UPDATE teams_conversation
                               SET topic = COALESCE(?, topic),
                                   display_name = CASE WHEN ? != '' THEN ? ELSE display_name END,
                                   team_id = COALESCE(?, team_id),
                                   team_name = COALESCE(?, team_name),
                                   avatar_source_url = COALESCE(?, avatar_source_url),
                                   sync_policy_effective = ?,
                                   is_favorite = ?,
                                   updated_at_ms = ?
                             WHERE account_id = ? AND conversation_id = ?
                            RETURNING *
                            """,
                            (
                                topic,
                                display_name,
                                display_name,
                                team_id,
                                team_name,
                                ch_pic,
                                eff,
                                fav_val,
                                ts,
                                account_id,
                                cid,
                            ),
                        ).fetchone()
                    if row is not None:
                        results.append(self._decorate_channel_row(row))
        return results
