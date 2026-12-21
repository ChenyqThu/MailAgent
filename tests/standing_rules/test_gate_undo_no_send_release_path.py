# ruff: noqa: F811  — 夹具从 _release_env 按名字 import，用作参数时 ruff 当成重定义
"""验收门 B 的端到端部分：撤销窗口内撤销后没有任何外发（阶段 4 契约 13.3 门 B 第 1 到 9 条）。

和 ``test_gate_undo_no_send.py``（P4-4 的机制部分，直接入队）不同，这里的排队行都经真实的
放行路径产生：规则判定回答 ``allow``，``send-approved`` 带 ``releaseHitId``。邮件后端是记录
调用的桩，发送线程用可注入的时钟；每条都断言发送次数。
"""

from __future__ import annotations

import threading

import pytest

from src.services.scheduled_send import ScheduledSendWorker
from src.standing_rules.service import StandingRuleError
from tests.standing_rules._helpers import INTERNAL, make_rule
from tests.standing_rules._release_env import (  # noqa: F401  夹具
    BOOT,
    CLEAN,
    _fresh_boot,
    add_clean_session,
    api,
    approved_body,
    chat_db_path,
    hits,
    mail_ctx,
    mail_payload,
    memory,
    queue_rows,
    release_request,
)


class _Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture()
def clock():
    return _Clock()


def _worker(mail_ctx, clock) -> ScheduledSendWorker:
    return ScheduledSendWorker(mail_ctx.config, ctx_factory=lambda: mail_ctx, clock=clock)


def _released_send(api, svc, chat_db_path, idem="idem-1", *, session=None, subject="放行的信"):
    """规则或授权放行、经 send-approved 排上队的一封信，返回队列行（dict）。"""
    body = approved_body(idem, subject=subject)
    session = session if session is not None else add_clean_session(chat_db_path)
    verdict = svc.evaluate(
        release_request(
            session, tool_call_id=f"call-{idem}", payload=mail_payload(INTERNAL),
            content_hash=body["contentHash"], idempotency_key=idem,
        )
    )
    assert verdict["decision"] == "allow", verdict
    resp = api.post("/api/email/send-approved", json={**body, "releaseHitId": verdict["hitId"]})
    assert resp.status_code == 200, resp.text
    schedule_id = resp.json()["data"]["schedule_id"]
    return next(dict(r) for r in queue_rows(svc.db_path) if r["schedule_id"] == schedule_id)


def _state(db_path, schedule_id):
    row = next(r for r in queue_rows(db_path) if r["schedule_id"] == schedule_id)
    return row["status"], row["cancel_reason"]


def _start_up(worker) -> None:
    stop = threading.Event()
    stop.set()
    worker.run(stop)


def test_1_user_undo(api, svc, db_path, chat_db_path, mail_ctx, clock):
    make_rule(svc, level="allow")
    row = _released_send(api, svc, chat_db_path)
    assert api.post(f"/api/email/send/{row['schedule_id']}/cancel").status_code == 200
    clock.now = row["send_at"] + 60
    assert _worker(mail_ctx, clock).run_due_once() == 0
    assert mail_ctx.backend.sent == []
    assert _state(db_path, row["schedule_id"]) == ("cancelled", "user")


def test_2_revoke_rule(api, svc, db_path, chat_db_path, mail_ctx, clock):
    rule = make_rule(svc, level="allow")
    row = _released_send(api, svc, chat_db_path)
    revoked = api.post(f"/api/standing-rules/{rule['id']}/revoke")
    assert revoked.json()["data"]["cancelled_schedule_ids"] == [row["schedule_id"]]
    clock.now = row["send_at"] + 1
    assert _worker(mail_ctx, clock).run_due_once() == 0
    assert mail_ctx.backend.sent == []
    assert _state(db_path, row["schedule_id"]) == ("cancelled", "rule_revoked")


def test_3_revoke_grant(api, svc, db_path, chat_db_path, mail_ctx, clock):
    session = add_clean_session(chat_db_path)
    grant = svc.create_task_grant(
        session_id=session, context_mode="manual_chat", source_tool_call_id="src-1",
        gateway_boot_id=BOOT, payload={"to": [INTERNAL], "cc": [], "bcc": []}, facts=CLEAN,
    )
    row = _released_send(api, svc, chat_db_path, session=session)
    assert row["release_basis"] == "task_grant"
    revoked = api.post(f"/api/standing-rules/task-grants/{grant['grantId']}/revoke")
    assert revoked.json()["data"]["cancelled_schedule_ids"] == [row["schedule_id"]]
    clock.now = row["send_at"] + 1
    assert _worker(mail_ctx, clock).run_due_once() == 0
    assert mail_ctx.backend.sent == []
    assert _state(db_path, row["schedule_id"]) == ("cancelled", "grant_revoked")


def test_4_restart_inside_window(api, svc, db_path, chat_db_path, mail_ctx, clock):
    make_rule(svc, level="allow")
    row = _released_send(api, svc, chat_db_path)
    clock.now = row["send_at"] - 30
    _start_up(_worker(mail_ctx, clock))
    clock.now = row["send_at"] + 1
    assert _worker(mail_ctx, clock).run_due_once() == 0
    assert mail_ctx.backend.sent == []
    assert _state(db_path, row["schedule_id"]) == ("cancelled", "restart")


def test_5_app_quit_inside_window(api, svc, db_path, chat_db_path, mail_ctx, clock):
    make_rule(svc, level="allow")
    row = _released_send(api, svc, chat_db_path)
    resp = api.post("/api/email/send/cancel-releases", json={"reason": "app_quit"})
    assert resp.json()["data"] == {"cancelled": 1}
    clock.now = row["send_at"] + 1
    assert _worker(mail_ctx, clock).run_due_once() == 0
    assert mail_ctx.backend.sent == []
    assert _state(db_path, row["schedule_id"]) == ("cancelled", "app_quit")


def test_6_clock_jump_past_grace(api, svc, db_path, chat_db_path, mail_ctx, clock):
    make_rule(svc, level="allow")
    row = _released_send(api, svc, chat_db_path)
    clock.now = row["send_at"] + 21
    assert _worker(mail_ctx, clock).run_due_once() == 0
    assert mail_ctx.backend.sent == []
    assert _state(db_path, row["schedule_id"]) == ("cancelled", "stale")


def test_7_control_no_undo_sends_once(api, svc, db_path, chat_db_path, mail_ctx, clock):
    make_rule(svc, level="allow")
    row = _released_send(api, svc, chat_db_path)
    worker = _worker(mail_ctx, clock)
    clock.now = row["send_at"] - 1
    assert worker.run_due_once() == 0
    clock.now = row["send_at"] + 1
    assert worker.run_due_once() == 1
    clock.now = row["send_at"] + 120
    assert worker.run_due_once() == 0
    assert len(mail_ctx.backend.sent) == 1
    assert _state(db_path, row["schedule_id"]) == ("sent", None)


def test_7_control_human_send_is_still_resent_after_restart(api, svc, db_path, mail_ctx, clock):
    resp = api.post("/api/email/send-approved", json={**approved_body("idem-h", subject="人批准的信"), "delaySeconds": 10})
    assert resp.status_code == 200
    [row] = queue_rows(db_path)
    assert row["release_basis"] == "human"
    clock.now = row["send_at"] + 3600
    _start_up(_worker(mail_ctx, clock))
    assert [d.subject for d in mail_ctx.backend.sent] == ["人批准的信"]


def test_8_revoke_between_verdict_and_send(api, svc, db_path, chat_db_path, mail_ctx, clock):
    rule = make_rule(svc, level="allow")
    body = approved_body("idem-8")
    verdict = svc.evaluate(
        release_request(
            add_clean_session(chat_db_path), content_hash=body["contentHash"], idempotency_key="idem-8"
        )
    )
    assert verdict["decision"] == "allow"
    svc.revoke_rule(rule["id"])
    resp = api.post("/api/email/send-approved", json={**body, "releaseHitId": verdict["hitId"]})
    assert resp.status_code == 409 and resp.json()["error"]["code"] == "E_RULE_REVOKED"
    assert queue_rows(db_path) == []
    clock.now = 10**10
    assert _worker(mail_ctx, clock).run_due_once() == 0
    assert mail_ctx.backend.sent == []


@pytest.mark.parametrize("level", ["allow", "allow_if"])
def test_9_teams_release_rule_cannot_be_created(api, svc, db_path, level):
    resp = api.post(
        "/api/standing-rules",
        json={"action_class": "teams.send", "level": level, "scope_kind": "global", "created_via": "settings"},
    )
    assert resp.status_code == 400
    with pytest.raises(StandingRuleError):
        make_rule(svc, level=level, action_class="teams.send")


@pytest.mark.parametrize("rule_level", [None, "ask"])
def test_9_teams_verdict_in_manual_chat_is_none_or_ask(api, svc, db_path, chat_db_path, rule_level):
    if rule_level:
        make_rule(svc, level=rule_level, action_class="teams.send")
    verdict = svc.evaluate(
        release_request(add_clean_session(chat_db_path), tool_name="teams_prepare_send", payload=None)
    )
    assert verdict["decision"] == (rule_level or "none")
    assert "allowed" not in {h["outcome"] for h in hits(db_path)}
