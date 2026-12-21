"""POST /api/email/send 的 delaySeconds + 撤回 / 查询端点 —— 撤销发送的 HTTP 契约。

路由 → 真实 MailWriteService → 真实 email_scheduled_send 表 (tmp_path 建库), 只把
邮件后端换成 stub: 不连 SMTP, 不碰真实库。到点与否由注入的时钟决定。
"""

from __future__ import annotations

import sqlite3
import time
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest

import src.api.routers.email as email_router
import src.services.scheduled_send as scheduled_send
from src.mail.backend.types import SendResult
from src.mail.sync_store import SyncStore
from src.services.scheduled_send import ScheduledSendStore, ScheduledSendWorker

_SOURCE_ID = 123


class _StubStore:
    def get(self, internal_id):
        if internal_id != _SOURCE_ID:
            return None
        return {
            "subject": "Hello",
            "sender": "alice@example.com",
            "to_addr": "me@mycorp.com",
            "cc_addr": "",
            "message_id": "<msg-1@example.com>",
            "thread_id": "",
            "date_received": "2026-07-01 10:00:00",
            "mailbox": "收件箱",
        }


class _StubRepo:
    def get_attachments(self, internal_id):
        return []

    def get_body_markdown(self, internal_id):
        return "orig body"

    def get_body_html(self, internal_id):
        return "<p>orig body</p>"


class _StubBackend:
    def __init__(self):
        self.sent: list = []
        self.error: str | None = None

    def send_email(self, draft):
        self.sent.append(draft)
        if self.error is not None:
            return SendResult(success=False, error=self.error)
        return SendResult(success=True, message_id="<s@x>", method="smtp")


@pytest.fixture()
def ctx(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_path = str(tmp_path / "sync_store.db")
    SyncStore(db_path)
    stub = SimpleNamespace(
        config=SimpleNamespace(sync_store_db_path=db_path, user_email="me@mycorp.com"),
        sync_store=_StubStore(),
        email_repo=_StubRepo(),
        backend=_StubBackend(),
    )
    monkeypatch.setattr(email_router, "get_service_ctx", lambda: stub)
    monkeypatch.setattr(scheduled_send, "safe_publish", lambda *a, **kw: None)
    return stub


@pytest.fixture()
def store(ctx):
    return ScheduledSendStore(ctx.config.sync_store_db_path)


def _body(**overrides) -> dict:
    body = {
        "internalId": _SOURCE_ID,
        "mode": "reply",
        "to": ["alice@example.com"],
        "subject": "Re: Hello",
        "bodyHtml": "<p>hi</p>",
        "forceSubject": True,
    }
    body.update(overrides)
    return body


def _epoch(iso: str) -> float:
    parsed = datetime.fromisoformat(iso)
    assert parsed.utcoffset() == timezone.utc.utcoffset(None)
    return parsed.timestamp()


def _due(queued: dict) -> float:
    """到点时刻 (send_at 在响应里只精确到毫秒, 往后让 10ms 保证已到点)。"""
    return _epoch(queued["send_at"]) + 0.01


def _row_count(ctx) -> int:
    with sqlite3.connect(ctx.config.sync_store_db_path) as conn:
        return conn.execute("SELECT COUNT(*) FROM email_scheduled_send").fetchone()[0]


def _schedule(client, **overrides) -> dict:
    r = client.post("/api/email/send", json=_body(delaySeconds=10, **overrides))
    assert r.status_code == 200, r.text
    return r.json()["data"]


def _run_worker(ctx, *, at: float) -> int:
    worker = ScheduledSendWorker(ctx.config, ctx_factory=lambda: ctx, clock=lambda: at)
    return worker.run_due_once()


# ---------------------------------------------------------------------------
# delaySeconds 缺省 / 0: 原路径, 结果不变
# ---------------------------------------------------------------------------


def test_without_delay_sends_immediately_and_queues_nothing(client, ctx):
    missing = client.post("/api/email/send", json=_body())
    zero = client.post("/api/email/send", json=_body(delaySeconds=0))
    null = client.post("/api/email/send", json=_body(delaySeconds=None))

    for r in (missing, zero, null):
        assert r.status_code == 200, r.text
        assert r.json()["data"] == {
            "internal_id": _SOURCE_ID,
            "sent": True,
            "mode": "reply",
            "message_id": "<s@x>",
            "archived_to_sent": False,
            "method": "smtp",
            "to_count": 1,
            "cc_count": 0,
            "attachments": 0,
            "warnings": [],
        }
    assert len(ctx.backend.sent) == 3
    assert _row_count(ctx) == 0


@pytest.mark.parametrize("delay", [-1, 31, "10", 1.5, True])
def test_invalid_delay_is_rejected(client, ctx, delay):
    r = client.post("/api/email/send", json=_body(delaySeconds=delay))
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "E_INVALID_ARG"
    assert ctx.backend.sent == []
    assert _row_count(ctx) == 0


# ---------------------------------------------------------------------------
# 排队
# ---------------------------------------------------------------------------


def test_delay_queues_instead_of_sending(client, ctx, store):
    before = time.time()
    r = client.post("/api/email/send", json=_body(delaySeconds=10))
    after = time.time()

    assert r.status_code == 200, r.text
    data = r.json()["data"]
    assert data["sent"] is False
    assert data["scheduled"] is True
    assert data["internal_id"] == _SOURCE_ID
    assert data["status"] == "pending"
    assert before + 10 - 0.01 <= _epoch(data["send_at"]) <= after + 10 + 0.01
    assert store.get(data["schedule_id"]).status == "pending"
    assert ctx.backend.sent == []


@pytest.mark.parametrize(
    ("overrides", "status", "code"),
    [
        ({"internalId": 999}, 404, "E_NOT_FOUND"),  # 原邮件不存在
        ({"mode": "bogus"}, 400, "E_INVALID_ARG"),
        ({"mode": "forward", "to": []}, 400, "E_INVALID_ARG"),  # 转发没填收件人
        ({"attachments": [{"stage_id": "0" * 32}]}, 400, "E_INVALID_ARG"),
        ({"internalId": -1, "mode": "new", "to": []}, 400, "E_INVALID_ARG"),  # 没有收件人
    ],
)
def test_invalid_request_fails_now_and_is_not_queued(
    client, ctx, overrides, status, code
):
    r = client.post("/api/email/send", json=_body(delaySeconds=10, **overrides))
    assert r.status_code == status, r.text
    assert r.json()["error"]["code"] == code
    assert _row_count(ctx) == 0
    assert ctx.backend.sent == []


def test_queued_mail_is_sent_once_at_due_time_like_an_immediate_send(client, ctx):
    immediate = client.post("/api/email/send", json=_body()).json()["data"]
    ctx.backend.sent.clear()
    queued = _schedule(client)
    due = _due(queued)

    assert _run_worker(ctx, at=due - 0.5) == 0
    assert ctx.backend.sent == []
    assert _run_worker(ctx, at=due) == 1
    assert _run_worker(ctx, at=due + 60) == 0
    assert len(ctx.backend.sent) == 1

    r = client.get(f"/api/email/send/{queued['schedule_id']}")
    assert r.status_code == 200, r.text
    status = r.json()["data"]
    assert status["status"] == "sent"
    assert status["result"] == immediate
    assert status["error_code"] is None
    assert status["error_message"] is None


# ---------------------------------------------------------------------------
# 撤回
# ---------------------------------------------------------------------------


def test_cancel_before_due_means_never_sent(client, ctx):
    queued = _schedule(client)

    r = client.post(f"/api/email/send/{queued['schedule_id']}/cancel")
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    assert data["cancelled"] is True
    assert data["schedule_id"] == queued["schedule_id"]
    assert data["status"] == "cancelled"

    assert _run_worker(ctx, at=_due(queued) + 60) == 0
    assert ctx.backend.sent == []
    # 连点第二次不算错
    again = client.post(f"/api/email/send/{queued['schedule_id']}/cancel")
    assert again.status_code == 200
    assert again.json()["data"]["cancelled"] is True


def test_cancel_while_sending_conflicts(client, ctx, store):
    queued = _schedule(client)
    store.claim_due(now=_due(queued))

    r = client.post(f"/api/email/send/{queued['schedule_id']}/cancel")

    assert r.status_code == 409
    assert r.json()["error"]["code"] == "E_INVALID_STATE"
    assert r.json()["error"]["message"] == "这封信正在发出，撤不回了"
    # 界面按 data.status 选本地化文案, 不解析 message
    assert r.json()["data"]["schedule_id"] == queued["schedule_id"]
    assert r.json()["data"]["status"] == "sending"
    assert store.get(queued["schedule_id"]).status == "sending"


def test_cancel_after_sent_conflicts(client, ctx, store):
    queued = _schedule(client)
    _run_worker(ctx, at=_due(queued))

    r = client.post(f"/api/email/send/{queued['schedule_id']}/cancel")

    assert r.status_code == 409
    assert r.json()["error"]["code"] == "E_INVALID_STATE"
    assert r.json()["error"]["message"] == "这封信已经发出，撤不回了"
    assert r.json()["data"]["status"] == "sent"
    assert r.json()["data"]["result"]["sent"] is True
    assert store.get(queued["schedule_id"]).status == "sent"
    assert len(ctx.backend.sent) == 1


def test_cancel_after_failed_conflicts_with_the_failure(client, ctx, store):
    queued = _schedule(client)
    ctx.backend.error = "relay refused"
    _run_worker(ctx, at=_due(queued))

    r = client.post(f"/api/email/send/{queued['schedule_id']}/cancel")

    assert r.status_code == 409
    assert r.json()["error"]["code"] == "E_INVALID_STATE"
    data = r.json()["data"]
    assert data["status"] == "failed"
    assert data["error_code"] == "E_INTERNAL"
    assert "relay refused" in data["error_message"]
    assert store.get(queued["schedule_id"]).status == "failed"


def test_cancel_unknown_id_is_404(client, ctx):
    r = client.post("/api/email/send/no-such-id/cancel")
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "E_NOT_FOUND"


# ---------------------------------------------------------------------------
# 查询
# ---------------------------------------------------------------------------


def test_status_of_pending_and_failed(client, ctx):
    queued = _schedule(client)

    pending = client.get(f"/api/email/send/{queued['schedule_id']}").json()["data"]
    assert pending == {
        "schedule_id": queued["schedule_id"],
        "internal_id": _SOURCE_ID,
        "status": "pending",
        "send_at": queued["send_at"],
        "result": None,
        "error_code": None,
        "error_message": None,
        "created_at": pending["created_at"],
        "updated_at": pending["updated_at"],
        "release_basis": "human",
        "cancel_reason": None,
    }
    assert _epoch(pending["created_at"]) == pytest.approx(
        _epoch(queued["send_at"]) - 10, abs=0.01
    )

    ctx.backend.error = "relay refused"
    _run_worker(ctx, at=_due(queued))

    failed = client.get(f"/api/email/send/{queued['schedule_id']}").json()["data"]
    assert failed["status"] == "failed"
    assert failed["result"] is None
    assert failed["error_code"] == "E_INTERNAL"
    assert "relay refused" in failed["error_message"]


def test_status_unknown_id_is_404(client, ctx):
    r = client.get("/api/email/send/no-such-id")
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "E_NOT_FOUND"


# ---------------------------------------------------------------------------
# 还没发完的信 (主进程退出前查它)
# ---------------------------------------------------------------------------


def test_unfinished_list_is_empty_without_queued_mail(client, ctx):
    r = client.get("/api/email/send")
    assert r.status_code == 200, r.text
    assert r.json()["data"] == {"items": []}


def test_unfinished_list_covers_waiting_and_sending_only(client, ctx, store):
    sending = _schedule(client)
    waiting = _schedule(client)
    cancelled = _schedule(client)
    client.post(f"/api/email/send/{cancelled['schedule_id']}/cancel")
    # 认领之后、SMTP 还没发完: 这时停掉后台, 这封信就成了「发送结果未知」。
    store.claim_due(now=_due(sending))

    def unfinished() -> list[dict]:
        return client.get("/api/email/send").json()["data"]["items"]

    assert unfinished() == [
        {
            "schedule_id": sending["schedule_id"],
            "status": "sending",
            "send_at": sending["send_at"],
            "release_basis": "human",
        },
        {
            "schedule_id": waiting["schedule_id"],
            "status": "pending",
            "send_at": waiting["send_at"],
            "release_basis": "human",
        },
    ]

    store.mark_sent(sending["schedule_id"], {}, now=_due(sending))
    _run_worker(ctx, at=_due(waiting))
    assert unfinished() == []


# ---------------------------------------------------------------------------
# AI 代发 (send-approved) 的 delaySeconds: 校验与立即发送相同, 通过后进同一个队列
# ---------------------------------------------------------------------------

_SECRET = "local-api-token-for-tests"


def _approved_body(idem: str = "idem-1", **overrides) -> dict:
    from src.services import send_guard

    to, cc, bcc, subject, body = ["bob@example.com"], [], [], "周报", "本周进展如下"
    expires_at = int(time.time() * 1000) + 60_000
    content_hash = send_guard.hash_outbound(to, cc, bcc, subject, body)
    token = send_guard.sign_send_approval_token(_SECRET, content_hash, idem, expires_at)
    payload = {
        "to": to,
        "cc": cc,
        "bcc": bcc,
        "subject": subject,
        "bodyText": body,
        "internalId": -1,
        "contentHash": content_hash,
        "idempotencyKey": idem,
        "approvalToken": token,
        "expiresAt": expires_at,
    }
    payload.update(overrides)
    return payload


@pytest.fixture()
def approval_secret(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("MAILAGENT_LOCAL_API_TOKEN", _SECRET)


def test_send_approved_with_delay_queues_and_sends_once_at_due(
    client, ctx, store, approval_secret
):
    r = client.post("/api/email/send-approved", json=_approved_body(delaySeconds=10))
    assert r.status_code == 200, r.text
    data = r.json()["data"]
    assert data["sent"] is False
    assert data["scheduled"] is True
    assert data["status"] == "pending"
    assert ctx.backend.sent == []
    queued = store.get(data["schedule_id"])
    assert queued.status == "pending"
    assert queued.request().mode == "new"
    assert queued.request().to == "bob@example.com"

    assert _run_worker(ctx, at=_due(data)) == 1
    assert len(ctx.backend.sent) == 1
    assert store.get(data["schedule_id"]).status == "sent"


def test_send_approved_with_delay_can_be_cancelled_and_never_replays(
    client, ctx, approval_secret
):
    data = client.post(
        "/api/email/send-approved", json=_approved_body(delaySeconds=10)
    ).json()["data"]
    cancel = client.post(f"/api/email/send/{data['schedule_id']}/cancel")
    assert cancel.status_code == 200, cancel.text
    assert _run_worker(ctx, at=_due(data) + 60) == 0
    assert ctx.backend.sent == []
    # 同一次批准不能再用来发：撤回之后要改了再发，得重新批准或走撰写窗口。
    replay = client.post("/api/email/send-approved", json=_approved_body(delaySeconds=10))
    assert replay.status_code >= 400
    assert replay.json()["error"]["code"] == "E_SEND_ALREADY_SENT"
    assert _row_count(ctx) == 1


@pytest.mark.parametrize("delay", [-1, 31, "10", True])
def test_send_approved_invalid_delay_is_rejected_before_anything(
    client, ctx, approval_secret, delay
):
    r = client.post("/api/email/send-approved", json=_approved_body(delaySeconds=delay))
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "E_INVALID_ARG"
    assert _row_count(ctx) == 0
    # 没有占用这次批准：改对参数后还能用同一张令牌。
    ok = client.post("/api/email/send-approved", json=_approved_body(delaySeconds=10))
    assert ok.status_code == 200, ok.text
