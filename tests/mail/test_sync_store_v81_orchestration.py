"""v81 —— 编排 (事项重构阶段 3): matter_plan_step / matter_item_dep / agent_job_cost 三张表,
matter_item_dispatch 加五列, matter_step 加三列。

新库满梯子后三张表、索引和八列都在; 带存量派发和调用行的 v80 库原地升级, 新列取缺省、
列定义和新库一字不差; v81 块连跑幂等; 三张表和八列的 CHECK 拒绝非法值; 库里没有派发表、
步骤表时跳过加列; 按回退说明删掉三张表和八列之后, 当前代码对派发和步骤的读写照常。
全程 tmp_path 建库, 不碰 userData / 仓库 data/ 的真实库。
"""

from __future__ import annotations

import sqlite3

import pytest

from src.mail.sync_store import SyncStore, _INITIALIZED_DBS
from src.mail.sync_store_schema import (
    MATTER_ITEM_DISPATCH_TABLE_DDLS,
    MATTER_ITEM_DISPATCH_V81_COLUMNS,
    MATTER_STEP_TABLE_DDLS,
    MATTER_STEP_V81_COLUMNS,
)
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.matters.run_steps import list_run_steps, record_step
from src.sync.async_jobs import AsyncJobRepository

NEW_TABLES = ("matter_plan_step", "matter_item_dep", "agent_job_cost")
EXPECTED_COLUMNS = {
    "matter_plan_step": {
        "id", "matter_id", "dispatch_id", "step_key", "title", "position", "state", "note",
        "side_effect", "created_job_id", "updated_job_id", "started_at", "ended_at",
        "created_at", "updated_at",
    },
    "matter_item_dep": {
        "id", "matter_id", "item_id", "depends_on_item_id", "created_by_kind",
        "created_by_id", "created_at", "deleted_at",
    },
    "agent_job_cost": {
        "id", "job_id", "matter_id", "dispatch_id", "local_day", "model", "cost_usd",
        "cost_source", "created_at",
    },
}
DISPATCH_NEW = ("budget_usd", "plan_goal", "plan_rev", "step_seq", "step_seq_job_id")
STEP_NEW = ("plan_step_id", "parent_call_id", "live")
EXPECTED_INDEXES = {
    "uq_matter_plan_step_key", "idx_matter_plan_step_order", "uq_matter_item_dep_live",
    "idx_matter_item_dep_upstream", "idx_matter_item_dep_matter", "idx_agent_job_cost_day",
    "idx_agent_job_cost_dispatch", "idx_matter_step_plan",
}
NOW = 1_800_000_000_000


def _columns(path, table: str) -> set:
    with sqlite3.connect(path) as conn:
        return {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}


def _table_info(path, table: str) -> list:
    with sqlite3.connect(path) as conn:
        return conn.execute(f"PRAGMA table_info({table})").fetchall()


def _table_sql(path, table: str) -> str:
    with sqlite3.connect(path) as conn:
        return conn.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (table,)
        ).fetchone()[0]


def _indexes(path) -> set:
    with sqlite3.connect(path) as conn:
        return {
            row[0]
            for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='index' AND name IN "
                f"({','.join('?' for _ in EXPECTED_INDEXES)})",
                tuple(EXPECTED_INDEXES),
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


def _drop_v81(conn: sqlite3.Connection) -> None:
    """回退说明里的清理: 删三张表; 八列按 SQLite 3.35+ 的 DROP COLUMN 去掉 (先删建在
    plan_step_id 上的索引, 有索引的列删不掉)。"""
    for table in NEW_TABLES:
        conn.execute(f"DROP TABLE {table}")
    conn.execute("DROP INDEX idx_matter_step_plan")
    for column in DISPATCH_NEW:
        conn.execute(f"ALTER TABLE matter_item_dispatch DROP COLUMN {column}")
    for column in STEP_NEW:
        conn.execute(f"ALTER TABLE matter_step DROP COLUMN {column}")


def _seed_running_dispatch(path) -> dict:
    """建事项、行动项、派发, 认领并开始, 记一次调用的开始。返回各编号。"""
    service = MatterRunService(MatterRepository(path), clock_ms=lambda: NOW)
    matter = service.create_matter({"title": "供应商比价"}, idempotency_key="m", source="desktop_ui")
    pid = matter["matter"]["public_id"]
    item = service.create_item(
        pid, {"kind": "action", "title": "整理报价单"},
        expected_version=matter["version"], idempotency_key="i", source="desktop_ui",
    )
    item_id = int(item["item"]["id"])
    dispatch_id = int(
        service.dispatch_item(pid, item_id, idempotency_key="d", source="desktop_ui")[
            "dispatch"
        ]["id"]
    )
    job = AsyncJobRepository(str(path)).claim_next(types=AsyncJobRepository.AGENT_JOB_TYPES)
    assert service.mark_dispatch_started(dispatch_id, async_job_id=job.job_id)
    record_step(
        service, pid, dispatch_id,
        {"phase": "start", "job_id": job.job_id, "call_id": "c1", "tool_name": "web_search",
         "caption": "查报价"},
    )
    return {
        "service": service, "pid": pid, "item_id": item_id, "dispatch_id": dispatch_id,
        "job_id": job.job_id,
    }


def test_v81_fresh_database_has_tables_indexes_and_columns(tmp_path):
    path = tmp_path / "sync.db"
    store = SyncStore(str(path))
    assert store.DB_VERSION == 81
    assert _version(path) == 81
    for table, columns in EXPECTED_COLUMNS.items():
        assert _columns(path, table) == columns, table
    assert set(DISPATCH_NEW) <= _columns(path, "matter_item_dispatch")
    assert set(STEP_NEW) <= _columns(path, "matter_step")
    assert _indexes(path) == EXPECTED_INDEXES
    # 新库的八列来自 v71 / v79 块的规范建表语句, 不是 v81 块补 ALTER 出来的:
    # 库里存的建表语句就是规范 DDL 原文。
    for table, ddl in (
        ("matter_item_dispatch", MATTER_ITEM_DISPATCH_TABLE_DDLS[0]),
        ("matter_step", MATTER_STEP_TABLE_DDLS[0]),
    ):
        assert _table_sql(path, table) == ddl.replace(
            "CREATE TABLE IF NOT EXISTS", "CREATE TABLE"
        ), table


def test_v80_with_dispatch_and_steps_upgrades_in_place_with_defaults(tmp_path):
    fresh = tmp_path / "fresh.db"
    SyncStore(str(fresh))

    path = tmp_path / "sync.db"
    SyncStore(str(path))
    ids = _seed_running_dispatch(path)
    with sqlite3.connect(path) as conn:
        _drop_v81(conn)
        conn.commit()
    _set_version(path, 80)
    assert _columns(path, "matter_plan_step") == set()
    assert not set(DISPATCH_NEW) & _columns(path, "matter_item_dispatch")

    SyncStore(str(path))

    assert _version(path) == 81
    for table, columns in EXPECTED_COLUMNS.items():
        assert _columns(path, table) == columns, table
    assert _indexes(path) == EXPECTED_INDEXES
    # 老库 ALTER 出来的列和新库建表带的列一模一样 (名字、类型、NOT NULL、缺省、顺序),
    # 列定义原文 (含 CHECK) 也都在建表语句里。
    for table, columns in (
        ("matter_item_dispatch", MATTER_ITEM_DISPATCH_V81_COLUMNS),
        ("matter_step", MATTER_STEP_V81_COLUMNS),
    ):
        assert _table_info(path, table) == _table_info(fresh, table), table
        for name, definition in columns:
            assert f"{name} {definition}" in _table_sql(path, table), (table, name)
            assert f"{name} {definition}" in _table_sql(fresh, table), (table, name)
    # 存量行原样保留, 新列取缺省, 不回填。
    with sqlite3.connect(path) as conn:
        dispatch = conn.execute(
            f"SELECT state, async_job_id, {', '.join(DISPATCH_NEW)} "
            "FROM matter_item_dispatch WHERE id=?",
            (ids["dispatch_id"],),
        ).fetchone()
        step = conn.execute(
            f"SELECT call_id, state, {', '.join(STEP_NEW)} FROM matter_step WHERE job_id=?",
            (ids["job_id"],),
        ).fetchone()
    assert dispatch == ("running", ids["job_id"], None, None, 0, 0, None)
    assert step == ("c1", "running", None, None, None)


def test_v81_block_replays_idempotently(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    ids = _seed_running_dispatch(path)
    with sqlite3.connect(path) as conn:
        conn.execute(
            "INSERT INTO agent_job_cost (job_id, matter_id, dispatch_id, local_day, cost_usd, "
            "cost_source, created_at) VALUES (?, 1, ?, '2026-12-21', 0.25, 'catalog', 1)",
            (ids["job_id"], ids["dispatch_id"]),
        )
        conn.commit()
    _set_version(path, 80)

    SyncStore(str(path))
    _set_version(path, 80)
    SyncStore(str(path))

    assert _version(path) == 81
    for table, columns in EXPECTED_COLUMNS.items():
        assert _columns(path, table) == columns, table
    assert _indexes(path) == EXPECTED_INDEXES
    with sqlite3.connect(path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM agent_job_cost").fetchone()[0] == 1


def test_missing_dispatch_and_step_tables_skip_the_column_adds(tmp_path):
    """只有邮件表的最小库 (同 v80 的跳过写法): 没有派发表、步骤表时不加列也不建步骤表上的
    索引, 三张新表照样建出来。"""
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    with sqlite3.connect(path) as conn:
        for table in (*NEW_TABLES, "matter_step", "matter_item_dispatch"):
            conn.execute(f"DROP TABLE {table}")
        conn.commit()
    _set_version(path, 80)

    SyncStore(str(path))

    assert _version(path) == 81
    assert _columns(path, "matter_item_dispatch") == set()
    assert _columns(path, "matter_step") == set()
    for table, columns in EXPECTED_COLUMNS.items():
        assert _columns(path, table) == columns, table
    assert _indexes(path) == EXPECTED_INDEXES - {"idx_matter_step_plan"}


@pytest.fixture
def db(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    ids = _seed_running_dispatch(path)
    service = ids["service"]
    second = service.create_item(
        ids["pid"], {"kind": "action", "title": "发比价邮件"},
        expected_version=service.get_matter(ids["pid"])["matter"]["version"],
        idempotency_key="i2", source="desktop_ui",
    )
    ids["item2_id"] = int(second["item"]["id"])
    conn = sqlite3.connect(path)
    conn.execute("PRAGMA foreign_keys = ON")
    ids["matter_id"] = conn.execute(
        "SELECT id FROM matter WHERE public_id=?", (ids["pid"],)
    ).fetchone()[0]
    yield conn, ids
    conn.close()


def _insert(conn, table: str, values: dict) -> None:
    columns = ", ".join(values)
    marks = ", ".join("?" for _ in values)
    conn.execute(f"INSERT INTO {table} ({columns}) VALUES ({marks})", tuple(values.values()))


def _plan_step(ids, **overrides) -> dict:
    values = {
        "matter_id": ids["matter_id"], "dispatch_id": ids["dispatch_id"], "step_key": "s1",
        "title": "查报价", "position": 0, "state": "pending", "created_job_id": 1,
        "updated_job_id": 1, "created_at": 1, "updated_at": 1,
    }
    values.update(overrides)
    return values


@pytest.mark.parametrize(
    "overrides",
    [
        {"state": "in_progress"},  # 模型的说法, 不是存的状态
        {"state": "failed"},
        {"step_key": ""},
        {"step_key": "k" * 65},
        {"title": "   "},
        {"title": "x" * 121},
        {"note": "x" * 301},
        {"position": -1},
        {"side_effect": 2},
        {"dispatch_id": 999_999},  # 外键
    ],
)
def test_matter_plan_step_checks_reject_invalid_values(db, overrides):
    conn, ids = db
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "matter_plan_step", _plan_step(ids, **overrides))


def test_matter_plan_step_accepts_limits_and_step_key_is_unique_per_dispatch(db):
    conn, ids = db
    for state in ("pending", "running", "done", "blocked", "unavailable", "dropped"):
        _insert(
            conn, "matter_plan_step",
            _plan_step(ids, step_key=f"k-{state}", state=state, title="x" * 120, note="y" * 300),
        )
    _insert(conn, "matter_plan_step", _plan_step(ids, step_key="k" * 64))
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "matter_plan_step", _plan_step(ids, step_key="k-done"))


def _dep(ids, **overrides) -> dict:
    values = {
        "matter_id": ids["matter_id"], "item_id": ids["item2_id"],
        "depends_on_item_id": ids["item_id"], "created_by_kind": "user", "created_at": 1,
    }
    values.update(overrides)
    return values


@pytest.mark.parametrize(
    "overrides",
    [
        {"depends_on_item_id": "self"},
        {"created_by_kind": "mcp"},
        {"depends_on_item_id": 999_999},  # 外键
    ],
)
def test_matter_item_dep_checks_reject_invalid_values(db, overrides):
    conn, ids = db
    if overrides.get("depends_on_item_id") == "self":
        overrides = {"depends_on_item_id": ids["item2_id"]}
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "matter_item_dep", _dep(ids, **overrides))


def test_matter_item_dep_live_pair_is_unique_until_soft_deleted(db):
    conn, ids = db
    _insert(conn, "matter_item_dep", _dep(ids))
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "matter_item_dep", _dep(ids))
    conn.execute("UPDATE matter_item_dep SET deleted_at=2")
    _insert(conn, "matter_item_dep", _dep(ids))


def _cost(**overrides) -> dict:
    values = {
        "job_id": 1, "matter_id": 1, "dispatch_id": 1, "local_day": "2026-12-21",
        "cost_usd": 0.5, "cost_source": "catalog", "created_at": 1,
    }
    values.update(overrides)
    return values


@pytest.mark.parametrize(
    "overrides",
    [
        {"local_day": "2026-1-1"},
        {"cost_usd": -0.01},
        {"cost_usd": None},
        {"cost_source": "gateway"},
        {"cost_source": None},
        {"job_id": None},
    ],
)
def test_agent_job_cost_checks_reject_invalid_values(db, overrides):
    conn, _ = db
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "agent_job_cost", _cost(**overrides))


def test_agent_job_cost_job_id_is_unique_and_has_no_foreign_keys(db):
    conn, _ = db
    # 事项和派发都不存在也能记: 事项删了当天的花费照样算数。
    for job_id, source in enumerate(("catalog", "fallback_rate", "fallback_flat", "unknown"), 10):
        _insert(
            conn, "agent_job_cost",
            _cost(job_id=job_id, matter_id=999, dispatch_id=999, cost_source=source),
        )
    _insert(conn, "agent_job_cost", _cost(cost_usd=0))
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "agent_job_cost", _cost())


@pytest.mark.parametrize(
    "column,value",
    [
        ("budget_usd", 0),
        ("budget_usd", -1),
        ("plan_goal", "x" * 201),
        ("plan_rev", -1),
        ("step_seq", -1),
        ("plan_rev", None),
        ("step_seq", None),
    ],
)
def test_dispatch_new_columns_reject_invalid_values(db, column, value):
    conn, ids = db
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute(
            f"UPDATE matter_item_dispatch SET {column}=? WHERE id=?", (value, ids["dispatch_id"])
        )


def test_dispatch_new_columns_accept_valid_values(db):
    conn, ids = db
    conn.execute(
        "UPDATE matter_item_dispatch SET budget_usd=0.5, plan_goal=?, plan_rev=50, step_seq=7, "
        "step_seq_job_id=? WHERE id=?",
        ("x" * 200, ids["job_id"], ids["dispatch_id"]),
    )


@pytest.mark.parametrize(
    "column,value",
    [
        ("parent_call_id", ""),
        ("parent_call_id", "c" * 129),
        ("live", "screen"),
    ],
)
def test_step_new_columns_reject_invalid_values(db, column, value):
    conn, ids = db
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute(f"UPDATE matter_step SET {column}=? WHERE job_id=?", (value, ids["job_id"]))


def test_step_new_columns_accept_valid_values(db):
    conn, ids = db
    for live in ("browser", "computer"):
        conn.execute(
            "UPDATE matter_step SET plan_step_id=1, parent_call_id=?, live=? WHERE job_id=?",
            ("c" * 128, live, ids["job_id"]),
        )


def test_after_rollback_drop_dispatch_and_step_reads_and_writes_still_work(tmp_path):
    """回退说明: v80 的代码不读不写三张表, 也不认识八列。按说明删掉三张表和八列、版本号
    回到 80 后, 用当前代码走一遍 v80 已有的派发和步骤流程来模拟 (没法真的跑旧版本):
    派发、认领、开始、记调用起止、读步骤快照、交付。"""
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    with sqlite3.connect(path) as conn:
        _drop_v81(conn)
        conn.commit()
    _set_version(path, 80)

    ids = _seed_running_dispatch(path)
    service, pid = ids["service"], ids["pid"]
    record_step(
        service, pid, ids["dispatch_id"],
        {"phase": "end", "job_id": ids["job_id"], "call_id": "c1", "ok": True,
         "duration_ms": 12},
    )
    snapshot = list_run_steps(service, pid)
    [run] = snapshot["items"]
    assert run["dispatch_id"] == ids["dispatch_id"]
    assert [step["state"] for step in run["steps"]] == ["done"]
    result = service.report_item_dispatch(pid, ids["dispatch_id"], {"summary": "done"})
    assert result["state"] == "proposed"
    assert _columns(path, "matter_plan_step") == set()
    assert not set(DISPATCH_NEW) & _columns(path, "matter_item_dispatch")
    assert not set(STEP_NEW) & _columns(path, "matter_step")
