"""行动项运行的三处收尾：当天预算用完只发一条汇总通知、启动时对孤儿发停止不挡住调度、
崩溃日志不写异常消息。

Gateway 一律用进程内替身（换掉 ``httpx.AsyncClient``），停止请求换成记录函数，不碰任何真实端口。
全程临时库，测试数据全部虚构。
"""

from __future__ import annotations

import asyncio
import sqlite3
import threading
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
from src.proactive.clock import local_day, settings_zone
from src.proactive.settings import load_proactive_settings, save_proactive_settings
from src.sync.async_jobs import AsyncJobRepository

GUARD_SEC = 10.0


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr("src.matters.run_steps.safe_publish", lambda *a, **k: None)
    path = tmp_path / "dispatch-followups.db"
    SyncStore(str(path))
    repo = AsyncJobRepository(str(path))
    service = MatterRunService(MatterRepository(path))
    stops: list = []
    monkeypatch.setattr(
        gateway_stop,
        "post_agent_run_stop",
        lambda job_id, claim_token: stops.append((job_id, claim_token)) or True,
    )
    return SimpleNamespace(path=path, repo=repo, service=service, stops=stops)


class _Resp:
    def __init__(self, status_code, body):
        self.status_code = status_code
        self._body = body

    def json(self):
        return self._body


def _gateway(monkeypatch, *, on_poke=None):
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
            return _Resp(200, {"ok": True, "outcome": "completed"})

    monkeypatch.setattr(run_worker.httpx, "AsyncClient", _Client)
    return pokes


def _matter_item(env, title: str, key: str) -> tuple[str, int]:
    """每条行动项各放一个事项：同事项的任务一次只跑一个，调度用例要两条能同时放的。"""
    matter = env.service.create_matter({"title": f"事项 {key}"}, idempotency_key=f"m-{key}",
                                       source="desktop_ui")
    pid = str(matter["matter"]["public_id"])
    item = env.service.create_item(
        pid, {"kind": "action", "title": title},
        expected_version=matter["version"], idempotency_key=f"i-{key}", source="desktop_ui",
    )
    return pid, int(item["item"]["id"])


def _dispatch(env, title: str, key: str) -> dict:
    pid, item_id = _matter_item(env, title, key)
    return env.service.dispatch_item(pid, item_id, idempotency_key=f"d-{key}",
                                     source="desktop_ui")["dispatch"]


def _job_of(env, dispatch: dict):
    assert env.repo.claim_job(dispatch["async_job_id"])
    return env.repo.get(dispatch["async_job_id"])


def _worker(env) -> AgentRunWorker:
    worker = AgentRunWorker(repo=env.repo)
    worker._attention_delay_sec = 0.0
    return worker


async def _round(worker, job) -> None:
    await worker._execute(job)
    await asyncio.wait_for(asyncio.gather(*list(worker._attention_tasks)), GUARD_SEC)


def _row(env, dispatch_id: int) -> dict:
    with env.service.repository.connect() as conn:
        return env.service.repository.get_dispatch(conn, dispatch_id)


def _attention(env) -> list[dict]:
    conn = sqlite3.connect(env.path)
    conn.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in conn.execute(
            "SELECT * FROM notification WHERE source='matter_dispatch' ORDER BY id"
        )]
    finally:
        conn.close()


def _spend_today(env, usd: float) -> None:
    record_job_cost(
        env.path, job_id=901, matter_id=1, dispatch_id=999, model=None,
        cost_usd=usd, cost_source="catalog", now_ms=int(time.time() * 1000),
    )


# ── 当天任务预算用完：一天一条汇总 ─────────────────────────────────────────────


def test_tasks_stopped_by_the_daily_budget_share_one_notice_a_day(env, monkeypatch):
    save_proactive_settings(env.path, {"task_daily_budget_usd": 1})
    _spend_today(env, 1.0)
    first = _dispatch(env, "核对印刷报价", "a")
    second = _dispatch(env, "确认交付日期", "b")
    third = _dispatch(env, "预订展位", "c")
    _gateway(monkeypatch)
    worker = _worker(env)

    for dispatch in (first, second, third):
        asyncio.run(_round(worker, _job_of(env, dispatch)))

    assert [_row(env, d["id"])["error"] for d in (first, second, third)] == [
        {"code": "E_BUDGET_DAILY"}
    ] * 3
    rows = _attention(env)
    assert len(rows) == 1
    note = rows[0]
    day = local_day(int(time.time() * 1000), settings_zone(load_proactive_settings(env.path)))
    assert note["dedupe_key"] == f"item_dispatch_budget_daily:{day}"
    assert note["recurrence_no"] == 1
    assert note["category"] == "action_required"
    assert note["severity"] == "warn"
    # 汇总里没有哪条行动项的标题。
    for title in ("核对印刷报价", "确认交付日期", "预订展位"):
        assert title not in note["title"] and title not in note["body"]


def test_a_dismissed_daily_notice_is_not_sent_again_the_same_day(env, monkeypatch):
    save_proactive_settings(env.path, {"task_daily_budget_usd": 1})
    _spend_today(env, 1.0)
    first = _dispatch(env, "核对印刷报价", "a")
    second = _dispatch(env, "确认交付日期", "b")
    _gateway(monkeypatch)
    worker = _worker(env)
    asyncio.run(_round(worker, _job_of(env, first)))
    worker._notify_center.resolve_by_dedupe(_attention(env)[0]["dedupe_key"])

    asyncio.run(_round(worker, _job_of(env, second)))

    assert [(r["state"], r["recurrence_no"]) for r in _attention(env)] == [("resolved", 1)]


def test_the_per_task_budget_still_notifies_each_task(env, monkeypatch):
    save_proactive_settings(env.path, {"task_daily_budget_usd": 1})
    _spend_today(env, 1.0)
    daily = _dispatch(env, "核对印刷报价", "a")
    task_capped = [_dispatch(env, "确认交付日期", "b"), _dispatch(env, "预订展位", "c")]
    for n, dispatch in enumerate(task_capped):
        # 每个都超过自己的上限（缺省 3 美元）。
        record_job_cost(
            env.path, job_id=910 + n, matter_id=1, dispatch_id=dispatch["id"], model=None,
            cost_usd=5.0, cost_source="catalog", now_ms=int(time.time() * 1000),
        )
    _gateway(monkeypatch)
    worker = _worker(env)
    asyncio.run(_round(worker, _job_of(env, daily)))
    # 每日总额调高之后，剩下两条受阻于各自的上限。
    save_proactive_settings(env.path, {"task_daily_budget_usd": 100})

    for dispatch in task_capped:
        asyncio.run(_round(worker, _job_of(env, dispatch)))

    keys = [r["dedupe_key"] for r in _attention(env)]
    assert keys[1:] == [f"item_dispatch_attention:{d['id']}:1" for d in task_capped]
    assert keys[0].startswith("item_dispatch_budget_daily:")


# ── 启动时对孤儿发停止，不挡住调度 ─────────────────────────────────────────────


def test_a_slow_orphan_stop_does_not_hold_back_the_first_claim(env, monkeypatch):
    orphan = _dispatch(env, "核对印刷报价", "a")
    orphan_job = _job_of(env, orphan)
    assert env.service.mark_dispatch_started(orphan["id"], async_job_id=orphan_job.job_id) == "started"
    env.repo.set_claim_token(orphan_job.job_id, "orphan-token")
    queued = _dispatch(env, "确认交付日期", "b")

    release = threading.Event()
    stops: list = []

    def slow_stop(job_id, claim_token):
        # Gateway 卡住：停止迟迟不回。
        release.wait(GUARD_SEC)
        stops.append((job_id, claim_token))
        return True

    monkeypatch.setattr(gateway_stop, "post_agent_run_stop", slow_stop)
    box: dict = {}

    def on_poke(job_id):
        box["stop_pending"] = not release.is_set()
        box["poked"].set()

    pokes = _gateway(monkeypatch, on_poke=on_poke)
    worker = _worker(env)

    async def scenario():
        box["poked"] = asyncio.Event()
        runner = asyncio.create_task(worker.run())
        try:
            await asyncio.wait_for(box["poked"].wait(), GUARD_SEC)
        finally:
            release.set()
            worker.stop()
            await asyncio.wait_for(runner, GUARD_SEC)

    asyncio.run(scenario())

    assert pokes == [queued["async_job_id"]]
    assert box["stop_pending"] is True
    # 收尾语义不变：孤儿照样判掉、照样发了停止。
    assert env.repo.get(orphan_job.job_id).last_error == "E_ORPHANED"
    assert _row(env, orphan["id"])["error"] == {"code": "claim_expired"}
    assert stops == [(orphan_job.job_id, "orphan-token")]


def test_the_orphan_stop_is_sent_even_when_the_worker_stops_at_once(env):
    orphan = _dispatch(env, "核对印刷报价", "a")
    orphan_job = _job_of(env, orphan)
    assert env.service.mark_dispatch_started(orphan["id"], async_job_id=orphan_job.job_id) == "started"
    env.repo.set_claim_token(orphan_job.job_id, "orphan-token")
    worker = _worker(env)
    worker.stop()

    asyncio.run(worker.run())

    assert env.stops == [(orphan_job.job_id, "orphan-token")]


# ── 崩溃日志：只写异常类型和位置 ───────────────────────────────────────────────


def test_a_crash_log_names_the_exception_and_place_but_not_its_message(env, monkeypatch):
    lines: list[str] = []
    sink = logger.add(lambda message: lines.append(str(message)), level="DEBUG")
    dispatch = _dispatch(env, "核对印刷报价", "a")
    worker = _worker(env)

    def boom(_dispatch):
        # 异常消息里带着邮件正文，还有花括号。
        raise ValueError("SECRET-MAIL-BODY {报价单} 请于周五前回复")

    monkeypatch.setattr(worker, "_budget_block_code", boom)
    try:
        asyncio.run(_round(worker, _job_of(env, dispatch)))
    finally:
        logger.remove(sink)

    text = "\n".join(lines)
    assert "SECRET-MAIL-BODY" not in text
    crash = [line for line in lines if "item dispatch crash" in line]
    assert len(crash) == 1
    assert "ValueError" in crash[0]
    assert "test_run_worker_dispatch_followups.py:" in crash[0]
    # 日志写出来之后照常收敛，不留 running。
    assert _row(env, dispatch["id"])["error"] == {"code": "E_WORKER_CRASH: ValueError"}
    assert env.repo.get(dispatch["async_job_id"]).status == "failed"


def test_a_worker_canceled_mid_stop_still_sends_every_orphan_stop(env, monkeypatch):
    orphans = []
    for key, title in (("a", "核对印刷报价"), ("b", "确认交付日期")):
        dispatch = _dispatch(env, title, key)
        job = _job_of(env, dispatch)
        assert env.service.mark_dispatch_started(dispatch["id"], async_job_id=job.job_id) == "started"
        env.repo.set_claim_token(job.job_id, f"token-{key}")
        orphans.append((job.job_id, f"token-{key}"))

    entered = threading.Event()
    release = threading.Event()
    stops: list = []

    def slow_stop(job_id, claim_token):
        entered.set()
        release.wait(GUARD_SEC)
        stops.append((job_id, claim_token))
        return True

    monkeypatch.setattr(gateway_stop, "post_agent_run_stop", slow_stop)
    _gateway(monkeypatch)
    worker = _worker(env)

    async def scenario():
        runner = asyncio.create_task(worker.run())
        assert await asyncio.to_thread(entered.wait, GUARD_SEC)
        # 停止还卡在 Gateway 时进程退出（supervise 取消 run）；稍后 Gateway 才回。
        threading.Timer(0.2, release.set).start()
        runner.cancel()
        await asyncio.wait_for(asyncio.gather(runner, return_exceptions=True), GUARD_SEC)
        return list(stops)

    stops_when_run_returned = asyncio.run(scenario())

    assert sorted(stops_when_run_returned) == sorted(orphans)


# ── 另两处崩溃日志：自定义助手运行、定时跟进 ───────────────────────────────────


def _log_lines():
    lines: list[str] = []
    sink = logger.add(lambda message: lines.append(str(message)), level="DEBUG")
    return lines, sink


def test_an_agent_run_crash_log_has_no_message_and_the_job_ends(env, monkeypatch):
    job_id, _ = env.repo.enqueue(job_type="agent_run", target_kind="agent", target_key="a",
                                 params={"agent_id": "a", "trigger_kind": "manual"})
    assert env.repo.claim_job(job_id)
    worker = _worker(env)
    monkeypatch.setattr(worker, "_publish_run_changed", lambda *a, **k: None)

    def boom(_job):
        raise ValueError("SECRET-MAIL-BODY {报价单} 请于周五前回复")

    monkeypatch.setattr(worker, "_resolve_timeout", boom)
    lines, sink = _log_lines()
    try:
        asyncio.run(worker._execute(env.repo.get(job_id)))
    finally:
        logger.remove(sink)

    text = "\n".join(lines)
    assert "SECRET-MAIL-BODY" not in text
    crash = [line for line in lines if "execute crash" in line]
    assert len(crash) == 1
    assert "ValueError at test_run_worker_dispatch_followups.py:" in crash[0]
    job = env.repo.get(job_id)
    assert job.status == "failed"
    assert job.last_error == "E_WORKER_CRASH: ValueError"


def test_a_followup_crash_log_has_no_message_and_the_run_does_not_hang(env, monkeypatch):
    pid, _ = _matter_item(env, "核对印刷报价", "a")
    run = env.service.enqueue_run(pid, idempotency_key="r", source="desktop_ui")["run"]
    assert env.repo.claim_job(run["async_job_id"])
    worker = _worker(env)
    monkeypatch.setattr(worker, "_publish_matter_failure", lambda *a, **k: None)

    def boom(_matter_id):
        raise ValueError("SECRET-MAIL-BODY {报价单} 请于周五前回复")

    monkeypatch.setattr(worker._matter_service(), "current_watermark", boom)
    lines, sink = _log_lines()
    try:
        asyncio.run(worker._execute(env.repo.get(run["async_job_id"])))
    finally:
        logger.remove(sink)

    text = "\n".join(lines)
    assert "SECRET-MAIL-BODY" not in text
    crash = [line for line in lines if "matter execute crash" in line]
    assert len(crash) == 1
    assert "ValueError at test_run_worker_dispatch_followups.py:" in crash[0]
    assert env.repo.get(run["async_job_id"]).status == "failed"
    after = env.service.get_run(run["id"])
    assert after["completed_at"] is not None
    assert after["status"] == "fail"
