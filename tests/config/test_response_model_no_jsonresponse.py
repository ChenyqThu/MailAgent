"""静态闸: 声明了 ``response_model=SuccessEnvelope[...]`` 的路由禁止返回裸 JSONResponse / success_envelope.

原因: FastAPI 对直接返回 ``Response`` / ``JSONResponse`` 实例的路由 handler 会完全跳过
``response_model`` 的运行时 Pydantic 校验与序列化，把类型契约退化成"假校验"。
此类路由必须返回原生 dict（即 ``success_payload(...)``）。
"""

from __future__ import annotations

import ast
from pathlib import Path

ROUTERS_DIR = Path(__file__).resolve().parents[2] / "src" / "api" / "routers"


def _is_success_envelope_expr(node: ast.AST) -> bool:
    if isinstance(node, ast.Subscript):
        return _is_success_envelope_expr(node.value)
    if isinstance(node, ast.Name):
        return node.id == "SuccessEnvelope"
    if isinstance(node, ast.Attribute):
        return node.attr == "SuccessEnvelope"
    return False


def _has_success_envelope_response_model(call: ast.Call) -> bool:
    for kw in call.keywords:
        if kw.arg == "response_model" and _is_success_envelope_expr(kw.value):
            return True
    return False


def _find_banned_calls(
    func_node: ast.AST,
    funcs_by_name: dict[str, ast.FunctionDef | ast.AsyncFunctionDef],
    visited: set[str] | None = None,
) -> list[str]:
    """递归扫描路由函数及其同模块直接 helper 中的 JSONResponse/success_envelope 调用."""
    if visited is None:
        visited = set()
        if isinstance(func_node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            visited.add(func_node.name)

    hits: list[str] = []
    for child in ast.walk(func_node):
        if isinstance(child, ast.Call):
            name = None
            if isinstance(child.func, ast.Name):
                name = child.func.id
            elif isinstance(child.func, ast.Attribute):
                name = child.func.attr
            if name in ("success_envelope", "JSONResponse"):
                hits.append(f"L{child.lineno}:{name}()")
            elif isinstance(child.func, ast.Name) and child.func.id in funcs_by_name:
                helper_name = child.func.id
                if helper_name not in visited:
                    visited.add(helper_name)
                    for sub_hit in _find_banned_calls(
                        funcs_by_name[helper_name], funcs_by_name, visited
                    ):
                        hits.append(f"{helper_name}->{sub_hit}")
    return hits


def test_response_model_routes_never_bypass_validation_with_jsonresponse():
    """所有带 response_model=SuccessEnvelope[...] 的路由不得调用 success_envelope/JSONResponse."""
    violations: list[str] = []
    checked_routes = 0

    for py_path in sorted(ROUTERS_DIR.glob("*.py")):
        src = py_path.read_text(encoding="utf-8")
        tree = ast.parse(src, filename=str(py_path))

        funcs_by_name: dict[str, ast.FunctionDef | ast.AsyncFunctionDef] = {
            node.name: node
            for node in ast.walk(tree)
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
        }

        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                for dec in node.decorator_list:
                    if isinstance(dec, ast.Call) and _has_success_envelope_response_model(dec):
                        checked_routes += 1
                        banned = _find_banned_calls(node, funcs_by_name)
                        if banned:
                            violations.append(
                                f"{py_path.name}:{node.name} -> {', '.join(banned)}"
                            )

        # Also check imperative add_api_route(..., handler_fn, response_model=SuccessEnvelope[...])
        for node in ast.walk(tree):
            if (
                isinstance(node, ast.Call)
                and isinstance(node.func, ast.Attribute)
                and node.func.attr == "add_api_route"
                and _has_success_envelope_response_model(node)
            ):
                checked_routes += 1
                target_fn = None
                for arg in node.args[1:2]:
                    if isinstance(arg, ast.Name):
                        target_fn = funcs_by_name.get(arg.id)
                for kw in node.keywords:
                    if kw.arg == "endpoint" and isinstance(kw.value, ast.Name):
                        target_fn = funcs_by_name.get(kw.value.id)
                if target_fn is not None:
                    banned = _find_banned_calls(target_fn, funcs_by_name)
                    if banned:
                        violations.append(
                            f"{py_path.name}:{target_fn.name} (add_api_route) -> {', '.join(banned)}"
                        )

    # Canary: all JSON envelope routers across Waves M1-M5 (>= 420 routes).
    assert checked_routes >= 420, f"expected >=420 SuccessEnvelope routes, got {checked_routes}"
    assert not violations, (
        "response_model=SuccessEnvelope[...] routes must return dict via success_payload(), "
        f"never JSONResponse/success_envelope(): {violations}"
    )


def test_no_router_calls_legacy_success_envelope():
    """静态闸: 所有 routers 不得再调用已废弃的 legacy `success_envelope(...)` 绕过契约校验."""
    legacy_hits: list[str] = []

    for py_path in sorted(ROUTERS_DIR.glob("*.py")):
        src = py_path.read_text(encoding="utf-8")
        tree = ast.parse(src, filename=str(py_path))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            name = None
            if isinstance(node.func, ast.Name):
                name = node.func.id
            elif isinstance(node.func, ast.Attribute):
                name = node.func.attr
            if name == "success_envelope":
                legacy_hits.append(f"{py_path.name}:L{node.lineno}")

    assert not legacy_hits, (
        "All routers must use success_payload() + response_model=SuccessEnvelope[...], "
        f"found legacy success_envelope() calls: {legacy_hits}"
    )
