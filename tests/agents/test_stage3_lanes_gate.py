"""阶段 3 验收门 2：长任务运行时其他任务照常推进（阶段 3 契约 13.3）。

真实的 ``AgentRunWorker.run()`` 加进程内的替身 Gateway：每个任务号什么时候返回由测试放行。
排队 A（事项 M1 的行动项，长任务）、B（事项 M2 的行动项）、C（定时的自定义助手）、D（事项 M1
的另一条行动项），断言：

1. A、B 同时在交互通道开始，C 在后台通道开始；
2. B、C 返回后各自收尾；D 在 A 结束前一直排队，快照 ``waiting_on = same_matter``；放行 A 后 D 开始；
3. 整个过程中同事项从未有两个派发同时处于 ``running``。

等待都挂在替身 Gateway 或调度器设置的事件上，不用固定时长的 sleep；不调真实模型。
测试数据全部虚构。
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
from src.matters.run_steps import list_run_steps
from src.sync.async_jobs import AsyncJobRepository

#: 等事件的上限。只是防挂死的护栏，正常路径上事件都是立刻到的。
GUARD_SEC = 10.0


class _Resp:
    def __init__(self, body: dict):
        self.status_code = 200
        self._body = body

    def json(self):
        return self._body


class _ControlledGateway:
    """进程内的替身 Gateway：记下每个任务号何时开始，等测试放行后才返回。"""

    def __init__(self, on_release, probe):
        self.on_release = on_release
        self.probe = probe
        self.started: dict[int, asyncio.Event] = {}
        self.release: dict[int, asyncio.Event] = {}
        self.in_flight: set[int] = set()
        self.max_in_flight = 0
        self.poked: list[int] = []

    def started_event(self, job_id: int) -> asyncio.Event:
        return self.started.setdefault(job_id, asyncio.Event())

    def release_event(self, job_id: int) -> asyncio.Event:
        return self.release.setdefault(job_id, asyncio.Event())

    async def handle(self, job_id: int) -> dict:
        self.poked.append(job_id)
        self.probe()
        self.in_flight.add(job_id)
        self.max_in_flight = max(self.max_in_flight, len(self.in_flight))
        self.started_event(job_id).set()
        try:
            await self.release_event(job_id).wait()
            self.on_release(job_id)
            return {"ok": True, "outcome": "completed", "steps": 1}
        finally:
            self.in_flight.discard(job_id)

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
                assert url.endswith("/api/ai/agent-run")
                return _Resp(await gateway.handle(int(json["jobId"])))

        monkeypatch.setattr(run_worker.httpx, "AsyncClient", _Client)


def _seed_matter(service: MatterRunService, title: str, item_titles: list[str]):
    created = service.create_matter({"title": title}, idempotency_key=title, source="desktop_ui")
    public_id = str(created["matter"]["public_id"])
    version = created["version"]
    items = []
    for n, item_title in enumerate(item_titles):
        added = service.create_item(
            public_id,
            {"kind": "action", "title": item_title},
            expected_version=version,
            idempotency_key=f"{title}-{n}",
            source="desktop_ui",
        )
        version = added["version"]
        items.append(int(added["item"]["id"]))
    return public_id, items


def _dispatch(service: MatterRunService, public_id: str, item_id: int, key: str) -> dict:
    return service.dispatch_item(public_id, item_id, idempotency_key=key, source="desktop_ui")[
        "dispatch"
    ]


def _running_dispatches_per_matter(db_path) -> dict[int, int]:
    conn = sqlite3.connect(str(db_path))
    try:
        rows = conn.execute(
            "SELECT matter_id, COUNT(*) FROM matter_item_dispatch WHERE state='running' "
            "GROUP BY matter_id"
        ).fetchall()
        return {int(matter_id): int(n) for matter_id, n in rows}
    finally:
        conn.close()


@pytest.fixture
def gate(tmp_path, monkeypatch):
    monkeypatch.setattr("src.matters.run_steps.safe_publish", lambda *a, **k: None)
    db = tmp_path / "gate2.db"
    SyncStore(str(db))
    repo = AsyncJobRepository(str(db))
    service = MatterRunService(MatterRepository(db))

    m1, (item_a, item_d) = _seed_matter(service, "设备采购", ["比较三家报价", "起草采购申请"])
    m2, (item_b,) = _seed_matter(service, "季度复盘", ["汇总复盘要点"])
    a = _dispatch(service, m1, item_a, "a")
    b = _dispatch(service, m2, item_b, "b")
    c_job_id, _ = repo.enqueue(
        job_type="agent_run",
        target_kind="agent",
        target_key="weekly-digest",
        params={"agent_id": "weekly-digest", "trigger_kind": "cron", "fire_key": "f1"},
        idempotency_key="agent_run:weekly-digest:f1",
    )
    d = _dispatch(service, m1, item_d, "d")

    dispatch_of_job = {
        int(a["async_job_id"]): (m1, int(a["id"])),
        int(b["async_job_id"]): (m2, int(b["id"])),
        int(d["async_job_id"]): (m1, int(d["id"])),
    }

    def deliver(job_id: int) -> None:
        if job_id in dispatch_of_job:
            public_id, dispatch_id = dispatch_of_job[job_id]
            service.report_item_dispatch(public_id, dispatch_id, {"summary": "已整理"})

    # 「同事项最多一个派发在 running」在每次 Gateway 收到请求和调度器每一拍时都查一遍。
    max_running_same_matter = [0]

    def probe() -> None:
        per_matter = _running_dispatches_per_matter(db)
        max_running_same_matter[0] = max([max_running_same_matter[0], *per_matter.values()])

    return SimpleNamespace(
        db=db,
        repo=repo,
        service=service,
        m1=m1,
        a=int(a["async_job_id"]),
        b=int(b["async_job_id"]),
        c=int(c_job_id),
        d=int(d["async_job_id"]),
        d_dispatch_id=int(d["id"]),
        gateway=_ControlledGateway(deliver, probe),
        probe=probe,
        max_running_same_matter=max_running_same_matter,
    )


def test_a_long_task_does_not_hold_up_the_others(gate, monkeypatch):
    gw = gate.gateway
    gw.install(monkeypatch)
    worker = AgentRunWorker(repo=gate.repo)

    claimed: list[int] = []
    real_claim = gate.repo.claim_job

    def spy_claim(job_id: int) -> bool:
        won = real_claim(job_id)
        if won:
            claimed.append(job_id)
        return won

    monkeypatch.setattr(gate.repo, "claim_job", spy_claim)

    # B、C 都结束并放掉通道位之后的第一拍发信号：那一拍里调度器看得到 D，也有空位给它。
    # 事件在 scenario 里建（3.9 的 Event 绑定构造时的事件循环）。
    signals: dict[str, asyncio.Event] = {}
    real_tick = worker._dispatch_tick

    def observed_tick() -> None:
        running_jobs = {job_id for job_id, _, _ in worker._executions.values()}
        bc_done = {gate.b, gate.c} <= set(gw.poked) and not running_jobs & {gate.b, gate.c}
        real_tick()
        gate.probe()
        if bc_done:
            signals["tick_after_bc"].set()

    monkeypatch.setattr(worker, "_dispatch_tick", observed_tick)

    async def wait(event: asyncio.Event) -> None:
        await asyncio.wait_for(event.wait(), timeout=GUARD_SEC)

    async def scenario() -> None:
        signals["tick_after_bc"] = asyncio.Event()
        runner = asyncio.create_task(worker.run())
        try:
            # 1. A、B 在交互通道、C 在后台通道，同时在跑。
            for job_id in (gate.a, gate.b, gate.c):
                await wait(gw.started_event(job_id))
            lanes = {job_id: lane for job_id, lane, _ in worker._executions.values()}
            assert lanes == {gate.a: "interactive", gate.b: "interactive", gate.c: "background"}
            assert gw.in_flight == {gate.a, gate.b, gate.c}

            # 2. B、C 返回后各自收尾。
            gw.release_event(gate.b).set()
            gw.release_event(gate.c).set()
            await wait(signals["tick_after_bc"])
            assert gate.repo.get(gate.b).status == "succeeded"
            assert gate.repo.get(gate.c).status == "succeeded"

            # 交互通道已经空出一个位，D 仍然排队：它在等同一事项里的 A。
            assert gate.d not in claimed
            assert gate.d not in gw.poked
            assert gate.repo.get(gate.d).status == "queued"
            [snap] = [
                s for s in list_run_steps(gate.service, gate.m1)["items"]
                if s["dispatch_id"] == gate.d_dispatch_id
            ]
            assert snap["waiting_on"] == "same_matter"

            # 3. 放行 A 之后 D 开始。
            gw.release_event(gate.a).set()
            await wait(gw.started_event(gate.d))
            assert gate.repo.get(gate.a).status == "succeeded"
            gw.release_event(gate.d).set()
        finally:
            worker.stop()
            await asyncio.wait_for(runner, timeout=GUARD_SEC)

    asyncio.run(scenario())

    assert gate.repo.get(gate.d).status == "succeeded"
    assert gate.max_running_same_matter[0] == 1
    assert gw.max_in_flight == 3
    # A 和 D 在替身 Gateway 里从未重叠：D 只在 A 返回之后才被领取。
    assert gw.poked.index(gate.d) > gw.poked.index(gate.a)
    assert claimed.index(gate.d) == len(claimed) - 1
