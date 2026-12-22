"""v86 —— matter_item_draft: 写好等用户发的回信。

新库和从 82、84、85 升上来的库结构一致, 重复执行没有副作用, 约束挡得住坏数据。
全程 tmp_path 建库。
"""

from __future__ import annotations

import sqlite3

import pytest

from src.mail.sync_store import SyncStore, _INITIALIZED_DBS
from src.mail.sync_store_schema import PROACTIVE_INDEX_DDLS, PROACTIVE_TABLE_DDLS
from src.matters.models import MATTER_ITEM_DRAFT_BODY_MAX_CHARS
from src.matters.repository import MatterRepository
from src.matters.service import MatterService

NOW = 1_800_000_000_000


def _structure(path) -> dict:
    """matter* 各表的列、索引和触发器。列只比名字和类型: ALTER 加的列在建表语句里的写法不同。"""
    with sqlite3.connect(path) as conn:
        tables = [
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'matter%' "
                "AND name NOT LIKE '%_fts%'"
            )
        ]
        columns = {
            table: sorted((r[1], r[2], r[3], r[4]) for r in conn.execute(f"PRAGMA table_info({table})"))
            for table in tables
        }
        others = set(
            conn.execute(
                "SELECT type, name, sql FROM sqlite_master "
                "WHERE type IN ('index','trigger') AND tbl_name LIKE 'matter%'"
            )
        )
    return {"columns": columns, "others": others}


def _downgrade(path, version: int) -> None:
    with sqlite3.connect(path) as conn:
        conn.execute("DROP TABLE matter_item_draft")
        if version <= 84:
            conn.execute("DROP INDEX uq_matter_builtin")
            conn.execute("ALTER TABLE matter DROP COLUMN builtin")
            for table in ("matter_suggestion", "matter_intake"):
                conn.execute(f"DROP TABLE {table}")
            for ddl in PROACTIVE_TABLE_DDLS[:2]:
                conn.execute(
                    ddl.replace(", 'organize'", "")
                    .replace("'calendar', ", "")
                    .replace(", 'calendar'", "")
                )
            for ddl in PROACTIVE_INDEX_DDLS:
                conn.execute(ddl)
        if version <= 82:
            for (name,) in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='trigger' "
                "AND name LIKE 'email_content_change_%'"
            ).fetchall():
                conn.execute(f"DROP TRIGGER {name}")
            conn.execute("DROP TABLE email_content_change")
        conn.execute("UPDATE sync_state SET value=? WHERE key='db_version'", (str(version),))
        conn.commit()
    _INITIALIZED_DBS.clear()


@pytest.mark.parametrize("version", [82, 84, 85])
def test_upgraded_database_matches_a_fresh_one(tmp_path, version):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    fresh = _structure(path)
    assert "matter_item_draft" in fresh["columns"]
    _downgrade(path, version)
    assert "matter_item_draft" not in _structure(path)["columns"]

    SyncStore(str(path))

    assert _structure(path) == fresh
    with sqlite3.connect(path) as conn:
        assert conn.execute("SELECT value FROM sync_state WHERE key='db_version'").fetchone() == (
            str(SyncStore.DB_VERSION),
        )


@pytest.fixture
def seeded(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    service = MatterService(MatterRepository(path), clock_ms=lambda: NOW)
    created = service.create_matter({"title": "比价"}, idempotency_key="m", source="desktop_ui")
    item = service.create_item(
        created["matter"]["public_id"],
        {"kind": "action", "title": "回复报价"},
        expected_version=created["version"],
        idempotency_key="i",
        source="desktop_ui",
    )
    with sqlite3.connect(path) as conn:
        matter_id = conn.execute("SELECT id FROM matter").fetchone()[0]
    return path, {"matter_id": matter_id, "item_id": int(item["item"]["id"])}


def _insert(conn, ids, **overrides):
    row = {
        **ids,
        "channel": "email",
        "source_ref": "email:1",
        "body": "收到，周三给你。",
        "state": "ready",
        "created_at": 1,
        "updated_at": 1,
        **overrides,
    }
    return conn.execute(
        f"INSERT INTO matter_item_draft ({','.join(row)}) VALUES ({','.join('?' for _ in row)})",
        tuple(row.values()),
    ).lastrowid


def test_replay_keeps_the_rows(seeded):
    path, ids = seeded
    with sqlite3.connect(path) as conn:
        _insert(conn, ids)
        conn.execute("UPDATE sync_state SET value='85' WHERE key='db_version'")
    _INITIALIZED_DBS.clear()
    SyncStore(str(path))
    with sqlite3.connect(path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM matter_item_draft").fetchone() == (1,)


@pytest.mark.parametrize(
    "overrides",
    [
        {"channel": "slack"},
        {"state": "queued"},
        {"source_ref": ""},
        {"body": "  "},
        {"body": "x" * (MATTER_ITEM_DRAFT_BODY_MAX_CHARS + 1)},
    ],
)
def test_checks_reject_invalid_values(seeded, overrides):
    path, ids = seeded
    with sqlite3.connect(path) as conn, pytest.raises(sqlite3.IntegrityError):
        _insert(conn, ids, **overrides)


def test_one_open_draft_per_item(seeded):
    path, ids = seeded
    with sqlite3.connect(path) as conn:
        for state in ("sent", "dropped", "stale"):
            _insert(conn, ids, state=state)
        _insert(conn, ids, state="sending")
        with pytest.raises(sqlite3.IntegrityError):
            _insert(conn, ids, state="ready")
