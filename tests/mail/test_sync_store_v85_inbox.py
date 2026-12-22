"""v85 —— 收集箱: matter.builtin + 唯一部分索引, matter_suggestion / matter_intake 重建
以放宽 kind 和 source_kind 的取值。

带数据的 v84 库原地升级后行数、编号、外键都不变, 自增号不回退, 重复执行没有副作用, 中途
失败整段回滚。全程 tmp_path 建库。
"""

from __future__ import annotations

import sqlite3

import pytest

import src.mail.sync_store_migrations as migrations
from src.mail.sync_store import SyncStore, _INITIALIZED_DBS
from src.mail.sync_store_schema import (
    PROACTIVE_INDEX_DDLS,
    PROACTIVE_TABLE_DDLS,
    SyncStoreMigrationError,
)
from src.matters.repository import MatterRepository
from src.matters.service import MatterService

NOW = 1_800_000_000_000
REBUILT = ("matter_suggestion", "matter_intake")


def _rows(path, sql: str, params=()) -> list:
    with sqlite3.connect(path) as conn:
        return conn.execute(sql, params).fetchall()


def _dump(path) -> dict:
    """全部 matter* 表的内容。builtin 是新列, 单独断言。"""
    with sqlite3.connect(path) as conn:
        conn.row_factory = sqlite3.Row
        names = [
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'matter%'"
            )
        ]
        return {
            name: [
                {key: row[key] for key in row.keys() if key != "builtin"}
                for row in conn.execute(f"SELECT * FROM {name}")
            ]
            for name in names
            if "_fts" not in name
        }


def _schema(path) -> set:
    return set(
        _rows(
            path,
            "SELECT type, name FROM sqlite_master WHERE tbl_name LIKE 'matter%' "
            "AND name NOT LIKE 'sqlite_%'",
        )
    )


def _old(ddl: str) -> str:
    """v84 的建表语句: 没有 organize 和 calendar。"""
    old = ddl.replace(", 'organize'", "").replace("'calendar', ", "").replace(", 'calendar'", "")
    assert "organize" not in old and "calendar" not in old
    return old


def _downgrade_to_v84(path) -> None:
    with sqlite3.connect(path) as conn:
        conn.execute("DROP INDEX uq_matter_builtin")
        # SQLite 不能 DROP 一个带列级 CHECK 且被表级约束引用的列, 这里的 CHECK 只引用自己。
        conn.execute("ALTER TABLE matter DROP COLUMN builtin")
        for table in REBUILT:
            conn.execute(f"DROP TABLE {table}")
        for ddl in PROACTIVE_TABLE_DDLS[:2]:
            conn.execute(_old(ddl))
        for ddl in PROACTIVE_INDEX_DDLS:
            conn.execute(ddl)
        conn.execute("UPDATE sync_state SET value='84' WHERE key='db_version'")
        conn.commit()
    _INITIALIZED_DBS.clear()


def _seed(path) -> None:
    service = MatterService(MatterRepository(path), clock_ms=lambda: NOW)
    created = service.create_matter(
        {"title": "供应商比价"}, idempotency_key="m", source="desktop_ui"
    )
    item = service.create_item(
        created["matter"]["public_id"],
        {"kind": "action", "title": "整理报价单"},
        expected_version=created["version"],
        idempotency_key="i",
        source="desktop_ui",
    )
    matter_id = _rows(path, "SELECT id FROM matter")[0][0]
    item_id = int(item["item"]["id"])
    with sqlite3.connect(path) as conn:
        conn.executemany(
            """INSERT INTO matter_suggestion
                 (id, kind, state, found_by, matter_id, title, new_matter_title, source_kind,
                  source_resource_json, dedupe_key, started_item_id, started_matter_id,
                  resolved_at, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,1,1)""",
            [
                (3, "task", "started", "triage", matter_id, "回复报价", None, "email",
                 '{"kind":"email"}', "k3", item_id, matter_id, 2),
                (7, "matter", "pending", "triage", None, "看展会通知", "秋季展会", "teams",
                 None, "k7", None, None, None),
                (9, "task", "declined", "quick_add", matter_id, "作废", None, "quick_add",
                 None, "k9", None, None, 3),
            ],
        )
        # 用过又删掉的号: 自增必须接着 12 往后发, 不能回到 10。
        conn.execute("UPDATE sqlite_sequence SET seq=12 WHERE name='matter_suggestion'")
        conn.executemany(
            """INSERT INTO matter_intake
                 (id, source_kind, source_ref, dedupe_key, occurred_at, state, verdict,
                  verdict_by, matter_id, suggestion_id, created_at, updated_at)
               VALUES (?,?,?,?,1,?,?,?,?,?,1,1)""",
            [
                (1, "email", "101", "email:101", "done", "suggest_task", "model", matter_id, 3),
                (2, "teams", "t-1", "teams:t-1", "done", "suggest_matter", "model", None, 7),
                (5, "email", "102", "email:102", "pending", None, None, None, None),
            ],
        )
        conn.commit()


@pytest.fixture
def v84(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    fresh = _schema(path)
    _downgrade_to_v84(path)
    # 种数据用的服务要认得 builtin 列, 所以先升上去种, 再降回来。
    SyncStore(str(path))
    _seed(path)
    with sqlite3.connect(path) as conn:
        saved = {t: conn.execute(f"SELECT * FROM {t}").fetchall() for t in REBUILT}
    _downgrade_to_v84(path)
    with sqlite3.connect(path) as conn:
        for table in REBUILT:
            for row in saved[table]:
                conn.execute(
                    f"INSERT INTO {table} VALUES ({','.join('?' for _ in row)})", row
                )
        conn.execute("UPDATE sqlite_sequence SET seq=12 WHERE name='matter_suggestion'")
        conn.commit()
    return path, fresh


def test_populated_v84_upgrades_without_losing_anything(v84):
    path, fresh = v84
    before = _dump(path)
    assert len(before["matter_suggestion"]) == 3 and len(before["matter_intake"]) == 3

    SyncStore(str(path))

    assert _dump(path) == before
    assert _rows(path, "SELECT value FROM sync_state WHERE key='db_version'") == [
        (str(SyncStore.DB_VERSION),)
    ]
    assert _rows(path, "SELECT DISTINCT builtin FROM matter") == [(None,)]
    assert _rows(path, "PRAGMA foreign_key_check") == []
    # 索引和新库一样, 没有剩下的中间表。
    assert _schema(path) == fresh
    targets = {
        (row[2], row[3], row[6]) for row in _rows(path, "PRAGMA foreign_key_list(matter_intake)")
    }
    assert targets == {
        ("matter", "matter_id", "SET NULL"),
        ("matter_suggestion", "suggestion_id", "SET NULL"),
    }


def test_new_values_are_accepted_and_ids_never_go_back(v84):
    path, _ = v84
    SyncStore(str(path))
    with sqlite3.connect(path) as conn:
        conn.execute("PRAGMA foreign_keys = ON")
        new_id = conn.execute(
            """INSERT INTO matter_suggestion
                 (kind, found_by, title, new_matter_title, source_kind, dedupe_key,
                  matter_id, created_at, updated_at)
               SELECT 'organize', 'triage', '归成一个事项', '秋季展会', 'calendar', 'o', id, 1, 1
                 FROM matter LIMIT 1"""
        ).lastrowid
        assert new_id == 13
        conn.execute(
            """INSERT INTO matter_intake
                 (source_kind, source_ref, dedupe_key, occurred_at, created_at, updated_at)
               VALUES ('calendar', 'uid', 'calendar:uid', 1, 1, 1)"""
        )


def test_only_one_inbox_row_can_exist(v84):
    path, _ = v84
    SyncStore(str(path))
    insert = (
        "INSERT INTO matter (public_id, title, builtin, created_at, updated_at) "
        "VALUES (?, 'x', ?, 1, 1)"
    )
    with sqlite3.connect(path) as conn:
        conn.execute(insert, ("MAT-9001", "inbox"))
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(insert, ("MAT-9002", "inbox"))
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(insert, ("MAT-9003", "archive"))


def test_v85_replays_without_side_effects(v84):
    path, _ = v84
    SyncStore(str(path))
    before, schema = _dump(path), _schema(path)
    for _ in range(2):
        with sqlite3.connect(path) as conn:
            conn.execute("UPDATE sync_state SET value='84' WHERE key='db_version'")
        _INITIALIZED_DBS.clear()
        SyncStore(str(path))
        assert _dump(path) == before
        assert _schema(path) == schema
    assert _rows(path, "SELECT seq FROM sqlite_sequence WHERE name='matter_suggestion'") == [(12,)]


def test_failure_in_the_middle_leaves_the_v84_database_untouched(v84, monkeypatch):
    path, _ = v84
    before, schema = _dump(path), _schema(path)
    with monkeypatch.context() as patch:
        # 两张表已经换过、旧表已经删掉之后才失败。
        patch.setattr(
            migrations, "PROACTIVE_INDEX_DDLS", (*PROACTIVE_INDEX_DDLS, "CREATE INDEX broken")
        )
        with pytest.raises(SyncStoreMigrationError, match="v85"):
            SyncStore(str(path))
    assert _dump(path) == before
    assert _schema(path) == schema
    assert "builtin" not in {row[1] for row in _rows(path, "PRAGMA table_info(matter)")}
    assert _rows(path, "SELECT value FROM sync_state WHERE key='db_version'") == [("84",)]

    _INITIALIZED_DBS.clear()
    SyncStore(str(path))
    assert _dump(path) == before
