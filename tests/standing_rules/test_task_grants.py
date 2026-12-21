# ruff: noqa: F811  — 夹具从 _release_env 按名字 import，用作参数时 ruff 当成重定义
"""「本任务内」授权：建立、匹配、撤销、鉴权（阶段 4 契约第 9 节、S11、13.1「授权跨任务或跨重启」）。"""

from __future__ import annotations

import sqlite3

import pytest
from fastapi.testclient import TestClient

import src.api.auth as auth_mod
import src.standing_rules.service as service_mod
from src.api.app import app
from src.api.routers.standing_rules import get_standing_rule_service
from src.standing_rules.models import TASK_GRANT_TTL_MS
from src.standing_rules.service import GatewayFacts, StandingRuleError
from tests.standing_rules._helpers import EXTERNAL, INTERNAL, INTERNAL_2, count, make_rule, rows
from tests.standing_rules._release_env import (  # noqa: F401  夹具
    BOOT,
    CLEAN,
    OTHER_BOOT,
    _fresh_boot,
    add_clean_session,
    add_tool_call,
    chat_db_path,
    hits,
    mail_payload,
    memory,
    release_request,
)

LOCAL_TOK = "local-token-for-grant-tests"


def _grant(svc, session, *to, mode="manual_chat", facts=CLEAN, bcc=(), boot=BOOT, call="src-1"):
    return svc.create_task_grant(
        session_id=session,
        context_mode=mode,
        source_tool_call_id=call,
        gateway_boot_id=boot,
        payload={"to": list(to), "cc": [], "bcc": list(bcc)},
        facts=facts,
    )


# ── 建 ──────────────────────────────────────────────────────────────────────


def test_grant_is_created_in_a_clean_manual_session(svc, db_path, chat_db_path):
    session = add_clean_session(chat_db_path)
    data = _grant(svc, session, f"Bob <{INTERNAL_2.upper()}>", INTERNAL)
    assert data["actionClass"] == "email.send.internal"
    assert data["recipients"] == sorted([INTERNAL, INTERNAL_2])
    [row] = rows(db_path, "SELECT * FROM standing_task_grant")
    assert (row["session_id"], row["gateway_boot_id"], row["source_tool_call_id"]) == (session, BOOT, "src-1")
    assert row["expires_at"] - row["created_at"] == TASK_GRANT_TTL_MS
    assert data["expiresAt"] == row["expires_at"]


@pytest.mark.parametrize(
    ("setup", "floor"),
    [
        ({"mode": "im_chat"}, "not_owner_present"),
        ({"session_columns": {"anchor_type": "email", "anchor_id": 3}}, "external_origin"),
        ({"session_columns": {"external_content_at": 1}}, "external_content"),
        ({"session_columns": {"memory_context_at": 1}}, "external_content"),
        ({"tool": "email_body"}, "external_content"),
        ({"facts": GatewayFacts(True, False, False, False)}, "external_content"),
        ({"bcc": (INTERNAL_2,)}, "risky_content"),
        ({"facts": GatewayFacts(False, False, False, True)}, "risky_content"),
    ],
)
def test_grant_refused_by_the_floors(svc, db_path, chat_db_path, setup, floor):
    session = add_clean_session(chat_db_path, **setup.get("session_columns", {}))
    if "tool" in setup:
        add_tool_call(chat_db_path, session, setup["tool"])
    with pytest.raises(StandingRuleError) as exc:
        _grant(
            svc, session, INTERNAL,
            mode=setup.get("mode", "manual_chat"), facts=setup.get("facts", CLEAN), bcc=setup.get("bcc", ()),
        )
    assert exc.value.code == "E_CONFLICT" and floor in exc.value.message
    assert count(db_path, "standing_task_grant") == 0


def test_grant_refused_when_memory_is_on(svc, db_path, chat_db_path, memory):
    memory["present"] = True
    with pytest.raises(StandingRuleError):
        _grant(svc, add_clean_session(chat_db_path), INTERNAL)
    assert count(db_path, "standing_task_grant") == 0


def test_grant_refused_for_unknown_session(svc, db_path):
    with pytest.raises(StandingRuleError) as exc:
        _grant(svc, 4242, INTERNAL)
    assert "external_origin" in exc.value.message


# ── 匹配 ────────────────────────────────────────────────────────────────────


def test_grant_releases_a_subset_in_the_same_session_and_boot(svc, db_path, chat_db_path, events):
    session = add_clean_session(chat_db_path)
    grant = _grant(svc, session, INTERNAL, INTERNAL_2)
    verdict = svc.evaluate(release_request(session))
    assert verdict["decision"] == "allow"
    assert (verdict["basis"], verdict["grantId"], verdict["ruleId"]) == ("task_grant", grant["grantId"], None)
    [hit] = hits(db_path)
    assert (hit["basis"], hit["grant_id"], hit["outcome"]) == ("task_grant", grant["grantId"], "allowed")
    [row] = rows(db_path, "SELECT use_count, last_used_at FROM standing_task_grant")
    assert row["use_count"] == 1 and row["last_used_at"] is not None


@pytest.mark.parametrize(
    "variant",
    ["other_session", "other_boot", "expired", "more_recipients", "other_class", "revoked", "no_boot"],
)
def test_grant_does_not_release_outside_its_scope(svc, db_path, chat_db_path, variant):
    session = add_clean_session(chat_db_path)
    grant = _grant(svc, session, INTERNAL)
    other_session = add_clean_session(chat_db_path)
    overrides = {
        "other_session": {"session_id": other_session},
        "other_boot": {"gateway_boot_id": OTHER_BOOT},
        "no_boot": {"gateway_boot_id": None},
        "more_recipients": {"payload": mail_payload(INTERNAL, INTERNAL_2)},
        "other_class": {"payload": mail_payload(EXTERNAL)},
    }.get(variant, {})
    if variant == "expired":
        conn = sqlite3.connect(db_path)
        conn.execute("UPDATE standing_task_grant SET expires_at = created_at")
        conn.commit()
        conn.close()
    if variant == "revoked":
        svc.revoke_task_grant(grant["grantId"])
    fields = {"session_id": session, **overrides}
    verdict = svc.evaluate(release_request(**fields))
    assert verdict["decision"] == "none"
    assert "allowed" not in {h["outcome"] for h in hits(db_path)}


def test_grant_is_still_subject_to_the_floors(svc, db_path, chat_db_path):
    session = add_clean_session(chat_db_path)
    grant = _grant(svc, session, INTERNAL)
    add_tool_call(chat_db_path, session, "teams_thread_read")
    verdict = svc.evaluate(release_request(session))
    assert (verdict["decision"], verdict["floor"], verdict["grantId"]) == ("none", "external_content", grant["grantId"])
    [hit] = hits(db_path)
    assert (hit["basis"], hit["outcome"], hit["grant_id"]) == ("task_grant", "floored", grant["grantId"])


def test_rule_wins_over_grant_when_both_match(svc, db_path, chat_db_path):
    session = add_clean_session(chat_db_path)
    _grant(svc, session, INTERNAL)
    rule = make_rule(svc, level="allow")
    verdict = svc.evaluate(release_request(session))
    assert (verdict["basis"], verdict["ruleId"], verdict["grantId"]) == ("rule", rule["id"], None)


# ── 列、撤 ──────────────────────────────────────────────────────────────────


def test_list_shows_only_live_grants_and_revoke_is_idempotent(svc, db_path, chat_db_path):
    session = add_clean_session(chat_db_path)
    keep = _grant(svc, session, INTERNAL)
    gone = _grant(svc, session, INTERNAL_2, call="src-2")
    grant, cancelled = svc.revoke_task_grant(gone["grantId"])
    assert grant["revoked_at"] is not None and cancelled == []
    again, _ = svc.revoke_task_grant(gone["grantId"])
    assert again["revoked_at"] == grant["revoked_at"]
    assert [g["id"] for g in svc.list_task_grants()["items"]] == [keep["grantId"]]
    with pytest.raises(StandingRuleError) as exc:
        svc.revoke_task_grant(9999)
    assert exc.value.code == "E_NOT_FOUND"


# ── HTTP 与鉴权 ───────────────────────────────────────────────────────────────


@pytest.fixture()
def http(svc):
    app.dependency_overrides[get_standing_rule_service] = lambda: svc
    with TestClient(app, raise_server_exceptions=False) as client:
        yield client
    app.dependency_overrides.pop(get_standing_rule_service, None)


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


def _grant_body(session, **overrides):
    body = {
        "sessionId": session,
        "contextMode": "manual_chat",
        "sourceToolCallId": "src-1",
        "gatewayBootId": BOOT,
        "payload": {"to": [INTERNAL], "cc": [], "bcc": []},
        "facts": {"turnExternalContent": False, "memoryPresent": False, "compacted": False, "riskyContent": False},
    }
    body.update(overrides)
    return body


def test_only_the_local_token_creates_grants(http, real_auth, db_path, chat_db_path):
    session = add_clean_session(chat_db_path)
    bearer = {"Authorization": "Bearer mak_live_example_scoped_key"}
    for headers in (CF, bearer, {}):
        assert http.post("/api/standing-rules/task-grants", json=_grant_body(session), headers=headers).status_code in (401, 403)
    assert count(db_path, "standing_task_grant") == 0
    resp = http.post("/api/standing-rules/task-grants", json=_grant_body(session), headers=LOCAL)
    assert resp.status_code == 201, resp.text
    assert set(resp.json()["data"]) == {"grantId", "actionClass", "recipients", "expiresAt"}


def test_grant_refusal_over_http_is_409(http, chat_db_path):
    session = add_clean_session(chat_db_path, external_content_at=1)
    resp = http.post("/api/standing-rules/task-grants", json=_grant_body(session))
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "E_CONFLICT"


def test_grant_request_takes_no_subject_or_body(http, chat_db_path):
    session = add_clean_session(chat_db_path)
    resp = http.post("/api/standing-rules/task-grants", json=_grant_body(session, subject="x"))
    assert resp.status_code == 422


def test_ui_lists_and_revokes_grants(http, real_auth, chat_db_path):
    session = add_clean_session(chat_db_path)
    created = http.post("/api/standing-rules/task-grants", json=_grant_body(session), headers=LOCAL).json()["data"]
    listed = http.get("/api/standing-rules/task-grants", headers=CF)
    assert listed.status_code == 200
    assert [g["id"] for g in listed.json()["data"]["items"]] == [created["grantId"]]
    assert http.get("/api/standing-rules/task-grants").status_code in (401, 403)
    revoked = http.post(f"/api/standing-rules/task-grants/{created['grantId']}/revoke", headers=CF)
    assert revoked.status_code == 200
    assert revoked.json()["data"]["grant"]["revoked_at"] is not None
    assert http.post("/api/standing-rules/task-grants/999/revoke", headers=CF).status_code == 404


def test_service_module_is_the_only_writer_of_grants():
    # 闸：授权表只由 src/standing_rules/ 写（契约 3.9）。
    import pathlib
    import re

    root = pathlib.Path(service_mod.__file__).resolve().parents[2] / "src"
    writers = {
        str(path.relative_to(root.parent))
        for path in root.rglob("*.py")
        if re.search(r"(INSERT INTO|UPDATE|DELETE FROM)\s+standing_task_grant", path.read_text(encoding="utf-8"))
    }
    assert writers and all(w.startswith("src/standing_rules/") for w in writers), writers
