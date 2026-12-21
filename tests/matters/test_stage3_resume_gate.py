"""阶段 3 验收门 1：多步任务中途提问并回答后从该步继续（阶段 3 契约 13.3）。

六步照契约写：派发并开始 → 经本地令牌腿上报计划、调用、交付反问 → 快照里等回答的那一步
读作 needs-me → 回答 → 用新建的服务和仓储实例（模拟重启）领取下一轮并组装规格，检查点
里写着从哪一步接着做 → 第二轮上报计划，做完的那一步和它的结论还在、序号从 1 重新开始。

全程临时库，测试数据全部虚构，不调真实模型。
"""

from __future__ import annotations

import os
import sqlite3
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")

from src.api.app import app
from src.api.auth import verify_cf_access, verify_local_token
from src.api.deps import get_settings
from src.api.routers.matters import get_matter_run_service, get_matter_service
from src.decisions.read_model import _read_dispatches
from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.matters.run_spec import assemble_item_spec
from src.sync.async_jobs import AsyncJobRepository

CONCLUSION_A = "两家供应商报价差 12%，乙方含三年维保"
#: 问答史那一段的标题行（任务契约和检查点规则里也提到【已问过的问题】，要认整行）。
ANSWERS_HEAD = "【已问过的问题】（owner 已经答过，不要再问一遍）"


def _override(path, service, run_service) -> None:
    app.dependency_overrides[verify_cf_access] = lambda: None
    app.dependency_overrides[verify_local_token] = lambda: None
    app.dependency_overrides[get_settings] = lambda: SimpleNamespace(sync_store_db_path=str(path))
    app.dependency_overrides[get_matter_service] = lambda: service
    app.dependency_overrides[get_matter_run_service] = lambda: run_service


@pytest.fixture
def gate(tmp_path, monkeypatch):
    monkeypatch.setattr("src.matters.run_steps.safe_publish", lambda *a, **k: None)
    monkeypatch.setattr("src.matters.run_plan.safe_publish", lambda *a, **k: None)
    path = tmp_path / "gate1.db"
    SyncStore(str(path))
    run_service = MatterRunService(MatterRepository(path))
    _override(path, run_service, run_service)
    with TestClient(app) as client:
        yield SimpleNamespace(client=client, path=path, run_service=run_service)
    app.dependency_overrides.clear()


def _url(pid: str, dispatch_id: int, leaf: str) -> str:
    return f"/api/matters/{pid}/item-dispatches/{dispatch_id}/{leaf}"


def _ok(resp) -> dict:
    assert resp.status_code == 200, resp.text
    return resp.json()["data"]


def _step(key: str, status: str, note: str | None = None) -> dict:
    step = {"key": key, "title": f"步骤 {key}", "status": status}
    if note is not None:
        step["note"] = note
    return step


def _plan_display(client, pid: str, dispatch_id: int) -> tuple[dict, dict]:
    [snap] = [
        s for s in _ok(client.get(f"/api/matters/{pid}/run-steps"))["items"]
        if s["dispatch_id"] == dispatch_id
    ]
    titles = {step["title"].removeprefix("步骤 "): step for step in snap["plan_steps"]}
    return snap, {key: step["status"] for key, step in titles.items()}


def _fence(prompt: str, round_no: int) -> list[str]:
    start = f"UNTRUSTED_CHECKPOINT_START round={round_no}"
    body = prompt.split(start + "\n", 1)[1].split("\nUNTRUSTED_CHECKPOINT_END", 1)[0]
    return body.splitlines()


def test_answering_a_question_resumes_from_the_step_it_stopped_at(gate, tmp_path):
    client, run_service = gate.client, gate.run_service

    # 1. 建事项和行动项，派发，模拟 worker 领取和开始 CAS。
    matter = run_service.create_matter(
        {"title": "供应商选型"}, idempotency_key="m", source="desktop_ui"
    )
    pid = str(matter["matter"]["public_id"])
    item = run_service.create_item(
        pid,
        {"kind": "action", "title": "比较两家报价并定供应商"},
        expected_version=matter["version"],
        idempotency_key="i",
        source="desktop_ui",
    )
    dispatch_id = int(
        run_service.dispatch_item(
            pid, int(item["item"]["id"]), idempotency_key="d", source="desktop_ui"
        )["dispatch"]["id"]
    )
    job1 = AsyncJobRepository(str(gate.path)).claim_next(
        types=AsyncJobRepository.AGENT_JOB_TYPES
    )
    assert run_service.mark_dispatch_started(dispatch_id, async_job_id=job1.job_id) == "started"

    # 2. 本地令牌腿依次上报：计划、s1 下一次检索、改过的计划、交付反问。
    _ok(client.post(_url(pid, dispatch_id, "plan"), json={
        "job_id": job1.job_id, "goal": "定下供应商",
        "steps": [_step("s1", "in_progress"), _step("s2", "pending"), _step("s3", "pending")],
    }))
    for phase in ("start", "end"):
        body = {"job_id": job1.job_id, "phase": phase, "call_id": "c1"}
        body.update(
            {"tool_name": "email_search", "plan_step_key": "s1"} if phase == "start" else {"ok": True}
        )
        _ok(client.post(_url(pid, dispatch_id, "steps"), json=body))
    _ok(client.post(_url(pid, dispatch_id, "plan"), json={
        "job_id": job1.job_id, "goal": "定下供应商",
        "steps": [
            _step("s1", "done", CONCLUSION_A),
            _step("s2", "in_progress"),
            _step("s3", "pending"),
        ],
    }))
    delivered = _ok(client.post(_url(pid, dispatch_id, "report"), json={
        "needs_input": {"question": "维保年限算不算进总价？", "options": ["算", "不算"]},
    }))
    assert delivered["state"] == "awaiting_input"

    # 3. 等回答：s2 读作 needs-me，决策卡的编号是 dispatch:{id}。
    snap, statuses = _plan_display(client, pid, dispatch_id)
    assert snap["dispatch_state"] == "awaiting_input"
    assert statuses == {"s1": "done", "s2": "needs-me", "s3": "pending"}
    cards = [card.dto for card in _read_dispatches(str(gate.path)).cards]
    assert [card["id"] for card in cards] == [f"dispatch:{dispatch_id}"]

    # 4. 回答：派发回到排队，s2 读作 pending。
    _ok(client.post(_url(pid, dispatch_id, "answer"), json={
        "text": "算进总价", "mutation": {"source": "desktop_ui", "idempotency_key": "a1"},
    }))
    snap, statuses = _plan_display(client, pid, dispatch_id)
    assert snap["dispatch_state"] == "queued"
    assert statuses == {"s1": "done", "s2": "pending", "s3": "pending"}

    # 5. 模拟重启：新建的服务和仓储实例领取下一轮，再组装规格。
    restarted = MatterRunService(MatterRepository(gate.path))
    job2 = AsyncJobRepository(str(gate.path)).claim_next(
        types=AsyncJobRepository.AGENT_JOB_TYPES
    )
    assert job2.job_id != job1.job_id
    assert restarted.mark_dispatch_started(dispatch_id, async_job_id=job2.job_id) == "started"
    spec = assemble_item_spec(job2, settings=SimpleNamespace(sync_store_db_path=str(gate.path)))
    prompt = spec["prompt"]["taskPrompt"]

    assert "【进度检查点】" in prompt
    assert _fence(prompt, 2) == [
        "目标：定下供应商",
        f"1. [已完成] s1 步骤 s1 —— 结论：{CONCLUSION_A}",
        "2. [从这里继续] s2 步骤 s2",
        "3. [未开始] s3 步骤 s3",
    ]
    answers = prompt.split(ANSWERS_HEAD, 1)[1]
    assert answers.rstrip().splitlines()[-2:] == [
        "1. 问：维保年限算不算进总价？",
        "   答：算进总价",
    ]
    # 检查点在问答史之前（契约 6.3）。
    assert prompt.index("【进度检查点】") < prompt.index(ANSWERS_HEAD)

    # 6. 第二轮上报计划：s1 仍是 done、结论还在，序号从 1 重新开始。
    _override(gate.path, restarted, restarted)
    second = _ok(client.post(_url(pid, dispatch_id, "plan"), json={
        "job_id": job2.job_id, "goal": "定下供应商",
        "steps": [_step("s1", "done"), _step("s2", "in_progress"), _step("s3", "pending")],
    }))
    assert second["seq"] == 1
    snap, statuses = _plan_display(client, pid, dispatch_id)
    assert snap["run_id"] == f"job:{job2.job_id}"
    assert statuses == {"s1": "done", "s2": "running", "s3": "pending"}
    with sqlite3.connect(gate.path) as conn:
        note = conn.execute(
            "SELECT note FROM matter_plan_step WHERE dispatch_id=? AND step_key='s1'",
            (dispatch_id,),
        ).fetchone()[0]
    assert note == CONCLUSION_A
