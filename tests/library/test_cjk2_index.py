"""两字中文索引：文件变化时同步，存量在后台补，补完前后结果一致。"""

from __future__ import annotations

import sqlite3
import threading
from datetime import datetime, timezone

import pytest

from src.library import cjk2_backfill
from src.library.db import LibraryDb
from src.library.repository import LibraryRepository
from src.library.service import LibraryService
from src.search import sources
from src.search.intent import interpret

NOW = datetime(2026, 12, 21, tzinfo=timezone.utc)

_DOCS = {
    1: ("报价单.docx", "第二轮的价格说明"),
    2: ("周会.docx", "讨论了报价和预算"),
    3: ("安排.docx", "排期与分工，报 价分开写"),
    4: ("budget.docx", "只有预算"),
}


def _find(path: str, query: str) -> list[tuple]:
    """统一搜索里资料库那一路的结果，带命中位置和分数。"""
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    try:
        rows = sources.search_files(conn, interpret(query, now=NOW), NOW.timestamp())
    finally:
        conn.close()
    return sorted((r.key, r.matched, r.score) for r in rows)


def _ids(path: str, query: str) -> list[int]:
    return [key for key, *_ in _find(path, query)]


def _pending(path: str) -> int:
    with sqlite3.connect(path) as conn:
        return conn.execute("SELECT COUNT(*) FROM library_cjk2_pending").fetchone()[0]


def _add(repo: LibraryRepository, conn, file_id: int, name: str) -> None:
    repo.insert_file(
        conn, id=file_id, mount_id=0, rel_path=name, rel_key=f"{file_id}", parent_path="my-docs",
        filename=name, kind="office", mtime=100.0 + file_id, source="user", status="present",
        created_at=1.0, updated_at=1.0,
    )


@pytest.fixture
def path(tmp_path) -> str:
    return str(tmp_path / "library.db")


@pytest.fixture
def repo(path) -> LibraryRepository:
    repo = LibraryRepository(LibraryDb(path))
    with repo.db.transaction() as conn:
        for file_id, (name, text) in _DOCS.items():
            _add(repo, conn, file_id, name)
            repo.upsert_text(
                conn, file_id, filename=name, text=text, extractor="t", source_hash="h", truncated=False
            )
    return repo


def test_new_text_is_indexed_at_once(repo, path):
    assert _pending(path) == 0
    assert [row[:2] for row in _find(path, "报价")] == [(1, "title"), (2, "body")]
    assert _ids(path, "报价 预算") == [2]
    assert _ids(path, "预算 -报价") == [4]


def test_changes_are_followed(repo, path):
    with repo.db.transaction() as conn:
        repo.upsert_text(
            conn, 4, filename="budget.docx", text="改成报价了", extractor="t", source_hash="h2",
            truncated=False,
        )
        repo.update_file(conn, 1, filename="合同.docx")
        repo.rename_text(conn, 1, "合同.docx")
        repo.delete_file(conn, 2)
    assert _pending(path) == 0
    assert _ids(path, "报价") == [4]
    assert _ids(path, "合同") == [1]
    assert _ids(path, "价格") == [1]  # 改名不影响正文。
    assert _ids(path, "预算") == []
    with sqlite3.connect(path) as conn:
        assert conn.execute("SELECT rowid FROM library_fts_cjk2 ORDER BY rowid").fetchall() == [
            (1,), (3,), (4,)
        ]


def test_service_operations_keep_the_index_complete(tmp_path):
    service = LibraryService(str(tmp_path / "library.db"), str(tmp_path / "library"))
    created = service.create_file("my-docs/纪要.md", "讨论报价".encode())
    service.search("报价", mode="fts")  # 触发文本提取。
    path = service.db.db_path
    assert (_ids(path, "报价"), _pending(path)) == ([created["id"]], 0)


def _undo_upgrade(path: str) -> None:
    """回到没有双字索引的 v3 库。"""
    with sqlite3.connect(path) as conn:
        for name in ("insert", "update", "delete"):
            conn.execute(f"DROP TRIGGER library_cjk2_{name}")
        conn.execute("DROP TABLE library_fts_cjk2")
        conn.execute("DROP TABLE library_cjk2_pending")
        conn.execute("UPDATE library_meta SET value = '3' WHERE key = 'schema_version'")


_QUERIES = ("报价", "预算", "报价 预算", "预算 -报价", "报价 OR 排期", "报价 budget", "不在")


def test_results_match_before_during_and_after_backfill(repo, path):
    done = {q: _find(path, q) for q in _QUERIES}
    assert done["报价"]
    _undo_upgrade(path)
    assert {q: _find(path, q) for q in _QUERIES} == done  # 当前版本还没打开过这个库。

    LibraryDb(path)
    assert _pending(path) == len(_DOCS)
    assert {q: _find(path, q) for q in _QUERIES} == done
    assert repo.index_pending_cjk2(limit=2) == 2
    assert {q: _find(path, q) for q in _QUERIES} == done
    assert cjk2_backfill.backfill_once(path) == 2
    assert _pending(path) == 0
    assert {q: _find(path, q) for q in _QUERIES} == done
    LibraryDb(path)
    assert _pending(path) == 0


def test_stopped_backfill_continues_next_time(repo, path):
    _undo_upgrade(path)
    stop = threading.Event()
    stop.set()
    assert cjk2_backfill.backfill_once(path, stop=stop) == 0
    assert cjk2_backfill.backfill_once(path) == len(_DOCS)


def test_text_written_by_an_older_version_is_found_and_then_indexed(repo, path):
    """旧版本应用不认识双字索引，只写 library_text，也会把版本号写回 3。"""
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE library_meta SET value = '3' WHERE key = 'schema_version'")
        conn.execute("UPDATE library_text SET text_content = '新的报价' WHERE file_id = 4")
        conn.execute("UPDATE library_text SET text_content = '取消了' WHERE file_id = 2")
        conn.execute("DELETE FROM library_text WHERE file_id = 3")
    assert _ids(path, "报价") == [1, 4]
    assert cjk2_backfill.backfill_once(path) == 2
    assert _ids(path, "报价") == [1, 4]
    assert _ids(path, "预算") == []


def test_text_after_a_nul_character_is_treated_the_same_way(repo, path):
    """LIKE 读到 NUL 字符就停，索引也只收它前面的字，否则补完前后结果不同。"""
    with repo.db.transaction() as conn:
        repo.upsert_text(
            conn, 4, filename="budget.docx", text="预算\x00报价", extractor="t", source_hash="h2",
            truncated=False,
        )
    done = {q: _ids(path, q) for q in _QUERIES}
    assert done["预算"] == [2, 4]
    _undo_upgrade(path)
    assert {q: _ids(path, q) for q in _QUERIES} == done
