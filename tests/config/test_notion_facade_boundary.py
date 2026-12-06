"""静态闸: src/notion/ 之外的源码禁止绕过 facade 直接 import 内部子模块。

CLAUDE.md 原约定: 外部统一 `from src.notion.sync import ...`，禁止直接 import
`src.notion.{pages,threads,queries,_common}`。(历史存在 11 处 `src.notion.client` 直接引用，暂仅拦截其余内部子模块。)
"""

from __future__ import annotations

import ast
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SRC_DIR = REPO_ROOT / "src"
FORBIDDEN_SUBMODULES = frozenset({"pages", "threads", "queries", "_common"})


def test_no_direct_notion_internal_submodule_imports() -> None:
    violations: list[str] = []

    for py_path in sorted(SRC_DIR.rglob("*.py")):
        rel = py_path.relative_to(REPO_ROOT).as_posix()
        if rel.startswith("src/notion/"):
            continue
        tree = ast.parse(py_path.read_text(encoding="utf-8"), filename=rel)
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and node.module:
                parts = node.module.split(".")
                if len(parts) >= 3 and parts[0] == "src" and parts[1] == "notion" and parts[2] in FORBIDDEN_SUBMODULES:
                    violations.append(f"{rel}:L{node.lineno}: from {node.module} import ...")
            elif isinstance(node, ast.Import):
                for alias in node.names:
                    parts = alias.name.split(".")
                    if len(parts) >= 3 and parts[0] == "src" and parts[1] == "notion" and parts[2] in FORBIDDEN_SUBMODULES:
                        violations.append(f"{rel}:L{node.lineno}: import {alias.name}")

    assert not violations, (
        "Direct imports of internal src.notion submodules bypass the facade (use src.notion.sync):\n  "
        + "\n  ".join(violations)
    )
