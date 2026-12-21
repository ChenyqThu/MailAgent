"""验收门 B 的机制部分: 撤销窗口内撤销后没有任何外发 (阶段 4 契约 13.3 门 B 第 1、4、5、6、7 条)。

被放行的行由测试直接入队 (``release_basis='rule'``, 编一个命中编号); 放行路径的端到端
(``send-approved`` 带 ``releaseHitId``) 和撤销规则、授权的变体在后面的包里补。每条都断言
邮件后端的发送次数。可注入时钟的 ``ScheduledSendWorker``, 邮件后端换成记录调用的桩;
tmp_path 建库, 测试数据全部虚构。
"""

from __future__ import annotations

import os
import sqlite3
import threading
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")

from src.api.app import app  # noqa: E402  先于路由模块 import: 路由模块反过来 import app
import src.api.routers.email as email_router  # noqa: E402
import src.services.scheduled_send as scheduled_send  # noqa: E402
from src.api.auth import verify_cf_access  # noqa: E402
from src.mail.backend.types import SendResult  # noqa: E402
from src.mail.sync_store import SyncStore  # noqa: E402
from src.services.guards import Actor  # noqa: E402
from src.services.mail_write import ComposeRequest, MailWriteService  # noqa: E402
from src.services.scheduled_send import ScheduledSendStore, ScheduledSendWorker  # noqa: E402

WINDOW = 60


class _Backend:
    def __init__(self):
        self.sent: list = []

    def send_email(self, draft):
        self.sent.append(draft)
        return SendResult(success=True, message_id="<g@example.test>", method="smtp")


class _Clock:
    def __init__(self):
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture()
def ctx(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_path = str(tmp_path / "sync_store.db")
    SyncStore(db_path)
    stub = SimpleNamespace(
        config=SimpleNamespace(sync_store_db_path=db_path, user_email="me@example.test"),
        sync_store=SimpleNamespace(get=lambda internal_id: None),
        email_repo=SimpleNamespace(get_attachments=lambda internal_id: []),
        backend=_Backend(),
    )
    monkeypatch.setattr(email_router, "get_service_ctx", lambda: stub)
    monkeypatch.setattr(scheduled_send, "safe_publish", lambda *a, **kw: None)
    return stub


@pytest.fixture()
def store(ctx):
    return ScheduledSendStore(ctx.config.sync_store_db_path)


@pytest.fixture()
def clock():
    return _Clock()


@pytest.fixture()
def http(ctx):
    app.dependency_overrides[verify_cf_access] = lambda: None
    with TestClient(app, raise_server_exceptions=False) as client:
        yield client
    app.dependency_overrides.pop(verify_cf_access, None)


def _worker(ctx, clock) -> ScheduledSendWorker:
    return ScheduledSendWorker(ctx.config, ctx_factory=lambda: ctx, clock=clock)


def _request(subject: str) -> ComposeRequest:
    return ComposeRequest(
        internal_id=-1,
        mode="new",
        to="frank@example.test",
        subject=subject,
        body_text="详见附表",
    )


def _queue(ctx, *, basis: str = "rule", subject: str = "放行的信"):
    """经服务层排队 (同 send-approved 的 schedule_send 调用), 时间用真实时钟。"""
    svc = MailWriteService(ctx)
    return svc.schedule_send(
        _request(subject),
        actor=Actor(kind="http", authenticated=True, label="test"),
        delay_seconds=WINDOW if basis != "human" else 10,
        release_basis=basis,
        release_hit_id=None if basis == "human" else 42,
    )


def _state(ctx, schedule_id) -> tuple[str, str | None]:
    with sqlite3.connect(ctx.config.sync_store_db_path) as conn:
        return conn.execute(
            "SELECT status, cancel_reason FROM email_scheduled_send WHERE schedule_id = ?",
            (schedule_id,),
        ).fetchone()


def _start_up(worker) -> None:
    stop = threading.Event()
    stop.set()
    worker.run(stop)


def test_1_user_undo_inside_window_sends_nothing(http, ctx, clock):
    item = _queue(ctx)

    r = http.post(f"/api/email/send/{item.schedule_id}/cancel")
    assert r.status_code == 200, r.text

    clock.now = item.send_at + WINDOW
    assert _worker(ctx, clock).run_due_once() == 0
    assert ctx.backend.sent == []
    assert _state(ctx, item.schedule_id) == ("cancelled", "user")


def test_4_restart_inside_window_sends_nothing_but_human_still_goes_out(ctx, clock):
    released = _queue(ctx)
    human = _queue(ctx, basis="human", subject="人批准的信")

    # 进程被杀后重启: 新的发送线程对象, 启动恢复在窗口之内
    clock.now = released.send_at - WINDOW / 2
    _start_up(_worker(ctx, clock))

    clock.now = released.send_at + WINDOW
    _worker(ctx, clock).run_due_once()

    assert [d.subject for d in ctx.backend.sent] == ["人批准的信"]
    assert _state(ctx, released.schedule_id) == ("cancelled", "restart")
    assert _state(ctx, human.schedule_id) == ("sent", None)


def test_5_app_quit_inside_window_sends_nothing_and_leaves_human_alone(http, ctx, clock):
    released = _queue(ctx)
    human = _queue(ctx, basis="human", subject="人批准的信")

    r = http.post("/api/email/send/cancel-releases", json={"reason": "app_quit"})
    assert r.status_code == 200, r.text
    assert r.json()["data"] == {"cancelled": 1}
    assert _state(ctx, human.schedule_id) == ("pending", None)

    clock.now = released.send_at + 15
    _worker(ctx, clock).run_due_once()

    assert [d.subject for d in ctx.backend.sent] == ["人批准的信"]
    assert _state(ctx, released.schedule_id) == ("cancelled", "app_quit")


def test_6_clock_jump_past_grace_sends_nothing(ctx, clock):
    item = _queue(ctx)
    clock.now = item.send_at + 21
    assert _worker(ctx, clock).run_due_once() == 0
    assert ctx.backend.sent == []
    assert _state(ctx, item.schedule_id) == ("cancelled", "stale")


def test_6_clock_jump_inside_grace_still_sends_once(ctx, clock):
    item = _queue(ctx)
    clock.now = item.send_at + 19
    assert _worker(ctx, clock).run_due_once() == 1
    assert len(ctx.backend.sent) == 1
    assert _state(ctx, item.schedule_id) == ("sent", None)


def test_7_control_no_undo_sends_exactly_once(ctx, clock):
    item = _queue(ctx)
    worker = _worker(ctx, clock)
    clock.now = item.send_at - 1
    assert worker.run_due_once() == 0
    clock.now = item.send_at + 1
    assert worker.run_due_once() == 1
    clock.now = item.send_at + WINDOW
    assert worker.run_due_once() == 0
    assert len(ctx.backend.sent) == 1


def test_7_control_human_row_is_still_resent_after_restart(ctx, clock):
    human = _queue(ctx, basis="human", subject="人批准的信")
    clock.now = human.send_at + 3600
    _start_up(_worker(ctx, clock))
    assert [d.subject for d in ctx.backend.sent] == ["人批准的信"]
    assert _state(ctx, human.schedule_id) == ("sent", None)
