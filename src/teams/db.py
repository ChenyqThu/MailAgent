"""Independent ``teams_store.db`` schema, connection management, and sibling path resolver.

Never touches ``sync_store.db`` or its ``DB_VERSION`` (Owner Decision / Cross-Cutting
Invariant #3). Mirrors ``src/library/db.py`` and ``src/semantic/db.py``:
- Path: ``<dirname(sync_store.db)>/teams_store.db`` via :func:`teams_db_for`
- WAL journal mode, ``PRAGMA foreign_keys = ON``, ``PRAGMA busy_timeout = 30000``
- Per-operation short connections; writes wrapped in ``BEGIN IMMEDIATE``
- 3-way parallel FTS5 (porter unicode61 + trigram + python-maintained cjk_bigram)
"""

from __future__ import annotations

import os
import sqlite3
from contextlib import contextmanager
from typing import Iterator, Optional, Sequence

from src.teams.constants import (
    ACCESS_STATUSES,
    AI_POLICIES,
    ATTACHMENT_KINDS,
    ATTENTION_REASONS,
    ATTENTION_STATES,
    AUTH_STATES,
    CACHE_STATES,
    CHAT_TYPES,
    DIGEST_STATUSES,
    MEETING_ACCESS_STATUSES,
    MEETING_LINK_SOURCES,
    MENTION_TYPES,
    MESSAGE_KINDS,
    OUTBOUND_ORIGINS,
    OUTBOUND_STATUSES,
    SYNC_POLICIES,
    TEAMS_DB_FILENAME,
    TEAMS_MEDIA_DIRNAME,
    TEAMS_SCHEMA_VERSION,
    TRANSCRIPT_SOURCES,
)


def _sql_in(values: Sequence[str]) -> str:
    return ", ".join(f"'{v}'" for v in values)


_DDL_STATEMENTS: tuple[str, ...] = (
    """
    CREATE TABLE IF NOT EXISTS teams_meta (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS teams_sync_state (
        key           TEXT PRIMARY KEY,
        value         TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
    )
    """,
    f"""
    CREATE TABLE IF NOT EXISTS teams_account (
        account_id         TEXT PRIMARY KEY,
        tenant_id          TEXT NOT NULL,
        user_mri           TEXT NOT NULL,
        email              TEXT,
        display_name       TEXT,
        region             TEXT,
        teams_base_url     TEXT,
        auth_state         TEXT NOT NULL DEFAULT 'unknown'
                           CHECK (auth_state IN ({_sql_in(AUTH_STATES)})),
        last_refresh_at_ms INTEGER,
        updated_at_ms      INTEGER NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS teams_person_cache (
        mri            TEXT PRIMARY KEY,
        object_id      TEXT,
        display_name   TEXT,
        email          TEXT,
        job_title      TEXT,
        department     TEXT,
        company_name   TEXT,
        is_external    INTEGER NOT NULL DEFAULT 0 CHECK (is_external IN (0, 1)),
        resolved_at_ms INTEGER NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_teams_person_email ON teams_person_cache(email)",
    f"""
    CREATE TABLE IF NOT EXISTS teams_conversation (
        account_id                 TEXT NOT NULL,
        conversation_id            TEXT NOT NULL,
        chat_type                  TEXT NOT NULL
                                   CHECK (chat_type IN ({_sql_in(CHAT_TYPES)})),
        topic                      TEXT,
        display_name               TEXT NOT NULL DEFAULT '',
        tenant_id                  TEXT,
        team_id                    TEXT,
        team_name                  TEXT,
        avatar_source_url          TEXT,
        has_external_members       INTEGER NOT NULL DEFAULT 0 CHECK (has_external_members IN (0, 1)),
        member_count               INTEGER NOT NULL DEFAULT 0 CHECK (member_count >= 0),
        roster_known               INTEGER NOT NULL DEFAULT 0 CHECK (roster_known IN (0, 1)),
        roster_verified_at_ms      INTEGER,
        server_read_horizon_id     INTEGER,
        local_seen_through_id      INTEGER,
        sync_policy_user           TEXT
                                   CHECK (sync_policy_user IS NULL OR sync_policy_user IN ({_sql_in(SYNC_POLICIES)})),
        sync_policy_effective      TEXT NOT NULL DEFAULT 'mentions_only'
                                   CHECK (sync_policy_effective IN ({_sql_in(SYNC_POLICIES)})),
        ai_policy                  TEXT NOT NULL DEFAULT 'enabled'
                                   CHECK (ai_policy IN ({_sql_in(AI_POLICIES)})),
        delta_token                TEXT,
        backfill_cursor            TEXT,
        backfill_floor_ms          INTEGER,
        is_muted                   INTEGER NOT NULL DEFAULT 0 CHECK (is_muted IN (0, 1)),
        is_pinned                  INTEGER NOT NULL DEFAULT 0 CHECK (is_pinned IN (0, 1)),
        is_favorite                INTEGER NOT NULL DEFAULT 0 CHECK (is_favorite IN (0, 1)),
        composer_draft             TEXT,
        last_message_id            INTEGER,
        last_message_at_ms         INTEGER,
        ingested_last_message_id   INTEGER,
        ingested_last_message_at_ms INTEGER,
        sync_dirty                 INTEGER NOT NULL DEFAULT 0 CHECK (sync_dirty IN (0, 1)),
        last_synced_at_ms          INTEGER,
        access_status              TEXT NOT NULL DEFAULT 'ok'
                                   CHECK (access_status IN ({_sql_in(ACCESS_STATUSES)})),
        updated_at_ms              INTEGER NOT NULL,
        PRIMARY KEY (account_id, conversation_id),
        FOREIGN KEY (account_id) REFERENCES teams_account(account_id) ON DELETE CASCADE
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_teams_conv_activity ON teams_conversation(account_id, last_message_at_ms DESC)",
    "CREATE INDEX IF NOT EXISTS idx_teams_conv_policy ON teams_conversation(account_id, sync_policy_effective, access_status)",
    """
    CREATE TABLE IF NOT EXISTS teams_conversation_member (
        account_id      TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        mri             TEXT NOT NULL,
        display_name    TEXT,
        email           TEXT,
        role            TEXT,
        is_external     INTEGER NOT NULL DEFAULT 0 CHECK (is_external IN (0, 1)),
        is_bot          INTEGER NOT NULL DEFAULT 0 CHECK (is_bot IN (0, 1)),
        resolved_at_ms  INTEGER NOT NULL,
        PRIMARY KEY (account_id, conversation_id, mri),
        FOREIGN KEY (account_id, conversation_id)
            REFERENCES teams_conversation(account_id, conversation_id) ON DELETE CASCADE
    )
    """,
    f"""
    CREATE TABLE IF NOT EXISTS teams_message (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id         TEXT NOT NULL,
        conversation_id    TEXT NOT NULL,
        message_id         INTEGER NOT NULL,
        version            INTEGER NOT NULL,
        client_message_id  TEXT,
        thread_root_id     INTEGER,
        kind               TEXT NOT NULL CHECK (kind IN ({_sql_in(MESSAGE_KINDS)})),
        message_type       TEXT NOT NULL,
        sender_mri         TEXT,
        sender_name        TEXT,
        is_from_me         INTEGER NOT NULL CHECK (is_from_me IN (0, 1)),
        sent_at_ms         INTEGER NOT NULL,
        edited_at_ms       INTEGER,
        deleted_at_ms      INTEGER,
        subject            TEXT,
        importance         TEXT,
        content_text       TEXT NOT NULL DEFAULT '',
        quoted_message_id  INTEGER,
        quoted_preview     TEXT,
        mentions_me        INTEGER NOT NULL DEFAULT 0 CHECK (mentions_me IN (0, 1)),
        has_attachments    INTEGER NOT NULL DEFAULT 0 CHECK (has_attachments IN (0, 1)),
        reactions_json     TEXT,
        normalizer_version INTEGER NOT NULL,
        ingested_at_ms     INTEGER NOT NULL,
        UNIQUE (account_id, conversation_id, message_id),
        FOREIGN KEY (account_id, conversation_id)
            REFERENCES teams_conversation(account_id, conversation_id) ON DELETE CASCADE
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_teams_msg_conv_timeline ON teams_message(account_id, conversation_id, message_id DESC)",
    "CREATE INDEX IF NOT EXISTS idx_teams_msg_thread_root ON teams_message(account_id, conversation_id, thread_root_id, message_id ASC) WHERE thread_root_id IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS idx_teams_msg_client_id ON teams_message(account_id, conversation_id, client_message_id) WHERE client_message_id IS NOT NULL",
    "CREATE INDEX IF NOT EXISTS idx_teams_msg_sent_at ON teams_message(account_id, sent_at_ms)",
    # 统一搜索取命中消息的时间和发送人时只扫这个索引，不读带正文的整张表。条件要和查询逐字一致。
    # 末尾两列是条件里用到的：安装包自带的 SQLite 3.50 要索引里有它们，才肯只读索引。
    "DROP INDEX IF EXISTS idx_teams_msg_search",
    "CREATE INDEX IF NOT EXISTS idx_teams_msg_search_covering ON teams_message(account_id, sent_at_ms, conversation_id, sender_name, kind, deleted_at_ms) WHERE kind NOT IN ('system', 'call') AND deleted_at_ms IS NULL",
    """
    CREATE TABLE IF NOT EXISTS teams_message_raw (
        message_rowid   INTEGER PRIMARY KEY
                        REFERENCES teams_message(id) ON DELETE CASCADE,
        content_html    TEXT,
        properties_json TEXT
    )
    """,
    f"""
    CREATE TABLE IF NOT EXISTS teams_message_mention (
        message_rowid INTEGER NOT NULL
                      REFERENCES teams_message(id) ON DELETE CASCADE,
        ordinal       INTEGER NOT NULL,
        mention_type  TEXT NOT NULL CHECK (mention_type IN ({_sql_in(MENTION_TYPES)})),
        target_mri    TEXT,
        display_text  TEXT NOT NULL,
        PRIMARY KEY (message_rowid, ordinal)
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_teams_mention_target ON teams_message_mention(target_mri)",
    f"""
    CREATE TABLE IF NOT EXISTS teams_attachment (
        id                  INTEGER PRIMARY KEY AUTOINCREMENT,
        message_rowid       INTEGER NOT NULL
                            REFERENCES teams_message(id) ON DELETE CASCADE,
        ordinal             INTEGER NOT NULL,
        kind                TEXT NOT NULL CHECK (kind IN ({_sql_in(ATTACHMENT_KINDS)})),
        name                TEXT,
        mime                TEXT,
        size_bytes          INTEGER,
        remote_ref_json     TEXT NOT NULL,
        remote_key          TEXT,
        source_version      INTEGER,
        cache_state         TEXT NOT NULL DEFAULT 'remote'
                            CHECK (cache_state IN ({_sql_in(CACHE_STATES)})),
        cache_path          TEXT,
        sha256              TEXT,
        last_accessed_at_ms INTEGER,
        UNIQUE (message_rowid, ordinal)
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_teams_att_cache_lru ON teams_attachment(cache_state, last_accessed_at_ms ASC) WHERE cache_state = 'cached'",
    """
    CREATE VIRTUAL TABLE IF NOT EXISTS teams_message_fts USING fts5(
        content_text, subject, sender_name,
        content='teams_message', content_rowid='id',
        tokenize='porter unicode61 remove_diacritics 2'
    )
    """,
    """
    CREATE VIRTUAL TABLE IF NOT EXISTS teams_message_fts_trigram USING fts5(
        content_text, subject, sender_name,
        content='teams_message', content_rowid='id',
        tokenize='trigram'
    )
    """,
    """
    CREATE VIRTUAL TABLE IF NOT EXISTS teams_message_fts_cjk2 USING fts5(
        content_bg, subject_bg, sender_bg,
        tokenize='unicode61'
    )
    """,
    """
    CREATE TRIGGER IF NOT EXISTS teams_msg_fts_ai AFTER INSERT ON teams_message
    WHEN NEW.kind NOT IN ('system', 'call') AND NEW.deleted_at_ms IS NULL
    BEGIN
        INSERT INTO teams_message_fts(rowid, content_text, subject, sender_name)
        VALUES (NEW.id, NEW.content_text, COALESCE(NEW.subject, ''), COALESCE(NEW.sender_name, ''));
        INSERT INTO teams_message_fts_trigram(rowid, content_text, subject, sender_name)
        VALUES (NEW.id, NEW.content_text, COALESCE(NEW.subject, ''), COALESCE(NEW.sender_name, ''));
    END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS teams_msg_fts_au_del
    AFTER UPDATE OF content_text, subject, sender_name, kind, deleted_at_ms ON teams_message
    WHEN OLD.kind NOT IN ('system', 'call') AND OLD.deleted_at_ms IS NULL
    BEGIN
        INSERT INTO teams_message_fts(teams_message_fts, rowid, content_text, subject, sender_name)
        VALUES ('delete', OLD.id, OLD.content_text, COALESCE(OLD.subject, ''), COALESCE(OLD.sender_name, ''));
        INSERT INTO teams_message_fts_trigram(teams_message_fts_trigram, rowid, content_text, subject, sender_name)
        VALUES ('delete', OLD.id, OLD.content_text, COALESCE(OLD.subject, ''), COALESCE(OLD.sender_name, ''));
    END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS teams_msg_fts_au_ins
    AFTER UPDATE OF content_text, subject, sender_name, kind, deleted_at_ms ON teams_message
    WHEN NEW.kind NOT IN ('system', 'call') AND NEW.deleted_at_ms IS NULL
    BEGIN
        INSERT INTO teams_message_fts(rowid, content_text, subject, sender_name)
        VALUES (NEW.id, NEW.content_text, COALESCE(NEW.subject, ''), COALESCE(NEW.sender_name, ''));
        INSERT INTO teams_message_fts_trigram(rowid, content_text, subject, sender_name)
        VALUES (NEW.id, NEW.content_text, COALESCE(NEW.subject, ''), COALESCE(NEW.sender_name, ''));
    END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS teams_msg_fts_ad AFTER DELETE ON teams_message
    BEGIN
        INSERT INTO teams_message_fts(teams_message_fts, rowid, content_text, subject, sender_name)
        SELECT 'delete', OLD.id, OLD.content_text, COALESCE(OLD.subject, ''), COALESCE(OLD.sender_name, '')
        WHERE OLD.kind NOT IN ('system', 'call') AND OLD.deleted_at_ms IS NULL;
        INSERT INTO teams_message_fts_trigram(teams_message_fts_trigram, rowid, content_text, subject, sender_name)
        SELECT 'delete', OLD.id, OLD.content_text, COALESCE(OLD.subject, ''), COALESCE(OLD.sender_name, '')
        WHERE OLD.kind NOT IN ('system', 'call') AND OLD.deleted_at_ms IS NULL;
        DELETE FROM teams_message_fts_cjk2 WHERE rowid = OLD.id;
    END
    """,
    """
    CREATE TRIGGER IF NOT EXISTS teams_msg_cjk2_purge_on_tombstone
    AFTER UPDATE OF kind, deleted_at_ms ON teams_message
    WHEN NEW.kind IN ('system', 'call') OR NEW.deleted_at_ms IS NOT NULL
    BEGIN
        DELETE FROM teams_message_fts_cjk2 WHERE rowid = OLD.id;
    END
    """,
    f"""
    CREATE TABLE IF NOT EXISTS teams_outbound (
        outbound_id        TEXT PRIMARY KEY,
        account_id         TEXT NOT NULL,
        client_message_id  TEXT NOT NULL UNIQUE,
        conversation_id    TEXT NOT NULL,
        reply_root_id      INTEGER,
        quoted_message_id  INTEGER,
        body_markdown      TEXT NOT NULL,
        mentions_json      TEXT NOT NULL DEFAULT '[]',
        attachments_json   TEXT NOT NULL DEFAULT '[]',
        origin             TEXT NOT NULL CHECK (origin IN ({_sql_in(OUTBOUND_ORIGINS)})),
        origin_run_id      TEXT,
        read_sources_json  TEXT,
        content_hash       TEXT,
        approved_at_ms     INTEGER,
        send_at_ms         INTEGER,
        status             TEXT NOT NULL CHECK (status IN ({_sql_in(OUTBOUND_STATUSES)})),
        server_message_id  INTEGER,
        error_code         TEXT,
        error_message      TEXT,
        promoted_from_id   TEXT,
        created_at_ms      INTEGER NOT NULL,
        updated_at_ms      INTEGER NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_teams_outbound_due ON teams_outbound(status, send_at_ms ASC) WHERE status IN ('queued', 'sending', 'unknown')",
    "CREATE INDEX IF NOT EXISTS idx_teams_outbound_conv ON teams_outbound(account_id, conversation_id, created_at_ms DESC)",
    """
    CREATE TABLE IF NOT EXISTS teams_mcp_quota_ledger (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_key      TEXT NOT NULL,
        operation      TEXT NOT NULL,
        reserved_at_ms INTEGER NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_teams_mcp_quota_actor_op ON teams_mcp_quota_ledger(actor_key, operation, reserved_at_ms DESC)",
    """
    CREATE TABLE IF NOT EXISTS teams_send_ledger (
        idempotency_key   TEXT PRIMARY KEY,
        content_hash      TEXT NOT NULL,
        reserved_at_ms    INTEGER NOT NULL,
        sent_at_ms        INTEGER,
        server_message_id INTEGER,
        client_message_id TEXT
    )
    """,
    f"""
    CREATE TABLE IF NOT EXISTS teams_digest (
        id                      INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id              TEXT NOT NULL,
        conversation_id         TEXT NOT NULL,
        first_message_id        INTEGER NOT NULL,
        last_message_id         INTEGER NOT NULL,
        member_message_ids_json TEXT NOT NULL,
        segmenter_version       INTEGER NOT NULL,
        digest_kind             TEXT NOT NULL DEFAULT 'unread'
                                CHECK (digest_kind IN ('unread', 'today')),
        status                  TEXT NOT NULL CHECK (status IN ({_sql_in(DIGEST_STATUSES)})),
        ai_summary              TEXT,
        ai_topics_json          TEXT,
        citations_json          TEXT,
        created_at_ms           INTEGER NOT NULL,
        updated_at_ms           INTEGER NOT NULL,
        UNIQUE (account_id, conversation_id, digest_kind),
        FOREIGN KEY (account_id, conversation_id)
            REFERENCES teams_conversation(account_id, conversation_id) ON DELETE CASCADE
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_teams_digest_conv ON teams_digest(account_id, conversation_id, last_message_id DESC)",
    f"""
    CREATE TABLE IF NOT EXISTS teams_attention (
        id                     INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id             TEXT NOT NULL,
        conversation_id        TEXT NOT NULL,
        trigger_message_id     INTEGER NOT NULL,
        reason                 TEXT NOT NULL CHECK (reason IN ({_sql_in(ATTENTION_REASONS)})),
        state                  TEXT NOT NULL CHECK (state IN ({_sql_in(ATTENTION_STATES)})),
        answered_by_message_id INTEGER,
        snoozed_until_ms       INTEGER,
        updated_at_ms          INTEGER NOT NULL,
        UNIQUE (account_id, conversation_id, trigger_message_id, reason),
        FOREIGN KEY (account_id, conversation_id)
            REFERENCES teams_conversation(account_id, conversation_id) ON DELETE CASCADE
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_teams_attention_open ON teams_attention(account_id, state, updated_at_ms DESC) WHERE state = 'open'",
    f"""
    CREATE TABLE IF NOT EXISTS teams_meeting_link (
        ical_uid        TEXT NOT NULL,
        thread_id       TEXT NOT NULL,
        root_message_id INTEGER,
        join_url        TEXT,
        link_source     TEXT NOT NULL CHECK (link_source IN ({_sql_in(MEETING_LINK_SOURCES)})),
        access_status   TEXT NOT NULL DEFAULT 'ok' CHECK (access_status IN ({_sql_in(MEETING_ACCESS_STATUSES)})),
        linked_at_ms    INTEGER NOT NULL,
        PRIMARY KEY (ical_uid, thread_id)
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_teams_meeting_thread ON teams_meeting_link(thread_id)",
    f"""
    CREATE TABLE IF NOT EXISTS teams_transcript (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id         TEXT NOT NULL,
        thread_id          TEXT NOT NULL,
        recording_start_ms INTEGER NOT NULL,
        recording_end_ms   INTEGER,
        meeting_title      TEXT,
        source             TEXT NOT NULL CHECK (source IN ({_sql_in(TRANSCRIPT_SOURCES)})),
        drive_id           TEXT,
        meeting_call_id    TEXT,
        document_link      TEXT,
        speakers_json      TEXT NOT NULL DEFAULT '[]',
        entry_count        INTEGER NOT NULL DEFAULT 0,
        ingested_at_ms     INTEGER NOT NULL,
        UNIQUE (account_id, thread_id, recording_start_ms)
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS teams_transcript_entry (
        transcript_id   INTEGER NOT NULL
                        REFERENCES teams_transcript(id) ON DELETE CASCADE,
        ordinal         INTEGER NOT NULL,
        start_offset_ms INTEGER NOT NULL,
        end_offset_ms   INTEGER NOT NULL,
        speaker_name    TEXT NOT NULL DEFAULT '',
        text            TEXT NOT NULL,
        PRIMARY KEY (transcript_id, ordinal)
    )
    """,
)

_DDL = ";\n".join(stmt.strip() for stmt in _DDL_STATEMENTS) + ";"


def teams_db_for(sync_store_db_path: str) -> str:
    """Resolve ``<dirname(sync_store.db)>/teams_store.db`` alongside ``sync_store.db``."""
    return os.path.join(
        os.path.dirname(os.path.abspath(sync_store_db_path)),
        TEAMS_DB_FILENAME,
    )


def teams_media_dir_for(sync_store_db_path: str) -> str:
    """Resolve ``<dirname(sync_store.db)>/teams_media/`` alongside ``teams_store.db``."""
    return os.path.join(
        os.path.dirname(os.path.abspath(sync_store_db_path)),
        TEAMS_MEDIA_DIRNAME,
    )


def _sync_store_path(sync_store_db_path: Optional[str]) -> str:
    if sync_store_db_path:
        return sync_store_db_path
    try:
        from src.config import config as _cfg  # noqa: PLC0415

        return _cfg.sync_store_db_path
    except Exception:  # noqa: BLE001 — bare worktree / missing .env fallback
        data_root = os.environ.get("MAILAGENT_DATA_ROOT") or "."
        return os.path.join(os.path.abspath(data_root), "data", "sync_store.db")


def resolve_teams_db_path(sync_store_db_path: Optional[str] = None) -> str:
    """Resolve ``teams_store.db`` path from explicit sync_store path, config, or DATA_ROOT."""
    return teams_db_for(_sync_store_path(sync_store_db_path))


def resolve_teams_media_dir(sync_store_db_path: Optional[str] = None) -> str:
    """Resolve ``teams_media/`` directory path from explicit sync_store path, config, or DATA_ROOT."""
    return teams_media_dir_for(_sync_store_path(sync_store_db_path))


class TeamsDb:
    """Per-operation SQLite wrapper for ``teams_store.db`` (WAL + ``BEGIN IMMEDIATE``)."""

    def __init__(self, db_path: str) -> None:
        self.db_path = db_path
        self.initialize()

    def connect(self) -> sqlite3.Connection:
        parent = os.path.dirname(os.path.abspath(self.db_path))
        if parent and not os.path.isdir(parent):
            os.makedirs(parent, exist_ok=True)
        conn = sqlite3.connect(self.db_path, timeout=30.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA busy_timeout = 30000")
        return conn

    @contextmanager
    def transaction(self) -> Iterator[sqlite3.Connection]:
        conn = self.connect()
        try:
            conn.execute("BEGIN IMMEDIATE")
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def initialize(self) -> None:
        """Atomically initialize or migrate ``teams_store.db`` inside one ``BEGIN IMMEDIATE`` transaction."""
        conn = self.connect()
        try:
            conn.execute("PRAGMA journal_mode = WAL")
            conn.execute("BEGIN IMMEDIATE")

            meta_exists = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'teams_meta'"
            ).fetchone()
            if meta_exists is not None:
                ver_row = conn.execute(
                    "SELECT value FROM teams_meta WHERE key = 'schema_version'"
                ).fetchone()
                if ver_row is not None:
                    try:
                        existing_ver = int(str(ver_row["value"]).strip())
                    except (TypeError, ValueError) as exc:
                        raise RuntimeError(
                            f"Invalid teams_store.db schema_version: {ver_row['value']!r}"
                        ) from exc
                    if existing_ver > TEAMS_SCHEMA_VERSION:
                        raise RuntimeError(
                            f"Unsupported teams_store.db schema_version {existing_ver} > {TEAMS_SCHEMA_VERSION}"
                        )

            for stmt in _DDL_STATEMENTS:
                conn.execute(stmt)

            conv_cols = {
                str(r["name"])
                for r in conn.execute("PRAGMA table_info(teams_conversation)").fetchall()
            }
            conv_additions = (
                ("avatar_source_url", "TEXT"),
                ("roster_known", "INTEGER NOT NULL DEFAULT 0 CHECK (roster_known IN (0, 1))"),
                ("roster_verified_at_ms", "INTEGER"),
                ("ingested_last_message_id", "INTEGER"),
                ("ingested_last_message_at_ms", "INTEGER"),
                ("sync_dirty", "INTEGER NOT NULL DEFAULT 0 CHECK (sync_dirty IN (0, 1))"),
            )
            for col_name, col_def in conv_additions:
                if col_name not in conv_cols:
                    conn.execute(f"ALTER TABLE teams_conversation ADD COLUMN {col_name} {col_def}")

            att_cols = {
                str(r["name"])
                for r in conn.execute("PRAGMA table_info(teams_attachment)").fetchall()
            }
            for col_name, col_def in (("remote_key", "TEXT"), ("source_version", "INTEGER")):
                if col_name not in att_cols:
                    conn.execute(f"ALTER TABLE teams_attachment ADD COLUMN {col_name} {col_def}")

            outbound_cols = {
                str(r["name"])
                for r in conn.execute("PRAGMA table_info(teams_outbound)").fetchall()
            }
            if "promoted_from_id" not in outbound_cols:
                conn.execute("ALTER TABLE teams_outbound ADD COLUMN promoted_from_id TEXT")
            conn.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS idx_teams_outbound_promoted_from "
                "ON teams_outbound(promoted_from_id) WHERE promoted_from_id IS NOT NULL"
            )

            conn.execute(
                """
                UPDATE teams_conversation
                   SET roster_known = 1
                 WHERE roster_known = 0
                   AND chat_type = 'notes'
                """
            )

            digest_cols = {
                str(r["name"])
                for r in conn.execute("PRAGMA table_info(teams_digest)").fetchall()
            }
            if "digest_kind" not in digest_cols:
                conn.execute(
                    f"""
                    CREATE TABLE teams_digest_v2 (
                        id                      INTEGER PRIMARY KEY AUTOINCREMENT,
                        account_id              TEXT NOT NULL,
                        conversation_id         TEXT NOT NULL,
                        first_message_id        INTEGER NOT NULL,
                        last_message_id         INTEGER NOT NULL,
                        member_message_ids_json TEXT NOT NULL,
                        segmenter_version       INTEGER NOT NULL,
                        digest_kind             TEXT NOT NULL DEFAULT 'unread'
                                                CHECK (digest_kind IN ('unread', 'today')),
                        status                  TEXT NOT NULL CHECK (status IN ({_sql_in(DIGEST_STATUSES)})),
                        ai_summary              TEXT,
                        ai_topics_json          TEXT,
                        citations_json          TEXT,
                        created_at_ms           INTEGER NOT NULL,
                        updated_at_ms           INTEGER NOT NULL,
                        UNIQUE (account_id, conversation_id, digest_kind),
                        FOREIGN KEY (account_id, conversation_id)
                            REFERENCES teams_conversation(account_id, conversation_id) ON DELETE CASCADE
                    )
                    """
                )
                conn.execute(
                    """
                    INSERT INTO teams_digest_v2 (
                        id, account_id, conversation_id, first_message_id, last_message_id,
                        member_message_ids_json, segmenter_version, digest_kind, status,
                        ai_summary, ai_topics_json, citations_json, created_at_ms, updated_at_ms
                    )
                    SELECT id, account_id, conversation_id, first_message_id, last_message_id,
                           member_message_ids_json, segmenter_version, 'unread', status,
                           ai_summary, ai_topics_json, citations_json, created_at_ms, updated_at_ms
                      FROM teams_digest
                     WHERE id IN (
                         SELECT MAX(id)
                           FROM teams_digest
                          GROUP BY account_id, conversation_id
                     )
                    """
                )
                conn.execute("DROP TABLE teams_digest")
                conn.execute("ALTER TABLE teams_digest_v2 RENAME TO teams_digest")
                conn.execute(
                    "CREATE INDEX IF NOT EXISTS idx_teams_digest_conv ON teams_digest(account_id, conversation_id, last_message_id DESC)"
                )

            mig_row = conn.execute(
                "SELECT value FROM teams_meta WHERE key = 'migration_backfill_ingested_watermark_v1'"
            ).fetchone()
            if mig_row is None:
                conn.execute(
                    """
                    UPDATE teams_conversation
                       SET ingested_last_message_id = NULLIF(
                               MAX(
                                   COALESCE(ingested_last_message_id, 0),
                                   COALESCE(
                                       (SELECT MAX(m.message_id) FROM teams_message m
                                         WHERE m.account_id = teams_conversation.account_id
                                           AND m.conversation_id = teams_conversation.conversation_id),
                                       0
                                   )
                               ),
                               0
                           ),
                           ingested_last_message_at_ms = NULLIF(
                               MAX(
                                   COALESCE(ingested_last_message_at_ms, 0),
                                   COALESCE(
                                       (SELECT MAX(m.sent_at_ms) FROM teams_message m
                                         WHERE m.account_id = teams_conversation.account_id
                                           AND m.conversation_id = teams_conversation.conversation_id),
                                       0
                                   )
                               ),
                               0
                           )
                     WHERE delta_token IS NOT NULL
                    """
                )
                conn.execute(
                    """
                    UPDATE teams_conversation
                       SET sync_dirty = 0
                     WHERE delta_token IS NOT NULL
                       AND sync_dirty = 1
                       AND COALESCE(last_message_id, 0) <= COALESCE(ingested_last_message_id, 0)
                       AND (
                           last_message_id IS NOT NULL
                           OR COALESCE(last_message_at_ms, 0) <= COALESCE(ingested_last_message_at_ms, 0)
                       )
                    """
                )
                conn.execute(
                    """
                    UPDATE teams_conversation
                       SET roster_known = 0,
                           roster_verified_at_ms = NULL
                     WHERE member_count > 50
                       AND EXISTS (
                           SELECT 1 FROM teams_conversation_member m
                            WHERE m.account_id = teams_conversation.account_id
                              AND m.conversation_id = teams_conversation.conversation_id
                              AND m.is_bot = 0
                              AND (m.display_name IS NULL OR m.display_name = '')
                       )
                    """
                )
                conn.execute(
                    "INSERT OR REPLACE INTO teams_meta (key, value) VALUES ('migration_backfill_ingested_watermark_v1', '1')"
                )

            conn.execute(
                "INSERT OR REPLACE INTO teams_meta (key, value) VALUES ('schema_version', ?)",
                (str(TEAMS_SCHEMA_VERSION),),
            )
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _ensure_schema(self) -> None:
        self.initialize()
