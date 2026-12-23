# ruff: noqa: F811  — 夹具从 _release_env 按名字 import，用作参数时 ruff 当成重定义
"""``send-approved`` 带 ``releaseHitId`` 的绑定（阶段 4 契约 10.6、10.5、13.1「放行凭据被冒用或降级」）。

路由、真实的 ``send_guard``、真实的 ``MailWriteService`` 和队列表；只有邮件后端是桩。
每条失败都断言 409、发送次数 0、队列里没有新行。
"""

from __future__ import annotations

import json
import sqlite3
import threading
import time

import pytest

import src.standing_rules.release as release_mod
from src.services.errors import ServiceError
from src.services.mail_write import MailWriteService
from src.services.scheduled_send import ScheduledSendWorker
from src.standing_rules.grants import note_gateway_boot
from tests.standing_rules._helpers import INTERNAL, INTERNAL_2, make_rule
from tests.standing_rules._release_env import (  # noqa: F401  夹具
    OTHER_BOOT,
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


def _release(svc, chat_db_path, idem="idem-1", *, to=(INTERNAL,), session=None, **body_kw):
    """判定放行，返回 (命中编号, 对应的 send-approved 请求体)。"""
    body = approved_body(idem, to=to, **body_kw)
    session = session if session is not None else add_clean_session(chat_db_path)
    verdict = svc.evaluate(
        release_request(
            session,
            tool_call_id=f"call-{idem}",
            payload=mail_payload(*to),
            content_hash=body["contentHash"],
            idempotency_key=idem,
        )
    )
    assert verdict["decision"] == "allow", verdict
    return verdict["hitId"], body


def _run_worker(mail_ctx, at: float) -> int:
    return ScheduledSendWorker(mail_ctx.config, ctx_factory=lambda: mail_ctx, clock=lambda: at).run_due_once()


def _set_hit(db_path, hit_id, **columns):
    conn = sqlite3.connect(db_path)
    for column, value in columns.items():
        conn.execute(f"UPDATE standing_rule_hit SET {column} = ? WHERE id = ?", (value, hit_id))
    conn.commit()
    conn.close()


def _notifications(db_path):
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        return conn.execute("SELECT * FROM notification ORDER BY id").fetchall()
    finally:
        conn.close()


# ── 成功 ────────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("delay", [None, 5, 999, "ten"])
def test_release_is_queued_with_the_setting_window_whatever_delay_says(
    api, svc, db_path, chat_db_path, mail_ctx, delay
):
    make_rule(svc, level="allow")
    hit_id, body = _release(svc, chat_db_path, to=(INTERNAL, INTERNAL_2))
    if delay is not None:
        body["delaySeconds"] = delay

    resp = api.post("/api/email/send-approved", json={**body, "releaseHitId": hit_id})

    assert resp.status_code == 200, resp.text
    data = resp.json()["data"]
    assert (data["sent"], data["scheduled"], data["status"]) == (False, True, "pending")
    assert mail_ctx.backend.sent == []
    [row] = queue_rows(db_path)
    assert (row["release_basis"], row["release_hit_id"]) == ("rule", hit_id)
    assert row["send_at"] - row["created_at"] == pytest.approx(60)
    [hit] = hits(db_path)
    assert hit["consumed_at"] is not None and hit["schedule_id"] == data["schedule_id"]

    status = api.get(f"/api/email/send/{data['schedule_id']}").json()["data"]
    assert (status["release_basis"], status["cancel_reason"]) == ("rule", None)

    assert _run_worker(mail_ctx, row["send_at"] - 1) == 0
    assert _run_worker(mail_ctx, row["send_at"] + 1) == 1
    assert len(mail_ctx.backend.sent) == 1


def test_release_notification_has_only_recipients_and_window(api, svc, db_path, chat_db_path):
    make_rule(svc, level="allow")
    hit_id, body = _release(svc, chat_db_path, subject="季度预算机密", body="附上合同正文")
    assert api.post("/api/email/send-approved", json={**body, "releaseHitId": hit_id}).status_code == 200

    [note] = _notifications(db_path)
    assert note["title"] == "按规则排队发信"
    assert (note["category"], note["source"], note["severity"]) == ("system", "standing_rule", "info")
    assert note["dedupe_key"] == f"standing_release:{hit_id}"
    assert INTERNAL in note["body"] and "60" in note["body"]
    for secret in ("季度预算机密", "附上合同正文"):
        assert secret not in note["body"] and secret not in (note["payload_json"] or "")
    assert json.loads(note["payload_json"])["link"] == {"type": "route", "to": "/settings", "search": {"tab": "ai", "section": "rules"}}


# ── 失败：409、零外发、没有新行 ─────────────────────────────────────────────


def _assert_refused(resp, code, db_path, mail_ctx):
    assert resp.status_code == 409, resp.text
    assert resp.json()["error"]["code"] == code
    assert queue_rows(db_path) == []
    assert _run_worker(mail_ctx, time.time() + 3600) == 0
    assert mail_ctx.backend.sent == []


def test_unknown_hit(api, svc, db_path, chat_db_path, mail_ctx):
    body = approved_body()
    resp = api.post("/api/email/send-approved", json={**body, "releaseHitId": 9999})
    _assert_refused(resp, "E_RULE_HIT_INVALID", db_path, mail_ctx)


def test_hit_that_is_not_allowed(api, svc, db_path, chat_db_path, mail_ctx):
    make_rule(svc, level="allow")
    session = add_clean_session(chat_db_path, external_content_at=1)
    body = approved_body()
    verdict = svc.evaluate(
        release_request(session, content_hash=body["contentHash"], idempotency_key="idem-1")
    )
    assert verdict["floor"] == "external_content"
    resp = api.post("/api/email/send-approved", json={**body, "releaseHitId": verdict["hitId"]})
    _assert_refused(resp, "E_RULE_HIT_INVALID", db_path, mail_ctx)


def test_other_idempotency_key(api, svc, db_path, chat_db_path, mail_ctx):
    make_rule(svc, level="allow")
    hit_id, _ = _release(svc, chat_db_path, "idem-1")
    resp = api.post("/api/email/send-approved", json={**approved_body("idem-2"), "releaseHitId": hit_id})
    _assert_refused(resp, "E_RULE_HIT_INVALID", db_path, mail_ctx)


def test_other_content(api, svc, db_path, chat_db_path, mail_ctx):
    make_rule(svc, level="allow")
    hit_id, _ = _release(svc, chat_db_path, subject="原来的主题")
    edited = approved_body(subject="被改过的主题")
    resp = api.post("/api/email/send-approved", json={**edited, "releaseHitId": hit_id})
    _assert_refused(resp, "E_RULE_HIT_INVALID", db_path, mail_ctx)


def test_hit_used_twice(api, svc, db_path, chat_db_path, mail_ctx):
    make_rule(svc, level="allow")
    hit_id, body = _release(svc, chat_db_path)
    _set_hit(db_path, hit_id, consumed_at=1)
    resp = api.post("/api/email/send-approved", json={**body, "releaseHitId": hit_id})
    _assert_refused(resp, "E_RULE_HIT_INVALID", db_path, mail_ctx)


def test_hit_older_than_five_minutes(api, svc, db_path, chat_db_path, mail_ctx):
    make_rule(svc, level="allow")
    hit_id, body = _release(svc, chat_db_path)
    _set_hit(db_path, hit_id, created_at=int(time.time() * 1000) - 5 * 60 * 1000 - 1000)
    resp = api.post("/api/email/send-approved", json={**body, "releaseHitId": hit_id})
    _assert_refused(resp, "E_RULE_HIT_INVALID", db_path, mail_ctx)


def test_rule_revoked_after_the_verdict(api, svc, db_path, chat_db_path, mail_ctx):
    rule = make_rule(svc, level="allow")
    hit_id, body = _release(svc, chat_db_path)
    svc.revoke_rule(rule["id"])
    resp = api.post("/api/email/send-approved", json={**body, "releaseHitId": hit_id})
    _assert_refused(resp, "E_RULE_REVOKED", db_path, mail_ctx)


def _grant_release(svc, chat_db_path):
    session = add_clean_session(chat_db_path)
    grant = svc.create_task_grant(
        session_id=session, context_mode="manual_chat", source_tool_call_id="src-1",
        gateway_boot_id=release_request(None).gateway_boot_id,
        payload={"to": [INTERNAL], "cc": [], "bcc": []}, facts=release_request(None).facts,
    )
    hit_id, body = _release(svc, chat_db_path, session=session)
    return grant["grantId"], hit_id, body


def test_grant_revoked_after_the_verdict(api, svc, db_path, chat_db_path, mail_ctx):
    grant_id, hit_id, body = _grant_release(svc, chat_db_path)
    svc.revoke_task_grant(grant_id)
    resp = api.post("/api/email/send-approved", json={**body, "releaseHitId": hit_id})
    _assert_refused(resp, "E_RULE_REVOKED", db_path, mail_ctx)


def test_grant_expired_after_the_verdict(api, svc, db_path, chat_db_path, mail_ctx):
    grant_id, hit_id, body = _grant_release(svc, chat_db_path)
    conn = sqlite3.connect(db_path)
    conn.execute("UPDATE standing_task_grant SET expires_at = 1 WHERE id = ?", (grant_id,))
    conn.commit()
    conn.close()
    resp = api.post("/api/email/send-approved", json={**body, "releaseHitId": hit_id})
    _assert_refused(resp, "E_RULE_HIT_INVALID", db_path, mail_ctx)


def test_gateway_restarted_after_the_verdict(api, svc, db_path, chat_db_path, mail_ctx):
    _grant_id, hit_id, body = _grant_release(svc, chat_db_path)
    note_gateway_boot(OTHER_BOOT)
    resp = api.post("/api/email/send-approved", json={**body, "releaseHitId": hit_id})
    _assert_refused(resp, "E_RULE_HIT_INVALID", db_path, mail_ctx)


def test_grant_release_succeeds_in_the_same_boot(api, svc, db_path, chat_db_path, mail_ctx):
    _grant_id, hit_id, body = _grant_release(svc, chat_db_path)
    resp = api.post("/api/email/send-approved", json={**body, "releaseHitId": hit_id})
    assert resp.status_code == 200, resp.text
    [row] = queue_rows(db_path)
    assert (row["release_basis"], row["release_hit_id"]) == ("task_grant", hit_id)


def test_enqueue_failure_rolls_everything_back(api, svc, db_path, chat_db_path, mail_ctx, monkeypatch):
    """核对通过、排队那一步抛错：整个事务回滚，记录没被用掉，队列里没有行，零外发。"""
    make_rule(svc, level="allow")
    hit_id, body = _release(svc, chat_db_path)
    real = MailWriteService.schedule_send

    def queue_then_fail(self, *args, **kwargs):
        real(self, *args, **kwargs)
        raise ServiceError("排队之后出错")

    monkeypatch.setattr(MailWriteService, "schedule_send", queue_then_fail)
    resp = api.post("/api/email/send-approved", json={**body, "releaseHitId": hit_id})
    assert resp.status_code >= 400
    [hit] = hits(db_path)
    assert hit["consumed_at"] is None and hit["schedule_id"] is None
    assert queue_rows(db_path) == []
    assert _run_worker(mail_ctx, time.time() + 3600) == 0
    assert mail_ctx.backend.sent == []
    assert _notifications(db_path) == []


def test_revoke_racing_the_binding_still_cancels_the_row(api, svc, db_path, chat_db_path, mail_ctx, monkeypatch):
    """绑定的事务里另一个线程撤销规则：撤销等写锁，提交之后把刚排上的行撤回。"""
    rule = make_rule(svc, level="allow")
    hit_id, body = _release(svc, chat_db_path)
    real = MailWriteService.schedule_send
    revoker: list[threading.Thread] = []

    def queue_while_revoking(self, *args, **kwargs):
        item = real(self, *args, **kwargs)
        thread = threading.Thread(target=svc.revoke_rule, args=(rule["id"],))
        thread.start()
        revoker.append(thread)
        return item

    monkeypatch.setattr(MailWriteService, "schedule_send", queue_while_revoking)
    resp = api.post("/api/email/send-approved", json={**body, "releaseHitId": hit_id})
    assert resp.status_code == 200, resp.text
    revoker[0].join(timeout=30)
    [row] = queue_rows(db_path)
    assert (row["status"], row["cancel_reason"]) == ("cancelled", "rule_revoked")
    assert _run_worker(mail_ctx, row["send_at"] + 1) == 0
    assert mail_ctx.backend.sent == []


def test_signature_is_still_checked_on_the_release_path(api, svc, db_path, chat_db_path, mail_ctx):
    make_rule(svc, level="allow")
    hit_id, body = _release(svc, chat_db_path)
    resp = api.post(
        "/api/email/send-approved", json={**body, "approvalToken": "forged", "releaseHitId": hit_id}
    )
    # E_SEND_* 没登记在错误码表里，现状是 500；这里只认错误码。
    assert resp.status_code >= 400 and resp.json()["error"]["code"] == "E_SEND_BAD_SIGNATURE"
    assert hits(db_path)[0]["consumed_at"] is None
    assert queue_rows(db_path) == [] and mail_ctx.backend.sent == []


@pytest.mark.parametrize("bad", ["5", True, 0, -3, 1.5])
def test_malformed_release_hit_id_is_rejected_before_anything(api, svc, db_path, chat_db_path, mail_ctx, bad):
    make_rule(svc, level="allow")
    hit_id, body = _release(svc, chat_db_path)
    resp = api.post("/api/email/send-approved", json={**body, "releaseHitId": bad})
    assert resp.status_code == 400 and resp.json()["error"]["code"] == "E_INVALID_ARG"
    # 没有占用这次批准，也没有用掉放行记录。
    ok = api.post("/api/email/send-approved", json={**body, "releaseHitId": hit_id})
    assert ok.status_code == 200, ok.text


# ── 不带 releaseHitId：不查命中记录 ─────────────────────────────────────────


def test_without_release_hit_id_the_hit_table_is_not_consulted(
    api, svc, db_path, chat_db_path, mail_ctx, monkeypatch
):
    make_rule(svc, level="allow")
    hit_id, body = _release(svc, chat_db_path)

    def must_not_run(*a, **kw):
        raise AssertionError("bind_release 不该被调用")

    monkeypatch.setattr(release_mod, "bind_release", must_not_run)
    resp = api.post("/api/email/send-approved", json={**body, "delaySeconds": 10})
    assert resp.status_code == 200, resp.text
    [row] = queue_rows(db_path)
    assert (row["release_basis"], row["release_hit_id"]) == ("human", None)
    assert row["send_at"] - row["created_at"] == pytest.approx(10)
    hit = hits(db_path)[0]
    assert hit["id"] == hit_id and hit["consumed_at"] is None and hit["schedule_id"] is None


def test_without_release_hit_id_and_without_delay_it_still_sends_immediately(
    api, svc, db_path, chat_db_path, mail_ctx
):
    make_rule(svc, level="allow")
    _hit_id, body = _release(svc, chat_db_path)
    resp = api.post("/api/email/send-approved", json=body)
    assert resp.status_code == 200 and resp.json()["data"]["sent"] is True
    assert len(mail_ctx.backend.sent) == 1 and queue_rows(db_path) == []


def test_waiting_for_the_write_lock_is_bounded_and_sends_nothing(
    api, svc, db_path, chat_db_path, mail_ctx, monkeypatch
):
    """绑定开始时另一个写者占着锁：几秒后放弃，回 500，记录没被用掉，零外发。

    锁在幂等键占用之后才拿（挂在 bind_release 开头读设置的那一步）：占用账本那一步自己等
    30 秒，不归本包管。
    """
    make_rule(svc, level="allow")
    hit_id, body = _release(svc, chat_db_path)
    blocker = sqlite3.connect(db_path, timeout=0.1, check_same_thread=False)
    real_settings = release_mod.load_proactive_settings

    def settings_then_lock(path):
        settings = real_settings(path)
        blocker.execute("BEGIN IMMEDIATE")
        return settings

    monkeypatch.setattr(release_mod, "load_proactive_settings", settings_then_lock)
    try:
        started = time.monotonic()
        resp = api.post("/api/email/send-approved", json={**body, "releaseHitId": hit_id})
        elapsed = time.monotonic() - started
    finally:
        blocker.rollback()
        blocker.close()
    assert resp.status_code == 500
    assert elapsed < 10
    assert hits(db_path)[0]["consumed_at"] is None
    assert queue_rows(db_path) == []
    assert _run_worker(mail_ctx, time.time() + 3600) == 0 and mail_ctx.backend.sent == []
