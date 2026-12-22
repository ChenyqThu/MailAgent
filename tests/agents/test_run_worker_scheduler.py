"""``AgentRunWorker`` 的调度器（阶段 3 契约 4.2、4.3、4.6）。

覆盖：两条通道不互相借位；占用键（同事项、同一个助手、联系人治理、电脑操作）；开始 CAS
三值和 ``busy`` 退回排队加 30 秒退避；``release_claim`` 只在领取令牌写入前成立；扫尾只做一次；
``run()`` 被取消或抛错时不留孤儿；``stop()`` 之后不再领；执行任务崩了不连累别人、通道位和
占用键在所有路径上释放；后台维护。

调度器本身的判断用「拿住不放」的替身执行体测（``_execute`` 换成等测试放行的协程）；开始
CAS 和退回排队用真实的 ``_execute`` 加替身 Gateway。等待一律挂在事件上，不用固定时长的
sleep。测试数据全部虚构。
"""

from __future__ import annotations

import asyncio
import sqlite3
from types import SimpleNamespace

import pytest

import src.agents.run_worker as run_worker
from src.agents.run_worker import AgentRunWorker
from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.sync.async_jobs import AsyncJobRepository

GUARD_SEC = 10.0


# ── 共用 ──────────────────────────────────────────────────────────────────────


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr("src.matters.run_steps.safe_publish", lambda *a, **k: None)
    db = tmp_path / "scheduler.db"
    SyncStore(str(db))
    repo = AsyncJobRepository(str(db))
    service = MatterRunService(MatterRepository(db))
    return SimpleNamespace(db=db, repo=repo, service=service)


def _seed_matter(service, title: str, n_items: int = 1):
    created = service.create_matter({"title": title}, idempotency_key=title, source="desktop_ui")
    public_id = str(created["matter"]["public_id"])
    version = created["version"]
    items = []
    for n in range(n_items):
        added = service.create_item(
            public_id,
            {"kind": "action", "title": f"{title} 第 {n + 1} 件"},
            expected_version=version,
            idempotency_key=f"{title}-{n}",
            source="desktop_ui",
        )
        version = added["version"]
        items.append(int(added["item"]["id"]))
    return public_id, int(created["matter"]["id"]), version, items


def _dispatch(service, public_id: str, item_id: int, key: str) -> dict:
    return service.dispatch_item(
        public_id,
        item_id,
        profile="propose_only",
        idempotency_key=key,
        source="desktop_ui",
    )["dispatch"]


def _dispatch_row(service, dispatch_id: int) -> dict:
    with service.repository.connect() as conn:
        return service.repository.get_dispatch(conn, dispatch_id)


def _agent_run(repo, agent_id: str, trigger_kind: str, fire: str) -> int:
    job_id, _ = repo.enqueue(
        job_type="agent_run",
        target_kind="agent",
        target_key=agent_id,
        params={"agent_id": agent_id, "trigger_kind": trigger_kind, "fire_key": fire},
        idempotency_key=f"agent_run:{agent_id}:{fire}",
    )
    return job_id


def _raw_job(repo, job_type: str, key: str, **params) -> int:
    job_id, _ = repo.enqueue(
        job_type=job_type, target_kind="test", target_key=key, params=params,
        idempotency_key=f"{job_type}:{key}",
    )
    return job_id


class _Held:
    """替身执行体：开始时置事件，等测试放行再写 succeeded。"""

    def __init__(self, repo):
        self.repo = repo
        self.started: dict[int, asyncio.Event] = {}
        self.release: dict[int, asyncio.Event] = {}

    def started_event(self, job_id: int) -> asyncio.Event:
        return self.started.setdefault(job_id, asyncio.Event())

    def release_event(self, job_id: int) -> asyncio.Event:
        return self.release.setdefault(job_id, asyncio.Event())

    async def __call__(self, job) -> None:
        self.started_event(job.job_id).set()
        await self.release_event(job.job_id).wait()
        self.repo.mark_terminal(job.job_id, status="succeeded")

    def release_all(self) -> None:
        for job_id in list(self.started):
            self.release_event(job_id).set()


def _running(worker) -> dict[int, str]:
    return {job_id: lane for job_id, lane, _ in worker._executions.values()}


async def _tick(worker) -> dict[int, str]:
    """在事件循环里跑一拍调度，返回此刻在跑的 {任务号: 通道}。"""
    if worker._wake is None:
        worker._wake = asyncio.Event()
    worker._dispatch_tick()
    return _running(worker)


async def _drain(worker, held: _Held) -> None:
    for job_id in _running(worker):
        held.release_event(job_id).set()
    await asyncio.wait_for(
        asyncio.gather(*list(worker._executions), return_exceptions=True), GUARD_SEC
    )


async def _wait(event: asyncio.Event) -> None:
    await asyncio.wait_for(event.wait(), timeout=GUARD_SEC)


class _Resp:
    def __init__(self, body: dict):
        self.status_code = 200
        self._body = body

    def json(self):
        return self._body


class _Gateway:
    """替身 Gateway：记下每个任务号何时开始，等测试放行才返回。"""

    def __init__(self, on_release=None):
        self.on_release = on_release
        self.started: dict[int, asyncio.Event] = {}
        self.release: dict[int, asyncio.Event] = {}
        self.poked: list[int] = []

    def started_event(self, job_id: int) -> asyncio.Event:
        return self.started.setdefault(job_id, asyncio.Event())

    def release_event(self, job_id: int) -> asyncio.Event:
        return self.release.setdefault(job_id, asyncio.Event())

    def install(self, monkeypatch) -> None:
        gateway = self

        class _Client:
            def __init__(self, *a, **k):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *a):
                return False

            async def post(self, url, json=None, headers=None):
                job_id = int(json["jobId"])
                gateway.poked.append(job_id)
                gateway.started_event(job_id).set()
                await gateway.release_event(job_id).wait()
                if gateway.on_release is not None:
                    gateway.on_release(job_id)
                return _Resp({"ok": True, "outcome": "completed", "steps": 1})

        monkeypatch.setattr(run_worker.httpx, "AsyncClient", _Client)
        # 重启扫尾会对孤儿发停止：替身接住，不碰真实端口。
        monkeypatch.setattr(
            run_worker.gateway_stop, "post_agent_run_stop", lambda job_id, claim_token: False
        )


# ── 两条通道不互相借位 ────────────────────────────────────────────────────────


def test_background_jobs_do_not_take_the_idle_interactive_slots(env, monkeypatch):
    jobs = [_agent_run(env.repo, f"cron-{n}", "cron", "f") for n in range(3)]
    worker = AgentRunWorker(repo=env.repo)
    held = _Held(env.repo)
    monkeypatch.setattr(worker, "_execute", held)

    async def scenario():
        running = await _tick(worker)
        assert running == {jobs[0]: "background"}
        assert await _tick(worker) == running  # 再看一拍也不会多领
        await _drain(worker, held)

    asyncio.run(scenario())
    assert [env.repo.get(j).status for j in jobs[1:]] == ["queued", "queued"]


def test_interactive_jobs_do_not_take_the_idle_background_slot(env, monkeypatch):
    jobs = [_agent_run(env.repo, f"manual-{n}", "manual", "f") for n in range(3)]
    worker = AgentRunWorker(repo=env.repo)
    held = _Held(env.repo)
    monkeypatch.setattr(worker, "_execute", held)

    async def scenario():
        running = await _tick(worker)
        assert running == {jobs[0]: "interactive", jobs[1]: "interactive"}
        assert await _tick(worker) == running
        await _drain(worker, held)

    asyncio.run(scenario())
    assert env.repo.get(jobs[2]).status == "queued"


def test_an_interactive_job_behind_a_long_background_queue_is_claimed_in_one_tick(env, monkeypatch):
    """排队表前面堆了一大批后台任务，后面用户刚点的任务不能落在调度器的视野之外。"""
    background = [_agent_run(env.repo, f"cron-{n}", "cron", "f") for n in range(150)]
    interactive = _agent_run(env.repo, "manual-a", "manual", "f")
    worker = AgentRunWorker(repo=env.repo)
    held = _Held(env.repo)
    monkeypatch.setattr(worker, "_execute", held)

    async def scenario():
        assert await _tick(worker) == {background[0]: "background", interactive: "interactive"}
        await _drain(worker, held)

    asyncio.run(scenario())
    assert all(env.repo.get(j).status == "queued" for j in background[1:])


def test_paging_stops_once_every_lane_is_full(env, monkeypatch):
    head = [_agent_run(env.repo, "manual-a", "manual", "f"),
            _agent_run(env.repo, "manual-b", "manual", "f"),
            _agent_run(env.repo, "cron-head", "cron", "f")]
    for n in range(250):
        _agent_run(env.repo, f"cron-{n}", "cron", "f")
    pages: list = []
    real_list = env.repo.list_queued
    monkeypatch.setattr(
        env.repo, "list_queued", lambda **kw: pages.append(kw) or real_list(**kw)
    )
    worker = AgentRunWorker(repo=env.repo)
    held = _Held(env.repo)
    monkeypatch.setattr(worker, "_execute", held)

    async def scenario():
        assert set(await _tick(worker)) == set(head)
        assert len(pages) == 1  # 第一页就把通道占满了，不再往下翻
        assert await _tick(worker) == {head[0]: "interactive", head[1]: "interactive",
                                       head[2]: "background"}
        assert len(pages) == 1  # 通道全满的一拍连第一页都不取
        await _drain(worker, held)

    asyncio.run(scenario())


def test_a_finished_job_frees_its_slot_for_the_next(env, monkeypatch):
    first = _agent_run(env.repo, "cron-a", "cron", "f")
    second = _agent_run(env.repo, "cron-b", "cron", "f")
    worker = AgentRunWorker(repo=env.repo)
    held = _Held(env.repo)
    monkeypatch.setattr(worker, "_execute", held)

    async def scenario():
        assert await _tick(worker) == {first: "background"}
        held.release_event(first).set()
        await asyncio.wait_for(asyncio.gather(*list(worker._executions)), GUARD_SEC)
        assert worker._lane_busy == {"interactive": 0, "background": 0}
        assert await _tick(worker) == {second: "background"}
        await _drain(worker, held)

    asyncio.run(scenario())


# ── 占用键 ──────────────────────────────────────────────────────────────────


def test_followup_and_dispatch_of_one_matter_never_run_together(env, monkeypatch):
    public_id, _, version, items = _seed_matter(env.service, "采购")
    run = env.service.enqueue_run(
        public_id, expected_version=version, idempotency_key="r", source="desktop_ui"
    )["run"]
    dispatch = _dispatch(env.service, public_id, items[0], "d")
    other_public_id, _, _, other_items = _seed_matter(env.service, "复盘")
    other = _dispatch(env.service, other_public_id, other_items[0], "o")
    worker = AgentRunWorker(repo=env.repo)
    held = _Held(env.repo)
    monkeypatch.setattr(worker, "_execute", held)

    async def scenario():
        # 跟进（手动，交互）先领；同事项的派发被占用键挡住；交互剩的位给了别的事项。
        running = await _tick(worker)
        assert set(running) == {run["async_job_id"], other["async_job_id"]}
        held.release_event(run["async_job_id"]).set()
        await asyncio.wait_for(held.started_event(other["async_job_id"]).wait(), GUARD_SEC)
        await asyncio.wait_for(
            asyncio.gather(*[t for t, v in worker._executions.items()
                             if v[0] == run["async_job_id"]]),
            GUARD_SEC,
        )
        assert dispatch["async_job_id"] in await _tick(worker)
        await _drain(worker, held)

    asyncio.run(scenario())


def test_one_agent_runs_serially_and_different_agents_in_parallel(env, monkeypatch):
    p1 = _agent_run(env.repo, "agent-p", "manual", "1")
    p2 = _agent_run(env.repo, "agent-p", "manual", "2")
    q1 = _agent_run(env.repo, "agent-q", "manual", "1")
    worker = AgentRunWorker(repo=env.repo)
    held = _Held(env.repo)
    monkeypatch.setattr(worker, "_execute", held)

    async def scenario():
        assert set(await _tick(worker)) == {p1, q1}
        await _drain(worker, held)
        assert set(await _tick(worker)) == {p2}
        await _drain(worker, held)

    asyncio.run(scenario())


def test_contact_governance_runs_one_at_a_time_even_with_room_in_the_lane(env, monkeypatch):
    # 后台通道放宽到 2，单看占用键：联系人治理仍然一次一个。
    monkeypatch.setitem(run_worker.LANE_CAPACITY, "background", 2)
    g1 = _raw_job(env.repo, "contact_governance", "g1")
    g2 = _raw_job(env.repo, "contact_governance", "g2")
    cron = _agent_run(env.repo, "cron-a", "cron", "f")
    worker = AgentRunWorker(repo=env.repo)
    held = _Held(env.repo)
    monkeypatch.setattr(worker, "_execute", held)

    async def scenario():
        assert set(await _tick(worker)) == {g1, cron}
        await _drain(worker, held)

    asyncio.run(scenario())
    assert env.repo.get(g2).status == "queued"


def test_only_one_computer_use_draft_dispatch_at_a_time(env, monkeypatch):
    draft = {"allowed_domains": ["example.test"]}
    c1 = _raw_job(env.repo, "matter_item_run", "c1", matter_id=1, dispatch_id=1,
                  computer_use_draft=draft)
    c2 = _raw_job(env.repo, "matter_item_run", "c2", matter_id=2, dispatch_id=2,
                  computer_use_draft=draft)
    plain = _raw_job(env.repo, "matter_item_run", "p", matter_id=3, dispatch_id=3)
    worker = AgentRunWorker(repo=env.repo)
    held = _Held(env.repo)
    monkeypatch.setattr(worker, "_execute", held)

    async def scenario():
        assert set(await _tick(worker)) == {c1, plain}
        await _drain(worker, held)
        assert set(await _tick(worker)) == {c2}
        await _drain(worker, held)

    asyncio.run(scenario())


# ── 开始 CAS 三值（服务层）────────────────────────────────────────────────────


def _snapshot(service, table: str, row_id: int) -> dict:
    with service.repository.connect() as conn:
        return dict(conn.execute(f"SELECT * FROM {table} WHERE id=?", (row_id,)).fetchone())


def test_dispatch_start_is_busy_while_another_dispatch_of_the_matter_runs(env):
    public_id, _, _, items = _seed_matter(env.service, "采购", 2)
    first = _dispatch(env.service, public_id, items[0], "a")
    second = _dispatch(env.service, public_id, items[1], "b")
    assert env.service.mark_dispatch_started(first["id"], async_job_id=first["async_job_id"]) == "started"

    before = _snapshot(env.service, "matter_item_dispatch", second["id"])
    outcome = env.service.mark_dispatch_started(second["id"], async_job_id=999)
    assert outcome == "busy"
    assert _snapshot(env.service, "matter_item_dispatch", second["id"]) == before

    # 第一条交付之后，第二条就能开始。
    env.service.report_item_dispatch(public_id, first["id"], {"summary": "已整理"})
    assert env.service.mark_dispatch_started(second["id"], async_job_id=999) == "started"


def test_dispatch_start_is_busy_while_a_followup_of_the_matter_has_started(env):
    public_id, _, version, items = _seed_matter(env.service, "采购")
    run = env.service.enqueue_run(
        public_id, expected_version=version, idempotency_key="r", source="desktop_ui"
    )["run"]
    dispatch = _dispatch(env.service, public_id, items[0], "d")
    assert env.service.mark_started(run["id"]) == "started"

    before = _snapshot(env.service, "matter_item_dispatch", dispatch["id"])
    assert env.service.mark_dispatch_started(dispatch["id"], async_job_id=5) == "busy"
    assert _snapshot(env.service, "matter_item_dispatch", dispatch["id"]) == before


def test_dispatch_start_ignores_other_matters_and_reports_not_queued(env):
    public_id, _, _, items = _seed_matter(env.service, "采购")
    other_public_id, _, _, other_items = _seed_matter(env.service, "复盘")
    mine = _dispatch(env.service, public_id, items[0], "a")
    theirs = _dispatch(env.service, other_public_id, other_items[0], "b")
    assert env.service.mark_dispatch_started(theirs["id"], async_job_id=1) == "started"
    assert env.service.mark_dispatch_started(mine["id"], async_job_id=2) == "started"
    assert env.service.mark_dispatch_started(mine["id"], async_job_id=3) == "not_queued"
    assert env.service.mark_dispatch_started(123456, async_job_id=4) == "not_queued"


def test_followup_start_is_busy_while_a_dispatch_of_the_matter_runs(env):
    public_id, _, _, items = _seed_matter(env.service, "采购")
    dispatch = _dispatch(env.service, public_id, items[0], "d")
    run = env.service.enqueue_run(public_id, idempotency_key="r", source="desktop_ui")["run"]
    assert env.service.mark_dispatch_started(dispatch["id"], async_job_id=1) == "started"

    before = _snapshot(env.service, "matter_run", run["id"])
    assert env.service.mark_started(run["id"]) == "busy"
    assert _snapshot(env.service, "matter_run", run["id"]) == before

    env.service.cancel_run(public_id, run["id"], idempotency_key="c", source="desktop_ui")
    assert env.service.mark_started(run["id"]) == "not_queued"


# ── busy：退回排队，不判失败，30 秒内不再领 ──────────────────────────────────


def test_busy_dispatch_goes_back_to_the_queue_and_waits_out_the_backoff(env, monkeypatch):
    public_id, _, _, items = _seed_matter(env.service, "采购", 2)
    running = _dispatch(env.service, public_id, items[0], "a")
    waiting = _dispatch(env.service, public_id, items[1], "b")
    # 另一个进程里的运行：只在库里 running，本 worker 的内存里没有它的占用键。
    assert env.repo.claim_job(running["async_job_id"])
    assert env.service.mark_dispatch_started(running["id"], async_job_id=running["async_job_id"]) == "started"

    gw = _Gateway(
        on_release=lambda job_id: env.service.report_item_dispatch(
            public_id, waiting["id"], {"summary": "已整理"}
        )
    )
    gw.install(monkeypatch)
    clock = [1_000.0]
    worker = AgentRunWorker(repo=env.repo, now_fn=lambda: clock[0])
    job_id = waiting["async_job_id"]

    async def scenario():
        await _tick(worker)
        await asyncio.wait_for(asyncio.gather(*list(worker._executions)), GUARD_SEC)

        job = env.repo.get(job_id)
        assert (job.status, job.started_at, job.finished_at, job.last_error) == (
            "queued", None, None, None,
        )
        row = _dispatch_row(env.service, waiting["id"])
        assert (row["state"], row["ended_at"], row["error"]) == ("queued", None, None)
        assert gw.poked == []

        # 退避期内不再领，哪怕同事项已经空出来了。
        env.service.fail_dispatch(running["id"], code="E_TEST")
        clock[0] += 29
        assert await _tick(worker) == {}
        assert env.repo.get(job_id).status == "queued"

        clock[0] += 2
        assert job_id in await _tick(worker)
        await _wait(gw.started_event(job_id))
        gw.release_event(job_id).set()
        await asyncio.wait_for(asyncio.gather(*list(worker._executions)), GUARD_SEC)

    asyncio.run(scenario())
    assert env.repo.get(job_id).status == "succeeded"
    assert _dispatch_row(env.service, waiting["id"])["state"] == "proposed"


def test_busy_followup_goes_back_to_the_queue_without_a_terminal(env, monkeypatch):
    public_id, _, version, items = _seed_matter(env.service, "采购")
    env.service.add_resource(
        public_id,
        {"provider": "mailagent", "external_key": "doc:d1", "kind": "doc"},
        expected_version=version, idempotency_key="link", source="desktop_ui",
    )
    dispatch = _dispatch(env.service, public_id, items[0], "d")
    assert env.service.mark_dispatch_started(dispatch["id"], async_job_id=1) == "started"
    run = env.service.enqueue_run(public_id, idempotency_key="r", source="desktop_ui")["run"]
    gw = _Gateway()
    gw.install(monkeypatch)
    worker = AgentRunWorker(repo=env.repo)

    async def scenario():
        assert env.repo.claim_job(run["async_job_id"])
        await asyncio.wait_for(worker._execute(env.repo.get(run["async_job_id"])), GUARD_SEC)

    asyncio.run(scenario())
    job = env.repo.get(run["async_job_id"])
    assert (job.status, job.last_error, job.finished_at) == ("queued", None, None)
    row = env.service.get_run(run["id"])
    assert (row["status"], row["started_at"], row["completed_at"]) == (None, None, None)
    assert gw.poked == []
    assert run["async_job_id"] in worker._backoff_until


def test_start_cas_alone_still_blocks_a_second_run_of_one_matter(env, monkeypatch):
    """变异：去掉调度器的占用键，开始 CAS 仍然挡住同事项双跑。"""
    monkeypatch.setattr(run_worker, "occupancy_keys", lambda job: frozenset())
    public_id, _, _, items = _seed_matter(env.service, "采购", 2)
    first = _dispatch(env.service, public_id, items[0], "a")
    second = _dispatch(env.service, public_id, items[1], "b")
    dispatch_of_job = {first["async_job_id"]: first["id"], second["async_job_id"]: second["id"]}
    gw = _Gateway(
        on_release=lambda job_id: env.service.report_item_dispatch(
            public_id, dispatch_of_job[job_id], {"summary": "已整理"}
        )
    )
    gw.install(monkeypatch)
    clock = [1_000.0]
    worker = AgentRunWorker(repo=env.repo, now_fn=lambda: clock[0])

    def running_in_matter() -> int:
        conn = sqlite3.connect(str(env.db))
        try:
            return conn.execute(
                "SELECT COUNT(*) FROM matter_item_dispatch WHERE state='running'"
            ).fetchone()[0]
        finally:
            conn.close()

    async def scenario():
        runner = asyncio.create_task(worker.run())
        try:
            await _wait(gw.started_event(first["async_job_id"]))
            # 两条都被领了（占用键没了），第二条在开始 CAS 撞上 busy，退回排队。
            while second["async_job_id"] not in worker._backoff_until:
                await asyncio.wait_for(worker._wake.wait(), GUARD_SEC)
                await asyncio.sleep(0)
            assert running_in_matter() == 1
            assert env.repo.get(second["async_job_id"]).status == "queued"
            assert second["async_job_id"] not in gw.poked

            clock[0] += 31
            gw.release_event(first["async_job_id"]).set()
            await _wait(gw.started_event(second["async_job_id"]))
            assert running_in_matter() == 1
            gw.release_event(second["async_job_id"]).set()
        finally:
            worker.stop()
            await asyncio.wait_for(runner, GUARD_SEC)

    asyncio.run(scenario())
    assert env.repo.get(second["async_job_id"]).status == "succeeded"


# ── release_claim ──────────────────────────────────────────────────────────────


def test_release_claim_only_before_the_claim_token_is_written(env):
    released = _agent_run(env.repo, "a", "cron", "1")
    sent = _agent_run(env.repo, "b", "cron", "1")
    assert env.repo.claim_job(released) and env.repo.claim_job(sent)
    assert not env.repo.claim_job(released)  # 已被领走
    env.repo.set_claim_token(sent, "token")

    assert env.repo.release_claim(released) is True
    job = env.repo.get(released)
    assert (job.status, job.started_at) == ("queued", None)

    assert env.repo.release_claim(sent) is False
    assert env.repo.get(sent).status == "running"

    assert env.repo.release_claim(released) is False  # 已经不是 running


def test_list_queued_reads_only_the_agent_family_in_job_order(env):
    later = _agent_run(env.repo, "b", "cron", "1")
    env.repo.enqueue(job_type="resync", target_kind="account", target_key="x")
    claimed = _agent_run(env.repo, "c", "cron", "1")
    env.repo.claim_job(claimed)
    rows = env.repo.list_queued(types=env.repo.AGENT_JOB_TYPES)
    assert [r.job_id for r in rows] == [later]
    assert rows[0].params["trigger_kind"] == "cron"


# ── run() 的生命周期 ──────────────────────────────────────────────────────────


def test_startup_sweep_runs_once_before_any_lane_starts(env, monkeypatch):
    order: list[str] = []
    real_recover = env.repo.recover_orphaned_agents
    real_claim = env.repo.claim_job
    monkeypatch.setattr(
        env.repo, "recover_orphaned_agents", lambda: order.append("sweep") or real_recover()
    )
    monkeypatch.setattr(
        env.repo, "claim_job", lambda job_id: order.append(f"claim:{job_id}") or real_claim(job_id)
    )
    first = _agent_run(env.repo, "a", "manual", "1")
    second = _agent_run(env.repo, "a", "manual", "2")
    gw = _Gateway()
    gw.install(monkeypatch)
    worker = AgentRunWorker(repo=env.repo)

    async def scenario():
        runner = asyncio.create_task(worker.run())
        try:
            await _wait(gw.started_event(first))
            gw.release_event(first).set()
            await _wait(gw.started_event(second))
            # 第一条跑完之后又过了好几拍：本进程领到的第二条没有被当成孤儿。
            assert env.repo.get(second).status == "running"
            gw.release_event(second).set()
        finally:
            worker.stop()
            await asyncio.wait_for(runner, GUARD_SEC)

    asyncio.run(scenario())
    assert order[0] == "sweep" and order.count("sweep") == 1
    assert env.repo.get(second).status == "succeeded"


def test_cancelling_run_cancels_every_child_and_leaves_the_job_for_the_next_sweep(env, monkeypatch):
    public_id, _, _, items = _seed_matter(env.service, "采购")
    dispatch = _dispatch(env.service, public_id, items[0], "a")
    gw = _Gateway()
    gw.install(monkeypatch)
    worker = AgentRunWorker(repo=env.repo)

    async def scenario():
        runner = asyncio.create_task(worker.run())
        await _wait(gw.started_event(dispatch["async_job_id"]))
        runner.cancel()
        with pytest.raises(asyncio.CancelledError):
            await asyncio.wait_for(runner, GUARD_SEC)
        assert worker._executions == {}
        assert worker._lane_busy == {"interactive": 0, "background": 0}
        assert worker._occupied == set()
        assert asyncio.all_tasks() == {asyncio.current_task()}

    asyncio.run(scenario())
    # 被取消的执行任务不写终态；下一次 run() 的扫尾把它收敛成孤儿。
    assert env.repo.get(dispatch["async_job_id"]).status == "running"
    restarted = AgentRunWorker(repo=env.repo)
    restarted.stop()
    asyncio.run(restarted.run())
    assert env.repo.get(dispatch["async_job_id"]).last_error == "E_ORPHANED"
    assert _dispatch_row(env.service, dispatch["id"])["state"] == "failed"


def test_a_crashing_child_makes_run_cancel_everything_and_raise(env, monkeypatch):
    job = _agent_run(env.repo, "a", "manual", "1")
    gw = _Gateway()
    gw.install(monkeypatch)
    worker = AgentRunWorker(repo=env.repo)
    boom: dict[str, asyncio.Event] = {}

    async def crashing_maintenance():
        await boom["go"].wait()
        raise RuntimeError("maintenance crashed")

    monkeypatch.setattr(worker, "_maintenance_loop", crashing_maintenance)

    async def scenario():
        boom["go"] = asyncio.Event()
        runner = asyncio.create_task(worker.run())
        await _wait(gw.started_event(job))
        boom["go"].set()
        with pytest.raises(RuntimeError):
            await asyncio.wait_for(runner, GUARD_SEC)
        assert worker._executions == {}
        assert asyncio.all_tasks() == {asyncio.current_task()}

    asyncio.run(scenario())


def test_stop_waits_for_the_running_job_to_finish_and_claims_nothing_new(env, monkeypatch):
    first = _agent_run(env.repo, "a", "manual", "1")
    gw = _Gateway()
    gw.install(monkeypatch)
    worker = AgentRunWorker(repo=env.repo)

    async def nothing():
        return None

    # 后台维护换成立即返回的空操作：能让 run() 不返回的只剩在跑的那一条。
    monkeypatch.setattr(worker, "_sweep_expired_paused_notifications", nothing)
    monkeypatch.setattr(worker, "_cleanup_cost_ledger", nothing)

    async def scenario():
        runner = asyncio.create_task(worker.run())
        await _wait(gw.started_event(first))
        worker.stop()
        late = _agent_run(env.repo, "b", "manual", "1")
        # 让出事件循环多轮：调度循环看到停止信号后只等在跑的那一条，run() 不返回，
        # 在跑的那一条也没有被取消。
        for _ in range(50):
            await asyncio.sleep(0)
        assert not runner.done()
        assert env.repo.get(first).status == "running"
        assert len(worker._executions) == 1

        gw.release_event(first).set()
        await asyncio.wait_for(runner, GUARD_SEC)
        return late

    late = asyncio.run(scenario())
    assert env.repo.get(first).status == "succeeded"
    assert env.repo.get(late).status == "queued"
    assert late not in gw.poked


# ── 执行任务出错：不连累别人，位和键都释放 ────────────────────────────────────


def test_a_crashing_execution_does_not_stop_the_others_and_releases_its_slot(env, monkeypatch):
    crash = _agent_run(env.repo, "crash", "manual", "1")
    steady = _agent_run(env.repo, "steady", "manual", "1")
    worker = AgentRunWorker(repo=env.repo)
    held = _Held(env.repo)

    async def execute(job):
        if job.job_id == crash:
            raise RuntimeError("escaped")
        await held(job)

    monkeypatch.setattr(worker, "_execute", execute)

    async def scenario():
        runner = asyncio.create_task(worker.run())
        try:
            await _wait(held.started_event(steady))
            # 崩掉的那条放掉了位和键；调度循环还活着，接着领后面来的任务。
            later = _agent_run(env.repo, "crash", "manual", "2")
            worker._wake.set()
            await _wait(held.started_event(later))
            assert set(_running(worker)) == {steady, later}
            assert "agent:crash" in worker._occupied
            held.release_all()
        finally:
            worker.stop()
            await asyncio.wait_for(runner, GUARD_SEC)

    asyncio.run(scenario())
    crashed = env.repo.get(crash)
    assert (crashed.status, crashed.last_error) == ("failed", "E_WORKER_CRASH: RuntimeError")
    assert env.repo.get(steady).status == "succeeded"
    assert worker._occupied == set()
    assert worker._lane_busy == {"interactive": 0, "background": 0}


def test_a_cancelled_execution_releases_its_slot_and_keys(env, monkeypatch):
    job = _agent_run(env.repo, "a", "manual", "1")
    worker = AgentRunWorker(repo=env.repo)
    held = _Held(env.repo)
    monkeypatch.setattr(worker, "_execute", held)

    async def scenario():
        await _tick(worker)
        [task] = list(worker._executions)
        task.cancel()  # 还没开跑就被取消：执行体的 finally 不会跑，释放靠完成回调
        await asyncio.gather(task, return_exceptions=True)
        await asyncio.sleep(0)
        assert worker._occupied == set()
        assert worker._lane_busy == {"interactive": 0, "background": 0}
        assert worker._wake.is_set()

    asyncio.run(scenario())
    assert env.repo.get(job).status == "running"  # 留给下一次扫尾


# ── 后台维护 ──────────────────────────────────────────────────────────────────


def test_maintenance_sweeps_paused_approvals_while_jobs_are_running(env, monkeypatch):
    job = _agent_run(env.repo, "a", "manual", "1")
    gw = _Gateway()
    gw.install(monkeypatch)
    worker = AgentRunWorker(repo=env.repo)
    swept: dict[str, asyncio.Event] = {}

    async def fake_sweep():
        swept["done"].set()

    monkeypatch.setattr(worker, "_sweep_expired_paused_notifications", fake_sweep)

    async def scenario():
        swept["done"] = asyncio.Event()
        runner = asyncio.create_task(worker.run())
        await _wait(gw.started_event(job))
        await _wait(swept["done"])  # 一条长任务在跑，审批过期归档照样做
        gw.release_event(job).set()
        worker.stop()
        await asyncio.wait_for(runner, GUARD_SEC)

    asyncio.run(scenario())


def test_cost_ledger_is_cleaned_once_per_local_day(env, monkeypatch):
    calls: list[int] = []
    monkeypatch.setattr("src.agents.cost_ledger.cleanup", lambda db, now_ms: calls.append(now_ms))
    monkeypatch.setattr(
        "src.proactive.settings.load_proactive_settings",
        lambda db: {"timezone": "America/Los_Angeles"},
    )
    clock = [1_797_800_000.0]  # 太平洋时间 2026-12-20 上午
    worker = AgentRunWorker(repo=env.repo, now_fn=lambda: clock[0])

    async def scenario():
        await worker._cleanup_cost_ledger()
        clock[0] += 3600
        await worker._cleanup_cost_ledger()
        clock[0] += 24 * 3600
        await worker._cleanup_cost_ledger()

    asyncio.run(scenario())
    assert len(calls) == 2
