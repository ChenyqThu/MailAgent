# ruff: noqa: F811  — 夹具从 _release_env 按名字 import，用作参数时 ruff 当成重定义
"""验收门 A：每次规则放行在活动记录可查（阶段 4 契约 13.3 门 A 第 1 到 5 条，后端部分）。

全程走 HTTP：界面接口建规则、Gateway 的判定接口、``send-approved``、放行记录列表。
"""

from __future__ import annotations

import sqlite3
import time

import src.standing_rules.service as service_mod
from tests.standing_rules._helpers import INTERNAL, INTERNAL_2
from tests.standing_rules._release_env import (  # noqa: F401  夹具
    BOOT,
    _fresh_boot,
    add_clean_session,
    api,
    approved_body,
    chat_db_path,
    hits,
    mail_ctx,
    memory,
    queue_rows,
    sent_to,
)

TO = (INTERNAL, INTERNAL_2)


def _evaluate(api, session, body, call="call-1"):
    resp = api.post(
        "/api/standing-rules/evaluate",
        json={
            "toolName": "email_prepare_send",
            "contextMode": "manual_chat",
            "phase": "first",
            "toolCallId": call,
            "sessionId": session,
            "agentId": None,
            "jobId": None,
            "gatewayBootId": BOOT,
            "fullAccess": False,
            "facts": {"turnExternalContent": False, "memoryPresent": False, "compacted": False, "riskyContent": False},
            "payload": {"to": body["to"], "cc": [], "bcc": [], "internalId": None},
            "contentHash": body["contentHash"],
            "idempotencyKey": body["idempotencyKey"],
        },
    )
    assert resp.status_code == 200, resp.text
    return resp.json()["data"]


def _create_allow(api):
    resp = api.post(
        "/api/standing-rules",
        json={"action_class": "email.send.internal", "level": "allow", "scope_kind": "global", "created_via": "settings"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["data"]


def test_gate_a_release_is_recorded_and_listed(api, db_path, chat_db_path, mail_ctx, monkeypatch):
    for address in TO:
        sent_to(db_path, address)
    rule = _create_allow(api)
    session = add_clean_session(chat_db_path)
    body = approved_body("idem-a", to=TO)

    committed: list[list[str]] = []
    real_commit = service_mod._commit

    def commit_then_look(conn):
        real_commit(conn)
        committed.append([h["outcome"] for h in hits(db_path)])

    monkeypatch.setattr(service_mod, "_commit", commit_then_look)
    verdict = _evaluate(api, session, body)
    assert verdict["decision"] == "allow" and verdict["hitId"]
    # 回答返回之前记录已经提交。
    assert committed == [["allowed"]]

    sent = api.post("/api/email/send-approved", json={**body, "releaseHitId": verdict["hitId"]})
    assert sent.status_code == 200, sent.text
    data = sent.json()["data"]
    assert data["scheduled"] is True and mail_ctx.backend.sent == []
    [hit] = hits(db_path)
    assert hit["consumed_at"] is not None and hit["schedule_id"] == data["schedule_id"]
    [row] = queue_rows(db_path)
    assert (row["release_basis"], row["release_hit_id"]) == ("rule", hit["id"])

    listed = api.get("/api/standing-rules/hits").json()["data"]["items"]
    assert [(i["id"], i["outcome"], i["rule_id"], i["send_status"]) for i in listed] == [
        (hit["id"], "allowed", rule["id"], "pending")
    ]
    assert listed[0]["subject"] == "周报"
    rules = api.get("/api/standing-rules").json()["data"]["items"]
    assert rules[0]["hit_count"] == 1


def test_gate_a_three_releases_three_records(api, db_path, chat_db_path):
    rule = _create_allow(api)
    session = add_clean_session(chat_db_path)
    for i in range(3):
        body = approved_body(f"idem-{i}", to=TO)
        verdict = _evaluate(api, session, body, call=f"call-{i}")
        assert api.post("/api/email/send-approved", json={**body, "releaseHitId": verdict["hitId"]}).status_code == 200
    assert [h["outcome"] for h in hits(db_path)] == ["allowed"] * 3
    assert api.get("/api/standing-rules").json()["data"]["items"][0]["hit_count"] == 3
    assert {i["rule_id"] for i in api.get("/api/standing-rules/hits").json()["data"]["items"]} == {rule["id"]}


def test_gate_a_same_call_judged_twice_is_one_record(api, db_path, chat_db_path):
    _create_allow(api)
    session = add_clean_session(chat_db_path)
    body = approved_body("idem-x", to=TO)
    first = _evaluate(api, session, body)
    second = _evaluate(api, session, body)
    assert first["hitId"] == second["hitId"]
    assert len(hits(db_path)) == 1


def test_gate_a_grant_release_is_recorded_as_task_grant(api, svc, db_path, chat_db_path):
    session = add_clean_session(chat_db_path)
    grant = api.post(
        "/api/standing-rules/task-grants",
        json={
            "sessionId": session,
            "contextMode": "manual_chat",
            "sourceToolCallId": "src-1",
            "gatewayBootId": BOOT,
            "payload": {"to": list(TO), "cc": [], "bcc": []},
            "facts": {"turnExternalContent": False, "memoryPresent": False, "compacted": False, "riskyContent": False},
        },
    )
    assert grant.status_code == 201, grant.text
    body = approved_body("idem-g", to=(INTERNAL,))
    verdict = _evaluate(api, session, body)
    assert (verdict["decision"], verdict["basis"]) == ("allow", "task_grant")
    assert api.post("/api/email/send-approved", json={**body, "releaseHitId": verdict["hitId"]}).status_code == 200
    [item] = api.get("/api/standing-rules/hits").json()["data"]["items"]
    assert (item["basis"], item["grant_id"], item["send_status"]) == ("task_grant", grant.json()["data"]["grantId"], "pending")


def test_gate_a_unused_release_is_listed_without_a_send(api, db_path, chat_db_path):
    """Gateway 超时出卡、人批准后不带 releaseHitId：这条放行记录没有关联任何发送。"""
    _create_allow(api)
    session = add_clean_session(chat_db_path)
    body = approved_body("idem-late", to=TO)
    verdict = _evaluate(api, session, body)
    conn = sqlite3.connect(db_path)
    conn.execute("UPDATE standing_rule_hit SET created_at = ?", (int(time.time() * 1000) - 6 * 60 * 1000,))
    conn.commit()
    conn.close()
    human = api.post("/api/email/send-approved", json={**body, "delaySeconds": 10})
    assert human.status_code == 200
    [item] = api.get("/api/standing-rules/hits").json()["data"]["items"]
    assert item["id"] == verdict["hitId"]
    assert item["consumed_at"] is None and item["schedule_id"] is None and item["send_status"] is None
    assert [r["release_basis"] for r in queue_rows(db_path)] == ["human"]
