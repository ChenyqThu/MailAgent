"""Tests for sibling teams_store.db DDL, isolation, FTS5 triggers, D4 tombstones, and retention."""

from __future__ import annotations

import sqlite3
from pathlib import Path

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

    img_path = tmp_path / "cached_img.png"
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
