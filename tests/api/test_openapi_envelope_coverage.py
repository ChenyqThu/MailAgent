"""OpenAPI SuccessEnvelope[T] 覆盖率与运行时响应校验闸门."""

from __future__ import annotations

import re

from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from src.api.app import app
from src.api.auth import verify_cf_access

COVERED_ROUTER_MODULES = {
    "contacts",
    "folder",
    "notifications",
    "ai",
    "history_sync",
    "contact_agent",
    "admin",
    "llm",
    "davmail",
    "today",
    "jobs",
    "kos",
    "attachment",
    "email_views",
    "email",
    "calendar",
}

BINARY_ATTACHMENT_PATHS = {
    "/api/attachment/{att_id}/download",
    "/api/attachment/{att_id}/inline",
}


def test_covered_routers_openapi_declare_typed_success_envelopes():
    """All 16 covered routers must emit SuccessEnvelope_* schemas in OpenAPI."""
    spec = app.openapi()
    paths = spec.get("paths", {})
    schemas = spec.get("components", {}).get("schemas", {})

    typed_roots = {name for name in schemas if name.startswith("SuccessEnvelope_")}
    assert len(typed_roots) >= 90, (
        f"expected >=90 SuccessEnvelope_* component schemas, got {len(typed_roots)}"
    )

    missing_refs: list[str] = []
    typed_ops = 0
    seen_modules: set[str] = set()

    for route in app.routes:
        if not isinstance(route, APIRoute):
            continue
        mod = route.endpoint.__module__.rsplit(".", 1)[-1]
        if mod not in COVERED_ROUTER_MODULES:
            continue
        seen_modules.add(mod)
        if route.path in BINARY_ATTACHMENT_PATHS:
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
                missing_refs.append(f"{mod} {method} {openapi_path} -> missing schema {ref_name}")
                continue
            typed_ops += 1

    assert not missing_refs, f"covered router endpoints without SuccessEnvelope $ref: {missing_refs}"
    assert seen_modules == COVERED_ROUTER_MODULES, (
        f"missing covered router modules: {COVERED_ROUTER_MODULES - seen_modules}"
    )
    assert typed_ops >= 120, f"expected >=120 typed OpenAPI operations, got {typed_ops}"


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
