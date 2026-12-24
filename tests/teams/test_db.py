"""Tests for sibling teams_store.db DDL, isolation, FTS5 triggers, D4 tombstones, and retention."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from src.teams.db import TEAMS_SCHEMA_VERSION, TeamsDb, teams_db_for
from src.teams.normalizer import normalize_message
from src.teams.repository import TeamsRepository

ACCOUNT_ID = "tid-1:8:orgid:11111111-1111-1111-1111-111111111111"
SELF_MRI = "8:orgid:11111111-1111-1111-1111-111111111111"
CONV_ID = "19:group123@thread.v2"


def _seed_account_and_conv(repo: TeamsRepository) -> None:
    repo.upsert_account(
        account_id=ACCOUNT_ID,
        tenant_id="tid-1",
        user_mri=SELF_MRI,
        email="bob@example.com",
        display_name="Bob",
        auth_state="ok",
    )
    repo.upsert_conversation(
        {
            "account_id": ACCOUNT_ID,
            "conversation_id": CONV_ID,
            "chat_type": "group",
            "display_name": "Engineering",
            "sync_policy_effective": "full",
        }
    )


def test_sibling_db_isolation_and_pragmas(tmp_path: Path) -> None:
    sync_db = tmp_path / "data" / "sync_store.db"
    sync_db.parent.mkdir(parents=True, exist_ok=True)
    # Create an isolated mock sync_store.db with custom user_version
    with sqlite3.connect(sync_db) as sconn:
        sconn.execute("PRAGMA user_version = 76")
        sconn.execute("CREATE TABLE dummy (id INTEGER PRIMARY KEY)")
        sconn.commit()

    resolved = teams_db_for(str(sync_db))
    assert resolved == str(sync_db.parent / "teams_store.db")

    db = TeamsDb(resolved)
    conn = db.connect()
    try:
        journal_mode = conn.execute("PRAGMA journal_mode").fetchone()[0]
        fk = conn.execute("PRAGMA foreign_keys").fetchone()[0]
        busy = conn.execute("PRAGMA busy_timeout").fetchone()[0]
        assert str(journal_mode).lower() == "wal"
        assert fk == 1
        assert busy == 30000

        ver = conn.execute("SELECT value FROM teams_meta WHERE key='schema_version'").fetchone()[0]
        assert ver == str(TEAMS_SCHEMA_VERSION)

        tables = {
            r[0]
            for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        expected_tables = {
            "teams_meta",
            "teams_sync_state",
            "teams_account",
            "teams_person_cache",
            "teams_conversation",
            "teams_conversation_member",
            "teams_message",
            "teams_message_raw",
            "teams_message_mention",
            "teams_attachment",
            "teams_message_fts",
            "teams_message_fts_trigram",
            "teams_message_fts_cjk2",
            "teams_outbound",
            "teams_send_ledger",
            "teams_digest",
            "teams_attention",
            "teams_meeting_link",
            "teams_transcript",
            "teams_transcript_entry",
        }
        assert expected_tables.issubset(tables)

        msg_cols = {
            r["name"] for r in conn.execute("PRAGMA table_info(teams_message)").fetchall()
        }
        assert "episode_id" not in msg_cols
    finally:
        conn.close()

    # sync_store.db user_version and schema remain untouched
    with sqlite3.connect(sync_db) as sconn:
        assert sconn.execute("PRAGMA user_version").fetchone()[0] == 76
        stables = {
            r[0]
            for r in sconn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        assert stables == {"dummy"}


def test_non_fts_invariant_for_system_call_and_tombstone(tmp_path: Path) -> None:
    db = TeamsDb(str(tmp_path / "teams_store.db"))
    repo = TeamsRepository(db)
    _seed_account_and_conv(repo)

    # Normal user message
    user_res = normalize_message(
        {
            "id": "1768919400000",
            "version": "1768919400000",
            "from": "8:orgid:22222222-2222-2222-2222-222222222222",
            "imdisplayname": "Alice",
            "messagetype": "RichText/Html",
            "content": "<p>Alpha release 固件升级</p>",
        },
        conversation_id=CONV_ID,
        account_id=ACCOUNT_ID,
        self_mri=SELF_MRI,
    )
    assert repo.ingest_normalized_message(ACCOUNT_ID, CONV_ID, user_res) == "inserted"

    # Call message (kind='call')
    call_res = normalize_message(
        {
            "id": "1768919405000",
            "version": "1768919405000",
            "from": "8:orgid:22222222-2222-2222-2222-222222222222",
            "messagetype": "Event/Call",
            "content": '<partlist type="ended"><part><duration>600</duration></part></partlist>',
        },
        conversation_id=CONV_ID,
        account_id=ACCOUNT_ID,
        self_mri=SELF_MRI,
    )
    assert repo.ingest_normalized_message(ACCOUNT_ID, CONV_ID, call_res) == "inserted"

    # System message (kind='system')
    sys_res = normalize_message(
        {
            "id": "1768919410000",
            "version": "1768919410000",
            "from": "8:orgid:22222222-2222-2222-2222-222222222222",
            "messagetype": "ThreadActivity/AddMember",
            "content": "<addmember></addmember>",
        },
        conversation_id=CONV_ID,
        account_id=ACCOUNT_ID,
        self_mri=SELF_MRI,
    )
    assert repo.ingest_normalized_message(ACCOUNT_ID, CONV_ID, sys_res) == "inserted"

    conn = db.connect()
    try:
        assert conn.execute("SELECT COUNT(*) FROM teams_message").fetchone()[0] == 3
        # External-content FTS5 tables read content table on bare SELECT COUNT(*);
        # verify inverted index via MATCH queries on terms from user vs call/system rows.
        assert conn.execute(
            "SELECT rowid FROM teams_message_fts WHERE teams_message_fts MATCH 'Alpha'"
        ).fetchall() != []
        assert conn.execute(
            "SELECT rowid FROM teams_message_fts WHERE teams_message_fts MATCH '通话'"
        ).fetchall() == []
        assert conn.execute(
            "SELECT rowid FROM teams_message_fts WHERE teams_message_fts MATCH '成员'"
        ).fetchall() == []
        assert conn.execute(
            "SELECT rowid FROM teams_message_fts_trigram WHERE teams_message_fts_trigram MATCH '\"固件升级\"'"
        ).fetchall() != []
        assert conn.execute(
            "SELECT rowid FROM teams_message_fts_trigram WHERE teams_message_fts_trigram MATCH '\"30分钟\"'"
        ).fetchall() == []
        assert conn.execute("SELECT COUNT(*) FROM teams_message_fts_cjk2").fetchone()[0] == 1
    finally:
        conn.close()


def test_tombstone_d4_cleanup_and_retention_pruning(tmp_path: Path) -> None:
    db = TeamsDb(str(tmp_path / "teams_store.db"))
    repo = TeamsRepository(db)
    _seed_account_and_conv(repo)

    media_dir = tmp_path / "teams_media"
    media_dir.mkdir(parents=True, exist_ok=True)
    img_path = media_dir / "cached_img.png"
    img_path.write_bytes(b"fake-png-bytes")

    # Insert message 1 with image + mention
    res1 = normalize_message(
        {
            "id": "1700000000000",
            "version": "1700000000000",
            "from": "8:orgid:22222222-2222-2222-2222-222222222222",
            "imdisplayname": "Alice",
            "messagetype": "RichText/Html",
            "originalarrivaltime": "1700000000000",
            "content": '<p>Check <img src="https://us-api.asm.skype.com/v1/objects/obj1/views/img" itemtype="http://schema.skype.com/AMSImage"> 周报</p>',
            "properties": {
                "mentions": '[{"mri":"8:orgid:11111111-1111-1111-1111-111111111111","mentionType":"person","displayName":"Bob"}]'
            },
        },
        conversation_id=CONV_ID,
        account_id=ACCOUNT_ID,
        self_mri=SELF_MRI,
    )
    assert repo.ingest_normalized_message(ACCOUNT_ID, CONV_ID, res1) == "inserted"

    msg1 = repo.get_message(CONV_ID, 1700000000000, ACCOUNT_ID)
    assert msg1 is not None
    att_id = msg1["attachments"][0]["id"]
    repo.mark_attachment_cached(att_id, str(img_path), "deadbeef", size_bytes=14, accessed_at_ms=1000)

    # Soft-delete msg1 via D4 tombstone
    tomb = normalize_message(
        {
            "id": "1700000000000",
            "version": "1700000060000",
            "from": "8:orgid:22222222-2222-2222-2222-222222222222",
            "messagetype": "RichText/Html",
            "content": "",
            "properties": {"deletetime": "1700000060000"},
        },
        conversation_id=CONV_ID,
        account_id=ACCOUNT_ID,
        self_mri=SELF_MRI,
    )
    assert repo.ingest_normalized_message(ACCOUNT_ID, CONV_ID, tomb) == "tombstoned"
    assert not img_path.exists()

    conn = db.connect()
    try:
        row = conn.execute("SELECT * FROM teams_message WHERE id = ?", (msg1["id"],)).fetchone()
        assert row["deleted_at_ms"] == 1700000060000
        assert row["content_text"] == ""
        assert row["mentions_me"] == 0
        assert row["has_attachments"] == 0
        assert conn.execute("SELECT COUNT(*) FROM teams_message_raw WHERE message_rowid = ?", (msg1["id"],)).fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM teams_message_mention WHERE message_rowid = ?", (msg1["id"],)).fetchone()[0] == 0
        att_row = conn.execute("SELECT cache_state, cache_path, sha256 FROM teams_attachment WHERE id = ?", (att_id,)).fetchone()
        assert att_row["cache_state"] == "gone"
        assert att_row["cache_path"] is None
        assert conn.execute(
            "SELECT rowid FROM teams_message_fts WHERE teams_message_fts MATCH 'Check'"
        ).fetchall() == []
        assert conn.execute(
            "SELECT rowid FROM teams_message_fts_trigram WHERE teams_message_fts_trigram MATCH '\"Check\"'"
        ).fetchall() == []
        assert conn.execute("SELECT COUNT(*) FROM teams_message_fts_cjk2").fetchone()[0] == 0
    finally:
        conn.close()

    # Retention pruning: insert an old message and a recent message
    old_ts = 1_700_000_000_000
    now_ts = old_ts + 40 * 86_400_000
    recent_ts = now_ts - 5 * 86_400_000

    old_msg = normalize_message(
        {
            "id": str(old_ts + 1),
            "version": str(old_ts + 1),
            "from": "8:orgid:22222222-2222-2222-2222-222222222222",
            "messagetype": "Text",
            "content": "Old secret 合同",
        },
        conversation_id=CONV_ID,
        account_id=ACCOUNT_ID,
        self_mri=SELF_MRI,
    )
    recent_msg = normalize_message(
        {
            "id": str(recent_ts),
            "version": str(recent_ts),
            "from": "8:orgid:22222222-2222-2222-2222-222222222222",
            "messagetype": "Text",
            "content": "Recent active 合同",
        },
        conversation_id=CONV_ID,
        account_id=ACCOUNT_ID,
        self_mri=SELF_MRI,
    )
    repo.ingest_normalized_message(ACCOUNT_ID, CONV_ID, old_msg)
    repo.ingest_normalized_message(ACCOUNT_ID, CONV_ID, recent_msg)

    pruned = repo.prune_retention(ACCOUNT_ID, retention_days=30, now_ms=now_ts)
    assert pruned["deleted_messages"] == 2  # tombstone + old_msg
    conv = repo.get_conversation(CONV_ID, ACCOUNT_ID)
    assert conv is not None
    assert conv["backfill_floor_ms"] == now_ts - 30 * 86_400_000
    assert repo.get_message(CONV_ID, recent_ts, ACCOUNT_ID) is not None
    assert repo.get_message(CONV_ID, old_ts + 1, ACCOUNT_ID) is None


def test_p2_08_atomic_v1_to_v2_migration_and_future_version_rejection(tmp_path: Path) -> None:
    import pytest

    from src.teams.constants import TEAMS_SCHEMA_VERSION

    db_path = tmp_path / "legacy.db"
    with sqlite3.connect(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE teams_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            INSERT INTO teams_meta (key, value) VALUES ('schema_version', '1');
            CREATE TABLE teams_account (
                account_id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_mri TEXT NOT NULL,
                email TEXT, display_name TEXT, region TEXT, teams_base_url TEXT,
                auth_state TEXT NOT NULL DEFAULT 'ok', last_refresh_at_ms INTEGER, updated_at_ms INTEGER NOT NULL
            );
            INSERT INTO teams_account VALUES ('a1', 't1', '8:orgid:1', NULL, NULL, NULL, NULL, 'ok', NULL, 100);
            CREATE TABLE teams_conversation (
                account_id TEXT NOT NULL, conversation_id TEXT NOT NULL, chat_type TEXT NOT NULL,
                topic TEXT, display_name TEXT NOT NULL DEFAULT '', tenant_id TEXT, team_id TEXT,
                team_name TEXT, has_external_members INTEGER NOT NULL DEFAULT 0,
                member_count INTEGER NOT NULL DEFAULT 0, server_read_horizon_id INTEGER,
                local_seen_through_id INTEGER, sync_policy_user TEXT,
                sync_policy_effective TEXT NOT NULL DEFAULT 'mentions_only',
                ai_policy TEXT NOT NULL DEFAULT 'enabled', delta_token TEXT,
                backfill_cursor TEXT, backfill_floor_ms INTEGER,
                is_muted INTEGER NOT NULL DEFAULT 0, is_pinned INTEGER NOT NULL DEFAULT 0,
                is_favorite INTEGER NOT NULL DEFAULT 0, composer_draft TEXT,
                last_message_id INTEGER, last_message_at_ms INTEGER, last_synced_at_ms INTEGER,
                access_status TEXT NOT NULL DEFAULT 'ok', updated_at_ms INTEGER NOT NULL,
                PRIMARY KEY (account_id, conversation_id)
            );
            CREATE TABLE teams_conversation_member (
                account_id TEXT NOT NULL, conversation_id TEXT NOT NULL, mri TEXT NOT NULL,
                display_name TEXT, email TEXT, role TEXT,
                is_external INTEGER NOT NULL DEFAULT 0, is_bot INTEGER NOT NULL DEFAULT 0,
                resolved_at_ms INTEGER NOT NULL,
                PRIMARY KEY (account_id, conversation_id, mri)
            );
            INSERT INTO teams_conversation (account_id, conversation_id, chat_type, updated_at_ms)
            VALUES ('a1', '19:grp@thread.v2', 'group', 100),
                   ('a1', '48:notes', 'notes', 100),
                   ('a1', '19:unknown@thread.v2', 'group', 100);
            INSERT INTO teams_conversation_member (account_id, conversation_id, mri, resolved_at_ms)
            VALUES ('a1', '19:grp@thread.v2', '8:orgid:1', 100);
            CREATE TABLE teams_message (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                account_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
                message_id INTEGER NOT NULL, version INTEGER NOT NULL,
                client_message_id TEXT, thread_root_id INTEGER,
                kind TEXT NOT NULL, message_type TEXT NOT NULL,
                sender_mri TEXT, sender_name TEXT,
                is_from_me INTEGER NOT NULL, sent_at_ms INTEGER NOT NULL,
                edited_at_ms INTEGER, deleted_at_ms INTEGER,
                subject TEXT, importance TEXT,
                content_text TEXT NOT NULL DEFAULT '',
                quoted_message_id INTEGER, quoted_preview TEXT,
                mentions_me INTEGER NOT NULL DEFAULT 0, has_attachments INTEGER NOT NULL DEFAULT 0,
                reactions_json TEXT, normalizer_version INTEGER NOT NULL, ingested_at_ms INTEGER NOT NULL
            );
            INSERT INTO teams_message (id, account_id, conversation_id, message_id, version, kind, message_type, is_from_me, sent_at_ms, content_text, normalizer_version, ingested_at_ms)
            VALUES (1, 'a1', '19:grp@thread.v2', 1001, 1001, 'user', 'Text', 0, 100, 'hi', 1, 100);
            CREATE TABLE teams_attachment (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                message_rowid INTEGER NOT NULL, ordinal INTEGER NOT NULL,
                kind TEXT NOT NULL, name TEXT, mime TEXT, size_bytes INTEGER,
                remote_ref_json TEXT NOT NULL, cache_state TEXT NOT NULL DEFAULT 'remote',
                cache_path TEXT, sha256 TEXT, last_accessed_at_ms INTEGER
            );
            INSERT INTO teams_attachment (message_rowid, ordinal, kind, name, remote_ref_json)
            VALUES (1, 0, 'image', 'a.png', '{"url":"https://x.test/a"}');
            CREATE TABLE teams_outbound (
                outbound_id TEXT PRIMARY KEY,
                account_id TEXT NOT NULL,
                client_message_id TEXT NOT NULL UNIQUE,
                conversation_id TEXT NOT NULL,
                reply_root_id INTEGER,
                quoted_message_id INTEGER,
                body_markdown TEXT NOT NULL,
                mentions_json TEXT NOT NULL DEFAULT '[]',
                attachments_json TEXT NOT NULL DEFAULT '[]',
                origin TEXT NOT NULL,
                origin_run_id TEXT,
                read_sources_json TEXT,
                content_hash TEXT,
                approved_at_ms INTEGER,
                send_at_ms INTEGER,
                status TEXT NOT NULL,
                server_message_id INTEGER,
                error_code TEXT,
                error_message TEXT,
                created_at_ms INTEGER NOT NULL,
                updated_at_ms INTEGER NOT NULL
            );
            INSERT INTO teams_outbound (
                outbound_id, account_id, client_message_id, conversation_id,
                body_markdown, origin, status, created_at_ms, updated_at_ms
            ) VALUES
                ('out-prop', 'a1', '100', '19:grp@thread.v2', 'draft body', 'agent', 'proposed', 100, 100),
                ('out-q', 'a1', '101', '19:grp@thread.v2', 'queued body', 'user', 'queued', 101, 101),
                ('out-sent', 'a1', '102', '19:grp@thread.v2', 'sent body', 'user', 'sent', 102, 102);
            """
        )
        conn.commit()

    db = TeamsDb(str(db_path))
    with db.connect() as conn:
        assert conn.execute("SELECT value FROM teams_meta WHERE key='schema_version'").fetchone()[0] == str(TEAMS_SCHEMA_VERSION)
        conv_cols = {r["name"] for r in conn.execute("PRAGMA table_info(teams_conversation)").fetchall()}
        assert {"roster_known", "roster_verified_at_ms", "ingested_last_message_id", "ingested_last_message_at_ms", "sync_dirty"} <= conv_cols
        att_cols = {r["name"] for r in conn.execute("PRAGMA table_info(teams_attachment)").fetchall()}
        assert {"remote_key", "source_version"} <= att_cols
        out_cols = {r["name"] for r in conn.execute("PRAGMA table_info(teams_outbound)").fetchall()}
        assert "promoted_from_id" in out_cols
        idx_names = {r["name"] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='teams_outbound'").fetchall()}
        assert "idx_teams_outbound_promoted_from" in idx_names
        rows_out = {r["outbound_id"]: r["status"] for r in conn.execute("SELECT outbound_id, status FROM teams_outbound").fetchall()}
        assert rows_out == {"out-prop": "proposed", "out-q": "queued", "out-sent": "sent"}
        quota_tbl = conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='teams_mcp_quota_ledger'").fetchone()
        assert quota_tbl is not None

        rk_grp = conn.execute("SELECT roster_known FROM teams_conversation WHERE conversation_id='19:grp@thread.v2'").fetchone()[0]
        rk_notes = conn.execute("SELECT roster_known FROM teams_conversation WHERE conversation_id='48:notes'").fetchone()[0]
        rk_unk = conn.execute("SELECT roster_known FROM teams_conversation WHERE conversation_id='19:unknown@thread.v2'").fetchone()[0]
        assert rk_grp == 0
        assert rk_notes == 1
        assert rk_unk == 0

    with sqlite3.connect(db_path) as conn:
        conn.execute(
            "INSERT OR REPLACE INTO teams_meta (key, value) VALUES ('schema_version', ?)",
            (str(TEAMS_SCHEMA_VERSION + 99),),
        )
        conn.commit()
    with pytest.raises(RuntimeError, match="Unsupported teams_store.db schema_version"):
        TeamsDb(str(db_path))
    with sqlite3.connect(db_path) as conn:
        assert conn.execute("SELECT value FROM teams_meta WHERE key='schema_version'").fetchone()[0] == str(TEAMS_SCHEMA_VERSION + 99)


def test_p1_15_attachment_identity_preservation_edit_purge_and_live_cache_publish(tmp_path: Path) -> None:
    from src.teams.public_sanitize import clean_teams_public_label, redact_teams_sensitive_urls

    assert "[Teams 链接]" in redact_teams_sensitive_urls("See https://contoso.sharepoint.com/sites/eng/q4.pdf?skypetoken=abc.")
    assert "[Teams 链接]" in redact_teams_sensitive_urls("https://us-api.asm.skype.com/v1/objects/1/views/img")
    assert "[Teams 链接]" in redact_teams_sensitive_urls("https://cdn.example.com/a?tempauth=xyz")
    assert clean_teams_public_label("8:orgid:1111", fallback="User") == "User"
    assert clean_teams_public_label("19:group123@thread.v2", fallback="Group") == "Group"
    assert clean_teams_public_label("28:bot-123", fallback="Bot") == "Bot"
    assert clean_teams_public_label("48:notifications", fallback="Feed") == "Feed"
    assert clean_teams_public_label("  Engineering Core  ", fallback="Group") == "Engineering Core"

    db = TeamsDb(str(tmp_path / "teams_store.db"))
    repo = TeamsRepository(db)
    _seed_account_and_conv(repo)

    media_dir = tmp_path / "teams_media"
    media_dir.mkdir(parents=True, exist_ok=True)
    outside_file = tmp_path / "outside.png"
    outside_file.write_bytes(b"keep-me")
    inside_file = media_dir / "keep_img.png"
    inside_file.write_bytes(b"img-bytes")

    res1 = normalize_message(
        {
            "id": "1700000001000",
            "version": "1700000001000",
            "from": "8:orgid:2222",
            "imdisplayname": "Alice",
            "messagetype": "RichText/Html",
            "content": '<p>Two imgs <img src="https://us-api.asm.skype.com/v1/objects/objA/views/img" itemtype="http://schema.skype.com/AMSImage"><img src="https://us-api.asm.skype.com/v1/objects/objB/views/img" itemtype="http://schema.skype.com/AMSImage"></p>',
        },
        conversation_id=CONV_ID,
        account_id=ACCOUNT_ID,
        self_mri=SELF_MRI,
    )
    assert repo.ingest_normalized_message(ACCOUNT_ID, CONV_ID, res1) == "inserted"
    msg1 = repo.get_message(CONV_ID, 1700000001000, ACCOUNT_ID)
    assert msg1 is not None and len(msg1["attachments"]) == 2
    att_a_id = msg1["attachments"][0]["id"]
    att_b_id = msg1["attachments"][1]["id"]
    assert repo.mark_attachment_cached_if_live(
        att_a_id, str(inside_file), "shaA", expected_message_version=1700000001000
    ) is True
    assert repo.mark_attachment_cached_if_live(
        att_b_id, str(outside_file), "shaB", expected_message_version=999
    ) is False
    repo.mark_attachment_cached(att_b_id, str(outside_file), "shaB", size_bytes=7)

    res2 = normalize_message(
        {
            "id": "1700000001000",
            "version": "1700000002000",
            "from": "8:orgid:2222",
            "imdisplayname": "Alice",
            "messagetype": "RichText/Html",
            "content": '<p>Edited <img src="https://us-api.asm.skype.com/v1/objects/objA/views/img" itemtype="http://schema.skype.com/AMSImage"><img src="https://us-api.asm.skype.com/v1/objects/objC/views/img" itemtype="http://schema.skype.com/AMSImage"></p>',
        },
        conversation_id=CONV_ID,
        account_id=ACCOUNT_ID,
        self_mri=SELF_MRI,
    )
    assert repo.ingest_normalized_message(ACCOUNT_ID, CONV_ID, res2) == "updated"
    msg2 = repo.get_message(CONV_ID, 1700000001000, ACCOUNT_ID)
    assert msg2 is not None
    assert msg2["attachments"][0]["id"] == att_a_id
    assert msg2["attachments"][0]["cache_state"] == "cached"
    assert inside_file.exists()
    assert outside_file.exists()
    assert msg2["attachments"][1]["id"] != att_b_id

    repo.mark_message_deleted_local(CONV_ID, 1700000001000, ACCOUNT_ID)
    assert not inside_file.exists()
    assert repo.mark_attachment_cached_if_live(att_a_id, str(inside_file), "shaA") is False


def test_p1_11_transcript_active_account_isolation(tmp_path: Path) -> None:
    db = TeamsDb(str(tmp_path / "teams_store.db"))
    repo = TeamsRepository(db)
    acct1 = "tid-1:8:orgid:1111"
    acct2 = "tid-2:8:orgid:9999"
    repo.upsert_account(account_id=acct1, tenant_id="tid-1", user_mri="8:orgid:1111", auth_state="ok", now_ms=100)
    repo.upsert_account(account_id=acct2, tenant_id="tid-2", user_mri="8:orgid:9999", auth_state="ok", now_ms=200)

    tr1 = repo.upsert_transcript(
        account_id=acct1,
        thread_id="19:m@thread.v2",
        recording_start_ms=1000,
        meeting_title="Acct1 Meeting",
        entries=[{"ordinal": 0, "start_offset_ms": 0, "end_offset_ms": 1000, "speaker_name": "A", "text": "Secret 1"}],
        now_ms=1000,
    )
    # Active primary is acct2 (updated_at_ms=200) -> acct1 transcript must NOT be returned!
    assert repo.get_transcript(int(tr1["id"])) is None
    assert repo.get_transcript_detail(int(tr1["id"])) is None
    assert repo.list_transcripts_for_thread("19:m@thread.v2") == []
    # Explicit acct1 works
    assert repo.get_transcript(int(tr1["id"]), account_id=acct1) is not None
    # Disconnected primary account -> returns None / []
    repo.update_account_auth_state(acct1, "disconnected", now_ms=300)
    repo.update_account_auth_state(acct2, "disconnected", now_ms=400)
    assert repo.get_transcript(int(tr1["id"])) is None
    assert repo.list_transcripts_for_thread("19:m@thread.v2") == []


def test_migration_backfill_ingested_watermark_and_large_nameless_roster(tmp_path: Path) -> None:
    db_path = tmp_path / "teams_store.db"
    db = TeamsDb(str(db_path))
    repo = TeamsRepository(db)
    acct = "tid-mig:8:orgid:1111"
    self_mri = "8:orgid:1111"
    now = 1_770_000_000_000

    repo.upsert_account(account_id=acct, tenant_id="tid-mig", user_mri=self_mri, auth_state="ok", now_ms=now)
    cid_chat = "19:mig-chat@thread.v2"
    cid_large = "19:mig-large@thread.v2"
    repo.upsert_conversation(
        {
            "account_id": acct,
            "conversation_id": cid_chat,
            "chat_type": "group",
            "display_name": "Mig Chat",
            "sync_policy_effective": "full",
            "delta_token": "tok-1",
            "last_message_id": 500,
            "last_message_at_ms": now,
            "ingested_last_message_id": None,
            "ingested_last_message_at_ms": None,
            "sync_dirty": 1,
        },
        now_ms=now,
    )
    repo.ingest_raw_messages(
        cid_chat,
        acct,
        self_mri,
        [
            {
                "id": "500",
                "version": "500",
                "from": "8:orgid:2222",
                "imdisplayname": "Bob",
                "messagetype": "Text",
                "originalarrivaltime": str(now),
                "content": "hello",
            }
        ],
        now_ms=now,
    )
    repo.upsert_conversation(
        {
            "account_id": acct,
            "conversation_id": cid_large,
            "chat_type": "group",
            "display_name": "Mig Large",
            "sync_policy_effective": "full",
            "delta_token": "tok-2",
            "last_message_id": 100,
            "last_message_at_ms": now,
            "ingested_last_message_id": 100,
            "ingested_last_message_at_ms": now,
            "sync_dirty": 0,
        },
        now_ms=now,
    )
    members = [
        {"mri": f"8:orgid:{i:08x}", "display_name": f"User {i}" if i < 50 else None, "is_resolved": True}
        for i in range(60)
    ]
    repo.replace_conversation_members(acct, cid_large, members, all_external_resolved=True, now_ms=now)

    with db.connect() as conn:
        conn.execute(
            "UPDATE teams_conversation SET ingested_last_message_id = NULL, ingested_last_message_at_ms = NULL, sync_dirty = 1 WHERE conversation_id = ?",
            (cid_chat,),
        )
        conn.execute("DELETE FROM teams_meta WHERE key = 'migration_backfill_ingested_watermark_v1'")
        conn.commit()

    db2 = TeamsDb(str(db_path))
    repo2 = TeamsRepository(db2)
    c_chat = repo2.get_conversation(cid_chat, acct)
    assert c_chat is not None
    assert c_chat["ingested_last_message_id"] == 500
    assert c_chat["sync_dirty"] == 0

    c_large = repo2.get_conversation(cid_large, acct)
    assert c_large is not None
    assert c_large["roster_known"] == 0
    assert c_large["roster_verified_at_ms"] is None



def test_conversation_lookup_cost_does_not_scale_with_messages_times_directory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The sync loop reads every conversation twice per cycle on the backend's event loop."""
    repo = TeamsRepository(TeamsDb(str(tmp_path / "teams_store.db")))
    _seed_account_and_conv(repo)
    peer = "8:orgid:22222222-2222-2222-2222-222222222222"
    repo.upsert_person_cache(
        [{"mri": peer.upper(), "display_name": "Alice Chen"}]
        + [{"mri": f"8:orgid:{i:036d}", "display_name": f"Person {i}"} for i in range(1000)]
    )
    repo.ingest_raw_messages(
        CONV_ID,
        ACCOUNT_ID,
        SELF_MRI,
        [
            {
                "id": str(1768920000000 + i),
                "version": str(1768920000000 + i),
                "conversationid": CONV_ID,
                "from": peer,
                "messagetype": "Text",
                "content": f"message {i}",
            }
            for i in range(300)
        ],
    )

    ticks = 0
    connect = repo.db.connect

    def counting_connect() -> sqlite3.Connection:
        def tick() -> int:
            nonlocal ticks
            ticks += 1
            return 0

        conn = connect()
        conn.set_progress_handler(tick, 1000)
        return conn

    monkeypatch.setattr(repo.db, "connect", counting_connect)
    conv = repo.get_conversation(CONV_ID, ACCOUNT_ID)

    assert conv is not None
    assert conv["avatar_members"] == [{"mri": peer, "display_name": "Alice Chen"}]
    assert ticks * 1000 < 200_000
