"""v79 —— matter_step 行动项运行的步骤 (事项重构阶段 1B)。

新库满梯子后表和两个索引在; v78 老库原地升级能补上, 连开两次幂等; 按回退说明
`DROP TABLE matter_step` 回到 v78 后, 不碰这张表的事项流程照常工作。
全程 tmp_path 建库, 不碰 userData / 仓库 data/ 的真实库。
"""

from __future__ import annotations

import sqlite3

import pytest

from src.mail.sync_store import SyncStore, _INITIALIZED_DBS
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.sync.async_jobs import AsyncJobRepository

EXPECTED_COLUMNS = {
    "id", "matter_id", "item_id", "dispatch_id", "job_id", "call_id", "tool_name",
    "caption", "state", "start_seq", "end_seq", "started_at", "ended_at",
    "duration_ms", "created_at",
    # v81 在表尾加的三列（规范 DDL 带上，新库和从 v78 升上来的库都有）。
    "plan_step_id", "parent_call_id", "live",
}
# idx_matter_step_plan 是 v81 建的。
EXPECTED_INDEXES = {"uq_matter_step_call", "idx_matter_step_round", "idx_matter_step_plan"}


def _columns(path) -> set:
    with sqlite3.connect(path) as conn:
        return {row[1] for row in conn.execute("PRAGMA table_info(matter_step)")}


def _indexes(path) -> set:
    with sqlite3.connect(path) as conn:
        return {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='matter_step' "
                "AND name NOT LIKE 'sqlite_autoindex%'"
            )
        }


def _version(path) -> int:
    with sqlite3.connect(path) as conn:
        return int(
            conn.execute("SELECT value FROM sync_state WHERE key='db_version'").fetchone()[0]
        )


def _roll_back_to_v78(path) -> None:
    with sqlite3.connect(path) as conn:
        conn.execute("DROP TABLE matter_step")
        conn.execute("UPDATE sync_state SET value='78' WHERE key='db_version'")
        conn.commit()
    _INITIALIZED_DBS.clear()


def test_v79_fresh_database_has_matter_step(tmp_path):
    path = tmp_path / "sync.db"
    store = SyncStore(str(path))
    assert store.DB_VERSION >= 79
    assert _version(path) == SyncStore.DB_VERSION
    assert _columns(path) == EXPECTED_COLUMNS
    assert _indexes(path) == EXPECTED_INDEXES
    with sqlite3.connect(path) as conn:
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "INSERT INTO matter_step (matter_id, job_id, call_id, tool_name, state, "
                "start_seq, started_at, created_at) VALUES (1, 1, 'c', 't', 'stopped', 1, 1, 1)"
            )


def test_v78_upgrades_in_place_and_replays_idempotently(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    _roll_back_to_v78(path)
    assert _columns(path) == set()

    SyncStore(str(path))
    SyncStore(str(path))

    assert _columns(path) == EXPECTED_COLUMNS
    assert _indexes(path) == EXPECTED_INDEXES
    assert _version(path) == SyncStore.DB_VERSION


def test_after_rollback_drop_the_dispatch_flow_still_works(tmp_path):
    """回退说明: v78 的代码不读不写这张表。删表后派发、认领、交付这条不经步骤表的
    路径照常走通 (这里用当前代码走 v78 已有的流程来模拟, 没法真的跑旧版本)。"""
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    _roll_back_to_v78(path)

    service = MatterRunService(MatterRepository(path))
    matter = service.create_matter({"title": "x"}, idempotency_key="m", source="desktop_ui")
    pid = matter["matter"]["public_id"]
    item = service.create_item(
        pid, {"kind": "action", "title": "y"},
        expected_version=matter["version"], idempotency_key="i", source="desktop_ui",
    )
    dispatch = service.dispatch_item(
        pid,
        int(item["item"]["id"]),
        profile="propose_only",
        idempotency_key="d",
        source="desktop_ui",
    )["dispatch"]
    job = AsyncJobRepository(str(path)).claim_next(types=AsyncJobRepository.AGENT_JOB_TYPES)
    assert service.mark_dispatch_started(int(dispatch["id"]), async_job_id=job.job_id) == "started"
    result = service.report_item_dispatch(pid, int(dispatch["id"]), {"summary": "done"})

    assert result["state"] == "proposed"
    assert _columns(path) == set()
