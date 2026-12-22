"""主动档先把回信写好：`src/proactive/reply_drafts.py` 和 worker 的接线。

钉这些行为：
1. 主动档、归用户、回一句就能办完、来源是邮件或 Teams 的任务各开一轮，归属不变；
2. 谨慎档、归助手的、日程来的、不止要回一句的、主动档之前进清单的、已经回过的都不写；
3. 一天 20 份，和自动派发的名额分开；没写成只再试一次；
4. 对方又来了新消息只重写一次，用户回过了就停下；
5. 暂停时照样收尾已经按了发送的。
测试数据全部虚构（example.test 域）；不跑模型，也不跑发送循环。
"""

from __future__ import annotations

import sqlite3

import pytest

from src.config import config
from src.matters.item_draft_send import drop_draft, send_draft
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.proactive import reply_drafts
from src.proactive.auto_start import _used_today, auto_start_since
from src.proactive.settings import load_proactive_settings, save_proactive_settings
from src.sync.async_jobs import AsyncJobRepository
from tests.proactive.test_auto_done import _status, _task, service  # noqa: F401 — service 是夹具
from tests.proactive.test_proactive_lookback import (  # noqa: F401 — env、teams 是夹具
    ACCOUNT,
    DM,
    HOUR_MS,
    ME,
    _mail,
    _say,
    env,
    teams,
)

pytestmark = pytest.mark.asyncio


@pytest.fixture(autouse=True)
def proactive_since(env, monkeypatch):  # noqa: F811
    monkeypatch.setattr(config, "user_email", ME)
    auto_start_since(env.path, env.clock.now)


async def _tick(env, minutes=1) -> None:  # noqa: F811
    env.clock.now += minutes * 60_000
    await env.worker.tick()


def _query(env, sql, *args) -> list[dict]:  # noqa: F811
    with sqlite3.connect(env.path) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(r) for r in conn.execute(sql, args)]


def _rounds(env) -> list[tuple]:  # noqa: F811
    return [
        (r["item_id"], r["idempotency_key"].rsplit(":", 1)[1], r["state"])
        for r in _query(
            env,
            "SELECT * FROM matter_item_dispatch WHERE idempotency_key LIKE 'reply_draft:%' ORDER BY id",
        )
    ]


def _run(env, *, body: str | None = "可以，周三见。") -> None:  # noqa: F811
    """替执行器跑完排着的那一轮。`body` 为空时算失败。"""
    runs = MatterRunService(MatterRepository(env.path), clock_ms=lambda: env.clock.now)
    job = AsyncJobRepository(str(env.path)).claim_next(types=AsyncJobRepository.AGENT_JOB_TYPES)
    dispatch_id = int(job.params["dispatch_id"])
    runs.mark_dispatch_started(dispatch_id, async_job_id=job.job_id)
    if body is None:
        runs.fail_dispatch(dispatch_id, code="E_TEST", message="虚构失败")
        return
    runs.report_item_dispatch(
        "MAT-0001", dispatch_id, {"summary": "写好了。", "reply_draft": {"body": body}}
    )


def _drafts(env) -> list[dict]:  # noqa: F811
    return _query(env, "SELECT * FROM matter_item_draft ORDER BY id")


async def test_replies_are_written_for_the_users_own_tasks(env, teams, service):  # noqa: F811
    _mail(env, 1)
    _mail(env, 2)
    _say(env, teams, DM, 100)
    items = [
        _task(service, "email", "1"),
        _task(service, "email", "2", auto=False),
        _task(service, "teams", f"{ACCOUNT}|{DM}|100"),
    ]
    await _tick(env)
    assert _rounds(env) == [(i["id"], "1", "queued") for i in items]
    assert {
        r["trigger"] for r in _query(
            env, "SELECT json_extract(params_json, '$.trigger_kind') AS trigger FROM async_jobs"
        )
    } == {"auto"}
    owners = _query(env, "SELECT DISTINCT owner_kind FROM matter_item")
    assert owners == [{"owner_kind": "user"}]
    await _tick(env)
    assert len(_rounds(env)) == 3


async def test_careful_mode_writes_nothing(env, service):  # noqa: F811
    _mail(env, 1)
    _task(service, "email", "1")
    save_proactive_settings(env.path, {"autonomy": "careful"})
    await _tick(env)
    assert _rounds(env) == []


async def test_tasks_that_do_not_qualify_are_left(env, service):  # noqa: F811
    _mail(env, 9)
    _task(service, "email", "9")
    env.clock.now += HOUR_MS
    save_proactive_settings(env.path, {"autonomy": "careful"})
    auto_start_since(env.path, env.clock.now)
    save_proactive_settings(env.path, {"autonomy": "proactive"})
    auto_start_since(env.path, env.clock.now)

    for n in range(1, 4):
        _mail(env, n)
    _mail(env, 1003, thread="t-3", ago_ms=HOUR_MS, mailbox="发件箱", sender=ME)
    _task(service, "email", "1", owner="agent")
    _task(service, "email", "2", reply=False)
    _task(service, "email", "3")
    _task(service, "calendar", "none")
    await _tick(env)
    assert _rounds(env) == []


async def test_the_daily_limit_is_its_own(env, service, monkeypatch):  # noqa: F811
    monkeypatch.setattr(reply_drafts, "REPLY_DRAFT_DAILY_LIMIT", 2)
    save_proactive_settings(env.path, {"task_daily_budget_usd": 100})
    for n in range(1, 4):
        _mail(env, n)
        _task(service, "email", str(n))
    await _tick(env)
    assert len(_rounds(env)) == 2
    settings = load_proactive_settings(env.path)
    assert _used_today(service, settings, env.clock.now) == (3, 0)
    await _tick(env, minutes=24 * 60)
    assert len(_rounds(env)) == 3


async def test_the_task_budget_still_applies(env, service):  # noqa: F811
    save_proactive_settings(env.path, {"task_budget_usd": 3, "task_daily_budget_usd": 3})
    for n in (1, 2):
        _mail(env, n)
        _task(service, "email", str(n))
    await _tick(env)
    assert len(_rounds(env)) == 1


async def test_a_failed_round_is_tried_once_more(env, service):  # noqa: F811
    _mail(env, 1)
    item = _task(service, "email", "1")
    await _tick(env)
    _run(env, body=None)
    await _tick(env)
    assert len(_rounds(env)) == 1
    await _tick(env, minutes=15)
    assert [r[1] for r in _rounds(env)] == ["1", "2"]
    _run(env, body=None)
    await _tick(env, minutes=30)
    assert len(_rounds(env)) == 2 and _status(env, item) == "open"


async def test_a_newer_message_is_answered_with_one_rewrite(env, service):  # noqa: F811
    _mail(env, 1)
    _task(service, "email", "1")
    await _tick(env)
    _run(env)
    await _tick(env)
    assert [d["state"] for d in _drafts(env)] == ["ready"]

    _mail(env, 2, thread="t-1", ago_ms=2 * HOUR_MS)
    await _tick(env)
    assert [r[1] for r in _rounds(env)] == ["1", "rewrite"]
    with sqlite3.connect(env.path) as conn:
        conn.execute("UPDATE email_metadata SET created_at=0")
    _run(env)
    await _tick(env)
    assert [(d["source_ref"], d["state"]) for d in _drafts(env)] == [
        ("email:1", "stale"), ("email:2", "ready"),
    ]

    _mail(env, 3, thread="t-1", ago_ms=HOUR_MS)
    await _tick(env)
    await _tick(env)
    assert [d["state"] for d in _drafts(env)] == ["stale", "stale"] and len(_rounds(env)) == 2


async def test_a_dropped_reply_is_not_written_again(env, service):  # noqa: F811
    _mail(env, 1)
    item = _task(service, "email", "1")
    await _tick(env)
    _run(env)
    drop_draft(service, int(_drafts(env)[0]["id"]))
    await _tick(env, minutes=30)
    assert len(_rounds(env)) == 1 and _status(env, item) == "open"


async def test_replying_yourself_stops_the_writing_and_finishes_the_task(env, service):  # noqa: F811
    _mail(env, 1)
    item = _task(service, "email", "1")
    await _tick(env)
    _mail(env, 1001, thread="t-1", ago_ms=HOUR_MS, mailbox="发件箱", sender=ME)
    await _tick(env)
    assert [r[2] for r in _rounds(env)] == ["canceled"] and _status(env, item) == "done"


async def test_a_sent_reply_is_settled_even_while_paused(env, service):  # noqa: F811
    _mail(env, 1)
    item = _task(service, "email", "1")
    await _tick(env)
    _run(env)
    send_draft(service, int(_drafts(env)[0]["id"]))
    with sqlite3.connect(env.path) as conn:
        conn.execute("UPDATE email_scheduled_send SET status='sent'")
    save_proactive_settings(env.path, {"paused": True})
    await _tick(env)
    assert _drafts(env)[0]["state"] == "sent" and _status(env, item) == "done"
