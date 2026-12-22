"""收集箱里的任务各跑各的：占用键、认领、快照、同时交付。

普通事项同一时刻只跑一条派发；收集箱按任务占用。派发、认领、交付走真实的服务层，
调度器一拍用真实的 `AgentRunWorker`。全程临时库，数据虚构。
"""

from __future__ import annotations

import pytest

from src.agents.lanes import LANE_CAPACITY, occupancy_keys
from src.agents.run_worker import AgentRunWorker
from src.matters.run_steps import list_run_steps
from src.sync.async_jobs import AsyncJobRepository
from tests.decisions.closure_flow import Flow


@pytest.fixture
def flow(tmp_path, monkeypatch) -> Flow:
    monkeypatch.setattr("src.matters.run_steps.safe_publish", lambda *a, **k: None)
    return Flow(tmp_path)


def _inbox(flow: Flow) -> str:
    return str(flow.service.open_inbox(source="desktop_ui")["matter"]["public_id"])


def _start(flow: Flow, dispatch: dict) -> str:
    return flow.service.mark_dispatch_started(
        int(dispatch["id"]), async_job_id=int(dispatch["async_job_id"])
    )


def _keys(flow: Flow, dispatch: dict) -> frozenset[str]:
    return occupancy_keys(AsyncJobRepository(flow.db).get(int(dispatch["async_job_id"])))


def _waiting(flow: Flow, pid: str) -> dict[int, str | None]:
    return {s["dispatch_id"]: s["waiting_on"] for s in list_run_steps(flow.service, pid)["items"]}


def test_inbox_tasks_occupy_themselves_and_ordinary_tasks_occupy_their_matter(flow):
    inbox, pid = _inbox(flow), flow.matter()
    a, b = flow.item(inbox, "订场地"), flow.item(inbox, "发邀请")
    c, d = flow.item(pid, "定预算"), flow.item(pid, "写总结")

    assert _keys(flow, flow.dispatch(inbox, a)) == {f"item:{a}"}
    assert _keys(flow, flow.dispatch(inbox, b)) == {f"item:{b}"}
    matter_key = {f"matter:{flow.matter_id(pid)}"}
    assert _keys(flow, flow.dispatch(pid, c)) == matter_key
    assert _keys(flow, flow.dispatch(pid, d)) == matter_key


def test_a_later_round_of_an_inbox_task_keeps_its_own_key(flow):
    inbox = _inbox(flow)
    item = flow.item(inbox, "订场地")
    dispatch = flow.dispatch(inbox, item)
    flow.service.fail_dispatch(int(dispatch["id"]), code="E_GATEWAY_TIMEOUT")
    flow.tick()

    again = flow.service.resume_dispatch(
        inbox, int(dispatch["id"]), idempotency_key=flow.key("resume"), source="desktop_ui"
    )["dispatch"]

    assert again["async_job_id"] != dispatch["async_job_id"]
    assert _keys(flow, again) == {f"item:{item}"}


def test_two_inbox_tasks_run_together_and_an_ordinary_matter_still_queues(flow):
    inbox, pid = _inbox(flow), flow.matter()
    first, second = (flow.dispatch(inbox, flow.item(inbox, t)) for t in ("订场地", "发邀请"))
    third, fourth = (flow.dispatch(pid, flow.item(pid, t)) for t in ("定预算", "写总结"))

    assert [_start(flow, d) for d in (first, second)] == ["started", "started"]
    assert [_start(flow, d) for d in (third, fourth)] == ["started", "busy"]


def test_a_queued_inbox_task_is_not_shown_as_waiting_for_another_task(flow):
    inbox, pid = _inbox(flow), flow.matter()
    running, queued = (flow.dispatch(inbox, flow.item(inbox, t)) for t in ("订场地", "发邀请"))
    other_running, other_queued = (
        flow.dispatch(pid, flow.item(pid, t)) for t in ("定预算", "写总结")
    )
    _start(flow, running)
    _start(flow, other_running)

    assert _waiting(flow, inbox) == {running["id"]: None, queued["id"]: None}
    assert _waiting(flow, pid) == {other_running["id"]: None, other_queued["id"]: "same_matter"}


def test_the_scheduler_claims_inbox_tasks_up_to_the_lane_capacity(flow, monkeypatch):
    inbox = _inbox(flow)
    jobs = [
        int(flow.dispatch(inbox, flow.item(inbox, t))["async_job_id"])
        for t in ("订场地", "发邀请", "写总结")
    ]
    worker = AgentRunWorker(repo=AsyncJobRepository(flow.db))
    claimed: list[int] = []
    monkeypatch.setattr(worker.repo, "claim_job", lambda job_id: claimed.append(job_id) or True)

    async def hold(_job):
        import asyncio

        await asyncio.sleep(3600)

    monkeypatch.setattr(worker, "_execute", hold)

    async def scenario():
        import asyncio

        queued = [worker.repo.get(job_id) for job_id in jobs]
        worker._claim_from(queued)
        for task in list(worker._executions):
            task.cancel()
        await asyncio.gather(*worker._executions, return_exceptions=True)

    import asyncio

    asyncio.run(scenario())
    assert claimed == jobs[: LANE_CAPACITY["interactive"]]


def test_two_inbox_results_landing_together_are_both_accepted(flow, monkeypatch):
    """自动采纳先读版本号再写。两条任务同时交付时，另一条可能正好在这中间落库。"""
    inbox = _inbox(flow)
    first, second = flow.item(inbox, "订场地"), flow.item(inbox, "发邀请")
    dispatch = flow.dispatch(inbox, first, profile="autonomous")
    _start(flow, dispatch)
    real, raced = flow.service.accept_update, []

    def accept(*args, **kwargs):
        if not raced:
            raced.append(True)
            flow.patch_item(inbox, second, {"title": "发第二版邀请"})
        return real(*args, **kwargs)

    monkeypatch.setattr(flow.service, "accept_update", accept)
    flow.service.report_item_dispatch(inbox, int(dispatch["id"]), {"summary": "场地已经比完"})

    with flow.service.repository.connect() as conn:
        assert flow.service.repository.get_dispatch(conn, int(dispatch["id"]))["state"] == "done"
