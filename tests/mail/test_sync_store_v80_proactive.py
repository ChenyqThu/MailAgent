"""v80 —— 主动发现与节律 (事项重构阶段 2): matter_intake / matter_suggestion / proactive_run
三张表 + matter_item.found_by。

新库满梯子后三张表、索引和新列都在; 带存量行动项的 v79 库原地升级能补上且不回填, 连开
两次幂等; 三张表的 CHECK 拒绝非法值; 按回退说明删掉三张表后, 不碰它们的事项流程照常。
全程 tmp_path 建库, 不碰 userData / 仓库 data/ 的真实库。
"""

from __future__ import annotations

import re
import sqlite3
from pathlib import Path

import pytest

from src.mail.sync_store import SyncStore, _INITIALIZED_DBS
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.matters.service import MatterService
from src.sync.async_jobs import AsyncJobRepository

ROOT = Path(__file__).resolve().parents[2]
NEW_TABLES = ("matter_intake", "matter_suggestion", "proactive_run")
EXPECTED_COLUMNS = {
    "matter_suggestion": {
        "id", "kind", "state", "found_by", "matter_id", "title", "why", "next_step",
        "new_matter_title", "urgency", "proposed_owner", "confidence", "closes_on_reply",
        "source_kind",
        "source_resource_json", "dedupe_key", "intake_count", "later_until", "notified_at",
        "started_owner", "started_item_id", "started_matter_id", "started_dispatch_id",
        "resolved_at", "created_at", "updated_at",
    },
    "matter_intake": {
        "id", "source_kind", "source_ref", "dedupe_key", "thread_key", "occurred_at",
        "facts_json", "state", "fast_lane", "rule_code", "verdict", "verdict_by",
        "downgrade_code", "matter_id", "suggestion_id", "urgency", "attempts", "last_run_id",
        "corrected_to", "corrected_at", "created_at", "updated_at", "decided_at",
    },
    "proactive_run": {
        "id", "kind", "local_day", "slot_key", "status", "reason", "model",
        "counts_toward_budget", "input_tokens", "output_tokens", "cache_read_tokens",
        "cache_write_tokens", "cost_usd", "cost_source", "intake_count", "output_json",
        "watermark_json", "error_code", "started_at", "finished_at", "seen_at",
    },
}
EXPECTED_INDEXES = {
    "uq_matter_suggestion_open_dedupe", "idx_matter_suggestion_open",
    "idx_matter_suggestion_matter", "idx_matter_suggestion_dedupe_recent",
    "idx_matter_intake_queue", "idx_matter_intake_suggestion", "idx_matter_intake_corrected",
    "idx_matter_intake_created", "uq_proactive_run_slot", "idx_proactive_run_day",
    "idx_proactive_run_kind_time",
}
NOW = 1_800_000_000_000


def _columns(path, table: str) -> set:
    with sqlite3.connect(path) as conn:
        return {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}


def _indexes(path) -> set:
    with sqlite3.connect(path) as conn:
        return {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='index' "
                f"AND tbl_name IN ({','.join('?' for _ in NEW_TABLES)}) "
                "AND name NOT LIKE 'sqlite_autoindex%'",
                NEW_TABLES,
            )
        }


def _version(path) -> int:
    with sqlite3.connect(path) as conn:
        return int(
            conn.execute("SELECT value FROM sync_state WHERE key='db_version'").fetchone()[0]
        )


def _set_version(path, version: int) -> None:
    with sqlite3.connect(path) as conn:
        conn.execute("UPDATE sync_state SET value=? WHERE key='db_version'", (str(version),))
        conn.commit()
    _INITIALIZED_DBS.clear()


def _drop_new_tables(conn: sqlite3.Connection) -> None:
    for table in NEW_TABLES:
        conn.execute(f"DROP TABLE {table}")


def _roll_back_to_v79(path) -> None:
    """回到 v79 的形状: 没有三张表, matter_item 没有 found_by (本机 SQLite 支持 DROP COLUMN)。"""
    with sqlite3.connect(path) as conn:
        _drop_new_tables(conn)
        conn.execute("ALTER TABLE matter_item DROP COLUMN found_by")
        conn.commit()
    _set_version(path, 79)


def _seed_item(path, *, owner_kind: str | None = None) -> tuple[str, int]:
    service = MatterService(MatterRepository(path), clock_ms=lambda: NOW)
    matter = service.create_matter(
        {"title": "供应商比价"}, idempotency_key="m", source="desktop_ui"
    )
    public_id = matter["matter"]["public_id"]
    data = {"kind": "action", "title": "整理报价单"}
    if owner_kind:
        data["owner_kind"] = owner_kind
    item = service.create_item(
        public_id, data, expected_version=matter["version"], idempotency_key="i",
        source="desktop_ui",
    )
    return public_id, int(item["item"]["id"])


def test_v80_fresh_database_has_tables_indexes_and_found_by(tmp_path):
    path = tmp_path / "sync.db"
    store = SyncStore(str(path))
    assert store.DB_VERSION >= 80
    assert _version(path) == SyncStore.DB_VERSION
    for table, columns in EXPECTED_COLUMNS.items():
        assert _columns(path, table) == columns, table
    assert _indexes(path) == EXPECTED_INDEXES
    assert "found_by" in _columns(path, "matter_item")


def test_v79_with_items_upgrades_in_place_without_backfill(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    public_id, item_id = _seed_item(path, owner_kind="user")
    _roll_back_to_v79(path)
    assert "found_by" not in _columns(path, "matter_item")
    assert _columns(path, "matter_intake") == set()

    SyncStore(str(path))

    assert _version(path) == SyncStore.DB_VERSION
    for table, columns in EXPECTED_COLUMNS.items():
        assert _columns(path, table) == columns, table
    assert _indexes(path) == EXPECTED_INDEXES
    with sqlite3.connect(path) as conn:
        row = conn.execute(
            "SELECT found_by, owner_kind, title FROM matter_item WHERE id=?", (item_id,)
        ).fetchone()
    assert row == (None, "user", "整理报价单")


def test_v80_block_replays_idempotently(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    _seed_item(path)
    with sqlite3.connect(path) as conn:
        conn.execute(
            "INSERT INTO proactive_run (kind, local_day, status, started_at) "
            "VALUES ('triage', '2026-12-21', 'ok', 1)"
        )
        conn.commit()
    _set_version(path, 79)

    SyncStore(str(path))
    SyncStore(str(path))

    assert _version(path) == SyncStore.DB_VERSION
    for table, columns in EXPECTED_COLUMNS.items():
        assert _columns(path, table) == columns, table
    assert _indexes(path) == EXPECTED_INDEXES
    with sqlite3.connect(path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM proactive_run").fetchone()[0] == 1


@pytest.fixture
def db(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    public_id, item_id = _seed_item(path)
    conn = sqlite3.connect(path)
    conn.execute("PRAGMA foreign_keys = ON")
    matter_id = conn.execute("SELECT id FROM matter WHERE public_id=?", (public_id,)).fetchone()[0]
    yield conn, matter_id
    conn.close()


def _suggestion(**overrides) -> dict:
    values = {
        "kind": "task", "found_by": "triage", "matter_id": None, "title": "回复报价",
        "source_kind": "email", "dedupe_key": "k", "created_at": 1, "updated_at": 1,
    }
    values.update(overrides)
    return values


def _insert(conn, table: str, values: dict) -> None:
    columns = ", ".join(values)
    marks = ", ".join("?" for _ in values)
    conn.execute(f"INSERT INTO {table} ({columns}) VALUES ({marks})", tuple(values.values()))


@pytest.mark.parametrize(
    "overrides",
    [
        {"kind": "subtask"},
        {"state": "snoozed"},
        {"found_by": "manual"},
        {"matter_id": None},  # task 必须有所属事项
        {"kind": "matter", "matter_id": None, "new_matter_title": None},
        {"state": "later", "later_until": None},
        {"title": "   "},
        {"title": "x" * 201},
        {"why": "x" * 401},
        {"next_step": "x" * 241},
        {"urgency": "asap"},
        {"proposed_owner": "team"},
        {"confidence": 1.5},
        {"source_kind": "slack"},
        {"source_resource_json": "{not json"},
        {"intake_count": -1},
        {"started_owner": "user"},
    ],
)
def test_matter_suggestion_checks_reject_invalid_values(db, overrides):
    conn, matter_id = db
    values = _suggestion(matter_id=matter_id)
    values.update(overrides)
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "matter_suggestion", values)


def test_matter_suggestion_accepts_a_valid_row_and_open_dedupe_is_unique(db):
    conn, matter_id = db
    _insert(conn, "matter_suggestion", _suggestion(matter_id=matter_id))
    _insert(
        conn, "matter_suggestion",
        _suggestion(kind="matter", new_matter_title="新事项", dedupe_key="k2"),
    )
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "matter_suggestion", _suggestion(matter_id=matter_id))
    # 终态行不占开放态的唯一键。
    conn.execute("UPDATE matter_suggestion SET state='declined', resolved_at=2 WHERE dedupe_key='k'")
    _insert(conn, "matter_suggestion", _suggestion(matter_id=matter_id))


def _intake(**overrides) -> dict:
    values = {
        "source_kind": "email", "source_ref": "101", "dedupe_key": "email:101",
        "occurred_at": 1, "created_at": 1, "updated_at": 1,
    }
    values.update(overrides)
    return values


@pytest.mark.parametrize(
    "overrides",
    [
        {"source_kind": "slack"},
        {"source_ref": ""},
        {"source_ref": "x" * 513},
        {"facts_json": "{oops"},
        {"state": "triaged"},
        {"state": "done"},  # done 必须带判定
        {"state": "done", "verdict": "ignore"},  # 也必须带判定来源
        {"fast_lane": 2},
        {"verdict": "archive"},
        {"verdict_by": "user"},
        {"urgency": "asap"},
        {"attempts": -1},
        {"corrected_to": "reopened"},
    ],
)
def test_matter_intake_checks_reject_invalid_values(db, overrides):
    conn, _ = db
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "matter_intake", _intake(**overrides))


def test_matter_intake_dedupe_key_is_unique(db):
    conn, _ = db
    _insert(conn, "matter_intake", _intake(state="done", verdict="ignore", verdict_by="rule"))
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "matter_intake", _intake())


def _run(**overrides) -> dict:
    values = {"kind": "triage", "local_day": "2026-12-21", "status": "ok", "started_at": 1}
    values.update(overrides)
    return values


@pytest.mark.parametrize(
    "overrides",
    [
        {"kind": "digest"},
        {"local_day": "2026-1-1"},
        {"status": "done"},
        {"status": "skipped"},  # skipped / blocked 必须写原因
        {"status": "blocked", "reason": None},
        {"status": "skipped", "reason": "tired"},
        {"counts_toward_budget": 2},
        {"cost_usd": -0.01},
        {"cost_source": "guess"},
        {"output_json": "{oops"},
        {"watermark_json": "{oops"},
    ],
)
def test_proactive_run_checks_reject_invalid_values(db, overrides):
    conn, _ = db
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "proactive_run", _run(**overrides))


def test_proactive_run_slot_key_is_unique(db):
    conn, _ = db
    _insert(conn, "proactive_run", _run(kind="brief", slot_key="brief:2026-12-21"))
    _insert(conn, "proactive_run", _run(status="blocked", reason="budget"))
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "proactive_run", _run(kind="brief", slot_key="brief:2026-12-21"))


def test_both_matter_tables_fall_under_the_matter_write_gate():
    """写入闸从建表文件里抽 `CREATE TABLE IF NOT EXISTS matter*` —— 新表必须被它看见。"""
    tables = re.findall(
        r"CREATE TABLE IF NOT EXISTS (\w+)",
        (ROOT / "src/mail/sync_store_schema.py").read_text(),
    )
    assert {"matter_intake", "matter_suggestion"} <= set(tables)


def test_after_rollback_drop_the_existing_matter_flows_still_work(tmp_path):
    """回退说明: v79 的代码不读不写三张表。删表后 (found_by 列留着) 用当前代码走一遍
    v79 已有的流程来模拟: 建事项、建 / 改行动项、派发认领交付、拒绝一条资料建议。"""
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    with sqlite3.connect(path) as conn:
        _drop_new_tables(conn)
        conn.commit()

    service = MatterRunService(MatterRepository(path))
    matter = service.create_matter({"title": "x"}, idempotency_key="m", source="desktop_ui")
    pid = matter["matter"]["public_id"]
    item = service.create_item(
        pid, {"kind": "action", "title": "y"},
        expected_version=matter["version"], idempotency_key="i", source="desktop_ui",
    )
    item_id = int(item["item"]["id"])
    updated = service.update_item(
        pid, item_id, {"title": "y2", "owner_kind": "agent"},
        expected_version=item["version"], idempotency_key="u", source="desktop_ui",
    )
    assert updated["item"]["found_by"] is None
    assert updated["item"]["owner_kind"] == "agent"
    dispatch = service.dispatch_item(
        pid, item_id, profile="propose_only", idempotency_key="d", source="desktop_ui"
    )["dispatch"]
    job = AsyncJobRepository(str(path)).claim_next(types=AsyncJobRepository.AGENT_JOB_TYPES)
    assert service.mark_dispatch_started(int(dispatch["id"]), async_job_id=job.job_id) == "started"
    result = service.report_item_dispatch(pid, int(dispatch["id"]), {"summary": "done"})
    assert result["state"] == "proposed"

    proposed = service.propose_calendar_event_resource(
        pid, ical_uid="uid-1@example.test", title="周会", recurrence_id=None,
        occurrence_start_ms=None, occurrence_end_ms=None,
        matched_emails=["amy@example.test"],
    )
    assert proposed["status"] == "proposed"
    version = service.get_matter(pid)["matter"]["version"]
    service.reject_resource_suggestion(
        pid, proposed["resource_id"], expected_version=version,
        idempotency_key="r", source="desktop_ui",
    )
    assert _columns(path, "matter_intake") == set()
