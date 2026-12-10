"""写面的三件周边：同名时改名落盘 / 精确改名、错误原因、提交后才发 ``library.changed``。"""

from __future__ import annotations

import ast
import os
from pathlib import Path

import pytest

from src.library import service as service_mod
from src.library.constants import ERROR_REASONS
from src.library.service import LibraryError, LibraryService


@pytest.fixture()
def events(monkeypatch) -> list[dict]:
    seen: list[dict] = []
    monkeypatch.setattr(service_mod, "safe_publish", lambda event, *, data: seen.append({"event": event, **data}))
    return seen


@pytest.fixture()
def svc(tmp_path, events) -> LibraryService:
    return LibraryService(str(tmp_path / "library.db"), str(tmp_path / "library"))


def _reason(fn) -> str:
    with pytest.raises(LibraryError) as exc_info:
        fn()
    return (exc_info.value.data or {}).get("reason")


def test_create_with_rename_keeps_both_files(svc: LibraryService) -> None:
    svc.create_file("my-docs/报价单.pdf", b"old")
    second = svc.create_file("my-docs/报价单.pdf", b"new", on_conflict="rename")
    third = svc.create_file("my-docs/报价单.pdf", b"newer", on_conflict="rename")
    assert [second["filename"], third["filename"]] == ["报价单_1.pdf", "报价单_2.pdf"]
    with open(os.path.join(svc.root_path, "my-docs", "报价单.pdf"), "rb") as f:
        assert f.read() == b"old"
    assert _reason(lambda: svc.create_file("my-docs/报价单.pdf", b"x")) == "name_taken"


def test_rename_on_conflict_terminates_for_names_at_the_length_limit(svc: LibraryService) -> None:
    long_name = f"{'长' * 60}.md"
    first = svc.create_file(f"my-docs/{long_name}", b"1")
    capped = "a" * 197 + ".md"
    svc.create_file(f"my-docs/{capped}", b"1")
    again = svc.create_file(f"my-docs/{capped}", b"2", on_conflict="rename")
    assert again["filename"] != capped and again["filename"].endswith("_1.md")
    assert first["filename"] == long_name


def test_exact_move_renames_in_place(svc: LibraryService) -> None:
    f = svc.create_file("my-docs/a.md", b"quarterly numbers")
    svc.file_text(f["id"])
    os.makedirs(os.path.join(svc.root_path, "my-docs", "合同.md"))
    # 同名文件夹：改名报重名；普通移动仍是「移进去」。
    assert _reason(lambda: svc.move_file(f["id"], "my-docs/合同.md", exact=True)) == "name_taken"

    renamed = svc.move_file(f["id"], "my-docs/budget.md", exact=True)
    assert renamed["path"] == "my-docs/budget.md" and renamed["id"] == f["id"]
    assert [h["id"] for h in svc.search("budget", mode="fts")["hits"]] == [f["id"]]

    upper = svc.move_file(f["id"], "my-docs/Budget.md", exact=True)
    assert upper["filename"] == "Budget.md"

    as_html = svc.move_file(f["id"], "my-docs/Budget.html", exact=True)
    assert as_html["kind"] == "html" and as_html["text_status"] == "pending"


def test_reasons(svc: LibraryService, tmp_path, monkeypatch) -> None:
    ext = tmp_path / "ext"
    (ext / "sub").mkdir(parents=True)
    (tmp_path / "other").mkdir()
    assert _reason(lambda: svc.add_mount("/")) == "mount_rejected"
    svc.add_mount(str(ext), label="ext")
    assert _reason(lambda: svc.add_mount(str(ext / "sub"))) == "mount_overlaps"
    assert _reason(lambda: svc.add_mount(str(tmp_path / "other"), label="ext")) == "label_taken"
    (tmp_path / "other" / "x.txt").write_text("x")
    monkeypatch.setattr(service_mod, "MOUNT_MAX_FILES", 0)
    with pytest.raises(LibraryError) as exc_info:
        svc.add_mount(str(tmp_path / "other"))
    assert exc_info.value.data == {"reason": "mount_too_many", "file_count": 1}

    f = svc.create_file("my-docs/a.md", b"1")
    svc.trash_file(f["id"])
    g = svc.create_file("my-docs/a.md", b"2")
    assert _reason(lambda: svc.restore_file(f["id"])) == "restore_occupied"
    svc.create_file("my-docs/b.md", b"3")
    assert _reason(lambda: svc.move_file(g["id"], "my-docs/b.md")) == "name_taken"


def test_every_reason_in_the_service_is_in_the_shared_vocabulary() -> None:
    tree = ast.parse(Path(service_mod.__file__).read_text(encoding="utf-8"))
    used = {
        kw.value.value
        for node in ast.walk(tree) if isinstance(node, ast.Call)
        for kw in node.keywords if kw.arg == "reason" and isinstance(kw.value, ast.Constant)
    }
    assert used == set(ERROR_REASONS)


def test_changed_event_carries_virtual_folders(svc: LibraryService, events: list[dict], tmp_path) -> None:
    ext = tmp_path / "ext"
    (ext / "sub").mkdir(parents=True)
    mount = svc.add_mount(str(ext), label="ext")
    assert events == [{"event": "library.changed", "mount_id": mount["id"]}]
    events.clear()

    f = svc.create_file("my-docs/a.md", b"1")
    fid = f["id"]
    f = svc.write_file(fid, "2", expected_hash=f["content_hash"])
    svc.append_file(fid, "3")
    svc.move_file(fid, "@ext/sub")
    svc.move_file(fid, "my-docs")
    svc.rollback(fid, svc.history(fid)[-1]["id"])
    svc.trash_file(fid)
    svc.restore_file(fid)
    svc.trash_file(fid)
    svc.purge_file(fid)
    svc.remove_mount(mount["id"])
    assert [(e.get("parent_path"), e.get("old_parent_path")) for e in events] == [
        ("my-docs", None), ("my-docs", None), ("my-docs", None),
        ("@ext/sub", "my-docs"), ("my-docs", "@ext/sub"), ("my-docs", None),
        (".trash", "my-docs"), ("my-docs", ".trash"), (".trash", "my-docs"), (".trash", None),
        (None, None),
    ]
    assert all(e.get("file_id", fid) == fid for e in events)


def test_no_event_for_noop_or_failed_write(svc: LibraryService, events: list[dict]) -> None:
    f = svc.create_file("my-docs/a.md", b"1")
    events.clear()
    svc.write_file(f["id"], "1", expected_hash=f["content_hash"])
    _reason(lambda: svc.write_file(f["id"], "2", expected_hash="stale"))
    _reason(lambda: svc.create_file("my-docs/a.md", b"x"))
    assert events == []


def test_event_is_sent_after_commit(svc: LibraryService, monkeypatch) -> None:
    """事件先到而事务还没提交的话，前端重取到的仍是旧内容。"""
    seen: list[str] = []

    def publish(_event: str, *, data: dict) -> None:
        seen.append(svc.file(data["file_id"])["content"])

    monkeypatch.setattr(service_mod, "safe_publish", publish)
    svc.create_file("my-docs/a.md", b"committed")
    assert seen == ["committed"]


def test_parent_path_of_a_mounted_file_is_virtual(svc: LibraryService, tmp_path) -> None:
    """前端拿它定位文件夹、改名和撤销移动；少了 ``@label`` 会指到资料库根下不存在的目录。"""
    ext = tmp_path / "ext"
    (ext / "sub").mkdir(parents=True)
    svc.add_mount(str(ext), label="ext")
    f = svc.create_file("@ext/sub/a.md", b"1")
    assert (f["path"], f["parent_path"]) == ("@ext/sub/a.md", "@ext/sub")
    assert svc.create_file("@ext/b.md", b"1")["parent_path"] == "@ext"
    assert svc.create_file("my-docs/c.md", b"1")["parent_path"] == "my-docs"
