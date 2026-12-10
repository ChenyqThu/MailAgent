"""不是 UTF-8 的文本文件：能看、不能经资料库改写；带 BOM 的 UTF-8 是正常文件，读写都保留 BOM。

读接口对这类文件给的是把坏字节替换过的文本，拿它写回去会永久丢字。所以每一条写路径（保存、Agent
整体覆写、追加、回滚）都要在动磁盘之前拒绝。
"""

from __future__ import annotations

import codecs
import hashlib
import os
import time

import pytest

from src.library.service import USER, Actor, LibraryError, LibraryService

AGENT = Actor(kind="main_agent")
NOT_UTF8 = {
    "gbk": "合同编号：二〇二六".encode("gbk"),
    "utf16_bom": "合同 v1\n".encode("utf-16"),
    "utf16le_no_bom": "plan v1\n".encode("utf-16-le"),
    "few_bad_bytes": "第一行\n".encode() + b"\xff\xfe broken \xe4\xb8" + "\n最后一行\n".encode(),
}


def _h(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


@pytest.fixture()
def svc(tmp_path) -> LibraryService:
    return LibraryService(str(tmp_path / "library.db"), str(tmp_path / "library"))


def _abs(svc: LibraryService, rel: str) -> str:
    return os.path.join(svc.root_path, *rel.split("/"))


def _disk(svc: LibraryService, rel: str) -> bytes:
    with open(_abs(svc, rel), "rb") as f:
        return f.read()


def _put(svc: LibraryService, rel: str, data: bytes, *, age: float = 0) -> None:
    """在资料库之外改这个文件（mtime 错开，保证下次打开会对账）。"""
    with open(_abs(svc, rel), "wb") as f:
        f.write(data)
    stamp = time.time() + age
    os.utime(_abs(svc, rel), (stamp, stamp))


@pytest.mark.parametrize("raw", NOT_UTF8.values(), ids=NOT_UTF8.keys())
@pytest.mark.parametrize("actor", [USER, AGENT], ids=["user", "agent"])
def test_not_utf8_file_is_readable_but_never_rewritten(svc: LibraryService, raw: bytes, actor: Actor) -> None:
    f = svc.create_file("my-docs/old.md", raw)
    opened = svc.file(f["id"])
    assert opened["is_utf8"] is False and opened["content"]

    attempts = [
        lambda: svc.write_file(f["id"], opened["content"], expected_hash=opened["content_hash"], actor=actor),
        lambda: svc.write_file(f["id"], "全新的正文", expected_hash=opened["content_hash"], actor=actor),
        # 哈希不对时也不能走「冲突」：那条会把替换过的正文带回去，让人或 Agent 合并后重试。
        lambda: svc.write_file(f["id"], "x", expected_hash="stale", actor=actor),
        lambda: svc.write_file(f["id"], "x", expected_hash=None, actor=actor),
        lambda: svc.append_file(f["id"], "追加一行\n", actor=actor),
    ]
    for attempt in attempts:
        with pytest.raises(LibraryError) as exc_info:
            attempt()
        assert exc_info.value.code == "E_INVALID_STATE"
        assert exc_info.value.data == {"reason": "not_utf8"}
        assert _disk(svc, "my-docs/old.md") == raw


def test_lossy_text_never_enters_history(svc: LibraryService) -> None:
    """新建和外部改动都会记快照；替换过的文本记进去，以后回滚就会写坏文件。"""
    f = svc.create_file("my-docs/old.md", NOT_UTF8["gbk"])
    assert svc.history(f["id"]) == []

    g = svc.create_file("my-docs/note.md", "第一版".encode())
    _put(svc, "my-docs/note.md", NOT_UTF8["gbk"], age=5)
    assert svc.file(g["id"])["is_utf8"] is False
    assert [h["changed_by"] for h in svc.history(g["id"])] == ["user"]


def test_rollback_refuses_to_replace_a_not_utf8_file(svc: LibraryService) -> None:
    """现在这份内容没有进历史，回滚盖掉就找不回来了。"""
    f = svc.create_file("my-docs/note.md", "第一版".encode())
    first = svc.history(f["id"])[0]
    _put(svc, "my-docs/note.md", NOT_UTF8["gbk"], age=5)
    with pytest.raises(LibraryError) as exc_info:
        svc.rollback(f["id"], first["id"])
    assert exc_info.value.data == {"reason": "not_utf8"}
    assert _disk(svc, "my-docs/note.md") == NOT_UTF8["gbk"]


def test_rollback_refuses_a_lossy_snapshot_already_in_the_database(svc: LibraryService) -> None:
    f = svc.create_file("my-docs/note.md", "现在的正文".encode())
    raw = NOT_UTF8["gbk"]
    with svc.db.transaction() as conn:
        hist_id = svc.repo.insert_history(
            conn, file_id=f["id"], old_hash=None, new_hash=_h(raw),
            content_snapshot=raw.decode("utf-8", errors="replace"), changed_by="external",
            change_note=None, created_at=time.time(),
        )
    with pytest.raises(LibraryError) as exc_info:
        svc.rollback(f["id"], hist_id)
    assert exc_info.value.code == "E_INVALID_STATE"
    assert exc_info.value.data == {"reason": "snapshot_damaged"}
    assert _disk(svc, "my-docs/note.md") == "现在的正文".encode()


def test_utf8_with_bom_is_editable_and_keeps_its_bom(svc: LibraryService) -> None:
    original = codecs.BOM_UTF8 + "标题\n".encode()
    f = svc.create_file("my-docs/win.md", original)
    opened = svc.file(f["id"])
    assert opened["is_utf8"] is True and opened["content"] == "标题\n"

    same = svc.write_file(f["id"], opened["content"], expected_hash=opened["content_hash"])
    assert same["content_hash"] == _h(original) and len(svc.history(f["id"])) == 1

    svc.write_file(f["id"], "标题 2\n", expected_hash=opened["content_hash"])
    assert _disk(svc, "my-docs/win.md") == codecs.BOM_UTF8 + "标题 2\n".encode()

    svc.append_file(f["id"], "追加\n", actor=AGENT)
    assert _disk(svc, "my-docs/win.md") == codecs.BOM_UTF8 + "标题 2\n追加\n".encode()

    with pytest.raises(LibraryError) as exc_info:
        svc.write_file(f["id"], "x", expected_hash="stale")
    assert exc_info.value.code == "E_VERSION_CONFLICT"
    assert exc_info.value.data["content"] == "标题 2\n追加\n"

    svc.rollback(f["id"], svc.history(f["id"])[-1]["id"])
    assert _disk(svc, "my-docs/win.md") == original


def test_rollback_restores_the_exact_bytes_across_a_bom_change(svc: LibraryService) -> None:
    f = svc.create_file("my-docs/win.md", "没有 BOM\n".encode())
    _put(svc, "my-docs/win.md", codecs.BOM_UTF8 + "有 BOM\n".encode(), age=5)
    svc.file(f["id"])
    svc.rollback(f["id"], svc.history(f["id"])[-1]["id"])
    assert _disk(svc, "my-docs/win.md") == "没有 BOM\n".encode()


def test_replacement_character_typed_on_purpose_is_still_utf8(svc: LibraryService) -> None:
    f = svc.create_file("my-docs/a.md", "问号 � 本来就在\n".encode())
    opened = svc.file(f["id"])
    assert opened["is_utf8"] is True
    svc.write_file(f["id"], opened["content"] + "ok", expected_hash=opened["content_hash"])
    assert _disk(svc, "my-docs/a.md").endswith(b"ok")
