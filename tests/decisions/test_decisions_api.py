"""`GET /api/decisions` 路由层：参数校验、信封、只读、返回体里没有可执行的东西（契约第 4、8、11、12 节）。

探测一律换成 ``httpx.MockTransport``，测试不会连本机真实的 Gateway。
"""

from __future__ import annotations

import asyncio
import json
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from src.api.app import app
from src.api.auth import verify_cf_access
from src.api.deps import get_settings
from src.api.routers import decisions as decisions_router
from src.decisions import read_model
from src.decisions.gateway_probe import probe_pending_approval

from tests.decisions.conftest import HOUR_MS, NOW_MS, FakeGateway, hit, ids, marker

FORBIDDEN_KEYS = {
    "approvalId",
    "toolCallId",
    "resumeToken",
    "input",
    "inputPreview",
    "answers",
    "idempotency_key",
    "idempotencyKey",
}


@pytest.fixture
def api(world, monkeypatch):
    gateway = FakeGateway()
    settings = SimpleNamespace(sync_store_db_path=world.sync_db, custom_agents_enabled=True)
    monkeypatch.setenv("AI_CHAT_DB_PATH", world.chat_db)
    # 造的数按 NOW_MS 摆时刻；路由取「此刻」的那一处换成固定值。
    monkeypatch.setattr(decisions_router, "time", SimpleNamespace(time=lambda: NOW_MS / 1000))
    monkeypatch.setattr(
        read_model,
        "probe_pending_approval",
        lambda session_id, transport=None: probe_pending_approval(
            session_id, transport=gateway.transport
        ),
    )
    app.dependency_overrides[verify_cf_access] = lambda: None
    app.dependency_overrides[get_settings] = lambda: settings
    with TestClient(app) as client:
        yield SimpleNamespace(client=client, gateway=gateway, settings=settings)
    app.dependency_overrides.clear()


def _seed_everything(world, gateway):
    mid, pid = world.matter("供应商比价")
    world.update(mid)
    world.attention(mid, kind="needs_review")
    kept_signal = world.attention(mid, kind="deadline_near")
    world.dispatch(mid, world.item(mid), answers=[{"text": "用户写的旧回答"}])
    job = world.paused_job(session_id=501)
    chat = world.chat(marker("appr-chat-secret"), anchor_type="matter", anchor_id=mid)
    extra = {
        "toolCallId": "call-secret",
        "resumeToken": "resume-secret",
        "answers": ["x"],
        "idempotency_key": "idem-secret",
    }
    gateway.responses[501] = hit("appr-run-secret", jobId=job, **extra)
    gateway.responses[chat] = hit("appr-chat-secret", **extra)
    return SimpleNamespace(pid=pid, job=job, chat=chat, kept_signal=kept_signal)


def _all_keys(value) -> set[str]:
    if isinstance(value, dict):
        keys = set(value)
        for child in value.values():
            keys |= _all_keys(child)
        return keys
    if isinstance(value, list):
        return set().union(*(_all_keys(child) for child in value)) if value else set()
    return set()


def test_envelope_shape_and_every_field_present(world, api):
    _seed_everything(world, api.gateway)

    response = api.client.get("/api/decisions")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "success"
    assert body["error"] is None
    assert body["meta"]["limit"] == 200
    data = body["data"]
    assert set(data) == {
        "items",
        "has_more",
        "next_cursor",
        "total",
        "sources",
        "gateway",
        "generated_at_ms",
    }
    assert [s["source"] for s in data["sources"]] == [
        "proposal",
        "attention",
        "dispatch",
        "agent_run",
        "chat_session",
        "suggestion",
        "closure",
        "item_draft",
    ]
    assert data["gateway"] == "reachable"
    assert data["next_cursor"] is None
    assert data["total"] == len(data["items"]) == 5
    item_keys = {
        "id", "kind", "bucket", "urgency", "waiting_since_ms", "answerable", "answerable_reason",
        "matter", "basis", "answer_via", "source_ref", "review", "reminder", "answer", "approve",
        "start", "close", "send",
    }
    for item in data["items"]:
        assert set(item) == item_keys
        assert set(item["basis"]) == {
            "matter_version", "anchored_matter_version", "source_updated_at_ms", "attempt",
        }
        assert set(item["answer_via"]) == {
            "route", "matter_public_id", "update_id", "signal_id", "dispatch_id", "session_id",
            "expected_version", "suggestion_id", "draft_id",
        }
        details = [
            item[k] for k in ("review", "reminder", "answer", "approve", "start", "close", "send")
        ]
        assert sum(d is not None for d in details) == 1
        assert item[item["kind"]] is not None
    approve = [i for i in data["items"] if i["kind"] == "approve"]
    assert len(approve) == 2
    for item in approve:
        assert len(item["approve"]) == 13


def test_response_never_carries_executable_handles(world, api):
    _seed_everything(world, api.gateway)

    response = api.client.get("/api/decisions")

    data = response.json()["data"]
    assert _all_keys(data) & FORBIDDEN_KEYS == set()
    text = response.text
    for secret in (
        "appr-chat-secret",
        "appr-run-secret",
        "call-secret",
        "call-1",
        "resume-secret",
        "idem-secret",
        "alice@example.com",
        "secret body",
        "用户写的旧回答",
        "后端拼好的句子",
    ):
        assert secret not in text
    # 探测确实发生并命中了 —— 上面的「不出现」不是因为根本没探测。
    assert {i["answerable"] for i in data["items"] if i["kind"] == "approve"} == {"yes"}


def test_request_leaves_both_databases_unchanged(world, api):
    _seed_everything(world, api.gateway)
    before = world.snapshot()

    for query in ("", "?kind=reminder", "?bucket=expired", "?limit=1"):
        assert api.client.get(f"/api/decisions{query}").status_code == 200

    assert world.snapshot() == before


def test_ids_are_stable_across_requests(world, api):
    _seed_everything(world, api.gateway)

    first = ids(api.client.get("/api/decisions").json()["data"]["items"])
    second = ids(api.client.get("/api/decisions").json()["data"]["items"])

    assert first == second


def test_kind_reminder_still_dedupes_against_proposals(world, api):
    seeded = _seed_everything(world, api.gateway)

    data = api.client.get("/api/decisions?kind=reminder").json()["data"]

    assert ids(data["items"]) == [f"signal:{seeded.kept_signal}"]
    assert data["total"] == 1


def test_kind_list_bucket_and_matter_filters(world, api):
    seeded = _seed_everything(world, api.gateway)

    kinds = api.client.get("/api/decisions?kind=review,%20answer").json()["data"]
    by_matter = api.client.get(f"/api/decisions?matter={seeded.pid}").json()["data"]
    unknown_matter = api.client.get("/api/decisions?matter=MAT-9999")

    assert {i["kind"] for i in kinds["items"]} == {"review", "answer"}
    assert {i["id"] for i in by_matter["items"]} >= {f"chat:{seeded.chat}:{NOW_MS - HOUR_MS}"}
    assert all(i["matter"]["public_id"] == seeded.pid for i in by_matter["items"])
    assert f"run:{seeded.job}" not in {i["id"] for i in by_matter["items"]}
    assert unknown_matter.status_code == 200
    assert unknown_matter.json()["data"]["items"] == []


@pytest.mark.parametrize(
    "query",
    ["?kind=review,approval", "?kind=bogus", "?bucket=waiting,expired", "?bucket=done"],
)
def test_unknown_kind_or_bucket_is_400(api, query):
    response = api.client.get(f"/api/decisions{query}")

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "E_INVALID_ARG"


@pytest.mark.parametrize("limit", [0, 501])
def test_limit_out_of_range_is_rejected(api, limit):
    response = api.client.get(f"/api/decisions?limit={limit}")

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "E_INVALID_ARG"


def test_limit_truncates_and_reports_has_more(world, api):
    _seed_everything(world, api.gateway)

    body = api.client.get("/api/decisions?limit=2").json()

    assert body["meta"]["limit"] == 2
    assert len(body["data"]["items"]) == 2
    assert body["data"]["total"] == 5
    assert body["data"]["has_more"] is True


def test_agent_run_disabled_by_flag(world, api):
    world.paused_job()
    api.settings.custom_agents_enabled = False

    data = api.client.get("/api/decisions").json()["data"]

    assert data["items"] == []
    assert data["sources"][3]["status"] == "disabled"


def test_failed_source_does_not_leak_exception_text(world, api, monkeypatch):
    def boom(*_args):
        raise RuntimeError("/Users/someone/Library/secret.db is locked")

    monkeypatch.setattr(read_model, "_read_chat_sessions", boom)

    response = api.client.get("/api/decisions")

    assert response.status_code == 200
    assert response.json()["data"]["sources"][4] == {
        "source": "chat_session",
        "status": "failed",
        "error_code": "E_SOURCE_READ_FAILED",
        "truncated": False,
    }
    assert "secret.db" not in response.text and "locked" not in response.text


def test_aggregation_runs_off_the_event_loop_with_one_now(world, api, monkeypatch):
    seen = {}

    def fake_build(**kwargs):
        try:
            asyncio.get_running_loop()
            seen["on_loop"] = True
        except RuntimeError:
            seen["on_loop"] = False
        seen["kwargs"] = kwargs
        return read_model.build_decisions(**kwargs)

    monkeypatch.setattr(decisions_router, "build_decisions", fake_build)
    data = api.client.get("/api/decisions?kind=approve&bucket=waiting&limit=7").json()["data"]

    assert seen["on_loop"] is False
    assert seen["kwargs"]["now_ms"] == NOW_MS
    assert data["generated_at_ms"] == NOW_MS
    assert seen["kwargs"]["kinds"] == frozenset({"approve"})
    assert seen["kwargs"]["bucket"] == "waiting"
    assert seen["kwargs"]["limit"] == 7
    assert seen["kwargs"]["chat_db_path"] == world.chat_db


def test_route_is_registered_with_cf_access_and_typed_envelope():
    route = next(r for r in app.routes if getattr(r, "path", None) == "/api/decisions")

    assert route.methods == {"GET"}
    assert verify_cf_access in [d.call for d in route.dependant.dependencies]
    assert route.response_model.__name__ == "SuccessEnvelope[DecisionListData]"
    schema = app.openapi()["components"]["schemas"]
    assert "SuccessEnvelope_DecisionListData_" in schema
    assert json.dumps(schema["DecisionItemDto"]).count("approvalId") == 0
