"""v77 —— email_scheduled_send 延迟发送队列表 (撤销发送)。

盯三件事:
① 新库满梯子后表在, 列集合逐字相等, 到期查询的索引在;
② status 只接受五个状态值 (CHECK);
③ v76 老库升级能补上, 连开两次 SyncStore 幂等, 版本推进到 `SyncStore.DB_VERSION`。

全程 tmp_path 建库, 不碰 userData / 仓库 data/ 的真实库。
"""

from __future__ import annotations

import sqlite3

import pytest

from src.mail.sync_store import SyncStore, _INITIALIZED_DBS

EXPECTED_COLUMNS = {
    "schedule_id",
    "internal_id",
    "request_json",
    "send_at",
    "status",
    "result_json",
    "error_code",
    "error_message",
    "created_at",
    "updated_at",
    # v82 在表尾加的三列（新库和从 v76 升上来的库都由 v82 块补上）。
    "release_basis",
    "release_hit_id",
    "cancel_reason",
}


def _columns(path) -> set:
    with sqlite3.connect(path) as conn:
        return {
            row[1] for row in conn.execute("PRAGMA table_info(email_scheduled_send)")
        }


def _indexes(path) -> set:
    with sqlite3.connect(path) as conn:
        return {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='index' "
                "AND tbl_name='email_scheduled_send' AND name NOT LIKE 'sqlite_%'"
            )
        }


def _version(path) -> int:
    with sqlite3.connect(path) as conn:
        return int(
            conn.execute(
                "SELECT value FROM sync_state WHERE key='db_version'"
            ).fetchone()[0]
        )


def test_v77_fresh_database_has_scheduled_send_table(tmp_path):
    path = tmp_path / "sync.db"
    store = SyncStore(str(path))
    assert store.DB_VERSION >= 77
    assert _columns(path) == EXPECTED_COLUMNS
    assert "idx_email_scheduled_send_due" in _indexes(path)
    assert _version(path) == SyncStore.DB_VERSION


def test_v77_status_check_rejects_unknown_value(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    insert = (
        "INSERT INTO email_scheduled_send "
        "(schedule_id, internal_id, request_json, send_at, status, created_at, updated_at) "
        "VALUES (?, 1, '{}', 1000, ?, 1000, 1000)"
    )
    with sqlite3.connect(path) as conn:
        for i, status in enumerate(
            ("pending", "sending", "sent", "failed", "cancelled")
        ):
            conn.execute(insert, (f"id-{i}", status))
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(insert, ("id-bad", "queued"))


def test_v76_to_v77_replay_and_idempotency(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    with sqlite3.connect(path) as conn:
        conn.execute("DROP TABLE email_scheduled_send")
        conn.execute("UPDATE sync_state SET value='76' WHERE key='db_version'")
        conn.commit()
    _INITIALIZED_DBS.clear()
    assert _columns(path) == set()

    SyncStore(str(path))
    SyncStore(str(path))
    assert _columns(path) == EXPECTED_COLUMNS
    assert "idx_email_scheduled_send_due" in _indexes(path)
    assert _version(path) == SyncStore.DB_VERSION
