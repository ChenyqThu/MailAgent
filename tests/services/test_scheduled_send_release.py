"""延迟发送队列的第二种语义 —— 被规则或授权放行的排队行 (阶段 4 契约 3.4、10.3、10.4、10.5)。

人批准的行 (``release_basis='human'``) 照旧; 被放行的行在进程启动、到点后迟迟没被认领、
规则或授权被撤销时撤回不发, 每撤回一行发一条 ``email.send.cancelled`` 和一条通知。
全程 tmp_path 建库、邮件后端用桩、时钟注入; 测试数据全部虚构。
"""

from __future__ import annotations

import sqlite3
import threading
from pathlib import Path
from types import SimpleNamespace

import pytest
from loguru import logger

import src.services.scheduled_send as scheduled_send
from src.mail.backend.types import SendResult
from src.mail.sync_store import SyncStore
from src.services.errors import ServiceInvalidArgError
from src.services.guards import Actor
from src.services.mail_write import ComposeRequest, MailWriteService
from src.services.scheduled_send import (
    MAX_DELAY_SECONDS,
    ScheduledSendStore,
    ScheduledSendWorker,
    cancel_pending_releases,
    report_cancelled_releases,
)

_ACTOR = Actor(kind="http", authenticated=True, label="test")
_SUBJECT = "第三季度预算草案"
_BODY = "附上预算明细，请在周五前确认"
_TO = "carol@example.test"
_CC = "dave@example.test"


class _StubBackend:
    def __init__(self):
        self.sent: list = []
        self._lock = threading.Lock()

    def send_email(self, draft):
        with self._lock:
            self.sent.append(draft)
        return SendResult(success=True, message_id="<s@example.test>", method="smtp")


class _StubCtx:
    def __init__(self, db_path: str):
        self.config = SimpleNamespace(
            sync_store_db_path=db_path, user_email="me@example.test"
        )
        self.sync_store = SimpleNamespace(get=lambda internal_id: None)
        self.email_repo = SimpleNamespace(get_attachments=lambda internal_id: [])
        self.backend = _StubBackend()


class _Clock:
    def __init__(self):
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


class _Events:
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


def _request(subject: str = _SUBJECT) -> ComposeRequest:
    return ComposeRequest(
        internal_id=-1,
        mode="new",
        to=_TO,
        cc=_CC,
        subject=subject,
        body_text=_BODY,
    )


def _release(store, *, hit_id: int, now: float = 1000.0, delay: int = 60, basis="rule"):
    return store.enqueue(
        _request(),
        delay_seconds=delay,
        now=now,
        release_basis=basis,
        release_hit_id=hit_id,
    )


def _human(store, *, now: float = 1000.0, delay: int = 10):
    return store.enqueue(_request(), delay_seconds=delay, now=now)


def _row(db_path, schedule_id) -> dict:
    with sqlite3.connect(db_path) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute(
            "SELECT status, release_basis, release_hit_id, cancel_reason "
            "FROM email_scheduled_send WHERE schedule_id = ?",
            (schedule_id,),
        ).fetchone()
    return dict(row)


def _row_count(db_path) -> int:
    with sqlite3.connect(db_path) as conn:
        return conn.execute("SELECT COUNT(*) FROM email_scheduled_send").fetchone()[0]


def _notifications(db_path) -> list[dict]:
    with sqlite3.connect(db_path) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute(
            "SELECT category, source, severity, dedupe_key, title, body FROM notification"
        ).fetchall()
    return [dict(row) for row in rows]


def _start_up(worker) -> None:
    stop = threading.Event()
    stop.set()
    worker.run(stop)


# ---------------------------------------------------------------------------
# 入队
# ---------------------------------------------------------------------------


def test_enqueue_defaults_to_human_without_hit(store, db_path):
    item = _human(store)
    assert _row(db_path, item.schedule_id) == {
        "status": "pending",
        "release_basis": "human",
        "release_hit_id": None,
        "cancel_reason": None,
    }
    assert (item.release_basis, item.release_hit_id) == ("human", None)


@pytest.mark.parametrize(
    ("basis", "hit_id"),
    [("rule", None), ("task_grant", None), ("human", 5), ("robot", 5)],
)
def test_enqueue_rejects_basis_and_hit_that_do_not_match(store, db_path, basis, hit_id):
    with pytest.raises(ServiceInvalidArgError):
        store.enqueue(
            _request(),
            delay_seconds=60,
            now=1000.0,
            release_basis=basis,
            release_hit_id=hit_id,
        )
    assert _row_count(db_path) == 0


def test_enqueue_accepts_release_window_above_request_cap(store):
    item = _release(store, hit_id=1, delay=300)
    assert 300 > MAX_DELAY_SECONDS
    assert item.send_at == 1300.0


def test_enqueue_on_caller_connection_rolls_back_with_the_caller(store, db_path):
    conn = sqlite3.connect(db_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        item = store.enqueue(
            _request(),
            delay_seconds=60,
            now=1000.0,
            release_basis="rule",
            release_hit_id=3,
            conn=conn,
        )
        # 没有自己提交: 别的连接此刻看不到这一行
        assert store.get(item.schedule_id) is None
        conn.rollback()
    finally:
        conn.close()
    assert _row_count(db_path) == 0

    conn = sqlite3.connect(db_path)
    try:
        conn.execute("BEGIN IMMEDIATE")
        item = store.enqueue(
            _request(),
            delay_seconds=60,
            now=1000.0,
            release_basis="task_grant",
            release_hit_id=4,
            conn=conn,
        )
        conn.commit()
    finally:
        conn.close()
    assert _row(db_path, item.schedule_id)["release_basis"] == "task_grant"
    assert _row(db_path, item.schedule_id)["release_hit_id"] == 4


def test_schedule_send_passes_release_fields_through(ctx, db_path):
    svc = MailWriteService(ctx)
    item = svc.schedule_send(
        _request(),
        actor=_ACTOR,
        delay_seconds=60,
        release_basis="rule",
        release_hit_id=9,
    )
    assert _row(db_path, item.schedule_id)["release_basis"] == "rule"
    assert _row(db_path, item.schedule_id)["release_hit_id"] == 9

    with pytest.raises(ServiceInvalidArgError):
        svc.schedule_send(_request(), actor=_ACTOR, delay_seconds=60, release_basis="rule")
    assert _row_count(db_path) == 1


def test_unfinished_list_carries_release_basis(store):
    human = _human(store)
    released = _release(store, hit_id=2, basis="task_grant")
    assert [(i.schedule_id, i.release_basis) for i in store.list_unfinished()] == [
        (human.schedule_id, "human"),
        (released.schedule_id, "task_grant"),
    ]


# ---------------------------------------------------------------------------
# 人点撤销
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("basis", ["human", "rule"])
def test_user_cancel_writes_user_reason_and_no_cancelled_event(
    store, db_path, events, basis
):
    item = _human(store) if basis == "human" else _release(store, hit_id=1)
    store.cancel(item.schedule_id, now=1001.0)
    assert _row(db_path, item.schedule_id)["cancel_reason"] == "user"
    assert events.of("email.send.cancelled") == []
    assert _notifications(db_path) == []


# ---------------------------------------------------------------------------
# 启动恢复: 被放行的行撤回, 先于第一次认领
# ---------------------------------------------------------------------------


def test_startup_cancels_release_before_first_claim(
    store, ctx, worker, clock, events, db_path
):
    released = _release(store, hit_id=1)
    human = _human(store)
    # 被放行的那行已到点、还在 20 秒宽限内: 没有启动撤回的话这一轮就会发出去
    clock.now = released.send_at + 5

    _start_up(worker)

    assert _row(db_path, released.schedule_id)["status"] == "cancelled"
    assert _row(db_path, released.schedule_id)["cancel_reason"] == "restart"
    assert _row(db_path, human.schedule_id)["status"] == "sent"
    assert len(ctx.backend.sent) == 1


def test_recover_failure_skips_claiming_this_round(
    store, ctx, worker, clock, events, monkeypatch
):
    _human(store)
    _release(store, hit_id=1)
    clock.now = 5000.0
    calls = {"n": 0}
    real = worker._store.cancel_all_pending_releases

    def flaky(**kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            raise sqlite3.OperationalError("database is locked")
        return real(**kwargs)

    monkeypatch.setattr(worker._store, "cancel_all_pending_releases", flaky)

    _start_up(worker)
    assert ctx.backend.sent == []

    _start_up(worker)
    # 第二轮恢复成功: 被放行的撤回, 人批准的发出
    assert len(ctx.backend.sent) == 1


# ---------------------------------------------------------------------------
# 过点撤回
# ---------------------------------------------------------------------------


def test_stale_release_is_cancelled_but_stale_human_still_sends(
    store, ctx, worker, clock, events, db_path
):
    released = _release(store, hit_id=1)
    human = _human(store)
    clock.now = released.send_at + 3600

    assert worker.run_due_once() == 1

    assert _row(db_path, released.schedule_id)["cancel_reason"] == "stale"
    assert _row(db_path, human.schedule_id)["status"] == "sent"
    assert len(ctx.backend.sent) == 1


def test_claim_due_reports_stale_rows_through_stale_out(store):
    released = _release(store, hit_id=1)
    stale: list = []
    assert store.claim_due(now=released.send_at + 21, stale_out=stale) is None
    assert [(i.schedule_id, i.cancel_reason) for i in stale] == [
        (released.schedule_id, "stale")
    ]


# ---------------------------------------------------------------------------
# 撤销规则 / 授权时的撤回: 只撤点名的、还在 pending 的, 用调用方的事务
# ---------------------------------------------------------------------------


def test_cancel_pending_releases_only_touches_named_pending_rows(store, db_path):
    named = _release(store, hit_id=11)
    other = _release(store, hit_id=12)
    human = _human(store)
    claimed = _release(store, hit_id=13, now=900.0)
    sent = _release(store, hit_id=14, now=800.0)
    assert store.claim_due(now=861.0).schedule_id == sent.schedule_id
    store.mark_sent(sent.schedule_id, {"sent": True}, now=861.0)
    assert store.claim_due(now=961.0).schedule_id == claimed.schedule_id

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("BEGIN IMMEDIATE")
        cancelled = cancel_pending_releases(conn, [11, 13, 14], "rule_revoked", 962.0)
        conn.commit()
    finally:
        conn.close()

    assert [i.schedule_id for i in cancelled] == [named.schedule_id]
    assert _row(db_path, named.schedule_id)["cancel_reason"] == "rule_revoked"
    assert _row(db_path, other.schedule_id)["status"] == "pending"
    assert _row(db_path, human.schedule_id)["status"] == "pending"
    assert _row(db_path, claimed.schedule_id)["status"] == "sending"
    assert _row(db_path, sent.schedule_id)["status"] == "sent"


def test_cancel_pending_releases_rolls_back_with_the_caller(store, db_path):
    item = _release(store, hit_id=21, basis="task_grant")
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("BEGIN IMMEDIATE")
        assert len(cancel_pending_releases(conn, [21], "grant_revoked", 1001.0)) == 1
        conn.rollback()
    finally:
        conn.close()
    assert _row(db_path, item.schedule_id)["status"] == "pending"
    assert _row(db_path, item.schedule_id)["cancel_reason"] is None


def test_cancel_pending_releases_handles_more_ids_than_sqlite_variables(store, db_path):
    """一条用了很久的规则可能有上千条命中记录, 一次传进来也不能撞 SQLite 的变量上限。"""
    named = [_release(store, hit_id=h) for h in (7, 1203, 2499)]
    untouched = _release(store, hit_id=9999)
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    # 旧版 SQLite 的缺省上限; 本机的库可能更宽, 这里收紧到最窄的情形
    conn.setlimit(sqlite3.SQLITE_LIMIT_VARIABLE_NUMBER, 999)
    try:
        conn.execute("BEGIN IMMEDIATE")
        cancelled = cancel_pending_releases(conn, list(range(2500)), "rule_revoked", 1001.0)
        conn.commit()
    finally:
        conn.close()

    assert sorted(i.schedule_id for i in cancelled) == sorted(i.schedule_id for i in named)
    for item in named:
        assert _row(db_path, item.schedule_id)["cancel_reason"] == "rule_revoked"
    assert _row(db_path, untouched.schedule_id)["status"] == "pending"


@pytest.mark.parametrize("reason", ["user", "stale", "restart", "app_quit"])
def test_cancel_pending_releases_only_takes_revoke_reasons(db_path, reason):
    conn = sqlite3.connect(db_path)
    try:
        with pytest.raises(ValueError):
            cancel_pending_releases(conn, [1], reason, 1.0)
    finally:
        conn.close()


def test_cancel_all_pending_releases_only_takes_restart_or_quit(store):
    for reason in ("user", "stale", "rule_revoked"):
        with pytest.raises(ValueError):
            store.cancel_all_pending_releases(reason=reason, now=1.0)


# ---------------------------------------------------------------------------
# 系统撤回与认领并发: 同一行只有一方成功
# ---------------------------------------------------------------------------


def test_system_cancel_racing_with_claim_has_exactly_one_winner(store, db_path):
    items = [_release(store, hit_id=100 + i, delay=1) for i in range(30)]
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
            conn = sqlite3.connect(db_path, timeout=30.0)
            conn.row_factory = sqlite3.Row
            try:
                conn.execute("BEGIN IMMEDIATE")
                rows = cancel_pending_releases(
                    conn, [item.release_hit_id], "rule_revoked", due
                )
                conn.commit()
            finally:
                conn.close()
            cancelled.update(row.schedule_id for row in rows)

    threads = [threading.Thread(target=claim_all), threading.Thread(target=cancel_all)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)

    assert claimed.isdisjoint(cancelled)
    assert claimed | cancelled == {item.schedule_id for item in items}
    for item in items:
        expected = "cancelled" if item.schedule_id in cancelled else "sending"
        assert store.get(item.schedule_id).status == expected


# ---------------------------------------------------------------------------
# 事件、通知和日志
# ---------------------------------------------------------------------------


def test_system_cancel_emits_event_and_notification_without_subject_or_body(
    store, worker, clock, events, db_path
):
    released = _release(store, hit_id=1)
    clock.now = released.send_at + 21
    worker.run_due_once()

    assert events.of("email.send.cancelled") == [
        {
            "internal_id": None,
            "data": {
                "schedule_id": released.schedule_id,
                "internal_id": -1,
                "cancel_reason": "stale",
            },
            "source": "scheduled-send",
        }
    ]
    (note,) = _notifications(db_path)
    assert note["dedupe_key"] == f"standing_release_cancelled:{released.schedule_id}"
    assert (note["category"], note["source"], note["severity"]) == (
        "system",
        "standing_rule",
        "warn",
    )
    assert note["title"] == "按规则排队的信没有发出"
    assert _TO in note["body"] and _CC in note["body"]
    assert "到点后没能及时发出" in note["body"]
    assert _SUBJECT not in note["body"] and _BODY not in note["body"]
    assert _SUBJECT not in note["title"]


@pytest.mark.parametrize(
    ("reason", "text"),
    [
        ("rule_revoked", "规则已撤销"),
        ("grant_revoked", "授权已撤销"),
        ("restart", "后台重启"),
        ("app_quit", "应用退出"),
    ],
)
def test_notification_names_the_reason(store, events, db_path, reason, text):
    item = _release(store, hit_id=1)
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute(
            "UPDATE email_scheduled_send SET status='cancelled', cancel_reason=? "
            "WHERE schedule_id=?",
            (reason, item.schedule_id),
        )
        conn.commit()
    finally:
        conn.close()
    report_cancelled_releases(db_path, [store.get(item.schedule_id)])
    (note,) = _notifications(db_path)
    assert text in note["body"]


def test_notification_failure_does_not_undo_the_cancel(
    store, worker, clock, events, db_path, monkeypatch
):
    def broken(*args, **kwargs):
        raise RuntimeError("notify down")

    monkeypatch.setattr(scheduled_send.NotifyCenter, "publish", broken)
    released = _release(store, hit_id=1)
    clock.now = released.send_at + 21
    worker.run_due_once()
    assert _row(db_path, released.schedule_id)["cancel_reason"] == "stale"
    assert len(events.of("email.send.cancelled")) == 1


def test_logs_carry_ids_and_codes_but_no_subject_body_or_recipients(
    store, ctx, worker, clock, events
):
    lines: list[str] = []
    sink = logger.add(lambda message: lines.append(str(message)), level="DEBUG")
    try:
        restarted = _release(store, hit_id=1)
        clock.now = restarted.send_at - 10
        worker.recover()
        stale = _release(store, hit_id=2, now=clock.now)
        clock.now = stale.send_at + 21
        worker.run_due_once()
    finally:
        logger.remove(sink)

    text = "\n".join(lines)
    assert restarted.schedule_id in text and stale.schedule_id in text
    assert "reason=restart" in text and "reason=stale" in text
    for secret in (_SUBJECT, _BODY, _TO, _CC):
        assert secret not in text
