"""用户已经在原会话里回过的任务自动标完成：`src/proactive/auto_done.py`。

钉这些行为：
1. 邮件和 Teams 都认，「回过」和回看同一套判据；没回的不动；
2. 每个条件各缺一个都不动：谨慎档、暂停、用户自己开始的、归助手的、正在做的、事项已结束的、
   来源不是消息的、用户改过状态的；
3. 时间线写明原因，能撤销，撤销后不再标；重启重放不重复。
测试数据全部虚构（example.test 域）。
"""

from __future__ import annotations

import sqlite3

import pytest

from src.matters.intake import intake_resource
from src.matters.repository import MatterRepository
from src.matters.service import Actor
from src.matters.suggestions import MatterSuggestionService
from src.proactive.settings import save_proactive_settings
from src.proactive.worker import ProactiveWorker
from tests.proactive.test_proactive_lookback import (  # noqa: F401 — env、teams 是夹具
    ACCOUNT,
    CHANNEL,
    DM,
    HOUR_MS,
    ME,
    _mail,
    _say,
    env,
    teams,
)

pytestmark = pytest.mark.asyncio

USER = Actor(kind="user")


@pytest.fixture
def service(env):  # noqa: F811
    out = MatterSuggestionService(MatterRepository(env.path), clock_ms=lambda: env.clock.now)
    out.create_matter({"title": "虚构事项", "status": "active"}, idempotency_key="m", source="desktop_ui")
    return out


def _task(service, source_kind: str, ref: str, *, owner="me", auto=True, reply=True) -> dict:
    created = service.create_or_merge_suggestion(
        kind="task", found_by="triage", source_kind=source_kind, dedupe_key=f"triage:{ref}",
        title=f"回复 {ref}", matter_public_id="MAT-0001", proposed_owner=owner, confidence=0.9,
        closes_on_reply=reply,
        source_resource=intake_resource(source_kind, ref) if ref != "none" else None,
    )
    sid = int(created["suggestion"]["id"])
    if auto:
        return service.auto_start_suggestion(sid, owner=owner)["item"]
    return service.start_suggestion(sid, owner=owner, actor=USER)["item"]


def _status(env, item: dict) -> str:  # noqa: F811
    with sqlite3.connect(env.path) as conn:
        return conn.execute("SELECT status FROM matter_item WHERE id=?", (item["id"],)).fetchone()[0]


def _updates(env) -> list[tuple]:  # noqa: F811
    with sqlite3.connect(env.path) as conn:
        return conn.execute(
            "SELECT item_id, actor_kind, source, json_extract(payload_json, '$.reason') FROM matter_event "
            "WHERE kind='item_updated' ORDER BY id"
        ).fetchall()


async def _tick(env) -> None:  # noqa: F811
    env.clock.now += 60_000
    await env.worker.tick()


def _replied_mail(env, internal_id: int) -> None:  # noqa: F811
    _mail(env, internal_id, thread=f"t-{internal_id}")
    _mail(env, internal_id + 1000, thread=f"t-{internal_id}", ago_ms=HOUR_MS, mailbox="发件箱", sender=ME)


# ── 1. 回过的 ───────────────────────────────────────────────────────────────


async def test_replied_emails_are_finished_and_the_rest_are_left(env, service):  # noqa: F811
    _replied_mail(env, 1)
    _replied_mail(env, 2)
    _mail(env, 3)
    # 回复早于这一封：说的是前一封。
    _mail(env, 4)
    _mail(env, 1004, thread="t-4", ago_ms=30 * HOUR_MS, mailbox="发件箱", sender=ME)
    # 草稿不算回过。
    _mail(env, 5)
    _mail(env, 1005, thread="t-5", ago_ms=HOUR_MS, mailbox="草稿箱", sender=ME)
    items = [_task(service, "email", str(n)) for n in range(1, 6)]
    await _tick(env)

    assert [_status(env, i) for i in items] == ["done", "done", "open", "open", "open"]
    assert _updates(env) == [
        (items[0]["id"], "system", "assistant_auto", "replied_email"),
        (items[1]["id"], "system", "assistant_auto", "replied_email"),
    ]
    env.worker = ProactiveWorker(env.path, clock_ms=lambda: env.clock.now, triage_client=env.client)
    await _tick(env)
    assert len(_updates(env)) == 2


async def test_replied_teams_messages_are_finished_per_thread(env, teams, service):  # noqa: F811
    _say(env, teams, DM, 100, ago_ms=3 * HOUR_MS)
    _say(env, teams, DM, 110, ago_ms=2 * HOUR_MS, me=True)
    _say(env, teams, DM, 120, ago_ms=HOUR_MS)
    _say(env, teams, CHANNEL, 200, ago_ms=3 * HOUR_MS, mention=True)
    _say(env, teams, CHANNEL, 210, ago_ms=3 * HOUR_MS, mention=True)
    _say(env, teams, CHANNEL, 220, ago_ms=HOUR_MS, me=True, root=200)
    items = {
        mid: _task(service, "teams", f"{ACCOUNT}|{conv}|{mid}")
        for conv, mid in ((DM, 100), (DM, 120), (CHANNEL, 200), (CHANNEL, 210))
    }
    await _tick(env)
    assert {mid: _status(env, i) for mid, i in items.items()} == {
        100: "done", 120: "open", 200: "done", 210: "open",
    }
    assert {row[3] for row in _updates(env)} == {"replied_teams"}


# ── 2. 不动的 ───────────────────────────────────────────────────────────────


@pytest.mark.parametrize("patch", [{"autonomy": "careful"}, {"paused": True}])
async def test_careful_mode_and_pause_finish_nothing(env, service, patch):  # noqa: F811
    _replied_mail(env, 1)
    item = _task(service, "email", "1")
    save_proactive_settings(env.path, patch)
    await _tick(env)
    assert _status(env, item) == "open"


async def test_a_reply_does_not_finish_a_task_with_more_to_do(env, service):  # noqa: F811
    """「收到，周三给你」不等于做完了：分诊没说回一句就够的，不动。"""
    _replied_mail(env, 1)
    item = _task(service, "email", "1", reply=False)
    await _tick(env)
    assert _status(env, item) == "open"


async def test_a_later_message_that_needs_more_than_a_reply_keeps_it_open(env, service):  # noqa: F811
    _replied_mail(env, 1)
    fields = dict(
        kind="task", found_by="triage", source_kind="email", dedupe_key="triage:1", title="回复 1",
        matter_public_id="MAT-0001", confidence=0.9, source_resource=intake_resource("email", "1"),
    )
    service.create_or_merge_suggestion(**fields, closes_on_reply=True)
    merged = service.create_or_merge_suggestion(**fields, closes_on_reply=False)
    item = service.auto_start_suggestion(int(merged["suggestion"]["id"]), owner="me")["item"]
    await _tick(env)
    assert _status(env, item) == "open"


async def test_tasks_the_user_started_or_the_assistant_owns_are_left(env, service):  # noqa: F811
    for n in (1, 2):
        _replied_mail(env, n)
    items = [
        _task(service, "email", "1", auto=False),
        _task(service, "email", "2", owner="agent"),
        _task(service, "email", "none"),
    ]
    await _tick(env)
    assert [_status(env, i) for i in items] == ["open"] * 3


async def test_a_task_handed_to_the_assistant_is_left_while_it_works(env, service):  # noqa: F811
    _replied_mail(env, 1)
    item = _task(service, "email", "1")
    service.dispatch_item(
        "MAT-0001", item["id"], expected_version=service.get_matter("MAT-0001")["matter"]["version"],
        idempotency_key="hand-over", source="desktop_ui", actor=USER,
    )
    await _tick(env)
    assert _status(env, item) == "open"


async def test_a_finished_matter_is_left(env, service):  # noqa: F811
    _replied_mail(env, 1)
    item = _task(service, "email", "1")
    with sqlite3.connect(env.path) as conn:
        conn.execute("UPDATE matter SET status='done' WHERE public_id='MAT-0001'")
    await _tick(env)
    assert _status(env, item) == "open"


# ── 3. 撤销 ─────────────────────────────────────────────────────────────────


async def test_reopening_it_sticks(env, service):  # noqa: F811
    _replied_mail(env, 1)
    item = _task(service, "email", "1")
    await _tick(env)
    assert _status(env, item) == "done"
    service.update_item(
        "MAT-0001", item["id"], {"status": "open", "completed_at": None},
        expected_version=service.get_matter("MAT-0001")["matter"]["version"],
        idempotency_key="undo", source="desktop_ui", actor=USER,
    )
    await _tick(env)
    assert _status(env, item) == "open"


async def test_a_status_the_user_set_is_respected(env, service):  # noqa: F811
    _replied_mail(env, 1)
    item = _task(service, "email", "1")
    service.update_item(
        "MAT-0001", item["id"], {"status": "in_progress"},
        expected_version=service.get_matter("MAT-0001")["matter"]["version"],
        idempotency_key="mine", source="desktop_ui", actor=USER,
    )
    await _tick(env)
    assert _status(env, item) == "in_progress"
