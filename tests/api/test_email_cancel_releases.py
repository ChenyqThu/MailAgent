"""POST /api/email/send/cancel-releases 和 GET /api/email/send 的 release_basis (阶段 4 契约 10.4)。

主进程退出前调撤回接口: 只撤回被规则或授权放行、还在 pending 的行, 人批准的行不动。
路由 → 真实 email_scheduled_send 表 (tmp_path 建库), 不连 SMTP, 不碰真实库。测试数据全部虚构。
"""

from __future__ import annotations

import sqlite3
import time
from pathlib import Path
from types import SimpleNamespace

import pytest

import src.api.auth as auth_mod
import src.api.routers.email as email_router
import src.services.scheduled_send as scheduled_send
from src.mail.sync_store import SyncStore
from src.services.mail_write import ComposeRequest
from src.services.scheduled_send import ScheduledSendStore


@pytest.fixture()
def ctx(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    db_path = str(tmp_path / "sync_store.db")
    SyncStore(db_path)
    stub = SimpleNamespace(
        config=SimpleNamespace(sync_store_db_path=db_path, user_email="me@example.test"),
    )
    monkeypatch.setattr(email_router, "get_service_ctx", lambda: stub)
    published: list[tuple[str, dict]] = []
    monkeypatch.setattr(
        scheduled_send, "safe_publish", lambda name, **kw: published.append((name, kw))
    )
    stub.published = published
    return stub


@pytest.fixture()
def store(ctx):
    return ScheduledSendStore(ctx.config.sync_store_db_path)


def _request() -> ComposeRequest:
    return ComposeRequest(
        internal_id=-1,
        mode="new",
        to="erin@example.test",
        subject="周会纪要",
        body_text="纪要见下",
    )


def _status(ctx, schedule_id) -> tuple[str, str | None]:
    with sqlite3.connect(ctx.config.sync_store_db_path) as conn:
        return conn.execute(
            "SELECT status, cancel_reason FROM email_scheduled_send WHERE schedule_id = ?",
            (schedule_id,),
        ).fetchone()


def test_cancel_releases_cancels_only_released_pending_rows(client, ctx, store):
    now = time.time()
    rule = store.enqueue(
        _request(), delay_seconds=60, now=now, release_basis="rule", release_hit_id=1
    )
    grant = store.enqueue(
        _request(), delay_seconds=60, now=now, release_basis="task_grant", release_hit_id=2
    )
    human = store.enqueue(_request(), delay_seconds=10, now=now)

    r = client.post("/api/email/send/cancel-releases", json={"reason": "app_quit"})

    assert r.status_code == 200, r.text
    assert r.json()["data"] == {"cancelled": 2}
    assert _status(ctx, rule.schedule_id) == ("cancelled", "app_quit")
    assert _status(ctx, grant.schedule_id) == ("cancelled", "app_quit")
    assert _status(ctx, human.schedule_id) == ("pending", None)
    cancelled_events = [kw for name, kw in ctx.published if name == "email.send.cancelled"]
    assert sorted(e["data"]["schedule_id"] for e in cancelled_events) == sorted(
        [rule.schedule_id, grant.schedule_id]
    )
    assert all(e["data"]["cancel_reason"] == "app_quit" for e in cancelled_events)


def test_cancel_releases_without_released_rows_returns_zero(client, ctx, store):
    store.enqueue(_request(), delay_seconds=10, now=time.time())
    r = client.post("/api/email/send/cancel-releases", json={"reason": "app_quit"})
    assert r.status_code == 200, r.text
    assert r.json()["data"] == {"cancelled": 0}
    assert ctx.published == []


@pytest.mark.parametrize(
    "body", [{}, {"reason": "restart"}, {"reason": "user"}, {"reason": "stale"}, None]
)
def test_cancel_releases_only_accepts_app_quit(client, ctx, store, body):
    item = store.enqueue(
        _request(), delay_seconds=60, now=time.time(), release_basis="rule", release_hit_id=1
    )
    r = client.post("/api/email/send/cancel-releases", json=body)
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "E_INVALID_ARG"
    assert _status(ctx, item.schedule_id) == ("pending", None)


def test_cancel_releases_requires_auth(client, ctx, store, monkeypatch):
    item = store.enqueue(
        _request(), delay_seconds=60, now=time.time(), release_basis="rule", release_hit_id=1
    )
    monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)
    r = client.post("/api/email/send/cancel-releases", json={"reason": "app_quit"})
    assert r.status_code == 401
    assert _status(ctx, item.schedule_id) == ("pending", None)


def test_unfinished_list_items_carry_release_basis(client, ctx, store):
    now = time.time()
    human = store.enqueue(_request(), delay_seconds=10, now=now)
    rule = store.enqueue(
        _request(), delay_seconds=60, now=now, release_basis="rule", release_hit_id=1
    )
    items = client.get("/api/email/send").json()["data"]["items"]
    assert [(i["schedule_id"], i["release_basis"]) for i in items] == [
        (human.schedule_id, "human"),
        (rule.schedule_id, "rule"),
    ]
