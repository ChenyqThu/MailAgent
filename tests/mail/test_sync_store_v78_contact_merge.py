"""v78 —— contact_merge 合并记录表 (撤销联系人合并)。

新库满梯子后表在、列集合逐字相等; v77 老库升级能补上, 连开两次 SyncStore 幂等。
全程 tmp_path 建库, 不碰 userData / 仓库 data/ 的真实库。
"""

from __future__ import annotations

import sqlite3

import pytest

from src.mail.sync_store import SyncStore, _INITIALIZED_DBS

EXPECTED_COLUMNS = {
    "id", "winner_id", "loser_id", "snapshot_json", "merged_at", "undone_at",
}


def _columns(path) -> set:
    with sqlite3.connect(path) as conn:
        return {row[1] for row in conn.execute("PRAGMA table_info(contact_merge)")}


def _version(path) -> int:
    with sqlite3.connect(path) as conn:
        return int(
            conn.execute(
                "SELECT value FROM sync_state WHERE key='db_version'"
            ).fetchone()[0]
        )


def test_v78_fresh_database_has_contact_merge_table(tmp_path):
    path = tmp_path / "sync.db"
    store = SyncStore(str(path))
    assert store.DB_VERSION >= 78
    assert _columns(path) == EXPECTED_COLUMNS
    assert _version(path) == SyncStore.DB_VERSION
    with sqlite3.connect(path) as conn:
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "INSERT INTO contact_merge (winner_id, loser_id, snapshot_json, merged_at) "
                "VALUES (1, 2, 'not json', 1)"
            )


def test_v77_to_v78_replay_and_idempotency(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    with sqlite3.connect(path) as conn:
        conn.execute("DROP TABLE contact_merge")
        conn.execute("UPDATE sync_state SET value='77' WHERE key='db_version'")
        conn.commit()
    _INITIALIZED_DBS.clear()
    assert _columns(path) == set()

    SyncStore(str(path))
    SyncStore(str(path))
    assert _columns(path) == EXPECTED_COLUMNS
    assert _version(path) == SyncStore.DB_VERSION
