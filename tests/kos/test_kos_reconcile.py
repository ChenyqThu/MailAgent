"""issue #80: 「推送从未发起」的邮件自动对账。

推送 hook 是 fire-and-forget 后台任务: app 升级/重启时在途与尚未发起的推送随进程消失,
一笔账都不落。重试队列只扫台账里的 failed / pending 行, 看板也只读台账 —— 这类丢失
结构性不可见 (生产 91/1303 封)。修复 = 6c 每 RECONCILE_INTERVAL_SEC 把「近期 synced、
过了宽限期、台账无行」的邮件补记成 pending 行, 由既有 deferred 消费推送; 看板给出
同口径的 unledgered_recent 计数。钉住的验收:
  ① 只补「无行」: 已有 pushed / failed / dead / skipped / pending 行的不碰
  ② 宽限期内 (hook 可能在途)、窗口外 (历史邮件)、草稿箱、未 synced 的不补
  ③ 补记的行下一个 tick 就被 6c 推出去 (同一套探活 / 限速)
  ④ 节拍: 启动首个 tick 扫, 之后间隔内不重扫; dry_run 不补
  ⑤ 看板计数与对账同口径
"""

from __future__ import annotations

import sqlite3
import time
from unittest.mock import MagicMock

import pytest

from src.kos import ingest_log
from src.kos.client import KOSClient
from src.kos.stats import collect_kos_stats
from src.mail import new_watcher as nw_mod
from src.mail.new_watcher import NewWatcher
from src.mail.sync_store import SyncStore

AGED = ingest_log.RECONCILE_GRACE_SEC + 60


def _store(tmp_path) -> SyncStore:
    return SyncStore(str(tmp_path / "t.db"))


def _save(store: SyncStore, iid: int, *, mailbox="收件箱", status="synced",
          created_ago=AGED, updated_ago=AGED) -> None:
    store.save_email({
        "internal_id": iid,
        "message_id": f"<m{iid}@x>",
        "subject": f"s{iid}",
        "sender": "a@x.com",
        "mailbox": mailbox,
        "sync_status": status,
    })
    now = time.time()
    conn = sqlite3.connect(str(store.db_path))
    try:
        conn.execute(
            "UPDATE email_metadata SET sync_status = ?, created_at = ?, updated_at = ? "
            "WHERE internal_id = ?",
            (status, now - created_ago, now - updated_ago, iid),
        )
        conn.commit()
    finally:
        conn.close()


def _ledger_row(db: str, status: str, iid: int) -> None:
    conn = sqlite3.connect(db)
    try:
        conn.execute(
            "INSERT INTO kos_ingest_log (internal_id, slug, status, pushed_at, retry_count, "
            "next_retry_at, source) VALUES (?, ?, ?, ?, 0, NULL, 'producer')",
            (iid, f"sources/email/{iid}", status, time.time()),
        )
        conn.commit()
    finally:
        conn.close()


def _row(db: str, iid: int):
    conn = sqlite3.connect(db)
    conn.row_factory = sqlite3.Row
    try:
        return conn.execute(
            "SELECT * FROM kos_ingest_log WHERE internal_id = ?", (iid,)
        ).fetchone()
    finally:
        conn.close()


def _seed_llm_success(db: str, iid: int) -> None:
    now = time.time()
    conn = sqlite3.connect(db)
    try:
        conn.execute(
            "INSERT OR REPLACE INTO llm_processing "
            "(internal_id, status, retry_count, labels_json, created_at, updated_at) "
            "VALUES (?, 'success', 0, NULL, ?, ?)",
            (iid, now, now),
        )
        conn.commit()
    finally:
        conn.close()


@pytest.fixture
def kos_flags_on(monkeypatch):
    monkeypatch.setattr(nw_mod.settings, "mailagent_kos_ingest_enabled", True, raising=False)
    monkeypatch.setattr(nw_mod.settings, "kos_retry_enabled", True, raising=False)
    monkeypatch.setattr(nw_mod.settings, "kos_ingest_dry_run", False, raising=False)
    monkeypatch.setattr(nw_mod.settings, "kos_ingest_priority_floor", "normal", raising=False)
    monkeypatch.setattr(nw_mod.settings, "kos_require_labeled", False, raising=False)


@pytest.fixture
def client(monkeypatch):
    c = MagicMock(spec=KOSClient)
    c.configured = True
    c.put_page = MagicMock(return_value={"status": "created_or_updated", "chunks": 1})
    c.health = MagicMock(return_value={"status": "ok"})
    monkeypatch.setattr("src.kos.producer.make_bulk_kos_client", lambda: c)
    return c


def _watcher(store: SyncStore) -> NewWatcher:
    w = NewWatcher.__new__(NewWatcher)
    w.sync_store = store
    w._kos_unhealthy_until = None
    return w


class TestEnqueueUnledgered:
    def test_only_unledgered_synced_recent_non_draft_rows_are_enqueued(self, tmp_path):
        store = _store(tmp_path)
        db = str(store.db_path)
        _save(store, 1)                                        # ✓ 补
        _save(store, 2, mailbox="已发送邮件")                   # ✓ 补 (hook 不分邮箱)
        _save(store, 3, updated_ago=60)                        # 宽限期内: hook 可能在途
        _save(store, 4, created_ago=ingest_log.RECONCILE_LOOKBACK_SEC + 3600)  # 窗口外
        _save(store, 5, mailbox="草稿箱")                       # 草稿只落本地
        _save(store, 6, status="pending")                      # 还没同步完
        for iid, st in [(7, "pushed"), (8, "failed"), (9, "dead"), (10, "skipped"),
                        (11, "pending")]:
            _save(store, iid)
            _ledger_row(db, st, iid)

        conn = sqlite3.connect(db)
        try:
            assert ingest_log.count_unledgered(conn) == 2
        finally:
            conn.close()

        assert ingest_log.enqueue_unledgered(db) == 2
        for iid in (1, 2):
            row = _row(db, iid)
            assert row["status"] == "pending"
            assert row["source"] == ingest_log.RECONCILE_SOURCE
            assert row["retry_count"] == 0
            assert row["next_retry_at"] <= time.time()
        for iid in (3, 4, 5, 6):
            assert _row(db, iid) is None
        for iid, st in [(7, "pushed"), (8, "failed"), (9, "dead"), (10, "skipped"),
                        (11, "pending")]:
            row = _row(db, iid)
            assert row["status"] == st and row["source"] == "producer"
        # 幂等: 补过的已经有行了
        assert ingest_log.enqueue_unledgered(db) == 0

    def test_batch_limit_caps_one_pass(self, tmp_path):
        store = _store(tmp_path)
        for iid in range(1, 6):
            _save(store, iid)
        db = str(store.db_path)
        assert ingest_log.enqueue_unledgered(db, limit=3) == 3
        assert ingest_log.enqueue_unledgered(db, limit=3) == 2


class TestWatcherReconcile:
    @pytest.mark.asyncio
    async def test_first_tick_reconciles_and_pushes(self, tmp_path, kos_flags_on, client):
        store = _store(tmp_path)
        db = str(store.db_path)
        _save(store, 1)
        _seed_llm_success(db, 1)
        await _watcher(store)._process_kos_retry_queue()
        assert client.put_page.call_count == 1
        row = _row(db, 1)
        assert row["status"] == "pushed"

    @pytest.mark.asyncio
    async def test_no_rescan_within_interval(self, tmp_path, kos_flags_on, client):
        store = _store(tmp_path)
        db = str(store.db_path)
        w = _watcher(store)
        await w._process_kos_retry_queue()  # 首扫: 库里还没东西
        _save(store, 1)
        await w._process_kos_retry_queue()
        assert _row(db, 1) is None  # 间隔内不重扫
        w._kos_reconcile_next_at = 0.0  # 拨到「已到期」
        await w._process_kos_retry_queue()
        assert _row(db, 1) is not None

    @pytest.mark.asyncio
    async def test_dry_run_does_not_enqueue(self, tmp_path, kos_flags_on, client, monkeypatch):
        monkeypatch.setattr(nw_mod.settings, "kos_ingest_dry_run", True, raising=False)
        store = _store(tmp_path)
        _save(store, 1)
        await _watcher(store)._process_kos_retry_queue()
        assert _row(str(store.db_path), 1) is None
        assert client.put_page.call_count == 0

    @pytest.mark.asyncio
    async def test_retry_disabled_does_not_enqueue(self, tmp_path, kos_flags_on, client,
                                                   monkeypatch):
        monkeypatch.setattr(nw_mod.settings, "kos_retry_enabled", False, raising=False)
        store = _store(tmp_path)
        _save(store, 1)
        await _watcher(store)._process_kos_retry_queue()
        assert _row(str(store.db_path), 1) is None


class TestStatsUnledgered:
    def test_stats_report_unledgered_recent(self, tmp_path):
        store = _store(tmp_path)
        db = str(store.db_path)
        _save(store, 1)
        _save(store, 2)
        _ledger_row(db, "pushed", 2)
        data = collect_kos_stats(db, days=7)
        assert data["unledgered_recent"] == 1
        ingest_log.enqueue_unledgered(db)
        assert collect_kos_stats(db, days=7)["unledgered_recent"] == 0
