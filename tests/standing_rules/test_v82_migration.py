"""v82 —— 规则与缓冲 (事项重构阶段 4 契约第 3 节): standing_rule / standing_rule_hit /
standing_task_grant 三张表, email_scheduled_send 加 release_basis / release_hit_id /
cancel_reason 三列。

新库从零建到 v82; 带排队行的 v81 库原地升级, 三列取缺省、列定义和新库一字不差; v82 块重放
幂等; 库里没有 email_scheduled_send 时跳过加列; 三张表和三列的 CHECK、表级 CHECK、两个唯一
索引各拒一条; 升级后和新建的库里三张表都是空的 (出厂零放行); 契约 3.8 的回退语句真跑一遍,
之后 v81 形状的入队、认领、撤回照常。
全程 tmp_path 建库, 不碰 userData / 仓库 data/ 的真实库。
"""

from __future__ import annotations

import ast
import json
import sqlite3
from pathlib import Path

import pytest

from src.mail.sync_store import SyncStore, _INITIALIZED_DBS
from src.mail.sync_store_schema import (
    EMAIL_SCHEDULED_SEND_V82_COLUMNS,
    STANDING_RULE_INDEX_DDLS,
    STANDING_RULE_TABLE_DDLS,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
NEW_TABLES = ("standing_rule", "standing_rule_hit", "standing_task_grant")
EXPECTED_COLUMNS = {
    "standing_rule": [
        "id", "action_class", "level", "scope_kind", "scope_matter_id", "scope_agent_id",
        "recipients_json", "digest", "created_via", "created_ref", "hit_count", "last_hit_at",
        "created_at", "updated_at", "revoked_at",
    ],
    "standing_rule_hit": [
        "id", "basis", "rule_id", "grant_id", "outcome", "floor_code", "action_class",
        "tool_name", "context_mode", "session_id", "agent_id", "job_id", "tool_call_id",
        "recipients_json", "content_hash", "idempotency_key", "consumed_at", "schedule_id",
        "created_at",
    ],
    "standing_task_grant": [
        "id", "session_id", "action_class", "recipients_json", "gateway_boot_id",
        "source_tool_call_id", "created_at", "expires_at", "use_count", "last_used_at",
        "revoked_at",
    ],
}
SEND_NEW = ("release_basis", "release_hit_id", "cancel_reason")
EXPECTED_INDEXES = {
    "uq_standing_rule_live", "idx_standing_rule_class", "uq_standing_rule_hit_release",
    "uq_standing_rule_hit_once", "idx_standing_rule_hit_rule", "idx_standing_rule_hit_grant",
    "idx_standing_rule_hit_recent", "idx_standing_task_grant_session",
    "idx_email_scheduled_send_release",
}
HASH = "a" * 64
BOOT = "00000000-0000-4000-8000-000000000000"
NOW = 1_800_000_000_000


def _columns(path, table: str) -> list:
    with sqlite3.connect(path) as conn:
        return [row[1] for row in conn.execute(f"PRAGMA table_info({table})")]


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


def _counts(path) -> dict:
    with sqlite3.connect(path) as conn:
        return {t: conn.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in NEW_TABLES}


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


#: 契约 3.8 的回退语句, 原文照抄 (改它要同时改迁移说明和契约)。
ROLLBACK_CANCEL_SQL = (
    "UPDATE email_scheduled_send SET status='cancelled', updated_at=strftime('%s','now') "
    "WHERE status='pending' AND release_basis <> 'human';"
)


def _drop_v82(conn: sqlite3.Connection) -> None:
    """回退说明里的清理: 删三张表; 三列按 SQLite 3.35+ 的 DROP COLUMN 去掉 (先删建在
    release_hit_id 上的索引, 有索引的列删不掉)。"""
    for table in NEW_TABLES:
        conn.execute(f"DROP TABLE {table}")
    conn.execute("DROP INDEX idx_email_scheduled_send_release")
    for column in SEND_NEW:
        conn.execute(f"ALTER TABLE email_scheduled_send DROP COLUMN {column}")


# ── v81 形状的队列 SQL ────────────────────────────────────────────────────────
# v81 的 `ScheduledSendStore`（`11a45fb5` 的 src/services/scheduled_send.py）入队只插点名的
# 七列、认领和撤回是 `WHERE status='pending'` 的条件更新、读取用 `SELECT *` 按列名取。
# 这里直接走这几句 SQL，不经过当前的服务代码（P4-4 会改它）。

V81_ROW_KEYS = (
    "schedule_id", "internal_id", "request_json", "send_at", "status", "result_json",
    "error_code", "error_message", "created_at", "updated_at",
)


def _v81_enqueue(conn, schedule_id: str, *, send_at: float, now: float = 1.0) -> None:
    conn.execute(
        "INSERT INTO email_scheduled_send "
        "(schedule_id, internal_id, request_json, send_at, status, "
        " created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)",
        (schedule_id, -1, json.dumps({"to": ["pat@example.test"]}), send_at, now, now),
    )


def _v81_claim_due(conn, *, now: float):
    return conn.execute(
        "UPDATE email_scheduled_send SET status = 'sending', updated_at = ? "
        "WHERE status = 'pending' AND schedule_id = ("
        "  SELECT schedule_id FROM email_scheduled_send "
        "  WHERE status = 'pending' AND send_at <= ? "
        "  ORDER BY send_at LIMIT 1"
        ") RETURNING *",
        (now, now),
    ).fetchone()


def _v81_cancel(conn, schedule_id: str, *, now: float):
    return conn.execute(
        "UPDATE email_scheduled_send SET status = 'cancelled', updated_at = ? "
        "WHERE schedule_id = ? AND status = 'pending' RETURNING *",
        (now, schedule_id),
    ).fetchone()


def _v81_flow(path, key: str) -> dict:
    """入队两行, 认领到点的一行, 撤回另一行, 再按列名读回。返回两行读回的 dict。"""
    with sqlite3.connect(path) as conn:
        conn.row_factory = sqlite3.Row
        _v81_enqueue(conn, f"{key}-due", send_at=10.0)
        _v81_enqueue(conn, f"{key}-later", send_at=1000.0)
        claimed = _v81_claim_due(conn, now=20.0)
        assert claimed["schedule_id"] == f"{key}-due"
        assert claimed["status"] == "sending"
        assert _v81_claim_due(conn, now=20.0) is None
        cancelled = _v81_cancel(conn, f"{key}-later", now=21.0)
        assert cancelled["status"] == "cancelled"
        assert _v81_cancel(conn, f"{key}-due", now=21.0) is None
        rows = {
            r["schedule_id"]: dict(r)
            for r in conn.execute(
                "SELECT * FROM email_scheduled_send WHERE schedule_id IN (?, ?)",
                (f"{key}-due", f"{key}-later"),
            )
        }
        conn.commit()
    for row in rows.values():
        assert set(V81_ROW_KEYS) <= set(row)
    return rows


# ── 建库和升级 ────────────────────────────────────────────────────────────────


def test_v82_fresh_database_has_empty_tables_indexes_and_columns(tmp_path):
    path = tmp_path / "sync.db"
    store = SyncStore(str(path))
    assert store.DB_VERSION >= 82
    assert _version(path) == SyncStore.DB_VERSION
    for table, columns in EXPECTED_COLUMNS.items():
        assert _columns(path, table) == columns, table
    assert _columns(path, "email_scheduled_send")[-3:] == list(SEND_NEW)
    assert _indexes(path) == EXPECTED_INDEXES
    # 出厂零放行 (契约 S5): 新库里三张表都是空的。
    assert _counts(path) == {t: 0 for t in NEW_TABLES}


def test_v81_with_queued_rows_upgrades_in_place_with_defaults(tmp_path):
    fresh = tmp_path / "fresh.db"
    SyncStore(str(fresh))

    path = tmp_path / "sync.db"
    SyncStore(str(path))
    with sqlite3.connect(path) as conn:
        _drop_v82(conn)
        _v81_enqueue(conn, "queued", send_at=5000.0)
        _v81_enqueue(conn, "done", send_at=10.0)
        conn.execute("UPDATE email_scheduled_send SET status='sent' WHERE schedule_id='done'")
        conn.commit()
    _set_version(path, 81)
    assert _columns(path, "standing_rule") == []
    assert not set(SEND_NEW) & set(_columns(path, "email_scheduled_send"))

    SyncStore(str(path))

    assert _version(path) == SyncStore.DB_VERSION
    for table, columns in EXPECTED_COLUMNS.items():
        assert _columns(path, table) == columns, table
    assert _indexes(path) == EXPECTED_INDEXES
    assert _counts(path) == {t: 0 for t in NEW_TABLES}
    # 老库 ALTER 出来的三列和新库的一模一样 (名字、类型、NOT NULL、缺省、顺序),
    # 列定义原文 (含 CHECK) 也都在建表语句里。
    assert _table_info(path, "email_scheduled_send") == _table_info(fresh, "email_scheduled_send")
    for name, definition in EMAIL_SCHEDULED_SEND_V82_COLUMNS:
        assert f"{name} {definition}" in _table_sql(path, "email_scheduled_send"), name
        assert f"{name} {definition}" in _table_sql(fresh, "email_scheduled_send"), name
    # 存量行原样保留, 三列取缺省 (人亲手批准, 语义不变), 不回填。
    with sqlite3.connect(path) as conn:
        rows = conn.execute(
            "SELECT schedule_id, status, send_at, release_basis, release_hit_id, cancel_reason "
            "FROM email_scheduled_send ORDER BY schedule_id"
        ).fetchall()
    assert rows == [
        ("done", "sent", 10.0, "human", None, None),
        ("queued", "pending", 5000.0, "human", None, None),
    ]


def test_v82_block_replays_idempotently(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    with sqlite3.connect(path) as conn:
        _v81_enqueue(conn, "queued", send_at=5000.0)
        conn.commit()
    _set_version(path, 81)
    SyncStore(str(path))
    _set_version(path, 81)
    SyncStore(str(path))

    assert _version(path) == SyncStore.DB_VERSION
    for table, columns in EXPECTED_COLUMNS.items():
        assert _columns(path, table) == columns, table
    assert _columns(path, "email_scheduled_send").count("release_basis") == 1
    assert _indexes(path) == EXPECTED_INDEXES
    assert _counts(path) == {t: 0 for t in NEW_TABLES}
    with sqlite3.connect(path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM email_scheduled_send").fetchone()[0] == 1


def test_missing_scheduled_send_table_skips_the_column_adds(tmp_path):
    """只有邮件表的最小库 (同 v81 的跳过写法): 没有 email_scheduled_send 时不加列、不建它上面
    的索引, 三张新表照样建出来。"""
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    with sqlite3.connect(path) as conn:
        for table in (*NEW_TABLES, "email_scheduled_send"):
            conn.execute(f"DROP TABLE {table}")
        conn.commit()
    _set_version(path, 81)

    SyncStore(str(path))

    assert _version(path) == SyncStore.DB_VERSION
    assert _columns(path, "email_scheduled_send") == []
    for table, columns in EXPECTED_COLUMNS.items():
        assert _columns(path, table) == columns, table
    assert _indexes(path) == EXPECTED_INDEXES - {"idx_email_scheduled_send_release"}


MIGRATIONS_PY = REPO_ROOT / "src" / "mail" / "sync_store_migrations.py"


def _v82_block() -> ast.If:
    tree = ast.parse(MIGRATIONS_PY.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.If)
            and ast.unparse(node.test) == "current_version < 82"
        ):
            return node
    raise AssertionError("sync_store_migrations.py 里找不到 `if current_version < 82:` 块")


def test_v82_migration_seeds_nothing_and_its_ddl_runs_only_from_the_v82_block():
    """迁移里没有任何 INSERT (出厂零放行); 新 DDL 组只在 v82 块里用到, 不混进任何老组。"""
    block = _v82_block()
    assert "INSERT" not in ast.unparse(block).upper()
    for ddl in (*STANDING_RULE_TABLE_DDLS, *STANDING_RULE_INDEX_DDLS):
        assert "INSERT" not in ddl.upper()
    names = {
        "STANDING_RULE_TABLE_DDLS",
        "STANDING_RULE_INDEX_DDLS",
        "EMAIL_SCHEDULED_SEND_V82_COLUMNS",
        "EMAIL_SCHEDULED_SEND_RELEASE_INDEX_DDL",
    }
    tree = ast.parse(MIGRATIONS_PY.read_text(encoding="utf-8"))
    uses = [n for n in ast.walk(tree) if isinstance(n, ast.Name) and n.id in names]
    assert {n.id for n in uses} == names
    for use in uses:
        assert block.lineno <= use.lineno <= block.end_lineno, (use.id, use.lineno)
    sync_store_src = (REPO_ROOT / "src" / "mail" / "sync_store.py").read_text(encoding="utf-8")
    assert "STANDING_RULE" not in sync_store_src


# ── CHECK 和唯一索引 ───────────────────────────────────────────────────────────


@pytest.fixture
def conn(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    connection = sqlite3.connect(path)
    yield connection
    connection.close()


def _insert(conn, table: str, values: dict) -> int:
    columns = ", ".join(values)
    marks = ", ".join("?" for _ in values)
    return conn.execute(
        f"INSERT INTO {table} ({columns}) VALUES ({marks})", tuple(values.values())
    ).lastrowid


def _rule(**overrides) -> dict:
    values = {
        "action_class": "email.send.internal", "level": "deny", "scope_kind": "global",
        "digest": HASH, "created_via": "settings", "created_at": NOW, "updated_at": NOW,
    }
    values.update(overrides)
    return values


def _hit(**overrides) -> dict:
    values = {
        "basis": "rule", "rule_id": 1, "outcome": "denied",
        "action_class": "email.send.internal", "tool_name": "email_prepare_send",
        "context_mode": "manual_chat", "session_id": 7, "tool_call_id": "call-1",
        "created_at": NOW,
    }
    values.update(overrides)
    return values


def _grant(**overrides) -> dict:
    values = {
        "session_id": 7, "action_class": "email.send.internal",
        "recipients_json": json.dumps(["pat@example.test"]), "gateway_boot_id": BOOT,
        "source_tool_call_id": "call-1", "created_at": NOW, "expires_at": NOW + 1,
    }
    values.update(overrides)
    return values


@pytest.mark.parametrize(
    "overrides",
    [
        {"action_class": "matter.field_update"},  # 方案 7.6 有、词表里没有
        {"level": "always"},
        {"scope_kind": "team"},
        {"scope_agent_id": ""},
        {"recipients_json": "not json"},
        {"digest": "short"},
        {"created_via": "model"},
        {"created_ref": "r" * 129},
        {"hit_count": -1},
        # 表级: 范围和编号的搭配
        {"scope_matter_id": 3},
        {"scope_kind": "matter"},
        {"scope_kind": "agent"},
        {"scope_kind": "matter", "scope_matter_id": 3, "scope_agent_id": "agent-1"},
        {"scope_kind": "agent", "scope_agent_id": "agent-1", "scope_matter_id": 3},
        # 表级: 「通常不问」必须带收件人
        {"level": "allow_if"},
    ],
)
def test_standing_rule_checks_reject_invalid_values(conn, overrides):
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "standing_rule", _rule(**overrides))


def test_standing_rule_accepts_every_level_and_scope_and_dedupes_live_digests(conn):
    recipients = json.dumps(["pat@example.test"])
    for i, (level, scope) in enumerate(
        [
            ("deny", {"scope_kind": "global"}),
            ("ask", {"scope_kind": "matter", "scope_matter_id": 3}),
            ("allow", {"scope_kind": "agent", "scope_agent_id": "a" * 128}),
            ("allow_if", {"scope_kind": "global", "recipients_json": recipients}),
        ]
    ):
        _insert(conn, "standing_rule", _rule(level=level, digest=f"{i}" * 64, **scope))
    # 有效规则按 digest 唯一; 撤销 (软删) 之后可以再建一条一样的。
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "standing_rule", _rule(digest="0" * 64))
    conn.execute("UPDATE standing_rule SET revoked_at=? WHERE digest=?", (NOW, "0" * 64))
    _insert(conn, "standing_rule", _rule(digest="0" * 64))


@pytest.mark.parametrize(
    "overrides",
    [
        {"basis": "manual"},
        {"outcome": "skipped"},
        {"outcome": "floored", "floor_code": "F1"},
        {"tool_name": ""},
        {"tool_call_id": ""},
        {"tool_call_id": "c" * 129},
        {"recipients_json": "{"},
        {"content_hash": "abc"},
        {"idempotency_key": "k" * 129},
        # 表级: 依据和编号的搭配
        {"rule_id": None},
        {"grant_id": 2},
        {"basis": "task_grant"},
        {"basis": "task_grant", "rule_id": None},
        {"basis": "task_grant", "grant_id": 2},
        # 表级: 放行必须带内容哈希和幂等键
        {"outcome": "allowed"},
        {"outcome": "allowed", "content_hash": HASH},
        {"outcome": "allowed", "idempotency_key": "idem-1"},
    ],
)
def test_standing_rule_hit_checks_reject_invalid_values(conn, overrides):
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "standing_rule_hit", _hit(**overrides))


def test_standing_rule_hit_accepts_each_outcome_and_floor_code(conn):
    _insert(conn, "standing_rule_hit", _hit(outcome="denied", tool_call_id="d"))
    _insert(conn, "standing_rule_hit", _hit(outcome="asked", tool_call_id="a"))
    _insert(
        conn, "standing_rule_hit",
        _hit(outcome="allowed", content_hash=HASH, idempotency_key="idem-1", tool_call_id="x"),
    )
    _insert(
        conn, "standing_rule_hit",
        _hit(basis="task_grant", rule_id=None, grant_id=2, outcome="allowed",
             content_hash=HASH, idempotency_key="idem-2", tool_call_id="y"),
    )
    from src.standing_rules.models import STANDING_FLOOR_CODES

    for code in STANDING_FLOOR_CODES:
        _insert(
            conn, "standing_rule_hit", _hit(outcome="floored", floor_code=code, tool_call_id=code)
        )


def test_release_index_allows_one_allowed_hit_per_idempotency_key(conn):
    allowed = {"outcome": "allowed", "content_hash": HASH, "idempotency_key": "idem-1"}
    _insert(conn, "standing_rule_hit", _hit(tool_call_id="call-1", **allowed))
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "standing_rule_hit", _hit(tool_call_id="call-2", session_id=8, **allowed))
    # 只管 allowed: 同一个幂等键的拒绝记录不撞。
    _insert(
        conn, "standing_rule_hit",
        _hit(tool_call_id="call-3", outcome="denied", idempotency_key="idem-1"),
    )


def test_once_index_dedupes_the_same_call_per_session_and_job(conn):
    _insert(conn, "standing_rule_hit", _hit(outcome="asked", session_id=None, job_id=None))
    # 会话和作业都为空也按同一个调用去重 (IFNULL 折成 -1)。
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "standing_rule_hit", _hit(outcome="asked", session_id=None, job_id=None))
    _insert(conn, "standing_rule_hit", _hit(outcome="denied", session_id=7))
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "standing_rule_hit", _hit(outcome="denied", session_id=7, rule_id=2))
    # 工具调用编号由模型服务方生成, 别的会话、别的作业撞号各记各的; 不同结果各记一条。
    _insert(conn, "standing_rule_hit", _hit(outcome="denied", session_id=8))
    _insert(conn, "standing_rule_hit", _hit(outcome="denied", session_id=7, job_id=5))
    _insert(conn, "standing_rule_hit", _hit(outcome="asked", session_id=7))


@pytest.mark.parametrize(
    "overrides",
    [
        {"action_class": "teams.send"},  # 只有可放行的两类
        {"action_class": "calendar.delete"},
        {"recipients_json": None},
        {"recipients_json": "[x"},
        {"gateway_boot_id": "boot"},
        {"source_tool_call_id": ""},
        {"source_tool_call_id": "c" * 129},
        {"use_count": -1},
        {"session_id": None},
        {"expires_at": None},
    ],
)
def test_standing_task_grant_checks_reject_invalid_values(conn, overrides):
    with pytest.raises(sqlite3.IntegrityError):
        _insert(conn, "standing_task_grant", _grant(**overrides))


def test_standing_task_grant_accepts_both_releasable_classes(conn):
    _insert(conn, "standing_task_grant", _grant())
    _insert(conn, "standing_task_grant", _grant(action_class="email.send.external"))


@pytest.mark.parametrize(
    "column,value",
    [
        ("release_basis", "auto"),
        ("release_basis", None),
        ("cancel_reason", "timeout"),
        ("cancel_reason", ""),
    ],
)
def test_scheduled_send_new_columns_reject_invalid_values(conn, column, value):
    _v81_enqueue(conn, "s-1", send_at=10.0)
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute(
            f"UPDATE email_scheduled_send SET {column}=? WHERE schedule_id='s-1'", (value,)
        )


def test_scheduled_send_new_columns_accept_valid_values(conn):
    _v81_enqueue(conn, "s-1", send_at=10.0)
    for basis in ("human", "rule", "task_grant"):
        conn.execute(
            "UPDATE email_scheduled_send SET release_basis=?, release_hit_id=3 "
            "WHERE schedule_id='s-1'",
            (basis,),
        )
    for reason in ("user", "rule_revoked", "grant_revoked", "restart", "app_quit", "stale", None):
        conn.execute(
            "UPDATE email_scheduled_send SET cancel_reason=? WHERE schedule_id='s-1'", (reason,)
        )


# ── 回退 ──────────────────────────────────────────────────────────────────────


def test_rollback_statements_cancel_released_rows_then_v81_queue_sql_still_works(tmp_path):
    """契约 3.8: 回退前先撤回被放行、还在排队的信 (否则 v81 的启动恢复会补发它们), 再删三张表、
    删三列。v81 形状的入队、认领、撤回在 v82 的库上和清理之后都照常。"""
    path = tmp_path / "sync.db"
    SyncStore(str(path))

    rows = _v81_flow(path, "on-v82")
    # v82 的库上, v81 的点名列 INSERT 让新列取缺省。
    assert {r["release_basis"] for r in rows.values()} == {"human"}
    assert {r["release_hit_id"] for r in rows.values()} == {None}

    with sqlite3.connect(path) as conn:
        for sid, basis, status in (
            ("rule-pending", "rule", "pending"),
            ("grant-pending", "task_grant", "pending"),
            ("human-pending", "human", "pending"),
            ("rule-sent", "rule", "sent"),
        ):
            _v81_enqueue(conn, sid, send_at=9000.0)
            conn.execute(
                "UPDATE email_scheduled_send SET release_basis=?, release_hit_id=?, status=? "
                "WHERE schedule_id=?",
                (basis, None if basis == "human" else 1, status, sid),
            )
        conn.commit()

        conn.execute(ROLLBACK_CANCEL_SQL)
        states = dict(
            conn.execute(
                "SELECT schedule_id, status FROM email_scheduled_send "
                "WHERE schedule_id IN ('rule-pending', 'grant-pending', 'human-pending', "
                "'rule-sent')"
            ).fetchall()
        )
        updated_at = conn.execute(
            "SELECT updated_at FROM email_scheduled_send WHERE schedule_id='rule-pending'"
        ).fetchone()[0]
        _drop_v82(conn)
        conn.commit()
    assert states == {
        "rule-pending": "cancelled",
        "grant-pending": "cancelled",
        "human-pending": "pending",  # 人亲手批准的照现状, 由 v81 的启动恢复发出
        "rule-sent": "sent",
    }
    assert isinstance(updated_at, float) and updated_at > 1_700_000_000
    _set_version(path, 81)

    assert _columns(path, "standing_rule") == []
    assert not set(SEND_NEW) & set(_columns(path, "email_scheduled_send"))
    rows = _v81_flow(path, "after-rollback")
    assert all(not set(SEND_NEW) & set(row) for row in rows.values())
