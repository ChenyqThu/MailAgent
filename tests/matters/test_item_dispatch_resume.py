"""「继续」一条非正常结束的派发（阶段 3 契约 10.4，第 7 条依赖闸门除外）。

前置条件每条一个用例；迁移后的各列、事件、幂等重放；档位不变；计划步骤和调用行不动；
电脑操作草稿照回答的做法带上；并发时唯一索引兜底。最后是继续之后的那一轮：新任务号、
重新拉规格、语境不变。全程临时库，测试数据全部虚构。
"""

from __future__ import annotations

import os
import sqlite3
import time
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")

from src.agents.cost_ledger import record_job_cost
from src.api.app import app
from src.api.auth import verify_cf_access
from src.api.deps import get_settings
from src.api.routers.matters import get_matter_service
from src.mail.sync_store import SyncStore
from src.matters.events import ITEM_DISPATCH_RESUMED
from src.matters.repository import MatterRepository
from src.matters.run_plan import record_plan
from src.matters.run_service import MatterRunService
from src.matters.run_spec import assemble_item_spec
from src.matters.run_steps import record_step
from src.matters.service import Actor, MatterError
from src.proactive.settings import save_proactive_settings
from src.sync.async_jobs import AsyncJobRepository


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr("src.matters.run_steps.safe_publish", lambda *a, **k: None)
    monkeypatch.setattr("src.matters.run_plan.safe_publish", lambda *a, **k: None)
    path = tmp_path / "resume.db"
    SyncStore(str(path))
    service = MatterRunService(MatterRepository(path))
    matter = service.create_matter({"title": "年会筹备"}, idempotency_key="m", source="desktop_ui")
    pid = str(matter["matter"]["public_id"])
    item = service.create_item(
        pid,
        {"kind": "action", "title": "订场地"},
        expected_version=matter["version"],
        idempotency_key="i",
        source="desktop_ui",
    )
    return SimpleNamespace(
        path=path,
        service=service,
        pid=pid,
        item_id=int(item["item"]["id"]),
        jobs=AsyncJobRepository(str(path)),
        settings=SimpleNamespace(sync_store_db_path=str(path)),
    )


def _m(key: str, **extra):
    return {"idempotency_key": key, "source": "desktop_ui", **extra}


def _dispatch(env, key="d", **kwargs) -> int:
    return int(env.service.dispatch_item(env.pid, env.item_id, **kwargs, **_m(key))["dispatch"]["id"])


def _start(env, dispatch_id):
    job = env.jobs.claim_next(types=AsyncJobRepository.AGENT_JOB_TYPES)
    assert env.service.mark_dispatch_started(dispatch_id, async_job_id=job.job_id) == "started"
    return job


def _failed(env, code="E_AGENT", key="d") -> tuple[int, object]:
    """派发、开始、按 `code` 失败：「继续」最常见的起点。"""
    dispatch_id = _dispatch(env, key)
    job = _start(env, dispatch_id)
    assert env.service.fail_dispatch(dispatch_id, code=code)
    return dispatch_id, job


def _row(env, dispatch_id) -> dict:
    with env.service.repository.connect() as conn:
        return env.service.repository.get_dispatch(conn, dispatch_id)


def _resume(env, dispatch_id, key="r", pid=None, **kwargs):
    return env.service.resume_dispatch(pid or env.pid, dispatch_id, **kwargs, **_m(key))


def _refused(env, dispatch_id, code, **kwargs):
    with pytest.raises(MatterError) as exc:
        _resume(env, dispatch_id, **kwargs)
    assert exc.value.code == code


def _version(env) -> int:
    return int(env.service.get_matter(env.pid)["matter"]["version"])


# ── 前置条件 ──────────────────────────────────────────────────────────────────


def test_1_dispatch_of_another_matter_is_not_found(env):
    dispatch_id, _ = _failed(env)
    other = env.service.create_matter({"title": "别的事"}, **_m("m2"))
    with pytest.raises(MatterError) as exc:
        _resume(env, dispatch_id, pid=str(other["matter"]["public_id"]))
    assert exc.value.code == "E_CHILD_NOT_FOUND"


@pytest.mark.parametrize("ending", ["queued", "running", "awaiting_input", "proposal_rejected"])
def test_2_a_dispatch_that_did_not_end_abnormally_cannot_be_resumed(env, ending):
    dispatch_id = _dispatch(env)
    if ending != "queued":
        _start(env, dispatch_id)
    if ending == "awaiting_input":
        env.service.deliver_dispatch(dispatch_id, question={"question": "要几个人的场地？"})
    if ending == "proposal_rejected":
        with sqlite3.connect(env.path) as conn:
            conn.execute(
                "UPDATE matter_item_dispatch SET state='canceled', ended_at=1, "
                "error_json='{\"code\":\"proposal_rejected\"}' WHERE id=?",
                (dispatch_id,),
            )
    _refused(env, dispatch_id, "E_INVALID_STATE")


def test_3_only_the_latest_dispatch_of_the_item_can_be_resumed(env):
    older, _ = _failed(env, key="d1")
    _failed(env, key="d2")
    _refused(env, older, "E_INVALID_STATE")


@pytest.mark.parametrize("change", [{"status": "done"}, {"status": "canceled"}, "delete"])
def test_4_a_closed_or_deleted_item_cannot_be_resumed(env, change):
    dispatch_id, _ = _failed(env)
    if change == "delete":
        env.service.delete_item(env.pid, env.item_id, expected_version=_version(env), **_m("x"))
    else:
        env.service.update_item(env.pid, env.item_id, change, expected_version=_version(env), **_m("x"))
    _refused(env, dispatch_id, "E_INVALID_STATE")


def _reopen_an_older_dispatch(env) -> int:
    """较早的那个派发重新活着、而要继续的是最新的那个（只能直接改库造出来）。"""
    older, _ = _failed(env, key="d1")
    latest, _ = _failed(env, key="d2")
    with sqlite3.connect(env.path) as conn:
        conn.execute(
            "UPDATE matter_item_dispatch SET state='queued', ended_at=NULL WHERE id=?", (older,)
        )
    return latest


def test_5_another_active_dispatch_on_the_item_blocks_resume(env):
    _refused(env, _reopen_an_older_dispatch(env), "E_DISPATCH_ACTIVE")


def test_5_the_unique_index_backs_the_check_up(env, monkeypatch):
    latest = _reopen_an_older_dispatch(env)
    monkeypatch.setattr(MatterRepository, "get_active_dispatch", lambda self, conn, item_id: None)
    _refused(env, latest, "E_DISPATCH_ACTIVE")
    assert _row(env, latest)["state"] == "failed"


def test_6_unknown_result_needs_acknowledgement(env):
    dispatch_id = _dispatch(env)
    job = _start(env, dispatch_id)
    record_step(env.service, env.pid, dispatch_id, {
        "job_id": job.job_id, "phase": "start", "call_id": "w", "tool_name": "computer_use_run",
    })
    env.service.fail_dispatch(dispatch_id, code="E_RUN_STOPPED")
    _refused(env, dispatch_id, "E_INVALID_STATE")
    _refused(env, dispatch_id, "E_INVALID_STATE", acknowledge_unknown=False)
    assert _resume(env, dispatch_id, acknowledge_unknown=True)["dispatch"]["state"] == "queued"


def _spend(env, dispatch_id, usd, job_id=901):
    record_job_cost(
        env.path, job_id=job_id, matter_id=1, dispatch_id=dispatch_id, model=None,
        cost_usd=usd, cost_source="catalog", now_ms=int(time.time() * 1000),
    )


def test_8_a_spent_task_budget_needs_extra_budget(env):
    dispatch_id, _ = _failed(env, code="E_BUDGET_TASK")
    _spend(env, dispatch_id, 3.0)
    _refused(env, dispatch_id, "E_BUDGET_TASK")

    resumed = _resume(env, dispatch_id, extra_budget_usd=3)["dispatch"]
    assert resumed["budget_usd"] == 6.0


def test_8_a_spent_daily_budget_blocks_resume_even_with_extra_budget(env):
    save_proactive_settings(env.path, {"task_daily_budget_usd": 2})
    dispatch_id, _ = _failed(env, code="E_BUDGET_DAILY")
    _spend(env, 4242, 2.0)
    _refused(env, dispatch_id, "E_BUDGET_DAILY", extra_budget_usd=3)


@pytest.mark.parametrize("bad", [0, 0.4, 100.5, float("nan"), True])
def test_extra_budget_outside_the_range_is_refused(env, bad):
    dispatch_id, _ = _failed(env)
    _refused(env, dispatch_id, "E_INVALID_ARG", extra_budget_usd=bad)


# ── 迁移、事件、幂等 ─────────────────────────────────────────────────────────


def test_resume_clears_the_stale_awaiting_since(env):
    dispatch_id = _dispatch(env)
    _start(env, dispatch_id)
    env.service.deliver_dispatch(dispatch_id, question={"question": "选哪家酒店？"})
    env.service.cancel_dispatch(env.pid, dispatch_id, **_m("c"))
    assert _row(env, dispatch_id)["awaiting_since"] is not None

    _resume(env, dispatch_id)

    row = _row(env, dispatch_id)
    assert (row["state"], row["awaiting_since"]) == ("queued", None)


def test_resume_moves_the_same_dispatch_back_to_queued_with_a_new_job(env):
    dispatch_id, job1 = _failed(env, code="E_GATEWAY_DOWN")
    with sqlite3.connect(env.path) as conn:
        conn.execute("UPDATE matter_item_dispatch SET budget_usd=NULL WHERE id=?", (dispatch_id,))
    save_proactive_settings(env.path, {"task_budget_usd": 4})

    result = _resume(env, dispatch_id, extra_budget_usd=1.5)

    row = _row(env, dispatch_id)
    assert {k: row[k] for k in ("state", "ended_at", "error", "question", "attempt_count")} == {
        "state": "queued", "ended_at": None, "error": None, "question": None, "attempt_count": 2,
    }
    assert row["budget_usd"] == 5.5
    assert row["async_job_id"] not in (None, job1.job_id)
    job2 = env.jobs.get(row["async_job_id"])
    assert job2.status == "queued"
    assert job2.idempotency_key == f"item_dispatch:{dispatch_id}:attempt:2"
    assert result["dispatch"] == row

    timeline = env.service.get_matter(env.pid, include=("timeline",))["timeline"]
    [event] = [e for e in timeline if e["kind"] == ITEM_DISPATCH_RESUMED]
    payload = {k: event["payload"][k] for k in ("dispatch_id", "attempt", "from_class", "extra_budget_usd")}
    assert payload == {
        "dispatch_id": dispatch_id, "attempt": 2, "from_class": "never_started", "extra_budget_usd": 1.5,
    }
    assert event["item_id"] == env.item_id


def test_resume_without_extra_budget_leaves_it_out_of_the_event(env):
    dispatch_id, _ = _failed(env)
    _resume(env, dispatch_id)
    timeline = env.service.get_matter(env.pid, include=("timeline",))["timeline"]
    [event] = [e for e in timeline if e["kind"] == ITEM_DISPATCH_RESUMED]
    assert event["payload"]["from_class"] == "failed"
    assert "extra_budget_usd" not in event["payload"]
    assert _row(env, dispatch_id)["budget_usd"] == 3.0


def test_replaying_the_same_key_does_not_start_a_third_round(env):
    dispatch_id, _ = _failed(env)
    first = _resume(env, dispatch_id, key="same")
    again = _resume(env, dispatch_id, key="same")

    assert again["event_ids"] == first["event_ids"]
    assert _row(env, dispatch_id)["attempt_count"] == 2
    with sqlite3.connect(env.path) as conn:
        jobs = conn.execute(
            "SELECT COUNT(*) FROM async_jobs WHERE job_type='matter_item_run'"
        ).fetchone()[0]
    assert jobs == 2


def test_resume_never_changes_the_frozen_exec_profile(env, monkeypatch):
    save_proactive_settings(env.path, {"autonomy": "careful"})
    dispatch_id, _ = _failed(env)
    assert _row(env, dispatch_id)["exec_profile"] == "propose_only"
    env.service.update_item(
        env.pid, env.item_id, {"exec_profile": "autonomous"}, expected_version=_version(env), **_m("p")
    )
    monkeypatch.setattr(
        "src.matters.service_dispatch.MATTER_ITEM_DISPATCH_DEFAULT_PROFILE", "autonomous"
    )
    save_proactive_settings(env.path, {"autonomy": "proactive"})

    _resume(env, dispatch_id)

    assert _row(env, dispatch_id)["exec_profile"] == "propose_only"


def test_resume_leaves_plan_steps_and_call_rows_alone(env):
    dispatch_id = _dispatch(env)
    job = _start(env, dispatch_id)
    record_plan(env.service, env.pid, dispatch_id, {
        "job_id": job.job_id, "goal": "订到场地",
        "steps": [{"key": "s1", "title": "比价", "status": "done", "note": "甲场地便宜"},
                  {"key": "s2", "title": "下单", "status": "in_progress"}],
    })
    record_step(env.service, env.pid, dispatch_id, {
        "job_id": job.job_id, "phase": "start", "call_id": "c1", "tool_name": "web_search",
        "plan_step_key": "s2",
    })
    env.service.fail_dispatch(dispatch_id, code="E_UPSTREAM")

    def snapshot():
        with sqlite3.connect(env.path) as conn:
            return (
                conn.execute("SELECT * FROM matter_plan_step ORDER BY id").fetchall(),
                conn.execute("SELECT * FROM matter_step ORDER BY id").fetchall(),
            )

    before = snapshot()
    _resume(env, dispatch_id)
    assert snapshot() == before
    assert len(before[0]) == 2 and len(before[1]) == 1


def test_resume_carries_the_computer_use_draft_like_answer_does(env):
    env.service.update_item(
        env.pid, env.item_id, {"exec_profile": "propose_only"}, expected_version=_version(env), **_m("p")
    )
    dispatch_id = _dispatch(env, computer_use_draft={"allowed_domains": ["portal.example.test"]})
    job1 = _start(env, dispatch_id)
    env.service.fail_dispatch(dispatch_id, code="E_AGENT")

    with pytest.raises(MatterError) as exc:
        env.service.resume_dispatch(
            env.pid, dispatch_id, actor=Actor(kind="agent", actor_id="a1"), **_m("r-agent")
        )
    assert exc.value.code == "E_AUTH_FAILED"

    row = _resume(env, dispatch_id)["dispatch"]
    job2 = env.jobs.get(row["async_job_id"])
    assert job2.params["computer_use_draft"] == job1.params["computer_use_draft"]
    assert job2.params["computer_use_draft"]["allowed_domains"] == ["portal.example.test"]


# ── 继续之后的那一轮 ─────────────────────────────────────────────────────────


def test_the_round_after_resume_is_a_new_job_with_a_fresh_spec_pull(env):
    dispatch_id = _dispatch(env)
    job1 = _start(env, dispatch_id)
    spec1 = assemble_item_spec(job1, settings=env.settings)
    env.service.fail_dispatch(dispatch_id, code="E_AGENT")
    _resume(env, dispatch_id)

    job2 = env.jobs.claim_next(types=AsyncJobRepository.AGENT_JOB_TYPES)
    assert job2.job_id != job1.job_id
    assert env.service.mark_dispatch_started(dispatch_id, async_job_id=job2.job_id) == "started"
    env.jobs.set_claim_token(job2.job_id, "token-2")
    status, claimed = env.jobs.claim_spec_cas(job2.job_id, "token-2")
    assert status == "ok"
    assert env.jobs.claim_spec_cas(job2.job_id, "token-2")[0] == "already_claimed"
    spec2 = assemble_item_spec(claimed, settings=env.settings)

    # 语境不变：Gateway 据 runKind 和触发种类推导语境模式；工具面一个键都不变。
    for key in ("runKind", "trigger", "toolPolicy", "matterItem"):
        if key == "trigger":
            assert spec2[key]["kind"] == spec1[key]["kind"] == "manual"
        else:
            assert spec2[key] == spec1[key]
    assert spec2["jobId"] == job2.job_id
    # 上一轮的任务号再拉规格会被拒。
    with pytest.raises(MatterError) as exc:
        assemble_item_spec(job1, settings=env.settings)
    assert exc.value.code == "E_SPEC_AGENT_INVALID"


# ── REST ─────────────────────────────────────────────────────────────────────


@pytest.fixture
def client(env):
    app.dependency_overrides[verify_cf_access] = lambda: None
    app.dependency_overrides[get_settings] = lambda: env.settings
    app.dependency_overrides[get_matter_service] = lambda: env.service
    with TestClient(app) as c:
        yield c
    app.dependency_overrides.clear()


def test_rest_route(env, client):
    dispatch_id, _ = _failed(env)
    url = f"/api/matters/{env.pid}/item-dispatches/{dispatch_id}/resume"
    mutation = {"source": "desktop_ui", "idempotency_key": "rest-1"}

    bad = client.post(url, json={"mutation": mutation, "extra_budget_usd": 0.1})
    assert bad.status_code == 422
    unknown_field = client.post(url, json={"mutation": mutation, "profile": "autonomous"})
    assert unknown_field.status_code == 422
    missing = client.post(f"/api/matters/{env.pid}/item-dispatches/999/resume", json={"mutation": mutation})
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "E_CHILD_NOT_FOUND"

    ok = client.post(url, json={"mutation": mutation, "extra_budget_usd": 2})
    assert ok.status_code == 200, ok.text
    assert ok.json()["data"]["dispatch"]["state"] == "queued"
    again = client.post(url, json={"mutation": {**mutation, "idempotency_key": "rest-2"}})
    assert again.status_code == 409
    assert again.json()["error"]["code"] == "E_INVALID_STATE"
