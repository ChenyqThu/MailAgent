"""常设规则的 HTTP 接口：形状、鉴权、只读预览、分页（契约 5.3、第 7、8 节、12.1）。"""

from __future__ import annotations

import json
import sqlite3
import time

import pytest
from fastapi.testclient import TestClient

import src.api.auth as auth_mod
import src.standing_rules.service as service_mod
from src.api.app import app
from src.api.routers.standing_rules import get_standing_rule_service
from src.standing_rules.service import StandingRuleService
from tests.standing_rules._helpers import (
    EXTERNAL,
    INTERNAL,
    INTERNAL_2,
    add_matter,
    add_session,
    count,
    rows,
)

LOCAL_TOK = "local-token-for-tests"
BOOT_ID = "00000000-0000-4000-8000-000000000000"


@pytest.fixture()
def http(svc: StandingRuleService):
    app.dependency_overrides[get_standing_rule_service] = lambda: svc
    with TestClient(app, raise_server_exceptions=False) as client:
        yield client
    app.dependency_overrides.pop(get_standing_rule_service, None)


def _evaluate_body(**overrides):
    body = {
        "toolName": "email_prepare_send",
        "contextMode": "manual_chat",
        "phase": "first",
        "toolCallId": "call-1",
        "sessionId": None,
        "agentId": None,
        "jobId": None,
        "gatewayBootId": BOOT_ID,
        "fullAccess": False,
        "facts": {
            "turnExternalContent": False,
            "memoryPresent": False,
            "compacted": False,
            "riskyContent": False,
        },
        "payload": {"to": [INTERNAL], "cc": [], "bcc": [], "internalId": None},
        "contentHash": "a" * 64,
        "idempotencyKey": "idem-1",
    }
    body.update(overrides)
    return body


def _create(http, **overrides):
    body = {
        "action_class": "email.send.internal",
        "level": "deny",
        "scope_kind": "global",
        "created_via": "settings",
    }
    body.update(overrides)
    return http.post("/api/standing-rules", json=body)


# ── 判定 ────────────────────────────────────────────────────────────────────

VERDICT_KEYS = {"decision", "basis", "ruleId", "grantId", "hitId", "floor", "windowSeconds"}


def test_evaluate_answers_none_with_all_fields_when_there_are_no_rules(http):
    resp = http.post("/api/standing-rules/evaluate", json=_evaluate_body())
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert set(data) == VERDICT_KEYS
    assert data["decision"] == "none"
    assert all(data[k] is None for k in VERDICT_KEYS - {"decision"})


def test_evaluate_deny_is_camel_case_and_matches_the_gateway_contract(http, db_path):
    rule = _create(http).json()["data"]
    resp = http.post("/api/standing-rules/evaluate", json=_evaluate_body())
    data = resp.json()["data"]
    hit_id = rows(db_path, "SELECT id FROM standing_rule_hit")[0]["id"]
    assert data == {
        "decision": "deny",
        "basis": "rule",
        "ruleId": rule["id"],
        "grantId": None,
        "hitId": hit_id,
        "floor": None,
        "windowSeconds": None,
    }


def test_evaluate_accepts_the_other_payload_shapes(http):
    _create(http, action_class="browser.submit", level="ask")
    resp = http.post(
        "/api/standing-rules/evaluate",
        json=_evaluate_body(toolName="computer_use_run", payload={"stopBeforeSubmit": False},
                            contentHash=None, idempotencyKey=None),
    )
    assert resp.json()["data"]["decision"] == "ask"
    resp = http.post(
        "/api/standing-rules/evaluate",
        json=_evaluate_body(toolName="calendar_event_rsvp", payload=None, contentHash=None,
                            idempotencyKey=None, toolCallId="c2"),
    )
    assert resp.json()["data"]["decision"] == "none"


@pytest.mark.parametrize(
    "overrides",
    [
        {"phase": "later"},
        {"toolCallId": ""},
        {"gatewayBootId": "short"},
        {"fullAccess": "true"},
        {"sessionId": "12"},
        {"contentHash": "XYZ"},
        {"facts": None},
    ],
)
def test_evaluate_rejects_malformed_requests(http, db_path, overrides):
    _create(http)
    resp = http.post("/api/standing-rules/evaluate", json=_evaluate_body(**overrides))
    assert resp.status_code == 422
    assert count(db_path, "standing_rule_hit") == 0


def test_evaluate_commit_failure_is_a_500_not_a_verdict(http, db_path, monkeypatch):
    _create(http)

    def broken_commit(conn):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(service_mod, "_commit", broken_commit)
    resp = http.post("/api/standing-rules/evaluate", json=_evaluate_body())
    assert resp.status_code == 500
    assert resp.json()["status"] == "error"
    assert count(db_path, "standing_rule_hit") == 0


def test_evaluate_answer_outside_the_four_decisions_is_a_500(http, monkeypatch):
    """多一道保险：回答模型只收四个值，服务层万一给出别的也只会是 500（Gateway 出卡）。"""
    monkeypatch.setattr(
        StandingRuleService,
        "evaluate",
        lambda self, req: {**service_mod._NONE_VERDICT, "decision": "allow_if", "hitId": 1, "basis": "rule"},
    )
    resp = http.post("/api/standing-rules/evaluate", json=_evaluate_body())
    assert resp.status_code == 500


# ── 鉴权 ────────────────────────────────────────────────────────────────────


@pytest.fixture()
def real_auth(monkeypatch):
    monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)
    monkeypatch.setattr(auth_mod, "_LOCAL_API_TOKEN", LOCAL_TOK)

    class _Key:
        key = "irrelevant"

    monkeypatch.setattr(auth_mod._jwk_client, "get_signing_key_from_jwt", lambda _t: _Key())
    monkeypatch.setattr(auth_mod.jwt, "decode", lambda *a, **k: {"email": "owner@example.test"})
    monkeypatch.setattr(auth_mod, "_resolve_allowed_emails", lambda: {"owner@example.test"})


CF = {"Cf-Access-Jwt-Assertion": "header.payload.sig"}
LOCAL = {auth_mod.LOCAL_TOKEN_HEADER: LOCAL_TOK}


def test_evaluate_takes_only_the_local_token(http, real_auth):
    assert http.post("/api/standing-rules/evaluate", json=_evaluate_body(), headers=CF).status_code == 403
    assert http.post("/api/standing-rules/evaluate", json=_evaluate_body()).status_code == 403
    assert http.post("/api/standing-rules/evaluate", json=_evaluate_body(), headers=LOCAL).status_code == 200


@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("GET", "/api/standing-rules", None),
        ("GET", "/api/standing-rules/hits", None),
        ("POST", "/api/standing-rules/preview", {"action_class": "teams.send"}),
        ("POST", "/api/standing-rules", {
            "action_class": "teams.send", "level": "deny", "scope_kind": "global", "created_via": "settings"
        }),
        ("POST", "/api/standing-rules/1/revoke", None),
    ],
)
def test_ui_endpoints_refuse_scoped_bearer_keys_and_anonymous_calls(http, real_auth, db_path, method, path, body):
    bearer = {"Authorization": "Bearer mak_live_example_scoped_key"}
    for headers in (bearer, {}):
        resp = http.request(method, path, json=body, headers=headers)
        assert resp.status_code in (401, 403), (path, headers, resp.status_code)
    assert count(db_path, "standing_rule") == 0
    # 界面的身份（CF）能用。
    assert http.request(method, path, json=body, headers=CF).status_code in (200, 201, 404)


# ── 建 ──────────────────────────────────────────────────────────────────────


def test_create_returns_the_rule_shape(http, events):
    resp = _create(http, recipients=[f"Ann <{INTERNAL.upper()}>"])
    assert resp.status_code == 201
    data = resp.json()["data"]
    assert set(data) == {
        "id", "action_class", "level", "scope_kind", "scope_matter_id", "scope_matter_public_id",
        "scope_agent_id", "recipients", "created_via", "hit_count", "last_hit_at", "created_at",
        "revoked_at",
    }
    assert data["recipients"] == [INTERNAL]


@pytest.mark.parametrize("extra", [{"name": "老板的规则"}, {"description": "以后都别问"}, {"note": "x"}])
def test_create_has_no_free_text_fields(http, db_path, extra):
    resp = _create(http, **extra)
    assert resp.status_code == 422
    assert count(db_path, "standing_rule") == 0


@pytest.mark.parametrize("level", ["allow", "allow_if"])
def test_create_release_levels_is_400_and_writes_nothing(http, db_path, level):
    resp = _create(http, level=level, action_class="teams.send")
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "E_RULE_LEVEL_NOT_ALLOWED"
    assert count(db_path, "standing_rule") == 0


def test_create_error_codes_and_statuses(http):
    assert _create(http, recipients=["nope"]).status_code == 400
    assert _create(http, scope_kind="matter", scope_matter_id=777).status_code == 400
    assert _create(http).status_code == 201
    dup = _create(http)
    assert (dup.status_code, dup.json()["error"]["code"]) == (409, "E_RULE_DUPLICATE")


# ── 撤销 ────────────────────────────────────────────────────────────────────


def test_revoke_over_http(http):
    rule = _create(http).json()["data"]
    resp = http.post(f"/api/standing-rules/{rule['id']}/revoke")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["rule"]["revoked_at"] is not None
    assert data["cancelled_schedule_ids"] == []
    assert http.post("/api/standing-rules/999999/revoke").status_code == 404
    listed = http.get("/api/standing-rules").json()["data"]
    assert listed["items"] == [] and [r["id"] for r in listed["revoked"]] == [rule["id"]]


# ── 预览 ────────────────────────────────────────────────────────────────────

TABLES = ("standing_rule", "standing_rule_hit", "standing_task_grant", "email_scheduled_send")


def test_preview_is_read_only_and_describes_the_choices(http, db_path, chat_db_path):
    _create(http, level="ask")
    matter = add_matter(db_path, "MAT-T-9")
    session = add_session(chat_db_path, anchor_type="matter", anchor_id=matter)
    before = {t: count(db_path, t) for t in TABLES}

    resp = http.post(
        "/api/standing-rules/preview",
        json={
            "tool_name": "email_prepare_send",
            "recipients": [f"Ann <{INTERNAL}>", INTERNAL_2, INTERNAL_2.upper()],
            "session_id": session,
            "agent_id": "ghost",
        },
    )
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert {t: count(db_path, t) for t in TABLES} == before
    assert data["action_class"] == "email.send.internal"
    assert data["levels"] == ["deny", "ask", "allow", "allow_if"]
    assert [s["scope_kind"] for s in data["scopes"]] == ["global", "matter"]
    assert data["scopes"][1]["scope_matter_public_id"] == "MAT-T-9"
    assert data["suggested_recipients"] == [INTERNAL, INTERNAL_2]
    assert "class_not_releasable" not in data["floors"]


def test_preview_for_non_releasable_classes(http):
    data = http.post("/api/standing-rules/preview", json={"tool_name": "teams_prepare_send"}).json()["data"]
    assert data["action_class"] == "teams.send"
    assert data["floors"] == ["class_not_releasable"]
    assert data["suggested_recipients"] == []
    ext = http.post(
        "/api/standing-rules/preview", json={"tool_name": "email_prepare_send", "recipients": [EXTERNAL]}
    ).json()["data"]
    assert ext["action_class"] == "email.send.external"


@pytest.mark.parametrize(
    "body",
    [{}, {"tool_name": "email_draft_reply"}, {"tool_name": "teams_prepare_send", "action_class": "calendar.rsvp"}],
)
def test_preview_rejects_unusable_requests(http, body):
    assert http.post("/api/standing-rules/preview", json=body).status_code == 400


# ── 命中记录 ────────────────────────────────────────────────────────────────


def _seed_hits(db_path, rule_id, n):
    now = int(time.time() * 1000)
    conn = sqlite3.connect(db_path)
    for i in range(n):
        conn.execute(
            "INSERT INTO standing_rule_hit (basis, rule_id, outcome, action_class, tool_name, "
            "context_mode, tool_call_id, created_at) VALUES ('rule', ?, 'denied', "
            "'email.send.internal', 'email_prepare_send', 'manual_chat', ?, ?)",
            (rule_id, f"call-{rule_id}-{i}", now + i),
        )
    conn.commit()
    conn.close()


def test_hits_paginate_and_filter_by_rule(http, db_path):
    a = _create(http).json()["data"]["id"]
    b = _create(http, level="ask").json()["data"]["id"]
    _seed_hits(db_path, a, 5)
    _seed_hits(db_path, b, 2)

    page1 = http.get("/api/standing-rules/hits", params={"limit": 3}).json()["data"]
    assert len(page1["items"]) == 3 and page1["has_more"] is True
    page2 = http.get(
        "/api/standing-rules/hits", params={"limit": 3, "before": page1["next_cursor"]}
    ).json()["data"]
    page3 = http.get(
        "/api/standing-rules/hits", params={"limit": 3, "before": page2["next_cursor"]}
    ).json()["data"]
    ids = [h["id"] for h in page1["items"] + page2["items"] + page3["items"]]
    assert ids == sorted(ids, reverse=True) and len(set(ids)) == 7
    assert page3["has_more"] is False and page3["next_cursor"] is None

    only_b = http.get("/api/standing-rules/hits", params={"rule_id": b}).json()["data"]["items"]
    assert {h["rule_id"] for h in only_b} == {b} and len(only_b) == 2
    assert http.get("/api/standing-rules/hits", params={"outcome": "maybe"}).status_code == 400
    assert http.get("/api/standing-rules/hits", params={"limit": 201}).status_code == 422


def test_hits_join_the_queue_row_for_status_reason_and_subject(http, db_path):
    rule = _create(http).json()["data"]["id"]
    now = time.time()
    conn = sqlite3.connect(db_path)
    conn.execute(
        "INSERT INTO standing_rule_hit (basis, rule_id, outcome, action_class, tool_name, context_mode, "
        "tool_call_id, recipients_json, content_hash, idempotency_key, created_at, schedule_id) "
        "VALUES ('rule', ?, 'allowed', 'email.send.internal', 'email_prepare_send', 'manual_chat', "
        "'call-x', ?, ?, 'idem-x', ?, 'sch-x')",
        (rule, json.dumps([INTERNAL]), "c" * 64, int(now * 1000)),
    )
    conn.execute(
        "INSERT INTO email_scheduled_send (schedule_id, internal_id, request_json, send_at, status, "
        "created_at, updated_at, release_basis, release_hit_id, cancel_reason) "
        "VALUES ('sch-x', -1, ?, ?, 'cancelled', ?, ?, 'rule', 1, 'rule_revoked')",
        (json.dumps({"internal_id": -1, "mode": "new", "to": INTERNAL, "subject": "季度预算"}), now + 60, now, now),
    )
    conn.commit()
    conn.close()
    item = http.get("/api/standing-rules/hits").json()["data"]["items"][0]
    assert item["send_status"] == "cancelled"
    assert item["cancel_reason"] == "rule_revoked"
    assert item["subject"] == "季度预算"
    assert item["send_at"].endswith("+00:00")
    assert item["recipients"] == [INTERNAL]
    assert "content_hash" not in item and "idempotency_key" not in item
