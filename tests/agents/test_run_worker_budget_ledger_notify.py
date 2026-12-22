"""行动项运行的开始前预算检查、收尾记账、受阻和结果未知通知、孤儿停止（阶段 3 契约 4.6、8.3、8.4、10.5）。

Gateway 一律用进程内替身（换掉 ``httpx.AsyncClient``），停止请求换成记录函数，不碰任何真实端口。
延迟判类不真的等 5 秒：大多数用例把延迟设成 0，再等通知任务跑完；要验证「延迟期间」的用例把
延迟设得很长，靠事件推进。全程临时库，测试数据全部虚构。
"""

from __future__ import annotations

import asyncio
import json
import sqlite3
import time
from types import SimpleNamespace

import pytest
from loguru import logger

import src.agents.run_worker as run_worker
from src.agents import gateway_stop
from src.agents.cost_ledger import record_job_cost
from src.agents.run_worker import AgentRunWorker
from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.matters.run_steps import record_step
from src.proactive.clock import local_day, settings_zone
from src.proactive.deliver import count_sent, day_bounds_ms
from src.proactive.settings import load_proactive_settings, save_proactive_settings
from src.sync.async_jobs import AsyncJobRepository

GUARD_SEC = 10.0
ITEM_TITLE = "核对印刷报价"
TASK_BODY = "这个任务的费用到了上限，打开事项可以继续。"
DAILY_BODY = "今天的任务预算已经用完，之后受阻的任务不再逐条通知。"
UNKNOWN_BODY = "这一轮在改动资料库、存回信草稿或操作别的应用时中断，可能已经生效，请先确认。"
# 夹具会把它换成记录函数；日志用例要真的走一遍它的失败分支。
_real_post_agent_run_stop = gateway_stop.post_agent_run_stop


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr("src.matters.run_steps.safe_publish", lambda *a, **k: None)
    path = tmp_path / "budget-notify.db"
    SyncStore(str(path))
    repo = AsyncJobRepository(str(path))
    service = MatterRunService(MatterRepository(path))
    matter = service.create_matter({"title": "展会物料"}, idempotency_key="m", source="desktop_ui")
    pid = str(matter["matter"]["public_id"])
    item = service.create_item(
        pid,
        {"kind": "action", "title": ITEM_TITLE},
        expected_version=matter["version"],
        idempotency_key="i",
        source="desktop_ui",
    )
    stops: list = []
    monkeypatch.setattr(
        gateway_stop,
        "post_agent_run_stop",
        lambda job_id, claim_token: stops.append((job_id, claim_token)) or True,
    )
    return SimpleNamespace(
        path=path, repo=repo, service=service, pid=pid,
        item_id=int(item["item"]["id"]), version=item["version"], stops=stops,
    )


# ── 共用 ──────────────────────────────────────────────────────────────────────


class _Resp:
    def __init__(self, status_code, body):
        self.status_code = status_code
        self._body = body

    def json(self):
        return self._body


def _gateway(monkeypatch, *, body=None, status=200, on_poke=None, raise_exc=None):
    """替身 Gateway：记下每次 poke 的任务号；``on_poke`` 在回包之前跑（模拟运行中的上报）。"""
    pokes: list[int] = []

    class _Client:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def post(self, url, json=None, headers=None):
            pokes.append(int(json["jobId"]))
            if on_poke is not None:
                on_poke(int(json["jobId"]))
            if raise_exc is not None:
                raise raise_exc
            return _Resp(status, body if body is not None else {"ok": True, "outcome": "completed"})

    monkeypatch.setattr(run_worker.httpx, "AsyncClient", _Client)
    return pokes


def _worker(env, delay: float = 0.0) -> AgentRunWorker:
    worker = AgentRunWorker(repo=env.repo)
    worker._attention_delay_sec = delay
    return worker


def _dispatch(env, key: str = "d", item_id=None) -> dict:
    return env.service.dispatch_item(
        env.pid,
        item_id or env.item_id,
        profile="propose_only",
        idempotency_key=key,
        source="desktop_ui",
    )["dispatch"]


def _claim(env):
    job = env.repo.claim_next(types=env.repo.AGENT_JOB_TYPES)
    assert job is not None
    return job


async def _round(worker, job) -> None:
    """跑一轮，再等收尾排下的通知任务跑完。"""
    await worker._execute(job)
    await asyncio.wait_for(
        asyncio.gather(*list(worker._attention_tasks)), GUARD_SEC
    )


def _row(env, dispatch_id: int) -> dict:
    with env.service.repository.connect() as conn:
        return env.service.repository.get_dispatch(conn, dispatch_id)


def _query(env, sql: str, params=()) -> list[dict]:
    conn = sqlite3.connect(env.path)
    conn.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in conn.execute(sql, params)]
    finally:
        conn.close()


def _ledger(env) -> list[dict]:
    return _query(env, "SELECT * FROM agent_job_cost ORDER BY job_id")


def _attention(env) -> list[dict]:
    return _query(env, "SELECT * FROM notification WHERE source='matter_dispatch' ORDER BY id")


def _spend(env, *, dispatch_id: int, job_id: int, usd: float) -> None:
    record_job_cost(
        env.path, job_id=job_id, matter_id=1, dispatch_id=dispatch_id, model=None,
        cost_usd=usd, cost_source="catalog", now_ms=int(time.time() * 1000),
    )


def _side_effect_started(env, dispatch_id: int, job_id: int, tool: str = "library_append"):
    record_step(env.service, env.pid, dispatch_id, {
        "job_id": job_id, "phase": "start", "call_id": f"c-{job_id}", "tool_name": tool,
    })


# ── 开始前的预算检查（契约 8.3）─────────────────────────────────────────────


@pytest.mark.parametrize(
    ("daily_limit", "own_spent", "others_spent", "code"),
    [
        # 只有每日总额用完。
        (1, 0.0, 1.0, "E_BUDGET_DAILY"),
        # 只有本派发上限（派发时冻结的 3 美元）用完。
        (30, 3.0, 0.0, "E_BUDGET_TASK"),
        # 两个都超：每任务余额 -0.5 比每日余额 0 小，先到的是每任务。
        (30, 3.5, 26.5, "E_BUDGET_TASK"),
        # 两个余额都是 0：取每日的码（加每任务预算解不开它）。
        (5, 3.0, 2.0, "E_BUDGET_DAILY"),
    ],
)
def test_a_spent_budget_stops_the_round_before_the_gateway(
    env, monkeypatch, daily_limit, own_spent, others_spent, code
):
    save_proactive_settings(env.path, {"task_daily_budget_usd": daily_limit})
    dispatch = _dispatch(env)
    if own_spent:
        _spend(env, dispatch_id=dispatch["id"], job_id=901, usd=own_spent)
    if others_spent:
        _spend(env, dispatch_id=999, job_id=902, usd=others_spent)
    pokes = _gateway(monkeypatch)
    job = _claim(env)

    asyncio.run(_round(_worker(env), job))

    assert pokes == []
    row = _row(env, dispatch["id"])
    assert (row["state"], row["error"]) == ("failed", {"code": code})
    job_row = env.repo.get(job.job_id)
    assert (job_row.status, job_row.last_error) == ("failed", code)
    assert env.repo.get_claim_token(job.job_id) is None  # 没发给 Gateway


def test_a_dispatch_without_a_frozen_budget_uses_the_current_setting(env, monkeypatch):
    save_proactive_settings(env.path, {"task_budget_usd": 1})
    dispatch = _dispatch(env)
    with sqlite3.connect(env.path) as conn:  # 升级前的存量派发：上限为空
        conn.execute("UPDATE matter_item_dispatch SET budget_usd=NULL WHERE id=?", (dispatch["id"],))
    _spend(env, dispatch_id=dispatch["id"], job_id=901, usd=1.0)
    pokes = _gateway(monkeypatch)

    asyncio.run(_round(_worker(env), _claim(env)))

    assert pokes == []
    assert _row(env, dispatch["id"])["error"] == {"code": "E_BUDGET_TASK"}


def test_budget_left_lets_the_round_start(env, monkeypatch):
    dispatch = _dispatch(env)
    _spend(env, dispatch_id=dispatch["id"], job_id=901, usd=2.5)
    pokes = _gateway(monkeypatch)
    job = _claim(env)

    asyncio.run(_round(_worker(env), job))

    assert pokes == [job.job_id]


def test_a_followup_runs_even_when_the_task_budget_is_spent(env, monkeypatch):
    """定时跟进不进任务预算（Q16）：不查、不拦、不记账。"""
    save_proactive_settings(env.path, {"task_daily_budget_usd": 1})
    _spend(env, dispatch_id=999, job_id=901, usd=5.0)
    linked = env.service.add_resource(
        env.pid,
        {"provider": "mailagent", "external_key": "doc:d1", "kind": "doc"},
        expected_version=env.version,
        idempotency_key="link",
        source="desktop_ui",
    )
    run = env.service.enqueue_run(
        env.pid, expected_version=linked["version"], idempotency_key="r", source="desktop_ui"
    )["run"]
    pokes = _gateway(monkeypatch, body={
        "ok": True, "outcome": "completed", "costUsd": 0.7, "costSource": "catalog",
    })
    job = _claim(env)
    assert job.job_type == "matter_followup"

    asyncio.run(_round(_worker(env), job))

    assert pokes == [job.job_id]
    assert env.service.get_run(run["id"])["status"] in ("ok", "noop")
    assert [row["job_id"] for row in _ledger(env)] == [901]  # 跟进没有记进任务账本


# ── 收尾记账（契约 8.3、8.4）─────────────────────────────────────────────────


def _report(env, dispatch_id):
    return lambda job_id: env.service.report_item_dispatch(
        env.pid, dispatch_id, {"summary": "报价核过了"}
    )


@pytest.mark.parametrize(
    ("gateway_kwargs", "expected"),
    [
        # 完成，回包带价格表的费用。
        (
            {"body": {"ok": True, "outcome": "completed", "costUsd": 0.42,
                      "costSource": "catalog", "model": "model-a"}},
            (0.42, "catalog", "model-a"),
        ),
        # 失败的回包照样带花掉的估算值。
        (
            {"body": {"ok": False, "outcome": "error", "error": "E_AGENT",
                      "costUsd": 0.3, "costSource": "fallback_rate"}},
            (0.3, "fallback_rate", None),
        ),
        # 超时被截断。
        (
            {"body": {"ok": False, "outcome": "error", "error": "E_BUDGET_TIME",
                      "costUsd": 1.25, "costSource": "fallback_flat"}},
            (1.25, "fallback_flat", None),
        ),
        # 负数费用不可信：记 0，不让表约束把这一轮整行拒掉。
        (
            {"body": {"ok": False, "error": "E_AGENT", "costUsd": -1.0, "costSource": "catalog"}},
            (0.0, "catalog", None),
        ),
        # 有费用没有来源：花掉的钱照记，来源不明。
        ({"body": {"ok": False, "error": "E_AGENT", "costUsd": 0.2}}, (0.2, "unknown", None)),
        # 传输失败、超时、非 2xx：没有回包，记 0、来源 unknown。
        ({"raise_exc": run_worker.httpx.ConnectError("refused")}, (0.0, "unknown", None)),
        ({"raise_exc": run_worker.httpx.ReadTimeout("slow")}, (0.0, "unknown", None)),
        ({"status": 502, "body": {"error": "E_UPSTREAM"}}, (0.0, "unknown", None)),
    ],
)
def test_every_round_that_reached_the_gateway_writes_one_ledger_row(
    env, monkeypatch, gateway_kwargs, expected
):
    dispatch = _dispatch(env)
    _gateway(monkeypatch, on_poke=_report(env, dispatch["id"]), **gateway_kwargs)
    job = _claim(env)

    asyncio.run(_round(_worker(env), job))

    rows = _ledger(env)
    assert len(rows) == 1
    row = rows[0]
    assert (row["job_id"], row["dispatch_id"], row["matter_id"]) == (
        job.job_id, dispatch["id"], dispatch["matter_id"],
    )
    assert (row["cost_usd"], row["cost_source"], row["model"]) == expected
    assert row["local_day"] == local_day(
        row["created_at"], settings_zone(load_proactive_settings(env.path))
    )


def test_a_worker_crash_after_the_gateway_still_writes_the_row(env, monkeypatch):
    dispatch = _dispatch(env)
    _gateway(monkeypatch, body={"ok": True, "outcome": "completed", "costUsd": 0.9,
                                "costSource": "catalog"})

    def boom(*a, **k):
        raise RuntimeError("mapping broke")

    worker = _worker(env)
    monkeypatch.setattr(worker, "_map_item_response", boom)
    job = _claim(env)

    asyncio.run(_round(worker, job))

    assert [(r["job_id"], r["cost_usd"]) for r in _ledger(env)] == [(job.job_id, 0.9)]
    assert _row(env, dispatch["id"])["error"]["code"] == "E_WORKER_CRASH: RuntimeError"


def test_a_failing_ledger_write_does_not_change_how_the_round_ends(env, monkeypatch):
    from src.agents import cost_ledger

    dispatch = _dispatch(env)
    _gateway(monkeypatch, on_poke=_report(env, dispatch["id"]),
             body={"ok": True, "outcome": "completed", "costUsd": 0.4, "costSource": "catalog"})

    def broken(*a, **k):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(cost_ledger, "record_job_cost", broken)
    job = _claim(env)

    asyncio.run(_round(_worker(env), job))

    assert _row(env, dispatch["id"])["state"] == "proposed"
    job_row = env.repo.get(job.job_id)
    assert (job_row.status, job_row.last_error) == ("succeeded", None)
    assert _ledger(env) == []


def test_a_crash_while_waiting_for_the_reply_records_zero_unknown(env, monkeypatch):
    dispatch = _dispatch(env)
    worker = _worker(env)

    async def crash(*a, **k):
        raise RuntimeError("client blew up")

    monkeypatch.setattr(worker, "_poke_gateway", crash)
    job = _claim(env)

    asyncio.run(_round(worker, job))

    assert [(r["job_id"], r["cost_usd"], r["cost_source"]) for r in _ledger(env)] == [
        (job.job_id, 0.0, "unknown"),
    ]
    assert _row(env, dispatch["id"])["error"]["code"] == "E_WORKER_CRASH: RuntimeError"


def test_a_crash_before_the_request_writes_no_row(env, monkeypatch):
    dispatch = _dispatch(env)
    pokes = _gateway(monkeypatch)

    def crash(self, *a, **k):
        raise RuntimeError("start CAS blew up")

    monkeypatch.setattr(MatterRunService, "mark_dispatch_started", crash)
    job = _claim(env)

    asyncio.run(_round(_worker(env), job))

    assert pokes == []
    assert _ledger(env) == []
    assert env.repo.get(job.job_id).last_error == "E_WORKER_CRASH: RuntimeError"
    assert _row(env, dispatch["id"])["error"]["code"] == "E_WORKER_CRASH: RuntimeError"


def test_a_round_that_never_reached_the_gateway_writes_no_row(env, monkeypatch):
    save_proactive_settings(env.path, {"task_daily_budget_usd": 1})
    _spend(env, dispatch_id=999, job_id=901, usd=1.0)
    dispatch = _dispatch(env)
    _gateway(monkeypatch)
    job = _claim(env)

    asyncio.run(_round(_worker(env), job))

    assert _row(env, dispatch["id"])["error"] == {"code": "E_BUDGET_DAILY"}
    assert [row["job_id"] for row in _ledger(env)] == [901]


def test_recording_the_same_round_twice_keeps_one_row(env):
    dispatch = _dispatch(env)
    worker = _worker(env)
    worker._record_item_cost(77, dispatch, {"costUsd": 0.5, "costSource": "catalog"})
    worker._record_item_cost(77, dispatch, {"costUsd": 9.0, "costSource": "catalog"})

    assert [(r["job_id"], r["cost_usd"]) for r in _ledger(env)] == [(77, 0.5)]


def test_a_busy_round_goes_back_to_the_queue_without_a_row_or_notice(env, monkeypatch):
    """开始 CAS 撞上同事项在跑的派发：任务退回排队，之后真跑的那一轮还要记账，这里不能占掉任务号。"""
    other = env.service.create_item(
        env.pid, {"kind": "action", "title": "确认交付日期"},
        expected_version=env.version, idempotency_key="i2", source="desktop_ui",
    )
    running = _dispatch(env, key="a", item_id=int(other["item"]["id"]))
    assert env.service.mark_dispatch_started(running["id"], async_job_id=running["async_job_id"]) == "started"
    waiting = _dispatch(env, key="b")
    assert env.repo.claim_job(waiting["async_job_id"])
    pokes = _gateway(monkeypatch)
    worker = _worker(env)

    asyncio.run(_round(worker, env.repo.get(waiting["async_job_id"])))

    assert pokes == []
    assert env.repo.get(waiting["async_job_id"]).status == "queued"
    assert _ledger(env) == []
    assert worker._attention_tasks == set()


def test_a_job_that_was_busy_once_records_only_its_real_round(env, monkeypatch):
    """先因同事项正忙退回排队、之后再领取并真的跑完：这个任务号只有一行，金额是真跑那一轮的。"""
    other = env.service.create_item(
        env.pid, {"kind": "action", "title": "确认交付日期"},
        expected_version=env.version, idempotency_key="i2", source="desktop_ui",
    )
    running = _dispatch(env, key="a", item_id=int(other["item"]["id"]))
    assert env.service.mark_dispatch_started(running["id"], async_job_id=running["async_job_id"]) == "started"
    waiting = _dispatch(env, key="b")
    job_id = waiting["async_job_id"]
    pokes = _gateway(
        monkeypatch,
        on_poke=_report(env, waiting["id"]),
        body={"ok": True, "outcome": "completed", "costUsd": 0.8, "costSource": "catalog"},
    )
    worker = _worker(env)

    assert env.repo.claim_job(job_id)
    asyncio.run(_round(worker, env.repo.get(job_id)))
    assert env.repo.get(job_id).status == "queued"  # 正忙，退回排队

    env.service.fail_dispatch(running["id"], code="E_AGENT")  # 同事项那一轮结束
    assert env.repo.claim_job(job_id)
    asyncio.run(_round(worker, env.repo.get(job_id)))

    assert pokes == [job_id]
    assert env.repo.get(job_id).status == "succeeded"
    assert [(r["job_id"], r["cost_usd"], r["cost_source"]) for r in _ledger(env)] == [
        (job_id, 0.8, "catalog"),
    ]


@pytest.mark.parametrize("job_type", ["agent_run", "contact_governance"])
def test_other_agent_jobs_write_no_ledger_row(env, monkeypatch, job_type):
    env.repo.enqueue(
        job_type=job_type, target_kind="agent", target_key="global",
        params={"agent_id": "agent-a", "trigger_kind": "manual"},
    )
    pokes = _gateway(monkeypatch, body={"ok": True, "outcome": "completed", "costUsd": 0.6,
                                        "costSource": "catalog"})
    job = _claim(env)

    asyncio.run(_round(_worker(env), job))

    assert pokes == [job.job_id]
    assert _ledger(env) == []


# ── 停止接线：worker 一侧（契约 4.7）───────────────────────────────────────


def test_a_stopped_round_keeps_the_dispatch_canceled(env, monkeypatch):
    dispatch = _dispatch(env)

    def cancel_during_run(job_id):
        env.service.cancel_dispatch(env.pid, dispatch["id"], idempotency_key="c", source="desktop_ui")

    _gateway(
        monkeypatch,
        on_poke=cancel_during_run,
        body={"ok": False, "outcome": "error", "error": "E_RUN_STOPPED",
              "costUsd": 0.15, "costSource": "catalog"},
    )
    job = _claim(env)

    asyncio.run(_round(_worker(env), job))

    assert env.stops == [(job.job_id, env.repo.get_claim_token(job.job_id))]
    assert env.stops[0][1]
    row = _row(env, dispatch["id"])
    assert (row["state"], row["error"]) == ("canceled", None)
    assert env.repo.get(job.job_id).last_error == "E_RUN_STOPPED"
    assert [(r["job_id"], r["cost_usd"]) for r in _ledger(env)] == [(job.job_id, 0.15)]
    assert _attention(env) == []  # 被停止不是受阻，也不是结果未知


# ── 通知：每条路径都发（契约 10.5）───────────────────────────────────────────


def _assert_attention(env, dispatch_id: int, *, label: str, body: str, end_class: str, code):
    rows = _attention(env)
    assert len(rows) == 1
    note = rows[0]
    assert note["category"] == "action_required"
    assert note["severity"] == "warn"
    assert note["recurrence_no"] == 1
    assert note["dedupe_key"] == f"item_dispatch_attention:{dispatch_id}:1"
    assert note["title"] == f"{ITEM_TITLE} · {label}"
    assert note["body"] == body
    assert json.loads(note["payload_json"]) == {
        "link": {"type": "matter", "publicId": env.pid, "itemId": env.item_id},
        "dispatch_id": dispatch_id,
        "end_class": end_class,
        "error_code": code,
    }


def test_notice_on_the_pre_start_budget_stop(env, monkeypatch):
    save_proactive_settings(env.path, {"task_daily_budget_usd": 1})
    _spend(env, dispatch_id=999, job_id=901, usd=1.0)
    dispatch = _dispatch(env)
    _gateway(monkeypatch)

    asyncio.run(_round(_worker(env), _claim(env)))

    # 每日总额受阻发的是当天的汇总（一天一条，见 test_run_worker_dispatch_followups.py）。
    rows = _attention(env)
    assert len(rows) == 1
    day = local_day(int(time.time() * 1000), settings_zone(load_proactive_settings(env.path)))
    assert rows[0]["dedupe_key"] == f"item_dispatch_budget_daily:{day}"
    assert rows[0]["body"] == DAILY_BODY
    assert json.loads(rows[0]["payload_json"]) == {
        "link": {"type": "matter", "publicId": env.pid, "itemId": env.item_id},
        "dispatch_id": dispatch["id"],
        "end_class": "truncated",
        "error_code": "E_BUDGET_DAILY",
    }


def test_notice_on_a_budget_code_in_the_gateway_reply(env, monkeypatch):
    dispatch = _dispatch(env)
    _gateway(monkeypatch, body={
        "ok": False, "outcome": "error", "error": "E_BUDGET_TASK",
        "errorMessage": "SECRET-RUN-TEXT", "costUsd": 3.1, "costSource": "catalog",
    })

    asyncio.run(_round(_worker(env), _claim(env)))

    _assert_attention(env, dispatch["id"], label="受阻", body=TASK_BODY,
                      end_class="truncated", code="E_BUDGET_TASK")
    assert "SECRET-RUN-TEXT" not in json.dumps(_attention(env), ensure_ascii=False)


@pytest.mark.parametrize(
    "gateway_kwargs",
    [
        {"raise_exc": run_worker.httpx.ConnectError("refused")},
        {"raise_exc": run_worker.httpx.ReadTimeout("slow")},
        {"body": {"ok": False, "outcome": "error", "error": "E_BUDGET_TIME"}},
    ],
)
def test_notice_on_an_unconfirmed_write(env, monkeypatch, gateway_kwargs):
    dispatch = _dispatch(env)
    _gateway(
        monkeypatch,
        on_poke=lambda job_id: _side_effect_started(env, dispatch["id"], job_id),
        **gateway_kwargs,
    )

    asyncio.run(_round(_worker(env), _claim(env)))

    code = _row(env, dispatch["id"])["error"]["code"]
    _assert_attention(env, dispatch["id"], label="结果未知", body=UNKNOWN_BODY,
                      end_class="unknown", code=code)


def test_notice_on_a_worker_crash_with_an_unconfirmed_write(env, monkeypatch):
    dispatch = _dispatch(env)
    _gateway(monkeypatch, on_poke=lambda job_id: _side_effect_started(env, dispatch["id"], job_id))
    worker = _worker(env)
    monkeypatch.setattr(worker, "_map_item_response", lambda *a, **k: 1 / 0)

    asyncio.run(_round(worker, _claim(env)))

    _assert_attention(env, dispatch["id"], label="结果未知", body=UNKNOWN_BODY,
                      end_class="unknown", code="E_WORKER_CRASH: ZeroDivisionError")


def test_notice_when_a_stopped_round_had_an_unconfirmed_write(env, monkeypatch):
    dispatch = _dispatch(env)

    def write_then_cancel(job_id):
        _side_effect_started(env, dispatch["id"], job_id, tool="computer_use_run")
        env.service.cancel_dispatch(env.pid, dispatch["id"], idempotency_key="c", source="desktop_ui")

    _gateway(monkeypatch, on_poke=write_then_cancel,
             body={"ok": False, "outcome": "error", "error": "E_RUN_STOPPED"})

    asyncio.run(_round(_worker(env), _claim(env)))

    _assert_attention(env, dispatch["id"], label="结果未知", body=UNKNOWN_BODY,
                      end_class="unknown", code=None)


@pytest.mark.parametrize(
    "body",
    [
        {"ok": False, "outcome": "error", "error": "E_AGENT"},
        {"ok": False, "outcome": "error", "error": "E_BUDGET_TIME"},
        {"ok": True, "outcome": "completed"},
    ],
)
def test_no_notice_for_other_endings(env, monkeypatch, body):
    _dispatch(env)
    _gateway(monkeypatch, body=body)

    asyncio.run(_round(_worker(env), _claim(env)))

    assert _attention(env) == []


def test_the_title_carries_only_the_cleaned_item_title(env, monkeypatch):
    _dispatch(env)
    raw = "报价‮单\x07" + "长" * 100
    with sqlite3.connect(env.path) as conn:
        conn.execute("UPDATE matter_item SET title=? WHERE id=?", (raw, env.item_id))
    _gateway(monkeypatch, body={"ok": False, "outcome": "error", "error": "E_BUDGET_TASK"})

    asyncio.run(_round(_worker(env), _claim(env)))

    title = _attention(env)[0]["title"]
    cleaned = ("报价单" + "长" * 100)[:80]
    assert title == f"{cleaned} · 受阻"


def test_the_notice_is_outside_the_proactive_daily_cap(env, monkeypatch):
    _dispatch(env)
    _gateway(monkeypatch, body={"ok": False, "outcome": "error", "error": "E_BUDGET_TASK"})

    asyncio.run(_round(_worker(env), _claim(env)))

    settings = load_proactive_settings(env.path)
    today = local_day(int(time.time() * 1000), settings_zone(settings))
    assert len(_attention(env)) == 1
    assert count_sent(env.path, *day_bounds_ms(today, settings)) == 0


def test_each_round_gets_its_own_notice_and_resume_closes_the_last_one(env, monkeypatch):
    dispatch = _dispatch(env)
    _gateway(monkeypatch, body={"ok": False, "outcome": "error", "error": "E_BUDGET_TASK"})
    worker = _worker(env)

    asyncio.run(_round(worker, _claim(env)))
    env.service.resume_dispatch(
        env.pid, dispatch["id"], extra_budget_usd=1, idempotency_key="r1", source="desktop_ui"
    )
    asyncio.run(_round(worker, _claim(env)))

    rows = _attention(env)
    assert [(r["dedupe_key"], r["state"], r["recurrence_no"]) for r in rows] == [
        (f"item_dispatch_attention:{dispatch['id']}:1", "resolved", 1),
        (f"item_dispatch_attention:{dispatch['id']}:2", "open", 1),
    ]


def test_resume_succeeds_when_closing_the_last_notice_fails(env, monkeypatch):
    from src.notify.center import NotifyCenter

    dispatch = _dispatch(env)
    _gateway(monkeypatch, body={"ok": False, "outcome": "error", "error": "E_BUDGET_TASK"})
    asyncio.run(_round(_worker(env), _claim(env)))

    def broken(self, *a, **k):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(NotifyCenter, "resolve_by_dedupe", broken)

    result = env.service.resume_dispatch(
        env.pid, dispatch["id"], extra_budget_usd=1, idempotency_key="r1", source="desktop_ui"
    )

    row = _row(env, dispatch["id"])
    assert result["dispatch"]["state"] == row["state"] == "queued"
    assert row["async_job_id"] not in (None, dispatch["async_job_id"])
    assert env.repo.get(row["async_job_id"]).status == "queued"


def test_a_round_resumed_during_the_delay_gets_no_notice(env, monkeypatch):
    dispatch = _dispatch(env)
    _gateway(monkeypatch, body={"ok": False, "outcome": "error", "error": "E_BUDGET_TASK"})
    worker = _worker(env)

    async def scenario():
        await worker._execute(_claim(env))
        assert len(worker._attention_tasks) == 1  # 排上了，还没判
        env.service.resume_dispatch(
            env.pid, dispatch["id"], extra_budget_usd=1, idempotency_key="r1", source="desktop_ui"
        )
        await asyncio.wait_for(asyncio.gather(*list(worker._attention_tasks)), GUARD_SEC)

    asyncio.run(scenario())

    assert _attention(env) == []


def test_the_delay_does_not_hold_the_lane_and_dies_with_the_worker(env, monkeypatch):
    dispatch = _dispatch(env)
    _gateway(monkeypatch, body={"ok": False, "outcome": "error", "error": "E_BUDGET_TASK"})
    worker = _worker(env, delay=3600.0)
    scheduled = None
    real_schedule = worker._schedule_dispatch_attention

    def schedule(dispatch_id):
        real_schedule(dispatch_id)
        scheduled.set()

    monkeypatch.setattr(worker, "_schedule_dispatch_attention", schedule)

    async def scenario():
        nonlocal scheduled
        scheduled = asyncio.Event()  # 绑到这个事件循环（3.9）
        runner = asyncio.create_task(worker.run())
        await asyncio.wait_for(scheduled.wait(), GUARD_SEC)
        # 等执行任务的完成回调跑完：通道位和占用键在延迟期间已经放掉。
        while worker._executions:
            await asyncio.sleep(0)
        assert worker._lane_busy == {"interactive": 0, "background": 0}
        assert worker._occupied == set()
        pending = list(worker._attention_tasks)
        assert len(pending) == 1 and not pending[0].done()
        worker.stop()
        await asyncio.wait_for(runner, GUARD_SEC)
        assert pending[0].cancelled()
        assert asyncio.all_tasks() == {asyncio.current_task()}

    asyncio.run(scenario())

    assert _row(env, dispatch["id"])["error"] == {"code": "E_BUDGET_TASK"}
    assert _attention(env) == []  # 延迟没到就退出了


# ── 启动扫尾：孤儿停止和孤儿通知（契约 4.6、10.5）───────────────────────────


def _orphan(env, *, token: str = "orphan-token", side_effect: bool = True) -> tuple[dict, int]:
    """上一个进程领到、开跑、发给了 Gateway 的一轮，进程随后被杀。"""
    dispatch = _dispatch(env)
    job = _claim(env)
    assert env.service.mark_dispatch_started(dispatch["id"], async_job_id=job.job_id) == "started"
    env.repo.set_claim_token(job.job_id, token)
    if side_effect:
        _side_effect_started(env, dispatch["id"], job.job_id)
    return dispatch, job.job_id


def test_startup_sweep_stops_every_orphan_with_a_token(env, monkeypatch):
    dispatch, job_id = _orphan(env)
    # 另一个在跑但还没写令牌的任务（没发给 Gateway）：不发停止。
    env.repo.enqueue(job_type="agent_run", target_kind="agent", target_key="a",
                     params={"agent_id": "a", "trigger_kind": "manual"})
    tokenless = _claim(env).job_id
    seen: list = []

    def stop(job_id, claim_token):
        # 发停止在判孤儿之后。
        seen.append((job_id, claim_token, env.repo.get(job_id).last_error))
        return True

    monkeypatch.setattr(gateway_stop, "post_agent_run_stop", stop)
    worker = _worker(env, delay=3600.0)
    worker.stop()

    asyncio.run(worker.run())

    assert seen == [(job_id, "orphan-token", "E_ORPHANED")]
    assert env.repo.get(tokenless).last_error == "E_ORPHANED"
    assert _row(env, dispatch["id"])["error"] == {"code": "claim_expired"}


def test_a_failing_stop_does_not_break_the_sweep(env, monkeypatch):
    dispatch, _ = _orphan(env, side_effect=False)

    def stop(job_id, claim_token):
        raise RuntimeError("gateway gone")

    monkeypatch.setattr(gateway_stop, "post_agent_run_stop", stop)
    claims = []
    real_list = env.repo.list_running_claims
    monkeypatch.setattr(
        env.repo, "list_running_claims", lambda types: claims.append(1) or real_list(types)
    )
    worker = _worker(env)
    worker.stop()

    asyncio.run(worker.run())

    assert claims == [1]  # 扫尾只做一次
    assert _row(env, dispatch["id"])["state"] == "failed"


def _second_item_dispatch(env) -> dict:
    other = env.service.create_item(
        env.pid, {"kind": "action", "title": "确认交付日期"},
        expected_version=env.service.get_matter(env.pid)["matter"]["version"],
        idempotency_key="i2", source="desktop_ui",
    )
    return _dispatch(env, key="d2", item_id=int(other["item"]["id"]))


def _run_until_a_job_is_poked(env, worker, monkeypatch) -> list:
    """起 run()，等调度循环把排队的任务发给替身 Gateway，再停下。"""
    box: dict = {}

    def on_poke(job_id):
        box["poked"].set()

    pokes = _gateway(monkeypatch, on_poke=on_poke)

    async def scenario():
        box["poked"] = asyncio.Event()
        runner = asyncio.create_task(worker.run())
        try:
            await asyncio.wait_for(box["poked"].wait(), GUARD_SEC)
        finally:
            worker.stop()
            await asyncio.wait_for(runner, GUARD_SEC)

    asyncio.run(scenario())
    return pokes


def test_a_failing_orphan_notice_does_not_stop_the_worker_from_starting(env, monkeypatch):
    orphan, _ = _orphan(env)
    queued = _second_item_dispatch(env)
    worker = _worker(env)

    def broken(**k):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(worker._notify_center, "publish", broken)

    pokes = _run_until_a_job_is_poked(env, worker, monkeypatch)

    assert _row(env, orphan["id"])["error"] == {"code": "claim_expired"}
    assert pokes == [queued["async_job_id"]]


def test_a_failing_token_lookup_does_not_stop_the_sweep_or_the_start(env, monkeypatch):
    orphan, orphan_job = _orphan(env, side_effect=False)
    queued = _second_item_dispatch(env)

    def broken(types):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(env.repo, "list_running_claims", broken)
    worker = _worker(env)

    pokes = _run_until_a_job_is_poked(env, worker, monkeypatch)

    assert env.repo.get(orphan_job).last_error == "E_ORPHANED"
    assert _row(env, orphan["id"])["error"] == {"code": "claim_expired"}
    assert env.stops == []  # 取不到令牌就停不了，但扫尾和开跑照常
    assert pokes == [queued["async_job_id"]]


def test_an_orphan_with_an_unconfirmed_write_is_noticed_at_once(env, monkeypatch):
    dispatch, _ = _orphan(env)
    worker = _worker(env, delay=3600.0)  # 孤儿不走延迟：延迟很长也立即发
    worker.stop()

    asyncio.run(worker.run())

    _assert_attention(env, dispatch["id"], label="结果未知", body=UNKNOWN_BODY,
                      end_class="unknown", code="claim_expired")


def test_an_orphan_without_a_pending_write_gets_no_notice(env):
    _orphan(env, side_effect=False)
    worker = _worker(env)
    worker.stop()

    asyncio.run(worker.run())

    assert _attention(env) == []


# ── 日志（S9）───────────────────────────────────────────────────────────────


def test_logs_carry_no_token_title_or_run_text(env, monkeypatch):
    lines: list[str] = []
    sink = logger.add(lambda message: lines.append(str(message)), level="DEBUG")
    try:
        _orphan(env, token="TOKEN-SHOULD-NOT-LEAK")
        monkeypatch.setattr(
            gateway_stop, "httpx",
            SimpleNamespace(post=lambda *a, **k: (_ for _ in ()).throw(RuntimeError("down"))),
        )
        monkeypatch.setattr(gateway_stop, "post_agent_run_stop", _real_post_agent_run_stop)
        worker = _worker(env)
        monkeypatch.setattr(worker._notify_center, "publish", lambda **k: 1 / 0)
        worker.stop()
        asyncio.run(worker.run())
    finally:
        logger.remove(sink)

    text = "\n".join(lines)
    assert "[gateway-stop]" in text and "notify dispatch attention failed" in text
    assert "TOKEN-SHOULD-NOT-LEAK" not in text
    assert ITEM_TITLE not in text

