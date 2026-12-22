"""`ProactiveWorker`（阶段 2 契约 6.1、6.3、6.4、6.6）：`src/proactive/worker.py`。

钉这些行为：
1. 一个 tick 的分段：暂停时只做清理、不分诊不通知；免打扰不调分诊；工作时段外照样分诊；
   一段抛异常不影响其余段；预算拦下、暂停切换发 `status` 事件；普通信号排队满 3 分钟或满
   10 条就分诊一批，失败后 15 分钟内不再试，预算拦下后不空转；
2. 日间查看：时刻判断、启动后只补当前这一个、水位无变化跳过、一次至多一条通知、
   `notified_at` 写过的不再挑出、`output_json` 的 `delivery`；
3. 事件直达：三类各自的条件和去重键，快速通道「等不了」的建议，没有要投递的 tick 不写行；
4. 每日清理：一个本地日一次、孤儿 running 转 failed、各保留期；
5. 用假时钟跑通一个工作日。
分诊一律用桩，不发任何真实调用；测试数据全部虚构。
"""

from __future__ import annotations

import asyncio
import json
import re
import sqlite3
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from src.llm_agent.client import LLMCallError, LLMResult
from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.service import Actor
from src.matters.suggestions import MatterSuggestionService
from src.proactive import runs
from src.proactive import worker as worker_mod
from src.proactive.settings import save_proactive_settings
from src.proactive.worker import MAINTENANCE_STATE_KEY, ProactiveWorker

UNPRICED = "acme-fictional-model-9"
DAY = "2027-01-18"  # 周一
NEXT_DAY = "2027-01-19"
DAY_MS = 24 * 60 * 60 * 1000


def at(hhmm: str, day: str = DAY) -> int:
    dt = datetime.fromisoformat(f"{day}T{hhmm}:00").replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)


class Clock:
    def __init__(self, now: int):
        self.now = now

    def __call__(self) -> int:
        return self.now


def _result(tool_input) -> LLMResult:
    return LLMResult(
        tool_input=tool_input, input_tokens=10, output_tokens=5,
        cache_creation_input_tokens=0, cache_read_input_tokens=0, model=UNPRICED, latency_ms=1,
    )


class StubClient:
    """按批里出现的信号 id 逐条给出判定；``verdicts`` 是 ``{intake_id: 结果字段}``，没写的判忽略。

    缺省的把握低于直接进清单的门槛，建议都留在牌堆里；直接进清单的见 `test_auto_start.py`。
    """

    def __init__(self, verdicts=None):
        self.verdicts = verdicts if verdicts is not None else {}
        self.calls: list[list[int]] = []
        #: 设了就在下一次调用时抛出一次，模拟分诊途中应用退出
        self.interrupt: BaseException | None = None

    async def classify(self, **kwargs):
        ids = [int(i) for i in re.findall(r"_START id=(\d+)", kwargs["user_content"])]
        self.calls.append(ids)
        if self.interrupt is not None:
            exc, self.interrupt = self.interrupt, None
            raise exc
        results = []
        for intake_id in ids:
            extra = self.verdicts.get(intake_id, {"verdict": "ignore"})
            results.append({"signal_ids": [intake_id], "urgency": "later", "confidence": 0.6, **extra})
        return _result({"results": results})

    async def close(self):
        pass


@pytest.fixture
def env(tmp_path, monkeypatch):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    save_proactive_settings(path, {"timezone": "UTC", "triage_model": UNPRICED})
    clock = Clock(at("08:00"))
    service = MatterSuggestionService(MatterRepository(path), clock_ms=clock)
    p0 = service.create_matter(
        {"title": "年度合同续签", "status": "active", "priority": "p0"},
        idempotency_key="seed-p0", source="desktop_ui",
    )["matter"]
    p1 = service.create_matter(
        {"title": "供应商比价", "status": "active"}, idempotency_key="seed-p1", source="desktop_ui"
    )["matter"]
    events: list[str] = []
    monkeypatch.setattr(
        worker_mod, "safe_publish", lambda name, data=None, **_: events.append(data["scope"])
    )
    client = StubClient()
    worker = ProactiveWorker(path, clock_ms=clock, triage_client=client)
    return SimpleNamespace(
        path=path, clock=clock, service=service, p0=p0, p1=p1, events=events,
        client=client, worker=worker,
    )


def _facts(**overrides) -> dict:
    facts = {
        "v": 1, "sender_kind": "person", "direct_to_me": False, "cc_only": False,
        "mention": False, "watched": False, "importance_high": False,
        "thread_subscribed_matter_ids": [], "stakeholder_matter_ids": [],
        "core_stakeholder_matter_ids": [], "linked_matter_ids": [], "p0_matter_ids": [],
        "teams_chat_type": None, "teams_trigger_reason": None, "llm_expected": False,
    }
    facts.update(overrides)
    return facts


_REF = iter(range(1000, 100000))


def _intake(
    env, *, state="queued", fast_lane=0, facts=None, thread_key=None, created_at=None,
    queued_at=None, rule_code="E6",
) -> int:
    ref = next(_REF)
    created = env.clock.now if created_at is None else created_at
    with sqlite3.connect(env.path) as conn:
        return int(
            conn.execute(
                "INSERT INTO matter_intake (source_kind, source_ref, dedupe_key, thread_key, "
                "occurred_at, facts_json, state, fast_lane, rule_code, created_at, updated_at) "
                "VALUES ('email',?,?,?,?,?,?,?,?,?,?)",
                (str(ref), f"email:{ref}", thread_key or f"thread:{ref}", created,
                 json.dumps(facts or _facts()), state, fast_lane,
                 None if state == "pending" else rule_code, created,
                 created if queued_at is None else queued_at),
            ).lastrowid
        )


def _urgent_task(env, matter=None, title="确认合同条款") -> dict:
    return {
        "verdict": "suggest_task", "urgency": "now",
        "matter_public_id": (matter or env.p0)["public_id"], "title": title,
    }


def _rows(env, sql: str, params=()) -> list[dict]:
    with sqlite3.connect(env.path) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(r) for r in conn.execute(sql, params)]


def _runs(env, kind=None) -> list[dict]:
    rows = _rows(env, "SELECT * FROM proactive_run ORDER BY id")
    for row in rows:
        row["output"] = json.loads(row["output_json"]) if row["output_json"] else None
    return [r for r in rows if kind is None or r["kind"] == kind]


def _notifications(env) -> list[dict]:
    return _rows(env, "SELECT * FROM notification WHERE source LIKE 'proactive.%' ORDER BY id")


async def _tick(env, hhmm: str, day: str = DAY) -> None:
    env.clock.now = at(hhmm, day)
    await env.worker.tick()


def _settings(env, **patch) -> None:
    save_proactive_settings(env.path, patch)


def _brief_already_done(env, day: str = DAY) -> None:
    """占掉当天的简报，免得第一个 tick 先补生成简报、把排队的信号分诊掉。"""
    run_id = runs.start_run(env.path, kind="brief", local_day=day, now_ms=at("08:30", day), slot_key=f"brief:{day}")
    runs.finish_run(env.path, run_id, status="ok", now_ms=at("08:30", day), output={"v": 1})


# ── 1. tick 的分段 ──────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_paused_does_nothing_but_cleanup_and_signals_stay(env):
    _settings(env, paused=True)
    pending = _intake(env, state="pending", facts=_facts(direct_to_me=True))
    queued = _intake(env, fast_lane=1, facts=_facts(direct_to_me=True))
    env.client.verdicts[queued] = _urgent_task(env)
    for hhmm in ("08:30", "10:00", "11:30"):
        await _tick(env, hhmm)
    assert env.client.calls == []
    assert _notifications(env) == []
    assert [r["kind"] for r in _runs(env)] == []
    states = {r["id"]: r["state"] for r in _rows(env, "SELECT id, state FROM matter_intake")}
    assert states == {pending: "pending", queued: "queued"}
    # 每日清理照做
    assert _rows(env, "SELECT value FROM sync_state WHERE key=?", (MAINTENANCE_STATE_KEY,)) == [
        {"value": DAY}
    ]


@pytest.mark.asyncio
async def test_pause_toggle_publishes_status(env):
    await _tick(env, "07:00")
    assert "status" not in env.events
    _settings(env, paused=True)
    await _tick(env, "07:01")
    _settings(env, paused=False)
    await _tick(env, "07:02")
    assert env.events.count("status") == 2


@pytest.mark.asyncio
async def test_quiet_hours_never_call_triage(env):
    queued = _intake(env, fast_lane=1, facts=_facts(direct_to_me=True))
    for _ in range(12):
        _intake(env)
    env.client.verdicts[queued] = _urgent_task(env)
    await _tick(env, "23:00")
    await _tick(env, "07:59", NEXT_DAY)
    assert env.client.calls == []
    assert _notifications(env) == []


@pytest.mark.asyncio
async def test_off_hours_run_the_fast_lane_and_the_batch(env):
    slow = _intake(env, fast_lane=0, facts=_facts(direct_to_me=True))
    fast = _intake(env, fast_lane=1, facts=_facts(direct_to_me=True))
    await _tick(env, "19:00")
    assert env.client.calls == [[fast], [slow]]


@pytest.mark.asyncio
async def test_rule_screening_runs_every_tick(env):
    pending = _intake(env, state="pending", facts=_facts(sender_kind="robot"))
    await _tick(env, "19:00")
    [row] = _rows(env, "SELECT state, rule_code FROM matter_intake WHERE id=?", (pending,))
    assert row == {"state": "done", "rule_code": "E3"}


@pytest.mark.asyncio
async def test_one_failing_segment_does_not_stop_the_others(env, monkeypatch):
    async def boom(*_args, **_kwargs):
        raise RuntimeError("fictional failure")

    monkeypatch.setattr(env.worker, "_triage_and_direct", boom)
    await _tick(env, "08:30")
    assert [r["kind"] for r in _runs(env)] == ["brief"]
    assert _rows(env, "SELECT value FROM sync_state WHERE key=?", (MAINTENANCE_STATE_KEY,))


@pytest.mark.asyncio
async def test_budget_block_publishes_status_once_a_day(env):
    _settings(env, daily_budget_usd=0.5)
    first = _intake(env, fast_lane=1, facts=_facts(direct_to_me=True))
    await _tick(env, "10:00")  # 一次兜底价 0.50，用满
    assert env.client.calls == [[first]]
    env.events.clear()
    _intake(env, fast_lane=1, facts=_facts(direct_to_me=True))
    await _tick(env, "10:01")
    await _tick(env, "10:02")
    assert env.client.calls == [[first]]
    assert env.events.count("status") == 1
    assert [(r["status"], r["reason"]) for r in _runs(env, "triage")] == [
        ("ok", None), ("blocked", "budget")
    ]


# ── 1b. 普通信号分批处理 ─────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_batch_runs_once_the_oldest_signal_waited_three_minutes(env):
    _brief_already_done(env)
    env.clock.now = at("10:00")
    first = _intake(env)
    await _tick(env, "10:02")
    second = _intake(env)
    assert env.client.calls == []
    await _tick(env, "10:03")
    assert env.client.calls == [[first, second]]


@pytest.mark.asyncio
async def test_batch_runs_at_ten_queued_signals_without_waiting(env):
    _brief_already_done(env)
    env.clock.now = at("10:00")
    ids = [_intake(env) for _ in range(9)]
    await _tick(env, "10:00")
    assert env.client.calls == []
    ids.append(_intake(env))
    await _tick(env, "10:01")
    assert env.client.calls == [ids]


@pytest.mark.asyncio
async def test_each_tick_takes_at_most_one_batch(env):
    _brief_already_done(env)
    env.clock.now = at("10:00")
    for _ in range(35):
        _intake(env)
    await _tick(env, "10:00")
    assert [len(c) for c in env.client.calls] == [20]
    await _tick(env, "10:01")
    assert [len(c) for c in env.client.calls] == [20, 15]


@pytest.mark.asyncio
async def test_waiting_time_counts_from_entering_the_queue(env):
    """等预处理标签的信号写入十分钟后才放行，排队时长不从写入时刻算。"""
    _brief_already_done(env)
    queued = _intake(env, created_at=at("09:50"), queued_at=at("10:00"))
    await _tick(env, "10:02")
    assert env.client.calls == []
    await _tick(env, "10:03")
    assert env.client.calls == [[queued]]


@pytest.mark.asyncio
async def test_after_a_failed_triage_the_batch_waits_fifteen_minutes_across_restarts(env):
    _brief_already_done(env)
    env.clock.now = at("10:00")
    queued = _intake(env)
    env.client.interrupt = LLMCallError("gateway E_UPSTREAM fictional")
    await _tick(env, "10:03")
    assert env.client.calls == [[queued]]
    fresh = _intake(env)
    # 应用重启：新的 worker 只有库里的运行记录可看
    env.worker = ProactiveWorker(env.path, clock_ms=env.clock, triage_client=env.client)
    for minute in range(4, 18):
        await _tick(env, f"10:{minute:02d}")
    assert env.client.calls == [[queued]]
    await _tick(env, "10:18")
    assert env.client.calls == [[queued], [queued, fresh]]


@pytest.mark.asyncio
async def test_a_fast_lane_failure_also_holds_the_batch_back(env):
    _brief_already_done(env)
    env.clock.now = at("09:59")
    slow = _intake(env)
    fast = _intake(env, fast_lane=1)
    env.client.interrupt = LLMCallError("gateway E_UPSTREAM fictional")
    await _tick(env, "10:05")
    await _tick(env, "10:06")
    assert env.client.calls == [[fast]]
    await _tick(env, "10:20")
    assert env.client.calls == [[fast], [slow, fast]]


@pytest.mark.asyncio
async def test_signals_the_model_skipped_do_not_retrigger_every_tick(env):
    """调用成功但一条都没判：条数条件还满足，也要等 15 分钟，否则三分钟用完三次机会。"""
    _brief_already_done(env)
    env.clock.now = at("10:00")
    ids = [_intake(env) for _ in range(10)]

    async def judge_nothing(**kwargs):
        env.client.calls.append([int(i) for i in re.findall(r"_START id=(\d+)", kwargs["user_content"])])
        return _result({"results": []})

    env.client.classify = judge_nothing
    for hhmm in ("10:00", "10:01", "10:05", "10:14"):
        await _tick(env, hhmm)
    assert env.client.calls == [ids]
    await _tick(env, "10:15")
    assert env.client.calls == [ids, ids]


@pytest.mark.asyncio
async def test_batch_results_go_through_the_same_direct_path(env):
    _brief_already_done(env)
    env.clock.now = at("10:00")
    urgent = _intake(env, facts=_facts(direct_to_me=True, stakeholder_matter_ids=[env.p1["id"]]))
    env.client.verdicts[urgent] = _urgent_task(env, matter=env.p1, title="今天内回复报价")
    await _tick(env, "10:03")
    [run] = _runs(env, "direct")
    assert run["output"]["rule"] == "urgent_suggestion"
    assert [n["title"] for n in _notifications(env)] == ["助手建议：今天内回复报价"]


@pytest.mark.asyncio
async def test_budget_block_stops_the_batch_until_the_budget_changes(env, monkeypatch):
    _brief_already_done(env)
    _settings(env, daily_budget_usd=0.5)
    env.clock.now = at("10:00")
    first = _intake(env)
    await _tick(env, "10:03")  # 一次兜底价 0.50，用满
    assert env.client.calls == [[first]]

    attempts = []
    original = worker_mod.run_triage

    async def spy(*args, **kwargs):
        attempts.append(kwargs["fast_lane_only"])
        return await original(*args, **kwargs)

    monkeypatch.setattr(worker_mod, "run_triage", spy)
    second = _intake(env)
    for minute in range(6, 16):
        await _tick(env, f"10:{minute:02d}")
    assert attempts.count(False) == 1
    assert [r["status"] for r in _runs(env, "triage")] == ["ok", "blocked"]

    _settings(env, daily_budget_usd=5)
    await _tick(env, "10:16")
    assert env.client.calls == [[first], [second]]


# ── 2. 日间查看 ─────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_check_in_slots_follow_the_interval_and_only_inside_work_hours(env):
    # 缺省 09:00–18:00、间隔 150：11:30、14:00、16:30
    for hhmm in ("09:00", "11:29", "11:30", "11:45", "14:00", "16:30", "17:59", "18:00", "20:00"):
        await _tick(env, hhmm)
    assert [r["slot_key"] for r in _runs(env, "check_in")] == [
        f"check_in:{DAY}T11:30", f"check_in:{DAY}T14:00", f"check_in:{DAY}T16:30"
    ]


@pytest.mark.asyncio
async def test_after_restart_only_the_current_slot_is_run(env):
    await _tick(env, "15:10")
    assert [r["slot_key"] for r in _runs(env, "check_in")] == [f"check_in:{DAY}T14:00"]


@pytest.mark.asyncio
async def test_a_slot_runs_once_even_if_new_signals_arrive_inside_it(env):
    _brief_already_done(env)
    await _tick(env, "11:30")
    late = _intake(env, facts=_facts(direct_to_me=True))
    env.client.verdicts[late] = _urgent_task(env)
    await _tick(env, "11:45")
    assert env.client.calls == [[late]] and len(_runs(env, "check_in")) == 1
    await _tick(env, "14:00")
    assert env.client.calls == [[late]]
    assert [r["slot_key"][-5:] for r in _runs(env, "check_in")] == ["11:30", "14:00"]


@pytest.mark.asyncio
async def test_no_change_and_nothing_queued_is_skipped(env):
    _brief_already_done(env)
    await _tick(env, "11:30")
    await _tick(env, "14:00")
    first, second = _runs(env, "check_in")
    assert (first["status"], first["output"]["delivery"]) == ("ok", "none")
    assert (second["status"], second["reason"]) == ("skipped", "no_change")
    assert env.client.calls == []


@pytest.mark.asyncio
async def test_queued_signals_prevent_a_skip(env):
    _brief_already_done(env)
    _settings(env, daily_budget_usd=0.5)
    await _tick(env, "11:30")
    _runs_before = len(_runs(env, "triage"))
    # 预算已被别处花光，排队的信号分诊不了；水位不变，但 queued>0 不能跳过
    run_id = runs.start_run(env.path, kind="triage", local_day=DAY, now_ms=at("12:00"))
    runs.finish_run(env.path, run_id, status="ok", now_ms=at("12:00"), cost_usd=0.5, cost_source="fallback")
    _intake(env)
    await _tick(env, "14:00")
    await _tick(env, "16:30")
    statuses = [r["status"] for r in _runs(env, "check_in")]
    assert statuses == ["ok", "ok", "ok"]
    assert len(_runs(env, "triage")) == _runs_before + 2  # 自己写的一行 + 一行 blocked


@pytest.mark.asyncio
async def test_check_in_sends_one_summary_for_several_findings(env):
    _brief_already_done(env)
    a = _intake(env, queued_at=at("11:29"), facts=_facts(direct_to_me=True, stakeholder_matter_ids=[env.p0["id"]]))
    b = _intake(env, queued_at=at("11:29"), facts=_facts(direct_to_me=True, stakeholder_matter_ids=[env.p0["id"]]))
    env.client.verdicts.update({a: _urgent_task(env, title="回复法务"), b: _urgent_task(env, title="签字")})
    await _tick(env, "11:30")
    [run] = _runs(env, "check_in")
    assert run["output"] == {"triaged": 2, "findings": 2, "delivery": "sent", "deferred": 0}
    [note] = _notifications(env)
    assert (note["source"], note["category"], note["severity"]) == (
        "proactive.check_in", "action_required", "warn"
    )
    assert note["title"] == "有 2 件事等不了"
    assert note["dedupe_key"] == f"proactive:check_in:check_in:{DAY}T11:30"
    assert json.loads(note["payload_json"]) == {
        "link": {"type": "route", "to": "/today"}, "proactive": {"kind": "check_in"}
    }
    notified = _rows(env, "SELECT notified_at FROM matter_suggestion")
    assert notified and all(r["notified_at"] == at("11:30") for r in notified)


@pytest.mark.asyncio
async def test_notified_suggestions_are_not_picked_again(env):
    _brief_already_done(env)
    a = _intake(env, queued_at=at("11:29"), facts=_facts(direct_to_me=True, stakeholder_matter_ids=[env.p0["id"]]))
    env.client.verdicts[a] = _urgent_task(env)
    await _tick(env, "11:30")
    _intake(env)  # 水位变了，查看会运行
    await _tick(env, "14:00")
    second = _runs(env, "check_in")[1]
    assert (second["status"], second["output"]["findings"], second["output"]["delivery"]) == (
        "ok", 0, "none"
    )
    assert len(_notifications(env)) == 1


@pytest.mark.asyncio
async def test_check_in_over_the_limit_is_deferred_but_still_marked(env):
    _brief_already_done(env)
    _settings(env, daily_notification_limit=0)
    a = _intake(env, queued_at=at("11:29"), facts=_facts(direct_to_me=True, stakeholder_matter_ids=[env.p0["id"]]))
    env.client.verdicts[a] = _urgent_task(env)
    await _tick(env, "11:30")
    [run] = _runs(env, "check_in")
    assert run["output"]["delivery"] == "deferred_limit" and run["output"]["deferred"] == 1
    assert _notifications(env) == []
    assert _rows(env, "SELECT notified_at FROM matter_suggestion")[0]["notified_at"] == at("11:30")


@pytest.mark.asyncio
async def test_check_in_killed_before_its_row_is_redone_without_a_second_notification(env, monkeypatch):
    _brief_already_done(env)
    a = _intake(env, queued_at=at("11:29"), facts=_facts(direct_to_me=True, stakeholder_matter_ids=[env.p0["id"]]))
    env.client.verdicts[a] = _urgent_task(env)
    original = env.worker._record_slot
    armed = {"on": True}

    def killed_before_writing(kind, *args, **kwargs):
        if kind == "check_in" and armed["on"]:
            armed["on"] = False
            raise asyncio.CancelledError  # 投递和写 notified_at 之后、写行之前应用退出
        return original(kind, *args, **kwargs)

    monkeypatch.setattr(env.worker, "_record_slot", killed_before_writing)
    with pytest.raises(asyncio.CancelledError):
        await _tick(env, "11:30")
    assert _runs(env, "check_in") == []
    assert len(_notifications(env)) == 1
    await _tick(env, "11:31")  # 还在 11:30 这个时刻里，重来
    [run] = _runs(env, "check_in")
    assert (run["slot_key"], run["status"]) == (f"check_in:{DAY}T11:30", "ok")
    assert run["output"] == {"triaged": 0, "findings": 0, "delivery": "none", "deferred": 0}
    assert len(_notifications(env)) == 1
    assert len(env.client.calls) == 1


# ── 3. 事件直达 ─────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_p0_matter_new_message_once_per_thread_per_day(env):
    _brief_already_done(env)
    first = _intake(env, fast_lane=1, facts=_facts(mention=True), thread_key="thread:contract")
    env.client.verdicts[first] = {"verdict": "attach", "matter_public_id": env.p0["public_id"]}
    await _tick(env, "10:00")
    second = _intake(env, fast_lane=1, facts=_facts(mention=True), thread_key="thread:contract")
    env.client.verdicts[second] = {"verdict": "attach", "matter_public_id": env.p0["public_id"]}
    await _tick(env, "10:05")
    [run] = _runs(env, "direct")
    assert run["output"]["rule"] == "p0_matter"
    key = f"proactive:direct:matter:{env.p0['public_id']}:thread:contract:{DAY}"
    assert run["output"]["dedupe_key"] == key
    [note] = _notifications(env)
    assert note["title"] == "「年度合同续签」来了新消息"
    assert json.loads(note["payload_json"])["link"] == {"type": "matter", "publicId": env.p0["public_id"]}
    # 第二天同一线程可以再来一条
    third = _intake(env, fast_lane=1, facts=_facts(mention=True), thread_key="thread:contract")
    env.client.verdicts[third] = {"verdict": "attach", "matter_public_id": env.p0["public_id"]}
    _brief_already_done(env, NEXT_DAY)
    await _tick(env, "10:00", NEXT_DAY)
    assert len(_runs(env, "direct")) == 2


@pytest.mark.asyncio
async def test_p0_rule_needs_direct_or_mention_and_a_p0_matter(env):
    _brief_already_done(env)
    plain = _intake(env, fast_lane=1, facts=_facts(importance_high=True))
    env.client.verdicts[plain] = {"verdict": "attach", "matter_public_id": env.p0["public_id"]}
    p1 = _intake(env, fast_lane=1, facts=_facts(direct_to_me=True))
    env.client.verdicts[p1] = {"verdict": "attach", "matter_public_id": env.p1["public_id"]}
    await _tick(env, "10:00")
    assert _runs(env, "direct") == []
    assert _notifications(env) == []


@pytest.mark.asyncio
async def test_core_stakeholder_once_per_signal(env):
    _brief_already_done(env)
    core = _intake(
        env, fast_lane=1,
        facts=_facts(direct_to_me=True, core_stakeholder_matter_ids=[env.p1["id"]]),
    )
    env.client.verdicts[core] = {"verdict": "attach", "matter_public_id": env.p1["public_id"]}
    ignored = _intake(
        env, fast_lane=1,
        facts=_facts(direct_to_me=True, core_stakeholder_matter_ids=[env.p1["id"]]),
    )
    await _tick(env, "10:00")
    [run] = _runs(env, "direct")
    assert run["output"]["rule"] == "core_stakeholder"
    assert run["output"]["dedupe_key"] == f"proactive:direct:intake:{core}"
    assert ignored != core
    await _tick(env, "10:01")
    assert len(_runs(env, "direct")) == 1


@pytest.mark.asyncio
async def test_core_stakeholder_judged_ignore_gets_no_direct(env):
    _brief_already_done(env)
    _intake(
        env, fast_lane=1,
        facts=_facts(direct_to_me=True, core_stakeholder_matter_ids=[env.p1["id"]]),
    )
    await _tick(env, "10:00")  # 桩对没写判定的信号一律判 ignore
    assert env.client.calls and _runs(env, "direct") == []
    assert _notifications(env) == []


@pytest.mark.asyncio
async def test_suggestion_already_notified_by_a_check_in_gets_no_direct_on_merge(env):
    _brief_already_done(env)
    first = _intake(env, queued_at=at("11:29"), facts=_facts(direct_to_me=True, stakeholder_matter_ids=[env.p1["id"]]), thread_key="thread:quote")
    env.client.verdicts[first] = _urgent_task(env, matter=env.p1, title="回复报价")
    await _tick(env, "11:30")  # 日间查看分诊并汇总通知，写 notified_at
    assert [r["output"]["delivery"] for r in _runs(env, "check_in")] == ["sent"]
    later = _intake(env, fast_lane=1, facts=_facts(direct_to_me=True, stakeholder_matter_ids=[env.p1["id"]]), thread_key="thread:quote")
    env.client.verdicts[later] = _urgent_task(env, matter=env.p1, title="回复报价")
    await _tick(env, "11:40")  # 快速通道把新信号并进同一条建议，结果仍是 now
    [suggestion] = _rows(env, "SELECT intake_count, urgency FROM matter_suggestion")
    assert suggestion == {"intake_count": 2, "urgency": "now"}
    assert _runs(env, "direct") == []
    assert [n["source"] for n in _notifications(env)] == ["proactive.check_in"]


@pytest.mark.asyncio
async def test_due_within_two_hours_once_per_due_time(env):
    _brief_already_done(env)
    item = env.service.create_item(
        env.p1["public_id"], {"kind": "action", "title": "提交比价表", "due_at": at("11:00")},
        expected_version=env.service.get_matter(env.p1["public_id"])["matter"]["version"],
        idempotency_key="item-1", source="desktop_ui", actor=Actor(kind="user"),
    )["item"]
    await _tick(env, "08:59")  # 两小时之外
    assert _runs(env, "direct") == []
    await _tick(env, "09:00")
    await _tick(env, "09:01")
    [run] = _runs(env, "direct")
    key = f"proactive:direct:due:{env.p1['public_id']}:{item['id']}:{at('11:00')}"
    assert (run["output"]["rule"], run["output"]["dedupe_key"]) == ("due_2h", key)
    [note] = _notifications(env)
    assert note["title"] == "「提交比价表」两小时内到期"
    assert json.loads(note["payload_json"])["link"] == {
        "type": "matter", "publicId": env.p1["public_id"], "itemId": item["id"],
    }


@pytest.mark.asyncio
async def test_fast_lane_urgent_suggestion_is_delivered_once(env):
    _brief_already_done(env)
    urgent = _intake(env, fast_lane=1, facts=_facts(direct_to_me=True, stakeholder_matter_ids=[env.p1["id"]]))
    env.client.verdicts[urgent] = _urgent_task(env, matter=env.p1, title="今天内回复报价")
    await _tick(env, "10:00")
    [run] = _runs(env, "direct")
    [suggestion] = _rows(env, "SELECT id, notified_at FROM matter_suggestion")
    assert run["output"]["rule"] == "urgent_suggestion"
    assert run["output"]["dedupe_key"] == f"proactive:direct:suggestion:{suggestion['id']}"
    assert suggestion["notified_at"] == at("10:00")
    assert _notifications(env)[0]["title"] == "助手建议：今天内回复报价"
    await _tick(env, "10:01")
    assert len(_runs(env, "direct")) == 1


@pytest.mark.asyncio
async def test_urgent_suggestion_without_a_matter_links_to_today(env):
    """收集箱没有值得打开的事项页：建议在今天页的「需要我」里处理。"""
    _brief_already_done(env)
    urgent = _intake(env, fast_lane=1, facts=_facts(direct_to_me=True, stakeholder_matter_ids=[env.p1["id"]]))
    env.client.verdicts[urgent] = {
        "verdict": "suggest_matter", "title": "今天内确认场地", "new_matter_title": "客户培训",
        "urgency": "now", "confidence": 0.6,
    }
    await _tick(env, "10:00")
    [suggestion] = _rows(env, "SELECT kind, matter_id FROM matter_suggestion")
    assert suggestion["kind"] == "task" and suggestion["matter_id"] is not None
    [note] = _rows(env, "SELECT title, payload_json FROM notification")
    assert note["title"] == "助手建议：今天内确认场地"
    assert json.loads(note["payload_json"])["link"] == {"type": "route", "to": "/today"}


@pytest.mark.asyncio
async def test_one_result_matching_several_rules_gets_one_notification(env):
    _brief_already_done(env)
    both = _intake(
        env, fast_lane=1,
        facts=_facts(
            direct_to_me=True,
            stakeholder_matter_ids=[env.p0["id"]],
            core_stakeholder_matter_ids=[env.p0["id"]],
        ),
    )
    env.client.verdicts[both] = _urgent_task(env)
    await _tick(env, "10:00")
    [run] = _runs(env, "direct")
    assert run["output"]["rule"] == "p0_matter"
    assert len(_notifications(env)) == 1
    # 建议算作通知过，日间查看不再挑它
    assert _rows(env, "SELECT notified_at FROM matter_suggestion")[0]["notified_at"] == at("10:00")


@pytest.mark.asyncio
async def test_direct_off_hours_is_deferred_by_zone(env):
    urgent = _intake(env, fast_lane=1, facts=_facts(direct_to_me=True, stakeholder_matter_ids=[env.p1["id"]]))
    env.client.verdicts[urgent] = _urgent_task(env, matter=env.p1)
    await _tick(env, "19:00")
    [run] = _runs(env, "direct")
    assert run["output"]["delivery"] == "deferred_zone" and run["output"]["deferred"] == 1
    assert _notifications(env) == []


@pytest.mark.asyncio
async def test_ticks_without_anything_to_deliver_write_no_direct_rows(env):
    for hhmm in ("09:00", "10:00", "13:00"):
        await _tick(env, hhmm)
    assert _runs(env, "direct") == []


@pytest.mark.asyncio
async def test_brief_killed_during_triage_leaves_no_row_and_is_redone(env):
    queued = _intake(env)
    env.client.interrupt = asyncio.CancelledError()
    with pytest.raises(asyncio.CancelledError):
        await _tick(env, "08:30")
    assert _runs(env, "brief") == []
    assert _notifications(env) == []
    await _tick(env, "08:31")
    [brief] = _runs(env, "brief")
    assert (brief["slot_key"], brief["status"], brief["started_at"], brief["finished_at"]) == (
        f"brief:{DAY}", "ok", at("08:31"), at("08:31")
    )
    assert [n["source"] for n in _notifications(env)] == ["proactive.brief"]
    assert env.client.calls == [[queued], [queued]]
    assert _rows(env, "SELECT state FROM matter_intake WHERE id=?", (queued,)) == [{"state": "done"}]


# ── 4. 每日清理 ─────────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_daily_cleanup_runs_once_per_local_day(env, monkeypatch):
    calls = []
    original = MatterSuggestionService.daily_cleanup

    def spy(self):
        calls.append(self.clock_ms())
        return original(self)

    monkeypatch.setattr(MatterSuggestionService, "daily_cleanup", spy)
    await _tick(env, "07:00")
    await _tick(env, "12:00")
    await _tick(env, "23:59")
    await _tick(env, "00:00", NEXT_DAY)
    assert calls == [at("07:00"), at("00:00", NEXT_DAY)]


@pytest.mark.asyncio
async def test_daily_cleanup_orphans_and_retention(env):
    now = at("07:00")
    orphan = runs.start_run(env.path, kind="check_in", local_day=DAY, now_ms=now - 31 * 60 * 1000)
    fresh = runs.start_run(env.path, kind="quick_add", local_day=DAY, now_ms=now - 5 * 60 * 1000)
    old = runs.start_run(env.path, kind="direct", local_day="2026-10-01", now_ms=now - 91 * DAY_MS)
    runs.finish_run(env.path, old, status="ok", now_ms=now - 91 * DAY_MS)
    kept = runs.start_run(env.path, kind="direct", local_day="2026-10-25", now_ms=now - 85 * DAY_MS)
    runs.finish_run(env.path, kept, status="ok", now_ms=now - 85 * DAY_MS)
    stale_intake = _intake(env, created_at=now - 49 * 60 * 60 * 1000)
    await _tick(env, "07:00")
    by_id = {r["id"]: r for r in _runs(env)}
    assert (by_id[orphan]["status"], by_id[orphan]["error_code"]) == ("failed", "E_ORPHANED")
    assert by_id[fresh]["status"] == "running"
    assert old not in by_id and kept in by_id
    assert _rows(env, "SELECT state FROM matter_intake WHERE id=?", (stale_intake,)) == [
        {"state": "expired"}
    ]


# ── 5. 一个工作日 ───────────────────────────────────────────────────────────


@pytest.mark.asyncio
async def test_a_full_workday_and_the_next_morning(env):
    _settings(env, daily_notification_limit=4)
    await _tick(env, "08:29")
    assert _runs(env, "brief") == []
    await _tick(env, "08:30")  # 简报：第 1 条
    await _tick(env, "08:31")
    assert len(_runs(env, "brief")) == 1 and "brief" in env.events

    fast = _intake(env, fast_lane=1, facts=_facts(direct_to_me=True, stakeholder_matter_ids=[env.p0["id"]]), thread_key="thread:renewal")
    env.client.verdicts[fast] = _urgent_task(env, title="确认续签价格")
    await _tick(env, "10:00")  # 直达：第 2 条

    for slot, title in (("11:30", "回复法务意见"), ("14:00", "安排签字"), ("16:30", "寄出原件")):
        env.clock.now = at(slot) - 60_000
        signal = _intake(env, facts=_facts(direct_to_me=True, stakeholder_matter_ids=[env.p1["id"]]))
        env.client.verdicts[signal] = _urgent_task(env, matter=env.p1, title=title)
        await _tick(env, slot)  # 查看：第 3、4 条；第三次超上限
    await _tick(env, "18:00")
    # 用户在下班前处理掉了发出过通知的几条建议
    for row in _rows(env, "SELECT id FROM matter_suggestion WHERE title <> '寄出原件'"):
        env.service.decline_suggestion(row["id"], actor=Actor(kind="user"))
    await _tick(env, "23:00")

    check_ins = _runs(env, "check_in")
    assert [r["output"]["delivery"] for r in check_ins] == ["sent", "sent", "deferred_limit"]
    assert [r["output"]["rule"] for r in _runs(env, "direct")] == ["p0_matter"]
    assert [n["source"] for n in _notifications(env)] == [
        "proactive.brief", "proactive.direct", "proactive.check_in", "proactive.check_in"
    ]
    assert runs.spent_today_usd(env.path, DAY) == pytest.approx(2.0)  # 四次分诊，各按兜底价

    await _tick(env, "08:30", NEXT_DAY)
    briefs = _runs(env, "brief")
    assert [b["local_day"] for b in briefs] == [DAY, NEXT_DAY]
    counts = briefs[1]["output"]["counts"]
    assert counts["deferred"] == 1
    assert runs.spent_today_usd(env.path, NEXT_DAY) == 0
    # 跨日后上限重新计：第二天的简报照样发出
    assert [n["source"] for n in _notifications(env)][-1] == "proactive.brief"
    assert len(_notifications(env)) == 5
    # 延后的那条建议出现在第二天简报的前三里
    deferred_title = _rows(env, "SELECT id FROM matter_suggestion WHERE title='寄出原件'")[0]["id"]
    assert {"type": "suggestion", "suggestion_id": deferred_title} in briefs[1]["output"]["top"]
