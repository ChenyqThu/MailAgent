"""没有正文的邮件也进三套全文索引：写入、正文到达、改标题、删除、存量回填。"""

from __future__ import annotations

import sqlite3

import pytest

from src.mail.cjk2_backfill_worker import backfill_once, start_background_thread
from src.mail.sync_store import SyncStore
from src.repository.email_models import BodyPayload
from src.repository.email_repository import EmailRepository

TABLES = ("email_body_fts", "email_body_fts_trigram", "email_body_fts_cjk2")


@pytest.fixture
def store(tmp_path) -> SyncStore:
    return SyncStore(str(tmp_path / "sync_store.db"))


def _save(store: SyncStore, iid: int, subject: str, message_id: str = "") -> None:
    assert store.save_email({
        "internal_id": iid, "message_id": message_id or f"<{iid}@example.com>",
        "subject": subject, "sender": "采购部 <buyer@example.com>",
        "date_received": "2026-01-02T03:04:05+00:00",
    })


def _rows(store: SyncStore, table: str) -> list[tuple]:
    with sqlite3.connect(store.db_path) as conn:
        return conn.execute(f"SELECT rowid, * FROM {table} ORDER BY rowid").fetchall()


def _ids(store: SyncStore) -> list[list[int]]:
    return [[r[0] for r in _rows(store, t)] for t in TABLES]


def _found(store: SyncStore, query: str) -> set[int]:
    repo = EmailRepository(str(store.db_path), trigram_enabled=True)
    return {h.internal_id for h in repo.search_email_bodies_with_meta(query).hits}


def _strip_to_v83(store: SyncStore) -> None:
    """没有正文的邮件不在索引里、触发器是旧的一套。"""
    with sqlite3.connect(store.db_path) as conn:
        for table in TABLES:
            for name in ("meta_insert", "meta_delete"):
                conn.execute(f"DROP TRIGGER IF EXISTS {table}_{name}")
            conn.execute(
                f"DELETE FROM {table} WHERE rowid NOT IN (SELECT internal_id FROM email_body)")
        conn.execute("DROP TRIGGER email_body_fts_insert")
        conn.execute(
            "CREATE TRIGGER email_body_fts_insert AFTER INSERT ON email_body BEGIN "
            "INSERT INTO email_body_fts(rowid, body_markdown) "
            "VALUES (NEW.internal_id, NEW.body_markdown); END")
        conn.execute("DELETE FROM sync_state WHERE key='header_index_backfill_done'")
        conn.execute("UPDATE sync_state SET value='83' WHERE key='db_version'")


@pytest.mark.parametrize("query", ["Quarterly", "年度预算", "预算", "buyer", "采购"])
def test_email_without_body_is_found_by_title_and_sender(store, query):
    _save(store, 1, "Quarterly 年度预算")
    assert _found(store, query) == {1}


def test_body_arrival_completes_the_row_without_duplicates(store):
    _save(store, 1, "年度预算")
    repo = EmailRepository(str(store.db_path))
    for text in ("first 初稿正文", "second 定稿内容"):
        repo.commit_email_with_body(1, BodyPayload(html=None, markdown=text), [])
        assert _ids(store) == [[1], [1], [1]]
    assert _rows(store, "email_body_fts")[0][1:3] == ("second 定稿内容", "年度预算")
    assert _found(store, "定稿") == {1}
    assert _found(store, "初稿") == set()


def test_header_update_keeps_body_and_drops_old_title(store):
    _save(store, 1, "年度预算")
    _save(store, 2, "年度预算")
    EmailRepository(str(store.db_path)).commit_email_with_body(
        2, BodyPayload(html=None, markdown="附上合同"), [])
    for iid in (1, 2):
        store.update_after_fetch(iid, {"subject": "差旅报销"})
    assert _found(store, "预算") == set()
    assert _found(store, "报销") == {1, 2}
    assert _found(store, "合同") == {2}


def test_delete_clears_every_index(store):
    _save(store, 1, "年度预算")
    _save(store, 2, "年度预算")
    EmailRepository(str(store.db_path)).commit_email_with_body(
        2, BodyPayload(html=None, markdown="附上合同"), [])
    store.delete(1)
    store.delete(2)
    assert _ids(store) == [[], [], []]


def test_resave_and_batch_replace_leave_no_stale_rows(store):
    _save(store, 1, "年度预算")
    EmailRepository(str(store.db_path)).commit_email_with_body(
        1, BodyPayload(html=None, markdown="附上合同"), [])
    _save(store, 1, "差旅报销")
    assert _ids(store) == [[1], [1], [1]]
    assert _found(store, "预算") == set()
    # 批量写入撞 message_id：旧编号的邮件被顶掉，索引跟着走。
    assert store.save_emails_batch(
        [{"internal_id": 9, "message_id": "<1@example.com>", "subject": "会议纪要"}]) == 1
    assert _ids(store) == [[9], [9], [9]]
    assert [r[0] for r in _rows(store, "email_recipient_fts")] == [9]


def test_upgrade_replaces_triggers_and_backfills_existing_mail(store):
    for iid in range(1, 6):
        _save(store, iid, f"年度预算 {iid}")
    EmailRepository(str(store.db_path)).commit_email_with_body(
        5, BodyPayload(html=None, markdown="附上合同"), [])
    _strip_to_v83(store)
    assert _found(store, "预算") == {5}

    upgraded = SyncStore(str(store.db_path))
    assert upgraded.get_state("header_index_backfill_done") == "0"
    assert upgraded.get_state("cjk2_backfill_done") == "1"
    thread = start_background_thread(str(store.db_path))
    thread.join(30)
    assert upgraded.get_state("header_index_backfill_done") == "1"
    assert _ids(store) == [[1, 2, 3, 4, 5]] * 3
    assert _found(store, "预算") == {1, 2, 3, 4, 5}
    assert start_background_thread(str(store.db_path)) is None

    # 旧的 insert 触发器已换掉，正文到达不会撞上已有的行。
    EmailRepository(str(store.db_path)).commit_email_with_body(
        1, BodyPayload(html=None, markdown="补来的正文"), [])
    assert _found(store, "补来") == {1}


def test_backfill_resumes_after_interruption(store):
    for iid in range(1, 6):
        _save(store, iid, "年度预算")
    _strip_to_v83(store)
    SyncStore(str(store.db_path))

    class StopAfter:
        calls = 0

        def is_set(self) -> bool:
            self.calls += 1
            return self.calls > 1

    backfill_once(str(store.db_path), batch_size=2, yield_sec=0, shutdown_event=StopAfter())
    assert _ids(store) == [[1, 2]] * 3
    assert store.get_state("header_index_backfill_done") == "0"
    backfill_once(str(store.db_path), batch_size=2, yield_sec=0)
    assert _ids(store) == [[1, 2, 3, 4, 5]] * 3
