"""全库搜索带邮件附件 / 「邮件附件」根层跨月份过滤 / 文件夹新建、改名、移到废纸篓。"""

from __future__ import annotations

import os
import sqlite3

import pytest

from src.library.constants import PROJECTION_SLUG
from src.library.service import LibraryError, LibraryService
from tests.library.test_repository import _SYNC_DDL

_TRIGRAM_DDL = "CREATE VIRTUAL TABLE email_attachment_fts_trigram USING fts5(filename, text_content, tokenize='trigram');"


@pytest.fixture()
def svc(tmp_path) -> LibraryService:
    return LibraryService(str(tmp_path / "library.db"), str(tmp_path / "library"), str(tmp_path / "sync_store.db"))


def _seed_attachments(svc: LibraryService, *, trigram: bool = True) -> None:
    conn = sqlite3.connect(svc.repo.sync_store_db_path)
    try:
        conn.executescript(_SYNC_DDL + (_TRIGRAM_DDL if trigram else ""))
        conn.execute("INSERT INTO email_metadata VALUES (1, 'Q3 budget', 'alice@x.test', 'Alice', '2026-07-03 09:00:00')")
        conn.execute("INSERT INTO email_metadata VALUES (2, 'Contract', 'bob@x.test', 'Bob', '2026-05-01 10:00:00')")
        for internal_id, name, inline in ((1, "budget-2026.xlsx", 0), (1, "logo-budget.png", 1), (2, "合同草案.docx", 0)):
            conn.execute(
                "INSERT INTO email_attachment (internal_id, filename, content_type, size_bytes, is_inline, local_path, created_at)"
                " VALUES (?, ?, 'application/x', 10, ?, '/a/x', 1.0)",
                (internal_id, name, inline),
            )
        conn.execute("INSERT INTO email_attachment_text VALUES (3, '第三条 违约责任由乙方承担', 'docx', 'extracted', 0)")
        if trigram:
            conn.execute(
                "INSERT INTO email_attachment_fts_trigram(rowid, filename, text_content) VALUES (3, '合同草案.docx', '第三条 违约责任由乙方承担')"
            )
        conn.commit()
    finally:
        conn.close()


def test_search_includes_attachments_only_when_asked(svc: LibraryService) -> None:
    _seed_attachments(svc)
    svc.create_file("my-docs/budget notes.md", b"plan")

    plain = svc.search("budget", mode="fts")
    assert [h["filename"] for h in plain["hits"]] == ["budget notes.md"]

    hits = svc.search("budget", mode="fts", include_attachments=True)["hits"]
    assert [h["filename"] for h in hits] == ["budget notes.md", "budget-2026.xlsx"]  # 内嵌图不算
    att = hits[1]
    assert att["id"] is None and att["attachment_id"] == 1 and att["is_projection"] is True
    assert att["match"] == "filename" and att["lane"] == "fts"
    assert att["parent_path"] == f"{PROJECTION_SLUG}/2026-07"


def test_search_says_which_lane_was_cut_at_the_limit(svc: LibraryService) -> None:
    _seed_attachments(svc)
    conn = sqlite3.connect(svc.repo.sync_store_db_path)
    try:
        conn.execute(
            "INSERT INTO email_attachment (internal_id, filename, content_type, size_bytes, is_inline, local_path, created_at)"
            " VALUES (2, 'budget-final.xlsx', 'application/x', 10, 0, '/a/y', 1.0)"
        )
        conn.commit()
    finally:
        conn.close()
    svc.create_file("my-docs/budget notes.md", b"plan")
    svc.create_file("my-docs/budget review.md", b"plan")

    cut = svc.search("budget", mode="fts", limit=1, include_attachments=True)
    assert len(cut["hits"]) == 2  # 每一路各取 limit 条
    assert cut["files_has_more"] is True and cut["attachments_has_more"] is True
    assert cut["has_more"] is True

    full = svc.search("budget", mode="fts", limit=5, include_attachments=True)
    assert len(full["hits"]) == 4
    assert (full["files_has_more"], full["attachments_has_more"], full["has_more"]) == (False, False, False)

    files_only = svc.search("budget", mode="fts", limit=1)
    assert files_only["files_has_more"] is True and files_only["attachments_has_more"] is False


def test_search_finds_attachment_by_extracted_text(svc: LibraryService) -> None:
    _seed_attachments(svc)
    hits = svc.search("违约责任", mode="fts", include_attachments=True)["hits"]
    assert len(hits) == 1
    assert hits[0]["filename"] == "合同草案.docx" and hits[0]["match"] == "text"
    assert "[违约责任]" in hits[0]["snippet"]


def test_attachment_search_degrades_without_trigram_table_or_sync_store(svc: LibraryService, tmp_path) -> None:
    assert svc.search("budget", mode="fts", include_attachments=True)["hits"] == []  # sync_store 还没建
    _seed_attachments(svc, trigram=False)
    hits = svc.search("budget", mode="fts", include_attachments=True)["hits"]
    assert [h["filename"] for h in hits] == ["budget-2026.xlsx"]
    assert svc.search("违约责任", mode="fts", include_attachments=True)["hits"] == []


def test_projection_root_filter_spans_months(svc: LibraryService) -> None:
    _seed_attachments(svc)
    root = svc.folder(PROJECTION_SLUG, q="bob")
    assert [f["filename"] for f in root["files"]] == ["合同草案.docx"] and root["total"] == 1
    assert [f["name"] for f in root["folders"]] == ["2026-07", "2026-05"]
    assert svc.folder(PROJECTION_SLUG)["files"] == []


def test_create_rename_and_trash_folder(svc: LibraryService) -> None:
    created = svc.create_folder("my-docs", "项目 A")
    assert created["path"] == "my-docs/项目 A" and created["parent_path"] == "my-docs"
    with pytest.raises(LibraryError) as taken:
        svc.create_folder("my-docs", "项目 A")
    assert taken.value.data == {"reason": "name_taken"}

    inner = svc.create_file("my-docs/项目 A/sub/plan.md", b"x")
    renamed = svc.rename_folder("my-docs/项目 A", "项目 B")
    assert renamed["path"] == "my-docs/项目 B"
    moved = svc.file(inner["id"])
    assert moved["id"] == inner["id"] and moved["path"] == "my-docs/项目 B/sub/plan.md"
    assert moved["parent_path"] == "my-docs/项目 B/sub"
    assert os.path.isfile(os.path.join(svc.root_path, "my-docs", "项目 B", "sub", "plan.md"))

    result = svc.trash_folder("my-docs/项目 B")
    assert result == {"path": "my-docs/项目 B", "trashed": 1, "removed": True}
    assert not os.path.exists(os.path.join(svc.root_path, "my-docs", "项目 B"))
    assert svc.file(inner["id"])["status"] == "trashed"
    # 恢复时目录重建
    restored = svc.restore_file(inner["id"])
    assert restored["path"] == "my-docs/项目 B/sub/plan.md" and restored["status"] == "present"


@pytest.mark.parametrize("parent, name", [("my-docs", ".hidden"), ("my-docs", "a/b"), ("my-docs", "  "), ("", "x"), (PROJECTION_SLUG, "x")])
def test_create_folder_refuses_bad_names_and_places(svc: LibraryService, parent: str, name: str) -> None:
    with pytest.raises(LibraryError):
        svc.create_folder(parent, name)


def test_root_folders_cannot_be_renamed_or_trashed(svc: LibraryService) -> None:
    svc.create_folder("my-docs", "x")
    with pytest.raises(LibraryError):
        svc.rename_folder("my-docs", "mine")
    with pytest.raises(LibraryError):
        svc.trash_folder("my-docs")
    with pytest.raises(LibraryError) as taken:
        svc.create_folder("my-docs", "y")
        svc.rename_folder("my-docs/x", "y")
    assert taken.value.data == {"reason": "name_taken"}


def test_trash_folder_keeps_unindexed_files(svc: LibraryService) -> None:
    svc.create_folder("my-docs", "keep")
    svc.create_file("my-docs/keep/a.md", b"x")
    stray = os.path.join(svc.root_path, "my-docs", "keep", ".private")
    with open(stray, "w") as fh:
        fh.write("not indexed")
    result = svc.trash_folder("my-docs/keep")
    assert result["trashed"] == 1 and result["removed"] is False
    assert os.path.isfile(stray)
