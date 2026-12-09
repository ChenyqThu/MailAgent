"""P1-1: Account switching UID/cursor/outbox isolation + DB v76 migration regression tests."""

from __future__ import annotations

import asyncio
import sqlite3
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from src.mail.backend.davmail_backend import DavMailBackend
from src.mail.backend.davmail_uid_mapper import DavMailUidMapper
from src.mail.sync_store import SyncStore, _INITIALIZED_DBS
from src.mail.sync_store_migrations import run_migrations
from src.sync.fanout import FanoutWorker
from src.sync.mailapp_fanout import MailAppFanout
from src.sync.outbox import OutboxRepository


def _create_v75_db(db_path: Path) -> None:
    """Create a realistic v75 SQLite schema before v76 (without account_email columns)."""
    conn = sqlite3.connect(str(db_path))
    try:
        conn.execute(
            """
            CREATE TABLE sync_state (
                key TEXT PRIMARY KEY,
                value TEXT,
                updated_at REAL
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE email_metadata (
                internal_id INTEGER PRIMARY KEY,
                message_id TEXT UNIQUE,
                thread_id TEXT,
                subject TEXT,
                sender TEXT,
                sender_name TEXT,
                to_addr TEXT,
                cc_addr TEXT,
                date_received TEXT,
                mailbox TEXT,
                is_read INTEGER DEFAULT 0,
                is_flagged INTEGER DEFAULT 0,
                sync_status TEXT DEFAULT 'pending',
                notion_page_id TEXT,
                notion_thread_id TEXT,
                sync_error TEXT,
                retry_count INTEGER DEFAULT 0,
                next_retry_at REAL,
                created_at REAL,
                updated_at REAL,
                is_pinned INTEGER DEFAULT 0,
                pinned_at REAL,
                is_important INTEGER DEFAULT 0,
                imap_uidvalidity INTEGER,
                imap_uid INTEGER,
                backend_origin TEXT DEFAULT 'davmail',
                snippet TEXT,
                draft_source_internal_id INTEGER,
                draft_in_reply_to TEXT,
                draft_references TEXT,
                in_reply_to TEXT,
                ingest_reason TEXT,
                entry_id TEXT,
                sender_email TEXT,
                sync_skip_reason TEXT
            )
            """
        )
        conn.execute(
            """
            CREATE TABLE email_outbox (
                outbox_id INTEGER PRIMARY KEY AUTOINCREMENT,
                internal_id INTEGER NOT NULL,
                op_type TEXT NOT NULL,
                target TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                source TEXT,
                status TEXT NOT NULL DEFAULT 'pending',
                attempts INTEGER NOT NULL DEFAULT 0,
                last_error TEXT,
                next_retry_at REAL,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            )
            """
        )
        conn.execute(
            "INSERT INTO sync_state (key, value, updated_at) VALUES ('db_version', '75', 1000.0)"
        )
        conn.execute(
            """
            INSERT INTO email_metadata
                (internal_id, message_id, subject, mailbox, imap_uidvalidity, imap_uid, backend_origin)
            VALUES (100, '<legacy-a@x.com>', 'Legacy A', '收件箱', 1, 42, 'davmail')
            """
        )
        conn.execute(
            """
            INSERT INTO email_outbox
                (internal_id, op_type, target, payload_json, source, status, created_at, updated_at)
            VALUES (100, 'flag_sync', 'mailapp', '{"is_flagged":true}', 'frontend', 'pending', 1000.0, 1000.0)
            """
        )
        conn.commit()
    finally:
        conn.close()


def test_v75_to_v76_migration_idempotent_with_columns_and_indexes(tmp_path: Path):
    db_path = tmp_path / "mig_v75.db"
    _create_v75_db(db_path)

    # First migration via run_migrations directly from version 75 -> 76 (and then SyncStore double-run)
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    assert run_migrations(conn, conn.cursor(), 75, db_path) is True
    conn.commit()
    conn.close()

    _INITIALIZED_DBS.clear()
    store1 = SyncStore(str(db_path))
    assert store1.DB_VERSION >= 76
    assert store1.get_state("db_version") == str(SyncStore.DB_VERSION)

    # Re-run SyncStore init from clean latch (forces full idempotent pass)
    _INITIALIZED_DBS.clear()
    SyncStore(str(db_path))

    with sqlite3.connect(str(db_path)) as check_conn:
        meta_cols = {
            r[1] for r in check_conn.execute("PRAGMA table_info(email_metadata)")
        }
        outbox_cols = {
            r[1] for r in check_conn.execute("PRAGMA table_info(email_outbox)")
        }
        meta_idx = {
            r[1] for r in check_conn.execute("PRAGMA index_list(email_metadata)")
        }
        outbox_idx = {
            r[1] for r in check_conn.execute("PRAGMA index_list(email_outbox)")
        }
        assert "account_email" in meta_cols
        assert "account_email" in outbox_cols
        assert "idx_email_metadata_account_uid" in meta_idx
        assert "idx_email_outbox_account_status" in outbox_idx


def test_account_switch_quarantines_outbox_resets_cursors_and_blocks_cross_uid_ops(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    db_path = tmp_path / "switch.db"
    store = SyncStore(str(db_path))
    outbox = OutboxRepository(str(db_path))

    # Seed Account A with UID 42 + UIDVALIDITY 1 and pending mailapp flag write
    assert store.save_email(
        {
            "internal_id": 100,
            "message_id": "<alice-42@corp.com>",
            "subject": "Alice secret",
            "sender": "sender@corp.com",
            "mailbox": "收件箱",
            "imap_uid": 42,
            "imap_uidvalidity": 1,
            "backend_origin": "davmail",
            "account_email": "alice@corp.com",
        }
    )
    assert store.save_email(
        {
            "internal_id": 101,
            "message_id": "<alice-sent-99@corp.com>",
            "subject": "Alice sent",
            "sender": "alice@corp.com",
            "mailbox": "发件箱",
            "imap_uid": 99,
            "imap_uidvalidity": 1,
            "backend_origin": "davmail",
            "account_email": "alice@corp.com",
        }
    )
    outbox_id = outbox.enqueue(
        internal_id=100,
        op_type="flag_sync",
        target="mailapp",
        payload={"is_flagged": True},
        source="frontend",
    )
    assert outbox.get(outbox_id).account_email == "alice@corp.com"

    store.set_last_max_row_id(42)
    store.set_state("marker_backend", "davmail")
    store.set_state("marker_account", "alice@corp.com")
    store.set_state("folder_uidvalidity:INBOX", "1")
    store.set_state("drafts_uidnext", "88")
    store.set_state("davmail_backfill_last_internal_id", "100")

    # Switch active account to Bob (same UIDVALIDITY=1 mailbox space!)
    action = store.reconcile_marker_backend("davmail", current_account="Bob@corp.com")
    assert action == "reset"
    assert store.get_state("last_max_row_id") is None
    assert store.get_state("folder_uidvalidity:INBOX") is None
    assert store.get_state("drafts_uidnext") is None
    assert store.get_state("davmail_backfill_last_internal_id") is None
    assert store.get_state("marker_account") == "bob@corp.com"

    # Alice's pending outbox entry is quarantined and no longer polled
    quarantined = outbox.get(outbox_id)
    assert quarantined is not None
    assert quarantined.status == "failed"
    assert quarantined.next_retry_at is None
    assert (quarantined.last_error or "").startswith("account_switched:")
    assert outbox.poll_ready() == []

    # Bob's DavMailBackend must NOT inherit Alice's UID cursors or issue IMAP ops on Alice's rows
    bob_cfg = SimpleNamespace(
        sync_store_db_path=str(db_path),
        user_email="bob@corp.com",
        davmail_imap_host="127.0.0.1",
        davmail_imap_port=1143,
        davmail_smtp_port=1025,
    )
    backend = DavMailBackend(bob_cfg, sync_store=store)
    assert backend._max_folder_imap_uid("收件箱") == 0
    assert backend._max_sent_imap_uid() == 0
    assert store.get_inbox_reconcile_fingerprints(account_email="bob@corp.com") == (
        set(),
        set(),
    )
    assert store.get_inbox_unread_for_read_reconcile(account_email="bob@corp.com") == []

    imap_opened = MagicMock(side_effect=AssertionError("must not touch IMAP on cross-account record"))
    monkeypatch.setattr("src.mail.backend.davmail_backend.imap_session", imap_opened)
    assert backend._store_flag(100, "+FLAGS", "\\Flagged", "收件箱") is False
    assert backend.fetch_email_by_id(100) is None
    imap_opened.assert_not_called()


def test_mailapp_fanout_and_worker_refuse_mismatched_account_without_retry(tmp_path: Path):
    db_path = tmp_path / "fanout.db"
    store = SyncStore(str(db_path))
    outbox = OutboxRepository(str(db_path))

    store.save_email(
        {
            "internal_id": 200,
            "message_id": "<alice-200@corp.com>",
            "mailbox": "收件箱",
            "imap_uid": 42,
            "imap_uidvalidity": 1,
            "backend_origin": "davmail",
            "account_email": "alice@corp.com",
        }
    )
    outbox_id = outbox.enqueue(
        internal_id=200,
        op_type="flag_sync",
        target="mailapp",
        payload={"is_flagged": True},
        source="frontend",
        account_email="alice@corp.com",
    )

    mock_backend = MagicMock()
    mock_backend._active_account.return_value = "bob@corp.com"
    mock_backend.set_flag_by_id = MagicMock()
    mock_backend.mark_as_read_by_id = MagicMock()

    fanout = MailAppFanout(sync_store=store, backend=mock_backend)
    worker = FanoutWorker(
        outbox_repo=outbox,
        mailapp_fanout=fanout,
        notion_fanout=MagicMock(),
        max_attempts=5,
    )
    worker._sem = asyncio.Semaphore(1)

    async def _run():
        entry = outbox.get(outbox_id)
        assert entry is not None
        ok, detail = await fanout.execute(entry)
        assert ok is False
        assert detail.startswith("account_mismatch:")
        mock_backend.set_flag_by_id.assert_not_called()

        await worker._tick()

    asyncio.run(_run())
    after = outbox.get(outbox_id)
    assert after is not None
    assert after.status == "dead_letter"
    assert after.next_retry_at is None
    mock_backend.set_flag_by_id.assert_not_called()


def test_uid_mapper_skips_other_account_rows(tmp_path: Path):
    db_path = tmp_path / "mapper.db"
    store = SyncStore(str(db_path))
    store.save_email(
        {
            "internal_id": 300,
            "message_id": "<alice-300@corp.com>",
            "mailbox": "收件箱",
            "backend_origin": "applescript",
            "account_email": "alice@corp.com",
        }
    )
    store.save_email(
        {
            "internal_id": 301,
            "message_id": "<bob-301@corp.com>",
            "mailbox": "收件箱",
            "backend_origin": "applescript",
            "account_email": "bob@corp.com",
        }
    )
    bob_cfg = SimpleNamespace(sync_store_db_path=str(db_path), user_email="bob@corp.com")
    mapper = DavMailUidMapper(bob_cfg, store, batch_size=10)
    assert mapper.count_pending() == 1
    assert [row[0] for row in mapper._fetch_batch_to_backfill(0)] == [301]


def test_service_start_reconciles_account_before_spawning_workers(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    import src.service as service_mod

    db_path = tmp_path / "service_order.db"
    store = SyncStore(str(db_path))
    outbox = OutboxRepository(str(db_path))
    store.save_email(
        {
            "internal_id": 400,
            "message_id": "<alice-400@corp.com>",
            "mailbox": "收件箱",
            "imap_uid": 42,
            "imap_uidvalidity": 1,
            "backend_origin": "davmail",
            "account_email": "alice@corp.com",
        }
    )
    outbox_id = outbox.enqueue(
        internal_id=400,
        op_type="flag_sync",
        target="mailapp",
        payload={"is_read": True},
        source="frontend",
    )
    store.set_state("marker_backend", "davmail")
    store.set_state("marker_account", "alice@corp.com")
    store.set_last_max_row_id(42)

    monkeypatch.setattr(service_mod.config, "mailagent_backend", "davmail", raising=False)
    monkeypatch.setattr(service_mod.config, "user_email", "bob@corp.com", raising=False)
    monkeypatch.setattr(service_mod.config, "mailagent_marker_backend_guard", True, raising=False)
    monkeypatch.setattr(service_mod.config, "sync_store_db_path", str(db_path), raising=False)
    monkeypatch.setattr(service_mod.config, "notion_token", "", raising=False)
    monkeypatch.setattr(service_mod.config, "email_database_id", "", raising=False)
    monkeypatch.setattr(service_mod.config, "calendar_database_id", "", raising=False)
    monkeypatch.setattr(service_mod.config, "mailagent_async_jobs_enabled", False, raising=False)
    monkeypatch.setattr(service_mod.config, "calendar_caldav_sync_enabled", False, raising=False)
    monkeypatch.setattr(service_mod.config, "custom_agents_enabled", False, raising=False)
    monkeypatch.setattr(service_mod.config, "mailagent_report_agent_enabled", False, raising=False)
    monkeypatch.setattr(service_mod.config, "mailagent_attachment_text_worker_enabled", False, raising=False)
    monkeypatch.setattr(service_mod.config, "mailagent_sse_enabled", False, raising=False)
    monkeypatch.setattr("src.mail.cjk2_backfill_worker.run_until_done", AsyncMock(), raising=False)

    svc = service_mod.EmailNotionSyncApp.__new__(service_mod.EmailNotionSyncApp)
    svc.backend = SimpleNamespace(backend_origin="davmail")
    svc.reverse_sync = SimpleNamespace(
        stop=MagicMock(),
        close=AsyncMock(),
        get_stats=MagicMock(return_value={"total_synced": 0, "total_notified": 0}),
    )
    svc.watcher = SimpleNamespace(
        sync_store=store,
        email_repo=MagicMock(),
        start=AsyncMock(),
        stop=AsyncMock(),
        get_stats=MagicMock(return_value={"emails_synced": 0, "flag_changes_synced": 0, "errors": 0}),
    )
    svc._notify_center = None
    svc.keep_alive = None
    svc.alerter = None
    svc.redis_consumer = None
    svc.stats_reporter = None
    svc.davmail_watchdog = None
    svc.fanout_worker = SimpleNamespace(run=AsyncMock(), stop=MagicMock(), stats={})
    svc.job_worker = None
    svc.agent_run_worker = None
    svc.calendar_sync_worker = None
    svc._sse_runner = None
    svc._shutdown_event = asyncio.Event()
    svc._handle_signal = MagicMock()
    svc._handle_toggle_keep_alive = MagicMock()
    svc._record_start_history = MagicMock()

    events: list[tuple[str, list[int]]] = []
    orig_reconcile = store.reconcile_marker_backend

    def spy_reconcile(*args, **kwargs):
        res = orig_reconcile(*args, **kwargs)
        events.append(("reconcile", [e.outbox_id for e in outbox.poll_ready()]))
        return res

    monkeypatch.setattr(store, "reconcile_marker_backend", spy_reconcile)

    async def noop_coro():
        return None

    def spy_spawn(coro_factory, name: str, *, one_shot: bool = False):
        events.append((f"spawn:{name}", [e.outbox_id for e in outbox.poll_ready()]))
        if name == "fanout":
            svc._shutdown_event.set()
        return asyncio.create_task(noop_coro())

    svc._spawn_supervised = spy_spawn

    async def _run():
        await svc.start()

    asyncio.run(_run())

    assert events[0] == ("reconcile", [])
    spawn_names = [name for name, _ in events]
    assert spawn_names.index("reconcile") < spawn_names.index("spawn:watcher")
    assert spawn_names.index("reconcile") < spawn_names.index("spawn:uid_backfill")
    assert spawn_names.index("reconcile") < spawn_names.index("spawn:fanout")
    # Every worker spawn observed empty ready queue (Alice's outbox already quarantined)
    for _, ready_ids in events:
        assert outbox_id not in ready_ids
