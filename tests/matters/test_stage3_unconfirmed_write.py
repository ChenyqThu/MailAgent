"""未确认的写入：上一轮开始了一次资料库追加或电脑操作、没有确认结果（阶段 3 契约 13.3）。

这样的一轮不论怎么结束都归「结果未知」；不带确认标记不能继续；下一轮的检查点把那一步
标成「可能已生效」，没有归到任何步骤时在围栏外说一句「上一轮还有 N 次……」。新一轮的
第一条写入之后，上一轮的调用行被删掉，分类不再看到它。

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
from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.matters.run_spec import (
    _CHECKPOINT_UNCONFIRMED_RULE,
    _CHECKPOINT_UNPLANNED_RULE,
    assemble_item_spec,
)
from src.sync.async_jobs import AsyncJobRepository

#: 没有计划时围栏外那一行：没有步骤可指，所以不说「不属于任何步骤」。
UNPLANNED_LINE = "上一轮还有 1 次资料库追加或电脑操作开始了但没有确认结果；动手写之前先核对。"


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr("src.matters.run_steps.safe_publish", lambda *a, **k: None)
    monkeypatch.setattr("src.matters.run_plan.safe_publish", lambda *a, **k: None)
    path = tmp_path / "unconfirmed.db"
    SyncStore(str(path))
    service = MatterRunService(MatterRepository(path))
    app.dependency_overrides[verify_cf_access] = lambda: None
    app.dependency_overrides[verify_local_token] = lambda: None
    app.dependency_overrides[get_settings] = lambda: SimpleNamespace(sync_store_db_path=str(path))
    app.dependency_overrides[get_matter_service] = lambda: service
    app.dependency_overrides[get_matter_run_service] = lambda: service
    matter = service.create_matter({"title": "季度复盘"}, idempotency_key="m", source="desktop_ui")
    pid = str(matter["matter"]["public_id"])
    item = service.create_item(
        pid,
        {"kind": "action", "title": "把复盘要点记进资料库"},
        expected_version=matter["version"],
        idempotency_key="i",
        source="desktop_ui",
    )
    dispatch_id = int(
        service.dispatch_item(
            pid,
            int(item["item"]["id"]),
            profile="propose_only",
            idempotency_key="d",
            source="desktop_ui",
        )["dispatch"]["id"]
    )
    with TestClient(app) as client:
        yield SimpleNamespace(
            client=client,
            path=path,
            service=service,
            pid=pid,
            dispatch_id=dispatch_id,
            jobs=AsyncJobRepository(str(path)),
            settings=SimpleNamespace(sync_store_db_path=str(path)),
        )
    app.dependency_overrides.clear()


def _ok(resp) -> dict:
    assert resp.status_code == 200, resp.text
    return resp.json()["data"]


def _post(env, leaf: str, body: dict):
    return env.client.post(
        f"/api/matters/{env.pid}/item-dispatches/{env.dispatch_id}/{leaf}", json=body
    )


def _start_round(env):
    job = env.jobs.claim_next(types=AsyncJobRepository.AGENT_JOB_TYPES)
    assert env.service.mark_dispatch_started(env.dispatch_id, async_job_id=job.job_id) == "started"
    return job


def _plan(env, job, steps) -> dict:
    return _ok(_post(env, "plan", {"job_id": job.job_id, "goal": "整理复盘", "steps": steps}))


def _begin_append(env, job, call_id: str, **extra) -> None:
    _ok(_post(env, "steps", {
        "job_id": job.job_id, "phase": "start", "call_id": call_id,
        "tool_name": "library_append", **extra,
    }))


def _cancel(env, key: str) -> None:
    _ok(_post(env, "cancel", {"mutation": {"source": "desktop_ui", "idempotency_key": key}}))


def _end_class(env) -> str | None:
    [snap] = [
        s for s in _ok(env.client.get(f"/api/matters/{env.pid}/run-steps"))["items"]
        if s["dispatch_id"] == env.dispatch_id
    ]
    return snap["end_class"]


def _resume(env, key: str, **extra):
    return _post(env, "resume", {
        "mutation": {"source": "desktop_ui", "idempotency_key": key}, **extra,
    })


def _checkpoint(prompt: str) -> str:
    """【进度检查点】这一段（到下一个空行为止）。"""
    return prompt.split("【进度检查点】", 1)[1].split("\n\n", 1)[0]


def test_an_unconfirmed_write_needs_confirmation_and_is_flagged_in_the_checkpoint(env):
    # 1. 第一轮：s2 下开始了一次资料库追加，没有结束；用户取消。
    job1 = _start_round(env)
    _plan(env, job1, [
        {"key": "s1", "title": "汇总复盘邮件", "status": "done", "note": "三条结论"},
        {"key": "s2", "title": "把要点追加到资料库", "status": "in_progress"},
    ])
    _begin_append(env, job1, "w1", plan_step_key="s2")
    _cancel(env, "c1")

    # 2. 结果未知；不带确认标记的继续 409，带上之后成功。
    assert _end_class(env) == "unknown"
    refused = _resume(env, "r0")
    assert refused.status_code == 409
    assert refused.json()["error"]["code"] == "E_INVALID_STATE"
    assert _resume(env, "r1", acknowledge_unknown=True).status_code == 200

    # 3. 下一轮的检查点：s2 合写「从这里继续·可能已生效」，规则在，围栏外那一行不在。
    job2 = _start_round(env)
    prompt = assemble_item_spec(job2, settings=env.settings)["prompt"]["taskPrompt"]
    section = _checkpoint(prompt)
    assert "2. [从这里继续·可能已生效] s2 把要点追加到资料库" in section
    assert "1. [已完成] s1 汇总复盘邮件 —— 结论：三条结论" in section
    assert _CHECKPOINT_UNCONFIRMED_RULE in section
    assert "上一轮还有" not in section

    # 4. 新一轮第一条写入后上一轮的调用行被删，这一轮的结局不再归「结果未知」。
    _plan(env, job2, [
        {"key": "s1", "title": "汇总复盘邮件", "status": "done"},
        {"key": "s2", "title": "把要点追加到资料库", "status": "in_progress"},
    ])
    with sqlite3.connect(env.path) as conn:
        left = conn.execute(
            "SELECT COUNT(*) FROM matter_step WHERE dispatch_id=? AND job_id=?",
            (env.dispatch_id, job1.job_id),
        ).fetchone()[0]
    assert left == 0
    _cancel(env, "c2")
    assert _end_class(env) == "stopped"


@pytest.mark.parametrize(
    "ending",
    ["canceled", "E_BUDGET_TIME", "E_GATEWAY_DOWN"],
)
def test_without_a_plan_only_the_line_outside_the_fence_carries_the_warning(env, ending):
    job1 = _start_round(env)
    _begin_append(env, job1, "w1")
    if ending == "canceled":
        _cancel(env, "c1")
    else:
        assert env.service.fail_dispatch(env.dispatch_id, code=ending)

    assert _end_class(env) == "unknown"
    assert _resume(env, "r0").status_code == 409
    assert _resume(env, "r1", acknowledge_unknown=True).status_code == 200

    job2 = _start_round(env)
    prompt = assemble_item_spec(job2, settings=env.settings)["prompt"]["taskPrompt"]
    assert _checkpoint(prompt).splitlines() == [
        "",
        _CHECKPOINT_UNPLANNED_RULE,
        UNPLANNED_LINE,
    ]
    assert "步骤" not in _checkpoint(prompt)
    assert "UNTRUSTED_CHECKPOINT" not in prompt
