"""统一搜索的几条查询真的走了索引：退回整表扫描时，冷启动会多几百毫秒，结果却看不出差别。"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timezone

import pytest

from src.library.db import LibraryDb
from src.mail import sync_store
from src.repository import EmailRepository
from src.search import sources
from src.search.intent import interpret
from src.teams.db import TeamsDb
from src.teams.repository import TeamsRepository

NOW = datetime(2026, 12, 21, tzinfo=timezone.utc)


def _plans(conn: sqlite3.Connection, run, table: str) -> list[str]:
    """执行 ``run``，返回其中读 ``table`` 的语句的查询计划。"""
    conn.row_factory = sqlite3.Row
    statements: list[str] = []
    conn.set_trace_callback(statements.append)
    run(conn)
    conn.set_trace_callback(None)
    return [
        " / ".join(row["detail"] for row in conn.execute(f"EXPLAIN QUERY PLAN {sql}"))
        for sql in statements
        if f"FROM {table}" in sql
    ]


@pytest.fixture
def email_db(tmp_path):
    path = tmp_path / "sync_store.db"
    sync_store.SyncStore(str(path))
    return path


def _assert_mail_scans_are_covered(path) -> None:
    repo = EmailRepository(db_path=str(path), trigram_enabled=True, latin_trigram_enabled=True)
    with sqlite3.connect(path) as conn:
        plans = _plans(
            conn,
            lambda c: sources.search_mail(c, repo, interpret("nora", now=NOW), None),
            "email_metadata WHERE",
        )
    assert len(plans) == 2  # 发件人姓名匹配，以及取标题、发件人和会话编号。
    assert all("COVERING INDEX idx_email_search_header" in p for p in plans)


def test_mail_scans_are_covered(email_db):
    _assert_mail_scans_are_covered(email_db)


def test_database_already_at_this_version_gets_the_index(email_db, monkeypatch):
    with sqlite3.connect(email_db) as conn:
        conn.execute("DROP INDEX idx_email_search_header")
    monkeypatch.setattr(sync_store, "_INITIALIZED_DBS", set())
    sync_store.SyncStore(str(email_db))
    _assert_mail_scans_are_covered(email_db)


@pytest.mark.parametrize("query", ["报价", "上周", "from:nora 报价"])
def test_teams_messages_are_read_from_the_index(tmp_path, query):
    path = str(tmp_path / "teams_store.db")
    repo = TeamsRepository(TeamsDb(path))
    repo.upsert_account(account_id="a", tenant_id="t", user_mri="8:orgid:me", auth_state="ok")
    with sqlite3.connect(path) as conn:
        conn.execute("INSERT INTO teams_message_fts_cjk2 (rowid, content_bg) VALUES (1, '报价')")
        plans = _plans(
            conn,
            lambda c: sources.search_teams(c, interpret(query, now=NOW), None, timezone.utc),
            "teams_message ",
        )
    assert plans and all("COVERING INDEX idx_teams_msg_search_covering" in p for p in plans)


def test_two_character_words_do_not_read_library_text(tmp_path):
    path = str(tmp_path / "library.db")
    LibraryDb(path)
    with sqlite3.connect(path) as conn:
        run = lambda c: sources.search_files(c, interpret("报价 -预算", now=NOW), None)  # noqa: E731
        assert _plans(conn, run, "library_fts_trigram") == []
        assert _plans(conn, run, "library_fts_cjk2")


def test_mail_deleted_during_the_search_has_no_participants(email_db):
    headers = {
        1: sources.MailHeader("t1", "周报", "nora@example.com"),
        2: sources.MailHeader("t2", "周报", "omar@example.com"),
    }
    with sqlite3.connect(email_db) as conn:
        assert not sources._Participants(conn, headers).overlap(1, 2)
