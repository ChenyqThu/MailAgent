"""撤销发送的后端 —— 排队 / 撤回 / 到点发送 / 启动恢复 (email_scheduled_send, v77)。

全程 tmp_path 建库 + stub backend: 不碰真实库, 不连 SMTP。到点与否由注入的时钟决定,
不靠真实等待。
"""

from __future__ import annotations

import sqlite3
import threading
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

import src.services.scheduled_send as scheduled_send
from src.mail.backend.types import SendResult
from src.mail.sync_store import SyncStore
from src.services.compose_staging import stage_attachment, staging_root
from src.services.errors import (
    ServiceAuthError,
    ServiceInvalidArgError,
    ServiceNotFoundError,
)
from src.services.guards import Actor
from src.services.mail_write import ComposeRequest, MailWriteService
from src.services.scheduled_send import (
    SEND_RESULT_UNKNOWN_CODE,
    SEND_RESULT_UNKNOWN_MESSAGE,
    ScheduledSendStateError,
    ScheduledSendStore,
    ScheduledSendWorker,
    start_scheduled_send_worker,
)

_ACTOR = Actor(kind="http", authenticated=True, label="test")
_SOURCE_ID = 123  # 被回复 / 转发的原邮件
_DRAFT_ID = 555  # 草稿箱里的一封草稿 (草稿编辑后发送)

_RECORDS = {
    _SOURCE_ID: {
        "subject": "Hello",
        "sender": "alice@example.com",
        "to_addr": "me@mycorp.com",
        "cc_addr": "",
        "message_id": "<msg-1@example.com>",
        "thread_id": "",
        "date_received": "2026-07-01 10:00:00",
        "mailbox": "收件箱",
    },
    _DRAFT_ID: {
        "subject": "Draft",
        "mailbox": "草稿箱",
        "backend_origin": "davmail",
        "imap_uid": None,
        "message_id": "<draft-1@mailagent.local>",
        # '' = 已确认没有回复线程, 发送时不再去取草稿原文
        "draft_in_reply_to": "",
    },
}


class _StubStore:
    def get(self, internal_id):
        record = _RECORDS.get(internal_id)
        return dict(record) if record else None


class _StubRepo:
    def __init__(self):
        self.deleted: list[int] = []

    def get_attachments(self, internal_id):
        return []

    def get_body_markdown(self, internal_id):
        return "orig body"

    def get_body_html(self, internal_id):
        return "<p>orig body</p>"

    def delete_email_full(self, internal_id):
        self.deleted.append(internal_id)


class _StubBackend:
    def __init__(self):
        self.sent: list = []
        self.error: str | None = None  # 发送失败 (success=False) 时的错误
        self.raises: Exception | None = None  # send_email 直接抛
        self._lock = threading.Lock()

    def send_email(self, draft):
        with self._lock:
            self.sent.append(draft)
        if self.raises is not None:
            raise self.raises
        if self.error is not None:
            return SendResult(success=False, error=self.error)
        return SendResult(success=True, message_id="<s@x>", method="smtp")


class _StubCtx:
    def __init__(self, db_path: str):
        self.config = SimpleNamespace(
            sync_store_db_path=db_path, user_email="me@mycorp.com"
        )
        self.sync_store = _StubStore()
        self.email_repo = _StubRepo()
        self.backend = _StubBackend()


class _Clock:
    def __init__(self):
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


class _Events:
    """safe_publish 的记录型替身。"""

    def __init__(self):
        self.calls: list[tuple[str, dict]] = []

    def __call__(self, event_type, **kwargs):
        self.calls.append((event_type, kwargs))

    def of(self, event_type) -> list[dict]:
        return [kw for name, kw in self.calls if name == event_type]


@pytest.fixture()
def db_path(tmp_path: Path) -> str:
    path = tmp_path / "sync_store.db"
    SyncStore(str(path))
    return str(path)


@pytest.fixture()
def ctx(db_path):
    return _StubCtx(db_path)


@pytest.fixture()
def svc(ctx):
    return MailWriteService(ctx)


@pytest.fixture()
def store(db_path):
    return ScheduledSendStore(db_path)


@pytest.fixture()
def clock():
    return _Clock()


@pytest.fixture()
def worker(ctx, clock):
    return ScheduledSendWorker(ctx.config, ctx_factory=lambda: ctx, clock=clock)


@pytest.fixture()
def events(monkeypatch):
    recorder = _Events()
    monkeypatch.setattr(scheduled_send, "safe_publish", recorder)
    return recorder


def _reply(**overrides) -> ComposeRequest:
    fields = {
        "internal_id": _SOURCE_ID,
        "mode": "reply",
        "to": "alice@example.com",
        "subject": "Re: Hello",
        "body_html": "<p>hi</p>",
        # 撰写窗口恒传 forceSubject=true (用户在主题框里改主题是明确意图)
        "force_subject": True,
    }
    fields.update(overrides)
    return ComposeRequest(**fields)


def _schedule(svc, request=None, *, delay_seconds=10):
    return svc.schedule_send(
        request or _reply(), actor=_ACTOR, delay_seconds=delay_seconds
    )


def _row_count(db_path) -> int:
    with sqlite3.connect(db_path) as conn:
        return conn.execute("SELECT COUNT(*) FROM email_scheduled_send").fetchone()[0]


def _notifications(db_path) -> list[tuple]:
    with sqlite3.connect(db_path) as conn:
        return conn.execute(
            "SELECT dedupe_key, title, body FROM notification"
        ).fetchall()


def _start_up(worker) -> None:
    """跑一遍进程启动流程 (恢复 + 第一轮发送), 不进入轮询。"""
    stop = threading.Event()
    stop.set()
    worker.run(stop)


# ---------------------------------------------------------------------------
# 排队: 校验不过当场报错、不入队
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("request_", "actor", "error"),
    [
        # 原邮件不存在
        (_reply(internal_id=999), _ACTOR, ServiceNotFoundError),
        # 附件引用解析不了
        (_reply(attachments=[{"stage_id": "0" * 32}]), _ACTOR, ServiceInvalidArgError),
        # 转发没填收件人
        (_reply(mode="forward", to=None), _ACTOR, ServiceInvalidArgError),
        # 一个收件人都没有
        (
            ComposeRequest(internal_id=-1, mode="new", subject="S", body_html="<p>x</p>"),
            _ACTOR,
            ServiceInvalidArgError,
        ),
        # 未鉴权
        (_reply(), Actor(kind="http", authenticated=False), ServiceAuthError),
    ],
)
def test_schedule_rejects_invalid_request_without_queueing(
    svc, ctx, db_path, request_, actor, error
):
    with pytest.raises(error):
        svc.schedule_send(request_, actor=actor, delay_seconds=10)
    assert _row_count(db_path) == 0
    assert ctx.backend.sent == []


def test_schedule_queues_pending_and_leaves_draft_and_attachments_alone(
    svc, ctx, store
):
    staged = stage_attachment(ctx.config, "a.txt", b"A")
    request = ComposeRequest(
        internal_id=_DRAFT_ID,
        mode="new",
        to="bob@example.com",
        subject="Draft",
        body_html="<p>hi</p>",
        attachments=[{"stage_id": staged["stage_id"]}],
        source_draft_id=_DRAFT_ID,
    )

    item = _schedule(svc, request, delay_seconds=10)

    assert item.status == "pending"
    assert item.internal_id == _DRAFT_ID
    assert item.send_at == pytest.approx(item.created_at + 10)
    stored = store.get(item.schedule_id)
    assert stored.status == "pending"
    # 到点时原样重放: 落库的请求与收到的请求逐字段相同 (含附件引用)
    assert stored.request() == request
    # 排队期间什么都不发, 草稿行与暂存附件原样保留 (撤回后要用它们重开撰写)
    assert ctx.backend.sent == []
    assert ctx.email_repo.deleted == []
    assert (staging_root(ctx.config) / staged["stage_id"]).is_dir()


# ---------------------------------------------------------------------------
# 到点发送
# ---------------------------------------------------------------------------


def test_due_row_is_sent_exactly_once(svc, ctx, store, worker, clock, events):
    item = _schedule(svc, delay_seconds=10)

    clock.now = item.send_at - 0.1
    assert worker.run_due_once() == 0
    assert ctx.backend.sent == []

    clock.now = item.send_at
    assert worker.run_due_once() == 1
    assert [d.subject for d in ctx.backend.sent] == ["Re: Hello"]

    sent = store.get(item.schedule_id)
    assert sent.status == "sent"
    # 结果与立即发送的响应同形
    assert sent.result == {
        "sent": True,
        "internal_id": _SOURCE_ID,
        "mode": "reply",
        "message_id": "<s@x>",
        "archived_to_sent": False,
        "method": "smtp",
        "to_count": 1,
        "cc_count": 0,
        "attachments": 0,
        "warnings": [],
    }
    assert events.of("email.send.completed") == [
        {
            "internal_id": _SOURCE_ID,
            "data": {
                "schedule_id": item.schedule_id,
                "internal_id": _SOURCE_ID,
                "message_id": "<s@x>",
            },
            "source": "scheduled-send",
        }
    ]
    assert events.of("email.send.failed") == []

    clock.now = item.send_at + 60
    assert worker.run_due_once() == 0
    assert len(ctx.backend.sent) == 1


def test_sending_consumes_staged_attachment_and_removes_edited_draft(
    svc, ctx, worker, clock, events
):
    staged = stage_attachment(ctx.config, "a.txt", b"A")
    item = _schedule(
        svc,
        ComposeRequest(
            internal_id=_DRAFT_ID,
            mode="new",
            to="bob@example.com",
            subject="Draft",
            body_html="<p>hi</p>",
            attachments=[{"stage_id": staged["stage_id"]}],
            source_draft_id=_DRAFT_ID,
        ),
    )

    clock.now = item.send_at
    worker.run_due_once()

    assert [a[0] for a in ctx.backend.sent[0].attachments] == ["a.txt"]
    assert not (staging_root(ctx.config) / staged["stage_id"]).exists()
    # 发出的是草稿箱里的草稿 → 发出后那封草稿不该还留着
    assert ctx.email_repo.deleted == [_DRAFT_ID]


def test_reply_send_does_not_delete_any_row(svc, ctx, worker, clock, events):
    item = _schedule(svc)
    clock.now = item.send_at
    worker.run_due_once()
    assert ctx.email_repo.deleted == []


def test_new_mail_without_source_row_reports_no_event_internal_id(
    svc, worker, clock, events
):
    item = _schedule(
        svc,
        ComposeRequest(
            internal_id=-1, mode="new", to="bob@example.com", subject="S",
            body_html="<p>x</p>",
        ),
    )
    clock.now = item.send_at
    worker.run_due_once()
    (event,) = events.of("email.send.completed")
    assert event["internal_id"] is None
    assert event["data"]["internal_id"] == -1


@pytest.mark.parametrize(
    ("break_backend", "code", "message_part"),
    [
        (lambda b: setattr(b, "error", "boom"), "E_INTERNAL", "boom"),
        (
            lambda b: setattr(b, "raises", RuntimeError("socket closed")),
            "E_INTERNAL",
            "socket closed",
        ),
    ],
)
def test_send_failure_marks_failed_and_tells_the_user(
    svc, ctx, store, worker, clock, events, db_path, break_backend, code, message_part
):
    break_backend(ctx.backend)
    item = _schedule(svc)

    clock.now = item.send_at
    assert worker.run_due_once() == 1

    failed = store.get(item.schedule_id)
    assert failed.status == "failed"
    assert failed.error_code == code
    assert message_part in failed.error_message
    assert failed.result is None
    (event,) = events.of("email.send.failed")
    assert event["internal_id"] == _SOURCE_ID
    assert event["data"] == {
        "schedule_id": item.schedule_id,
        "internal_id": _SOURCE_ID,
        "error_code": code,
        "error_message": failed.error_message,
    }
    assert events.of("email.send.completed") == []
    # 界面不在线 (已退出 / 还没连上事件流) 也得让用户知道这封信没发出去
    ((dedupe_key, title, body),) = _notifications(db_path)
    assert dedupe_key == f"email_send_failed:{item.schedule_id}"
    assert title == "邮件没有发出"
    assert "Re: Hello" in body

    # 失败不自动重试
    clock.now = item.send_at + 60
    assert worker.run_due_once() == 0
    assert len(ctx.backend.sent) == 1


def test_request_that_became_invalid_fails_with_its_own_error(
    svc, ctx, store, worker, clock, events
):
    staged = stage_attachment(ctx.config, "a.txt", b"A")
    item = _schedule(svc, _reply(attachments=[{"stage_id": staged["stage_id"]}]))
    # 排队之后暂存附件没了 (例如被清理) → 到点时发不出, 不能卡在 sending
    import shutil

    shutil.rmtree(staging_root(ctx.config) / staged["stage_id"])

    clock.now = item.send_at
    worker.run_due_once()

    failed = store.get(item.schedule_id)
    assert failed.status == "failed"
    assert failed.error_code == "E_INVALID_ARG"
    assert ctx.backend.sent == []


# ---------------------------------------------------------------------------
# 撤回
# ---------------------------------------------------------------------------


def test_cancel_before_due_never_sends(svc, ctx, store, worker, clock, events):
    item = _schedule(svc)

    store.cancel(item.schedule_id, now=item.send_at - 1)

    clock.now = item.send_at + 60
    assert worker.run_due_once() == 0
    assert ctx.backend.sent == []
    assert store.get(item.schedule_id).status == "cancelled"
    assert events.calls == []
    # 连点两次撤回不算错
    store.cancel(item.schedule_id, now=item.send_at + 61)


def test_cancel_while_sending_or_after_sent_conflicts(svc, store):
    item = _schedule(svc)

    assert store.claim_due(now=item.send_at).schedule_id == item.schedule_id
    with pytest.raises(ScheduledSendStateError, match="正在发出") as sending:
        store.cancel(item.schedule_id, now=item.send_at)
    assert sending.value.code == "E_INVALID_STATE"
    assert store.get(item.schedule_id).status == "sending"

    store.mark_sent(item.schedule_id, {"sent": True}, now=item.send_at + 1)
    with pytest.raises(ScheduledSendStateError, match="已经发出"):
        store.cancel(item.schedule_id, now=item.send_at + 2)
    assert store.get(item.schedule_id).status == "sent"


def test_cancel_unknown_id_is_not_found(store):
    with pytest.raises(ServiceNotFoundError):
        store.cancel("f" * 32, now=1.0)


# ---------------------------------------------------------------------------
# 同一条排队最多发出一次
# ---------------------------------------------------------------------------


def test_row_can_only_be_claimed_once(svc, store, db_path):
    item = _schedule(svc)
    other_loop = ScheduledSendStore(db_path)

    assert store.claim_due(now=item.send_at).schedule_id == item.schedule_id
    assert other_loop.claim_due(now=item.send_at) is None
    assert store.claim_due(now=item.send_at) is None


def test_two_loops_never_send_the_same_row_twice(svc, ctx, clock, events):
    items = [_schedule(svc, _reply(subject=f"S{i}"), delay_seconds=1) for i in range(20)]
    clock.now = max(item.send_at for item in items)
    loops = [
        ScheduledSendWorker(ctx.config, ctx_factory=lambda: ctx, clock=clock)
        for _ in range(2)
    ]
    barrier = threading.Barrier(len(loops))

    def run(loop):
        barrier.wait()
        loop.run_due_once()

    threads = [threading.Thread(target=run, args=(loop,)) for loop in loops]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)

    assert sorted(d.subject for d in ctx.backend.sent) == sorted(
        f"S{i}" for i in range(20)
    )
    assert len(events.of("email.send.completed")) == 20


def test_cancel_racing_with_claim_has_exactly_one_winner(svc, store, db_path):
    items = [_schedule(svc, _reply(subject=f"S{i}"), delay_seconds=1) for i in range(30)]
    due = max(item.send_at for item in items)
    claimed: set[str] = set()
    cancelled: set[str] = set()
    barrier = threading.Barrier(2)

    def claim_all():
        loop_store = ScheduledSendStore(db_path)
        barrier.wait()
        while (item := loop_store.claim_due(now=due)) is not None:
            claimed.add(item.schedule_id)

    def cancel_all():
        barrier.wait()
        for item in items:
            try:
                store.cancel(item.schedule_id, now=due)
                cancelled.add(item.schedule_id)
            except ScheduledSendStateError:
                pass

    threads = [threading.Thread(target=claim_all), threading.Thread(target=cancel_all)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)

    # 每一行要么被撤回、要么被认领去发, 没有两头都占的, 也没有漏掉的
    assert claimed.isdisjoint(cancelled)
    assert claimed | cancelled == {item.schedule_id for item in items}
    for item in items:
        expected = "cancelled" if item.schedule_id in cancelled else "sending"
        assert store.get(item.schedule_id).status == expected


# ---------------------------------------------------------------------------
# 进程启动恢复
# ---------------------------------------------------------------------------


def test_startup_sends_overdue_pending_and_fails_interrupted_without_resending(
    svc, ctx, store, worker, clock, events, db_path
):
    interrupted = _schedule(svc, _reply(subject="发到一半"))
    # 上一个进程认领了这条 (sending) 之后被杀
    store.claim_due(now=interrupted.send_at)
    overdue = _schedule(svc, _reply(subject="还没来得及发"))

    clock.now = overdue.send_at + 3600
    _start_up(worker)

    # 到期没发的照发; 发到一半的不重发 (可能已经发出去了)
    assert [d.subject for d in ctx.backend.sent] == ["还没来得及发"]
    assert store.get(overdue.schedule_id).status == "sent"
    unknown = store.get(interrupted.schedule_id)
    assert unknown.status == "failed"
    assert unknown.error_code == SEND_RESULT_UNKNOWN_CODE
    assert unknown.error_message == SEND_RESULT_UNKNOWN_MESSAGE
    assert SEND_RESULT_UNKNOWN_MESSAGE == "发送结果未知，请到「已发送」确认"
    (event,) = events.of("email.send.failed")
    assert event["data"]["schedule_id"] == interrupted.schedule_id
    assert event["data"]["error_code"] == SEND_RESULT_UNKNOWN_CODE
    assert [key for key, _title, _body in _notifications(db_path)] == [
        f"email_send_failed:{interrupted.schedule_id}"
    ]


def test_startup_does_not_send_rows_that_are_not_due_yet(svc, ctx, worker, clock):
    item = _schedule(svc)
    clock.now = item.send_at - 5
    _start_up(worker)
    assert ctx.backend.sent == []


def test_startup_drops_old_finished_rows_but_keeps_unsent_ones(
    svc, store, worker, clock, events
):
    finished = _schedule(svc)
    store.cancel(finished.schedule_id, now=finished.send_at - 1)
    waiting = _schedule(svc)
    month = 30 * 24 * 3600

    clock.now = finished.send_at + month - 60
    worker.recover()
    assert store.get(finished.schedule_id) is not None

    clock.now = finished.send_at + month + 60
    worker.recover()
    assert store.get(finished.schedule_id) is None
    assert store.get(waiting.schedule_id).status == "pending"


def test_missing_database_is_left_alone(tmp_path, clock):
    db = tmp_path / "nope" / "sync_store.db"
    config = SimpleNamespace(sync_store_db_path=str(db), user_email="me@mycorp.com")
    worker = ScheduledSendWorker(config, ctx_factory=lambda: None, clock=clock)

    _start_up(worker)

    assert worker.run_due_once() == 0
    assert not db.exists()


def test_loop_survives_a_crashing_round(svc, ctx, worker, clock, monkeypatch):
    item = _schedule(svc)
    clock.now = item.send_at
    rounds = iter([RuntimeError("database is locked"), None])
    stop = threading.Event()
    real_round = worker.run_due_once

    def flaky_round():
        outcome = next(rounds)
        if outcome is not None:
            raise outcome
        handled = real_round()
        stop.set()
        return handled

    monkeypatch.setattr(worker, "run_due_once", flaky_round)
    monkeypatch.setattr(worker, "_poll_interval_sec", 0)

    worker.run(stop)

    assert len(ctx.backend.sent) == 1


# ---------------------------------------------------------------------------
# 后台线程与 serve-api 接线
# ---------------------------------------------------------------------------


def test_background_thread_sends_overdue_row_and_stops(ctx, store):
    # 一分钟前就该发出的行: 线程一起来就得把它发掉 (用真实时钟, 不等待)
    item = store.enqueue(_reply(), delay_seconds=1, now=time.time() - 60)
    sent = threading.Event()
    real_send = ctx.backend.send_email

    def send_email(draft):
        result = real_send(draft)
        sent.set()
        return result

    ctx.backend.send_email = send_email
    stop = threading.Event()

    thread = start_scheduled_send_worker(
        ctx.config, stop_event=stop, ctx_factory=lambda: ctx
    )
    try:
        assert sent.wait(timeout=10)
    finally:
        stop.set()
        thread.join(timeout=10)

    assert not thread.is_alive()
    assert thread.daemon
    assert store.get(item.schedule_id).status == "sent"


def test_serve_api_starts_the_loop_before_serving():
    """serve-api 收下排队请求, 也必须由它把信发出去: 进程启动时就得拉起循环。"""
    cli_main = Path(__file__).resolve().parents[2] / "src" / "cli" / "main.py"
    text = cli_main.read_text(encoding="utf-8")
    start_marker = "start_scheduled_send_worker("
    assert start_marker in text
    assert text.index(start_marker) < text.index("uvicorn.run(")
