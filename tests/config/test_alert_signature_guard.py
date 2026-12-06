"""静态闸: 校验全仓 send_alert(...) 调用的关键字参数与真实签名一致。

防止历史 bug 复现：FeishuAlertNotifier.send_alert 接收 `content=` 而非 `message=`，
调用方传错 kwargs 会在带宽泛 except 的分支里静默 TypeError。
"""

from __future__ import annotations

import ast
import inspect
from pathlib import Path

from src.notify.alert import FeishuAlertNotifier

REPO_ROOT = Path(__file__).resolve().parents[2]
SRC_DIR = REPO_ROOT / "src"


def test_send_alert_calls_match_signature() -> None:
    sig = inspect.signature(FeishuAlertNotifier.send_alert)
    valid_kwargs = {
        name
        for name, param in sig.parameters.items()
        if name != "self"
        and param.kind in (inspect.Parameter.POSITIONAL_OR_KEYWORD, inspect.Parameter.KEYWORD_ONLY)
    }
    has_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig.parameters.values())
    assert not has_var_kw, "Unexpected **kwargs on FeishuAlertNotifier.send_alert"

    violations: list[str] = []
    for py_path in sorted(SRC_DIR.rglob("*.py")):
        rel = py_path.relative_to(REPO_ROOT).as_posix()
        tree = ast.parse(py_path.read_text(encoding="utf-8"), filename=rel)
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            fn_name = (
                node.func.id
                if isinstance(node.func, ast.Name)
                else (node.func.attr if isinstance(node.func, ast.Attribute) else None)
            )
            if fn_name != "send_alert":
                continue
            bad_kws = [kw.arg for kw in node.keywords if kw.arg and kw.arg not in valid_kwargs]
            if bad_kws:
                violations.append(f"{rel}:L{node.lineno}: unknown kwargs {bad_kws} (valid: {sorted(valid_kwargs)})")

    assert not violations, "Invalid send_alert() keyword arguments:\n  " + "\n  ".join(violations)
