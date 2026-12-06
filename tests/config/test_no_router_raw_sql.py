"""静态闸: 禁止 FastAPI 路由层 (src/api/routers/*.py) 直接写裸 SQL、SQL 查询字符串或直连 sqlite3。

所有 SQL 查询与数据库连接生命周期必须下沉至领域 repository / queries 模块。
存量 `email_views.py` 维持只减不增棘轮基线（<= 8 处 SQL 字面量），其余路由层零容忍。
"""

from __future__ import annotations

import ast
import re
from pathlib import Path

ROUTERS_DIR = Path(__file__).resolve().parents[2] / "src" / "api" / "routers"
SQL_STRING_RE = re.compile(
    r"\b(?:SELECT\s+.+?\s+FROM|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b",
    re.IGNORECASE | re.DOTALL,
)
LEGACY_SQL_STRING_RATCHET = {
    "email_views.py": 8,
}


def _collect_docstring_ids(tree: ast.AST) -> set[int]:
    doc_ids: set[int] = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            if node.body and isinstance(node.body[0], ast.Expr):
                val = node.body[0].value
                if isinstance(val, ast.Constant) and isinstance(val.value, str):
                    doc_ids.add(id(val))
    return doc_ids


def test_routers_have_zero_raw_sql_execute_and_sqlite_connect() -> None:
    violations: list[str] = []
    sql_string_counts: dict[str, int] = {}

    for py_path in sorted(ROUTERS_DIR.glob("*.py")):
        src = py_path.read_text(encoding="utf-8")
        tree = ast.parse(src, filename=str(py_path))
        doc_ids = _collect_docstring_ids(tree)
        for node in ast.walk(tree):
            if isinstance(node, ast.Call):
                if isinstance(node.func, ast.Attribute) and node.func.attr == "execute":
                    violations.append(f"{py_path.name}:L{node.lineno}: .execute()")
                elif (
                    isinstance(node.func, ast.Attribute)
                    and node.func.attr == "connect"
                    and isinstance(node.func.value, ast.Name)
                    and node.func.value.id == "sqlite3"
                ):
                    violations.append(f"{py_path.name}:L{node.lineno}: sqlite3.connect()")
            elif isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in doc_ids:
                if SQL_STRING_RE.search(node.value):
                    sql_string_counts[py_path.name] = sql_string_counts.get(py_path.name, 0) + 1
            elif isinstance(node, ast.JoinedStr):
                static_text = " ".join(
                    v.value for v in node.values if isinstance(v, ast.Constant) and isinstance(v.value, str)
                )
                if SQL_STRING_RE.search(static_text):
                    sql_string_counts[py_path.name] = sql_string_counts.get(py_path.name, 0) + 1

    for fname, cnt in sorted(sql_string_counts.items()):
        allowed = LEGACY_SQL_STRING_RATCHET.get(fname, 0)
        if cnt > allowed:
            violations.append(
                f"{fname}: {cnt} raw SQL literal strings (allowed legacy ratchet: {allowed})"
            )

    assert not violations, (
        "FastAPI routers must not contain raw SQL or direct sqlite3.connect():\n  "
        + "\n  ".join(violations)
    )
