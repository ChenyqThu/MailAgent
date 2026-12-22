"""v87 —— matter_item_draft 加附件列，并修好被写成整个对象的任务标题。

全程 tmp_path 建库。
"""

from __future__ import annotations

import json
import sqlite3

import pytest

from src.mail.sync_store import _INITIALIZED_DBS, SyncStore
from src.matters.repository import MatterRepository
from src.matters.service import MatterService

NOW = 1_800_000_000_000
BROKEN = str({
    "title": "同步修复版本", "description": "按原格式返回", "priority": "p0",
    "due_at": NOW + 5, "owner_id": "amy@example.test",
})


@pytest.fixture
def old(tmp_path):
    """停在 86 的库，里面有一件事项。"""
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    service = MatterService(MatterRepository(path), clock_ms=lambda: NOW)
    matter = service.create_matter({"title": "比价"}, idempotency_key="m", source="desktop_ui")

    def add(title: str, **fields) -> int:
        created = service.create_item(
            matter["matter"]["public_id"],
            {"kind": "action", "title": title, **fields},
            expected_version=service.get_matter(matter["matter"]["public_id"])["matter"]["version"],
            idempotency_key=f"{title}/{sorted(fields)}",
            source="desktop_ui",
        )
        return int(created["item"]["id"])

    def upgrade() -> None:
        with sqlite3.connect(path) as conn:
            conn.execute("ALTER TABLE matter_item_draft DROP COLUMN attachments_json")
            conn.execute("UPDATE sync_state SET value='86' WHERE key='db_version'")
        _INITIALIZED_DBS.clear()
        SyncStore(str(path))

    return path, add, upgrade


def _rows(path, sql, *args):
    with sqlite3.connect(path) as conn:
        return conn.execute(sql, args).fetchall()


def test_drafts_written_before_the_upgrade_have_no_attachments(old):
    path, add, upgrade = old
    item_id = add("回复报价")
    with sqlite3.connect(path) as conn:
        conn.execute(
            "INSERT INTO matter_item_draft (matter_id, item_id, channel, source_ref, body, state, "
            "created_at, updated_at) SELECT matter_id, id, 'email', 'email:1', '收到', 'ready', 1, 1 "
            "FROM matter_item WHERE id=?",
            (item_id,),
        )
    upgrade()
    assert _rows(path, "SELECT attachments_json FROM matter_item_draft") == [("[]",)]


def test_titles_holding_a_whole_object_are_split_back_into_columns(old):
    path, add, upgrade = old
    empty, filled = add(BROKEN), add(BROKEN, description="已有说明", priority="p2")
    upgrade()
    columns = "SELECT title, description, priority, due_at FROM matter_item WHERE id=?"
    assert _rows(path, columns, empty) == [("同步修复版本", "按原格式返回", "p0", NOW + 5)]
    # 没人改过的行，说明列里放的是理由，以对象里那份为准；选过的优先级不动。
    assert _rows(path, columns, filled) == [("同步修复版本", "按原格式返回", "p2", NOW + 5)]
    payloads = _rows(path, "SELECT payload_json FROM matter_event WHERE item_id=?", empty)
    assert [json.loads(p)["title"] for (p,) in payloads] == ["同步修复版本"]
    [(text,)] = _rows(path, "SELECT items_text FROM matter_search_document")
    assert "同步修复版本" in text and "{" not in text


def test_a_description_written_afterwards_is_kept(old):
    path, add, upgrade = old
    item_id = add(BROKEN)
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE matter_item SET description='我写的', version=2 WHERE id=?", (item_id,))
    upgrade()
    assert _rows(path, "SELECT title, description FROM matter_item WHERE id=?", item_id) == [
        ("同步修复版本", "我写的")
    ]


def test_odd_values_inside_the_object_do_not_stop_the_upgrade(old):
    path, add, upgrade = old
    item_id = add(str({"title": "好标题", "description": {"a": 1}, "priority": ["p0"], "due_at": 10**30}))
    upgrade()
    assert _rows(
        path, "SELECT title, description, priority, due_at FROM matter_item WHERE id=?", item_id
    ) == [("好标题", None, None, None)]


@pytest.mark.parametrize(
    "title", ["{'title': 没闭合", "{'name': '没有标题'}", "{'title': ''}", "{1, 2}", "{[1]: 2}", "[需求] {'title': 'x'}"]
)
def test_other_titles_with_braces_are_left_alone(old, title):
    path, add, upgrade = old
    item_id = add(title)
    upgrade()
    assert _rows(path, "SELECT title FROM matter_item WHERE id=?", item_id) == [(title,)]
