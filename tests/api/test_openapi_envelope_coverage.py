"""全局 OpenAPI SuccessEnvelope[T] 覆盖率与运行时响应校验闸门."""

from __future__ import annotations

import re

from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from src.api.app import app
from src.api.auth import verify_cf_access

# 整块豁免：透明代理（streaming SSE / raw gateway JSON pass-through）
NON_ENVELOPE_MODULES = {
    "ai_gateway_proxy",
}

# 明确允许返回非 SuccessEnvelope 的特定端点（健康检查 / SPA 重定向 / 二进制流 /
# OAuth HTML 回调 / MCP wire / zip export / artifact static preview）
NON_ENVELOPE_ROUTES = {
    ("app", "/api/health"),
    ("app", "/"),
    ("attachment", "/api/attachment/{att_id}/download"),
    ("attachment", "/api/attachment/{att_id}/inline"),
    ("email_remote_image", "/api/email/remote-image"),
    ("skills", "/mcp"),
    ("skills", "/mcp/sse"),
    ("skills", "/mcp/messages"),
    ("agent_drafts", "/api/agent/skills/{name}/export"),
    ("connector_composio", "/api/connector/oauth/callback"),
    ("library", "/api/library/file/{file_id}/inline"),
    ("library", "/api/library/attachment/{attachment_id}/inline"),
    ("library", "/api/library/artifacts/preview/{token}"),
    ("library", "/api/library/artifacts/preview/{token}/{rel_path:path}"),
    ("teams", "/api/teams/media/{attachment_id}"),
    ("teams", "/api/teams/avatars/user"),
    ("teams", "/api/teams/avatars/conversation/{conversation_id}"),
}

# 仅在 frontend/out/web（或 MAILAGENT_SPA_DIR）存在时才由 app.py 动态挂载的路由
OPTIONAL_NON_ENVELOPE_ROUTES = {
    ("app", "/"),
}


def test_all_json_routes_openapi_declare_typed_success_envelopes():
    """Every JSON APIRoute across the entire FastAPI app must emit SuccessEnvelope_* in OpenAPI."""
    spec = app.openapi()
    paths = spec.get("paths", {})
    schemas = spec.get("components", {}).get("schemas", {})

    typed_roots = {name for name in schemas if name.startswith("SuccessEnvelope_")}
    assert len(typed_roots) >= 280, (
        f"expected >=280 SuccessEnvelope_* component schemas, got {len(typed_roots)}"
    )

    missing_refs: list[str] = []
    typed_ops = 0
    seen_excluded_modules: set[str] = set()
    seen_allowlisted: set[tuple[str, str]] = set()

    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        mod = route.endpoint.__module__.rsplit(".", 1)[-1]
        if mod in NON_ENVELOPE_MODULES:
            seen_excluded_modules.add(mod)
            continue
        key = (mod, route.path)
        if key in NON_ENVELOPE_ROUTES:
            seen_allowlisted.add(key)
            continue

        openapi_path = re.sub(r":[^}]+}", "}", route.path)
        path_item = paths.get(openapi_path, {})
        status_key = str(route.status_code or 200)
        for method in sorted(route.methods or ()):
            method_l = method.lower()
            if method_l in {"head", "options"}:
                continue
            op = path_item.get(method_l, {})
            schema = (
                op.get("responses", {})
                .get(status_key, {})
                .get("content", {})
                .get("application/json", {})
                .get("schema", {})
            )
            ref = schema.get("$ref", "")
            if not ref.startswith("#/components/schemas/SuccessEnvelope_"):
                missing_refs.append(f"{mod} {method} {openapi_path} -> {schema!r}")
                continue
            ref_name = ref.rsplit("/", 1)[-1]
            if ref_name not in typed_roots:
                missing_refs.append(
                    f"{mod} {method} {openapi_path} -> missing schema {ref_name}"
                )
                continue
            typed_ops += 1

    assert not missing_refs, (
        f"JSON endpoints missing SuccessEnvelope $ref in OpenAPI: {missing_refs}"
    )
    assert seen_excluded_modules == NON_ENVELOPE_MODULES, (
        f"stale NON_ENVELOPE_MODULES entries: {NON_ENVELOPE_MODULES - seen_excluded_modules}"
    )
    stale_allowlisted = (NON_ENVELOPE_ROUTES - seen_allowlisted) - OPTIONAL_NON_ENVELOPE_ROUTES
    assert not stale_allowlisted, (
        f"stale NON_ENVELOPE_ROUTES entries: {stale_allowlisted}"
    )
    assert typed_ops >= 420, f"expected >=420 typed OpenAPI operations, got {typed_ops}"


def test_response_model_rejects_invalid_payload_at_runtime(monkeypatch):
    """Runtime negative test: FastAPI must raise ResponseValidationError (HTTP 500) on drift."""
    monkeypatch.setattr(
        "src.api.routers.admin._build_davmail_health",
        lambda _state: {"enabled": "not-a-bool", "level": "bogus"},
    )
    monkeypatch.setattr(
        "src.api.routers.admin._read_davmail_state",
        lambda _repo: {},
    )

    prev_override = app.dependency_overrides.get(verify_cf_access)
    app.dependency_overrides[verify_cf_access] = lambda: None
    try:
        with TestClient(app, raise_server_exceptions=False) as client:
            resp = client.get("/api/admin/davmail-health")
    finally:
        if prev_override is None:
            app.dependency_overrides.pop(verify_cf_access, None)
        else:
            app.dependency_overrides[verify_cf_access] = prev_override

    assert resp.status_code == 500, (
        f"expected HTTP 500 when route returns invalid SuccessEnvelope payload, got {resp.status_code}"
    )
