"""主动档把有把握的建议直接放进清单：`src/proactive/auto_start.py` 和 worker 的接线。

钉这些行为：
1. 每个条件各缺一个都不触发：谨慎档、把握不够、不是分诊建的、上线前的积压、点过「不需要」
   「稍后」的、事项已结束的、「全部暂停」；
2. 归用户的只进清单，归助手的派发，权限和用户自己点「开始」一样；
3. 一天 20 条、其中派发 10 条、任务每日花费上限，超了留在建议卡里，不反复试也不刷日志；
4. 中途退出后下个 tick 接着做完，不重复；同一个会话不重复进清单，用户取消过的不再派；
5. 免打扰时段照样开工，通知遵守免打扰；能撤销。
分诊用桩，不发任何真实调用；测试数据全部虚构。
"""

from __future__ import annotations

import sqlite3

import pytest
import pytest_asyncio
from loguru import logger

from src.agents.cost_ledger import record_job_cost
from src.agents.lanes import lane_of
from src.matters.run_service import MatterRunService
from src.matters.service import Actor, MatterError
from src.matters.suggestions import MatterSuggestionService
from src.notify.prefs import save_notification_prefs
from src.proactive import auto_start
from src.proactive.auto_start import AUTO_DISPATCH_DAILY_LIMIT, AUTO_START_DAILY_LIMIT
from src.proactive.worker import ProactiveWorker
from src.sync.async_jobs import AsyncJobRepository
from tests.proactive.test_proactive_worker import (  # noqa: F401 — env 是夹具
    NEXT_DAY,
    _brief_already_done,
    _facts,
    _intake,
    _notifications,
    _rows,
    _settings,
    _tick,
    at,
    env,
)

pytestmark = pytest.mark.asyncio

USER = Actor(kind="user")


@pytest_asyncio.fixture
async def ready(env):  # noqa: F811
    """已经在主动档跑过一拍（记下了起点）、当天简报已出的环境。"""
    _brief_already_done(env)
    _brief_already_done(env, NEXT_DAY)
    await _tick(env, "09:01")
    env.clock.now = at("09:02")
    return env


def _suggest(env, n: int = 1, **overrides) -> int:  # noqa: F811
    thread = overrides.pop("thread_key", f"thread:t-{n}")
    values = {
        "kind": "task", "found_by": "triage", "source_kind": "email",
        "dedupe_key": f"triage:task:-:{thread}:{n}", "title": f"第 {n} 件事",
        "matter_public_id": env.p1["public_id"], "urgency": "later",
        "proposed_owner": "me", "confidence": 0.7,
    }
    values.update(overrides)
    created = env.service.create_or_merge_suggestion(**values)
    assert created["status"] == "created"
    sid = int(created["suggestion"]["id"])
    with sqlite3.connect(env.path) as conn:
        conn.execute(
            "INSERT INTO matter_intake (source_kind, source_ref, dedupe_key, thread_key, occurred_at, "
            "facts_json, state, verdict, verdict_by, suggestion_id, created_at, updated_at, decided_at) "
            "VALUES ('email',?,?,?,1,'{}','done','suggest_task','model',?,?,?,?)",
            (str(90000 + sid), f"email:auto-{sid}", thread, sid, *[env.clock.now] * 3),
        )
    return sid


def _suggestion(env, sid: int) -> dict:  # noqa: F811
    return _rows(env, "SELECT * FROM matter_suggestion WHERE id=?", (sid,))[0]


def _items(env) -> list[dict]:  # noqa: F811
    return _rows(env, "SELECT * FROM matter_item ORDER BY id")


def _dispatches(env) -> list[dict]:  # noqa: F811
    return _rows(env, "SELECT * FROM matter_item_dispatch ORDER BY id")


# ── 1. 条件 ─────────────────────────────────────────────────────────────────


async def test_a_confident_task_for_the_user_goes_straight_into_the_list(ready):
    sid = _suggest(ready)
    await _tick(ready, "09:03")

    [item] = _items(ready)
    assert (item["title"], item["owner_kind"], item["status"]) == ("第 1 件事", "user", "open")
    assert (item["created_by_kind"], item["found_by"]) == ("system", "triage")
    row = _suggestion(ready, sid)
    assert (row["state"], row["started_owner"], row["started_item_id"]) == ("started", "me", item["id"])
    assert _dispatches(ready) == []
    [event] = _rows(ready, "SELECT actor_kind, source FROM matter_event WHERE kind='item_created'")
    assert event == {"actor_kind": "system", "source": "assistant_auto"}


async def test_a_confident_task_for_the_assistant_is_dispatched_like_the_start_button(ready):
    _suggest(ready, 1, proposed_owner="agent")
    by_hand = _suggest(ready, 2, proposed_owner="agent", confidence=0.6)
    await _tick(ready, "09:03")
    ready.service.start_suggestion(by_hand, owner="agent", actor=USER)

    auto, manual = _dispatches(ready)
    assert (auto["state"], auto["created_by_kind"]) == ("queued", "system")
    same = ("exec_profile", "executor_kind", "executor_id", "budget_usd")
    assert [auto[k] for k in same] == [manual[k] for k in same]
    [event] = _rows(
        ready, "SELECT actor_kind, source FROM matter_event WHERE kind='item_dispatched' ORDER BY id LIMIT 1"
    )
    assert event == {"actor_kind": "system", "source": "assistant_auto"}


async def test_automatic_work_never_takes_the_slots_kept_for_the_user(ready):
    """助手自己开始的走后台通道；用户回答它之后，下一轮是用户在等，走交互通道。"""
    for n in (1, 2):
        _suggest(ready, n, proposed_owner="agent")
    await _tick(ready, "09:03")
    by_hand = _suggest(ready, 3, proposed_owner="agent", confidence=0.6)
    ready.service.start_suggestion(by_hand, owner="agent", actor=USER)

    jobs = AsyncJobRepository(ready.path)

    def lane(dispatch_id: int) -> str:
        [row] = _rows(
            ready, "SELECT async_job_id FROM matter_item_dispatch WHERE id=?", (dispatch_id,)
        )
        job = jobs.get(int(row["async_job_id"]))
        return lane_of(job.job_type, job.params)

    auto, also_auto, manual = [int(d["id"]) for d in _dispatches(ready)]
    assert [lane(d) for d in (auto, also_auto, manual)] == ["background", "background", "interactive"]

    ready.service.fail_dispatch(auto, code="E_GATEWAY_TIMEOUT")
    ready.service.resume_dispatch(
        ready.p1["public_id"], auto, idempotency_key="again", source="desktop_ui", actor=USER
    )
    assert lane(auto) == "interactive"


@pytest.mark.parametrize("confidence", [0.5, 0.69, None])
async def test_a_less_certain_suggestion_stays_a_card(ready, confidence):
    sid = _suggest(ready, confidence=confidence)
    await _tick(ready, "09:03")
    assert _suggestion(ready, sid)["state"] == "pending"
    assert _items(ready) == []


async def test_quick_add_suggestions_stay_cards(ready):
    sid = _suggest(ready, found_by="quick_add", source_kind="quick_add")
    await _tick(ready, "09:03")
    assert _suggestion(ready, sid)["state"] == "pending"


async def test_careful_mode_keeps_everything_a_card_even_after_switching_back(ready):
    _settings(ready, autonomy="careful")
    sid = _suggest(ready, proposed_owner="agent")
    await _tick(ready, "09:03")
    assert _suggestion(ready, sid)["state"] == "pending"

    # 切回主动档：谨慎档里攒下的不会一下子全开工，之后新来的才会。
    _settings(ready, autonomy="proactive")
    await _tick(ready, "09:04")
    ready.clock.now = at("09:05")
    fresh = _suggest(ready, 2)
    await _tick(ready, "09:06")
    assert _suggestion(ready, sid)["state"] == "pending"
    assert _suggestion(ready, fresh)["state"] == "started"


async def test_an_unreadable_autonomy_setting_starts_nothing(ready, monkeypatch):
    sid = _suggest(ready)
    monkeypatch.setattr(auto_start, "load_autonomy", lambda _db: "careful")
    await _tick(ready, "09:03")
    assert _suggestion(ready, sid)["state"] == "pending"


async def test_the_backlog_from_before_the_first_run_is_left_alone(env):  # noqa: F811
    _brief_already_done(env)
    env.clock.now = at("09:00")
    old = _suggest(env)
    await _tick(env, "09:01")
    await _tick(env, "09:02")
    assert _suggestion(env, old)["state"] == "pending"


async def test_paused_starts_nothing(ready):
    sid = _suggest(ready)
    _settings(ready, paused=True)
    await _tick(ready, "09:03")
    assert _suggestion(ready, sid)["state"] == "pending"


async def test_later_and_declined_are_left_alone(ready):
    later, declined = _suggest(ready, 1), _suggest(ready, 2)
    ready.service.later_suggestion(later, later_until_ms=at("09:03"), actor=USER)
    ready.service.decline_suggestion(declined, actor=USER)
    await _tick(ready, "09:05")
    assert [_suggestion(ready, s)["state"] for s in (later, declined)] == ["later", "declined"]
    assert _items(ready) == []


async def test_a_suggestion_on_a_finished_matter_is_left_alone(ready):
    sid = _suggest(ready)
    with sqlite3.connect(ready.path) as conn:
        conn.execute("UPDATE matter SET status='done' WHERE id=?", (ready.p1["id"],))
    await _tick(ready, "09:03")
    assert _suggestion(ready, sid)["state"] == "pending"


async def test_triage_and_auto_start_happen_in_the_same_tick(ready):
    ready.clock.now = at("09:02")
    intake = _intake(ready, fast_lane=1, facts=_facts(direct_to_me=True))
    ready.client.verdicts[intake] = {
        "verdict": "suggest_task", "matter_public_id": ready.p1["public_id"], "title": "确认合同条款",
        "owner_hint": "me", "confidence": 0.9, "reply_is_enough": True,
    }
    await _tick(ready, "09:03")
    [item] = _items(ready)
    assert item["title"] == "确认合同条款"
    [suggestion] = _rows(
        ready, "SELECT closes_on_reply FROM matter_suggestion WHERE started_item_id=?", (item["id"],)
    )
    assert suggestion["closes_on_reply"] == 1


# ── 2. 上限 ─────────────────────────────────────────────────────────────────


async def test_daily_limits(ready):
    mine = [_suggest(ready, n) for n in range(1, AUTO_START_DAILY_LIMIT + 1)]
    agents = [
        _suggest(ready, 100 + n, proposed_owner="agent", urgency="now")
        for n in range(AUTO_DISPATCH_DAILY_LIMIT + 1)
    ]
    _settings(ready, task_budget_usd=0.5)
    await _tick(ready, "09:03")

    # 急的先进：10 条派发，剩下的名额给归用户的；超出的都还是建议卡。
    assert len(_dispatches(ready)) == AUTO_DISPATCH_DAILY_LIMIT == 10
    assert len(_items(ready)) == AUTO_START_DAILY_LIMIT == 20
    assert _suggestion(ready, agents[-1])["state"] == "pending"
    assert sum(_suggestion(ready, s)["state"] == "pending" for s in mine) == 10

    await _tick(ready, "09:04")
    assert len(_items(ready)) == 20
    await _tick(ready, "09:03", NEXT_DAY)
    assert len(_items(ready)) == 31


async def test_an_exhausted_task_budget_keeps_assistant_tasks_as_cards_quietly(ready):
    _settings(ready, task_daily_budget_usd=5.0)
    record_job_cost(
        ready.path, job_id=901, matter_id=ready.p1["id"], dispatch_id=901,
        model=None, cost_usd=5.0, cost_source="unknown", now_ms=at("09:02"),
    )
    agent = _suggest(ready, 1, proposed_owner="agent")
    mine = _suggest(ready, 2)
    lines: list[str] = []
    sink = logger.add(lambda m: lines.append(str(m)), level="INFO")
    try:
        await _tick(ready, "09:03")
        first = len(lines)
        for hhmm in ("09:04", "09:05", "09:06"):
            await _tick(ready, hhmm)
    finally:
        logger.remove(sink)

    assert _suggestion(ready, agent)["state"] == "pending"
    assert _suggestion(ready, mine)["state"] == "started"
    assert len(lines) == first
    assert _dispatches(ready) == []


async def test_running_work_counts_against_the_daily_budget(ready):
    # 每个任务上限 3，每日总额 5：第一条占着 3，第二条还能开，第三条要等前面的跑完。
    _settings(ready, task_budget_usd=3.0, task_daily_budget_usd=5.0)
    sids = [_suggest(ready, n, proposed_owner="agent") for n in range(1, 4)]
    await _tick(ready, "09:03")
    assert [_suggestion(ready, s)["state"] for s in sids] == ["started", "started", "pending"]


# ── 3. 重启、重复、取消 ─────────────────────────────────────────────────────


@pytest.mark.parametrize("broken", ["dispatch_item", "_start_result"])
async def test_a_restart_midway_picks_up_where_it_stopped(ready, monkeypatch, broken):
    sid = _suggest(ready, proposed_owner="agent")

    def crash(*_args, **_kwargs):
        raise RuntimeError("fictional crash")

    with monkeypatch.context() as patched:
        patched.setattr(MatterSuggestionService, broken, crash)
        await _tick(ready, "09:03")
    assert _suggestion(ready, sid)["state"] == "pending"
    assert len(_items(ready)) == 1

    ready.worker = ProactiveWorker(ready.path, clock_ms=ready.clock, triage_client=ready.client)
    await _tick(ready, "09:04")
    row = _suggestion(ready, sid)
    [item], [dispatch] = _items(ready), _dispatches(ready)
    assert (row["state"], row["started_item_id"], row["started_dispatch_id"]) == (
        "started", item["id"], dispatch["id"],
    )
    await _tick(ready, "09:05")
    assert (len(_items(ready)), len(_dispatches(ready))) == (1, 1)


async def test_a_half_started_task_is_finished_even_when_the_day_is_full(ready, monkeypatch):
    sid = _suggest(ready)

    def crash(*_args, **_kwargs):
        raise RuntimeError("fictional crash")

    with monkeypatch.context() as patched:
        patched.setattr(MatterSuggestionService, "_start_result", crash)
        await _tick(ready, "09:03")
    monkeypatch.setattr(auto_start, "AUTO_START_DAILY_LIMIT", 1)
    other = _suggest(ready, 2)
    ready.worker = ProactiveWorker(ready.path, clock_ms=ready.clock, triage_client=ready.client)
    await _tick(ready, "09:04")
    assert [_suggestion(ready, s)["state"] for s in (sid, other)] == ["started", "pending"]


async def test_a_failing_suggestion_is_not_retried_every_minute(ready, monkeypatch):
    bad, good = _suggest(ready, 1, urgency="now"), _suggest(ready, 2)
    calls: list[int] = []
    real = MatterSuggestionService.auto_start_suggestion

    def flaky(self, sid, **kwargs):
        calls.append(sid)
        if sid == bad:
            raise RuntimeError("fictional failure")
        return real(self, sid, **kwargs)

    monkeypatch.setattr(MatterSuggestionService, "auto_start_suggestion", flaky)
    for hhmm in ("09:03", "09:04", "09:05"):
        await _tick(ready, hhmm)
    assert calls == [bad, good]
    await _tick(ready, "09:19")
    assert calls == [bad, good, bad]


async def test_a_canceled_dispatch_is_never_repeated(ready):
    sid = _suggest(ready, proposed_owner="agent")
    await _tick(ready, "09:03")
    [dispatch] = _dispatches(ready)
    ready.service.cancel_dispatch(
        ready.p1["public_id"], dispatch["id"], idempotency_key="cancel", source="desktop_ui", actor=USER
    )
    # 任务做完了，同一个会话又来一件：用户拒绝过助手代劳，留给用户自己点。
    with sqlite3.connect(ready.path) as conn:
        conn.execute("UPDATE matter_item SET status='done'")
    again = _suggest(ready, 2, proposed_owner="agent", thread_key="thread:t-1")
    await _tick(ready, "09:05")
    assert _suggestion(ready, sid)["state"] == "started"
    assert _suggestion(ready, again)["state"] == "pending"
    assert len(_dispatches(ready)) == 1


async def test_one_conversation_does_not_fill_the_list(ready):
    first = _suggest(ready, 1, thread_key="thread:same")
    await _tick(ready, "09:03")
    second = _suggest(ready, 2, thread_key="thread:same")
    await _tick(ready, "09:04")
    assert [_suggestion(ready, s)["state"] for s in (first, second)] == ["started", "pending"]

    # 前一件做完了，新的一件照常进清单。
    with sqlite3.connect(ready.path) as conn:
        conn.execute("UPDATE matter_item SET status='done'")
    await _tick(ready, "09:05")
    assert _suggestion(ready, second)["state"] == "started"


async def test_two_suggestions_from_one_conversation_in_the_same_tick(ready):
    sids = [_suggest(ready, n, thread_key="thread:same") for n in (1, 2)]
    await _tick(ready, "09:03")
    assert [_suggestion(ready, s)["state"] for s in sids] == ["started", "pending"]


async def test_a_teams_chat_is_one_long_conversation_so_only_the_last_day_counts(ready):
    _suggest(ready, 1, thread_key="teams:19:chat@thread.v2")
    await _tick(ready, "09:03")
    ready.clock.now = at("09:02", NEXT_DAY)
    same_day = _suggest(ready, 2, thread_key="teams:19:chat@thread.v2")
    await _tick(ready, "09:02", NEXT_DAY)
    assert _suggestion(ready, same_day)["state"] == "pending"
    await _tick(ready, "09:04", NEXT_DAY)
    assert _suggestion(ready, same_day)["state"] == "started"


# ── 4. 通知和免打扰 ─────────────────────────────────────────────────────────


async def test_quiet_hours_do_not_hold_the_work_back(ready):
    ready.clock.now = at("22:30")
    sid = _suggest(ready, proposed_owner="agent", urgency="now")
    await _tick(ready, "23:00")
    assert _suggestion(ready, sid)["state"] == "started"
    assert len(_dispatches(ready)) == 1
    assert _notifications(ready) == []


def _urgent(env, owner: str) -> int:  # noqa: F811
    intake = _intake(
        env, fast_lane=1, facts=_facts(direct_to_me=True, stakeholder_matter_ids=[env.p1["id"]])
    )
    env.client.verdicts[intake] = {
        "verdict": "suggest_task", "urgency": "now", "matter_public_id": env.p1["public_id"],
        "title": "确认合同条款", "owner_hint": owner, "confidence": 0.9,
    }
    return intake


async def test_an_urgent_task_for_the_user_is_announced_as_added(ready):
    ready.clock.now = at("10:30")
    _urgent(ready, "me")
    await _tick(ready, "10:31")
    [notice] = _notifications(ready)
    assert notice["title"] == "已加进清单：确认合同条款"
    await _tick(ready, "11:30")
    assert len(_notifications(ready)) == 1


async def test_an_urgent_task_the_assistant_took_on_waits_for_its_result(ready):
    ready.clock.now = at("10:30")
    _urgent(ready, "agent")
    await _tick(ready, "10:31")
    await _tick(ready, "11:30")
    assert len(_dispatches(ready)) == 1
    assert _notifications(ready) == []


async def test_an_urgent_task_added_after_work_is_announced_at_the_next_check_in(ready):
    ready.clock.now = at("20:00")
    _urgent(ready, "me")
    await _tick(ready, "20:01")
    assert len(_items(ready)) == 1
    assert _notifications(ready) == []
    await _tick(ready, "11:30", NEXT_DAY)
    [notice] = _notifications(ready)
    assert (notice["title"], notice["body"]) == ("有 1 件事等不了", "确认合同条款")


@pytest.mark.parametrize(
    ("hhmm", "auto", "delivery"),
    [("23:30", True, "center_only"), ("10:30", True, "both"), ("23:30", False, "both")],
)
async def test_results_of_automatic_work_respect_quiet_hours(ready, hhmm, auto, delivery):
    save_notification_prefs(ready.path, {"agentResultsDelivery": "both"})
    sid = _suggest(ready, proposed_owner="agent", confidence=0.9 if auto else 0.6)
    await _tick(ready, "09:03")
    if not auto:
        ready.service.start_suggestion(sid, owner="agent", actor=USER)
    [dispatch] = _dispatches(ready)
    ready.clock.now = at(hhmm)
    runs = MatterRunService(ready.service.repository, clock_ms=ready.clock)
    assert runs.mark_dispatch_started(dispatch["id"], async_job_id=dispatch["async_job_id"]) == "started"
    report = runs.report_item_dispatch(ready.p1["public_id"], dispatch["id"], {"summary": "已核对"})
    assert report["accepted"] is True
    [row] = _rows(ready, "SELECT payload_json FROM notification WHERE source='matter'")
    assert f'"delivery": "{delivery}"' in row["payload_json"]


# ── 5. 撤销、度量 ───────────────────────────────────────────────────────────


async def test_undo_stops_the_work_and_removes_the_task(ready):
    sid = _suggest(ready, proposed_owner="agent")
    await _tick(ready, "09:03")
    ready.service.undo_suggestion(sid, actor=USER)

    [item], [dispatch] = _items(ready), _dispatches(ready)
    assert item["deleted_at"] is not None
    assert dispatch["state"] == "canceled"
    again = ready.service.undo_suggestion(sid, actor=USER)
    assert again["suggestion"]["state"] == "started"

    # 撤销过的会话再来消息，留给用户自己点。
    second = _suggest(ready, 2, thread_key="thread:t-1")
    await _tick(ready, "09:05")
    assert _suggestion(ready, second)["state"] == "pending"


async def test_undo_only_applies_to_started_suggestions(ready):
    sid = _suggest(ready, confidence=0.6)
    with pytest.raises(MatterError) as exc:
        ready.service.undo_suggestion(sid, actor=USER)
    assert exc.value.code == "E_INVALID_STATE"


@pytest.mark.parametrize(("hhmm", "held"), [("23:30", True), ("10:30", False)])
async def test_a_stopped_automatic_run_respects_quiet_hours(ready, hhmm, held):
    _suggest(ready, 1, proposed_owner="agent")
    by_hand = _suggest(ready, 2, proposed_owner="agent", confidence=0.6)
    await _tick(ready, "09:03")
    ready.service.start_suggestion(by_hand, owner="agent", actor=USER)
    ready.clock.now = at(hhmm)
    # 助手自己开始的在免打扰时段不弹横幅；用户自己点的不管时段。
    assert [ready.service.hold_dispatch_banner(d) for d in _dispatches(ready)] == [held, False]
