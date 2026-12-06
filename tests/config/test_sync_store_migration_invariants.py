"""静态与不变量闸: SQLite schema DDL 分组隔离与 migration OperationalError 守卫。

替代 db-migration/SKILL.md 与 CLAUDE.md 中的手写禁忌:
1. sync_store_migrations.py 的 except sqlite3.OperationalError 分支必须经 _migration_guard_* 复查或 raise，禁吞异常；
2. MATTER_TABLE_DDLS[2]/[3] 下标稳定 (v45 下标引用)；
3. CONTACT_TABLE_DDLS 与 MATTER_TABLE_DDLS 零重叠；MATTER_INDEX_DDLS 不含 contact_id 或 resource_version 索引。
"""

from __future__ import annotations

import ast
from pathlib import Path

from src.mail import sync_store_schema as schema

REPO_ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS_PY = REPO_ROOT / "src" / "mail" / "sync_store_migrations.py"


def test_migrations_never_swallow_operational_error() -> None:
    tree = ast.parse(MIGRATIONS_PY.read_text(encoding="utf-8"), filename=str(MIGRATIONS_PY))
    violations: list[str] = []

    for node in ast.walk(tree):
        if not isinstance(node, ast.ExceptHandler) or node.type is None:
            continue
        if "OperationalError" not in ast.unparse(node.type):
            continue
        body_src = "\n".join(ast.unparse(stmt) for stmt in node.body)
        if not any(tok in body_src for tok in ("_migration_guard_", "SyncStoreMigrationError", "raise")):
            violations.append(f"L{node.lineno}: {body_src.splitlines()[0]}")

    assert not violations, (
        "except sqlite3.OperationalError in sync_store_migrations.py must invoke "
        "_migration_guard_* or re-raise:\n  " + "\n  ".join(violations)
    )


def test_ddl_tuple_boundaries_and_v45_indices() -> None:
    assert "matter_item" in schema.MATTER_TABLE_DDLS[2], (
        "MATTER_TABLE_DDLS[2] must remain matter_item (v45 migration indexes it directly)"
    )
    assert "matter_event" in schema.MATTER_TABLE_DDLS[3], (
        "MATTER_TABLE_DDLS[3] must remain matter_event (v45 migration indexes it directly)"
    )

    overlap = set(schema.CONTACT_TABLE_DDLS) & set(schema.MATTER_TABLE_DDLS)
    assert not overlap, f"CONTACT_TABLE_DDLS must stay separate from MATTER_TABLE_DDLS: {overlap}"

    bad_indices = [
        ddl
        for ddl in schema.MATTER_INDEX_DDLS
        if "contact_id" in ddl or "ON resource_version" in ddl
    ]
    assert not bad_indices, (
        "MATTER_INDEX_DDLS must not include v52 contact_id or v57 resource_version indices "
        "(v44-v50 replay would fail on older DBs): " + str(bad_indices)
    )
