"""静态闸: src/service.py 中长驻后台任务必须经 _spawn_supervised 启动。

禁止裸调 asyncio.create_task（_spawn_supervised 自身与显式登记的 one-shot cjk2 回填任务除外）。
"""

from __future__ import annotations

import ast
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SERVICE_PY = REPO_ROOT / "src" / "service.py"


def _find_enclosing_function(tree: ast.AST, target_lineno: int) -> str | None:
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            if getattr(node, "lineno", 0) <= target_lineno <= getattr(node, "end_lineno", 0):
                return node.name
    return None


def test_service_uses_spawn_supervised_for_background_tasks() -> None:
    src = SERVICE_PY.read_text(encoding="utf-8")
    lines = src.splitlines()
    tree = ast.parse(src, filename=str(SERVICE_PY))
    violations: list[str] = []

    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        is_create_task = (
            isinstance(node.func, ast.Attribute)
            and node.func.attr == "create_task"
            and isinstance(node.func.value, ast.Name)
            and node.func.value.id == "asyncio"
        )
        if not is_create_task:
            continue
        fn_name = _find_enclosing_function(tree, node.lineno)
        if fn_name == "_spawn_supervised":
            continue
        snippet = "\n".join(lines[max(0, node.lineno - 1) : min(len(lines), node.lineno + 3)])
        if "cjk2_backfill_worker" in snippet:
            continue
        violations.append(f"src/service.py:L{node.lineno} (in {fn_name}): {lines[node.lineno - 1].strip()}")

    assert not violations, (
        "Long-lived workers in src/service.py must use self._spawn_supervised(), not raw asyncio.create_task:\n  "
        + "\n  ".join(violations)
    )
