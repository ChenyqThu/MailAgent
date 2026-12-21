"""行动项规格经规格接口回包时的错误码（阶段 3 契约 8.3）。

预算用完时组装规格抛 `E_BUDGET_TASK` 或 `E_BUDGET_DAILY`，规格接口原码回包（409），
Gateway 和 worker 再原样写进派发行，派发因此读作「受阻」。别的组装错误仍一律改写成
`E_SPEC_AGENT_INVALID`：放行范围只有这两个码。全程临时库，测试数据全部虚构。
"""

from __future__ import annotations

import os
import time
from types import SimpleNamespace

os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")

import pytest
from fastapi.testclient import TestClient

from src.api.app import app
import src.api.routers.agent_runs as agent_runs
from src.agents import gateway_stop
from src.agents.cost_ledger import record_job_cost
from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.matters.service import MatterError
from src.sync.async_jobs import AsyncJobRepository

TOKEN = "claim-token-1"


@pytest.fixture
def env(tmp_path, monkeypatch):
    path = tmp_path / "spec-codes.db"
    SyncStore(str(path))
    monkeypatch.setenv("MAILAGENT_AGENT_CONFIG_DB_PATH", str(tmp_path / "agent_config.db"))
    repo = AsyncJobRepository(str(path))
    monkeypatch.setattr(agent_runs, "get_job_repo", lambda: repo)
    # 取消执行中的派发会向 Gateway 发停止：替身接住，不碰真实端口。
    monkeypatch.setattr(gateway_stop, "post_agent_run_stop", lambda job_id, claim_token: False)
    monkeypatch.setattr(
        "src.matters.run_spec._default_settings",
        lambda: SimpleNamespace(sync_store_db_path=str(path)),
    )
    service = MatterRunService(MatterRepository(path))
    matter = service.create_matter({"title": "展会物料"}, idempotency_key="m", source="desktop_ui")
    pid = str(matter["matter"]["public_id"])
    item = service.create_item(
        pid,
        {"kind": "action", "title": "核对印刷报价"},
        expected_version=matter["version"],
        idempotency_key="i",
        source="desktop_ui",
    )
    dispatch_id = int(
        service.dispatch_item(
            pid, int(item["item"]["id"]), idempotency_key="d", source="desktop_ui"
        )["dispatch"]["id"]
    )
    job = repo.claim_next(types=AsyncJobRepository.AGENT_JOB_TYPES)
    assert service.mark_dispatch_started(dispatch_id, async_job_id=job.job_id) == "started"
    repo.set_claim_token(job.job_id, TOKEN)
    with TestClient(app, raise_server_exceptions=False) as client:
        yield SimpleNamespace(
            client=client, path=path, service=service, pid=pid,
            dispatch_id=dispatch_id, job_id=job.job_id,
        )


def _spend(env, dispatch_id, job_id, usd):
    record_job_cost(
        env.path, job_id=job_id, matter_id=1, dispatch_id=dispatch_id, model=None,
        cost_usd=usd, cost_source="catalog", now_ms=int(time.time() * 1000),
    )


def _pull(env):
    return env.client.get(f"/api/agent-runs/{env.job_id}/spec", headers={"X-Claim-Token": TOKEN})


def test_spec_pull_succeeds_while_budget_is_left(env):
    resp = _pull(env)
    assert resp.status_code == 200, resp.text
    assert resp.json()["data"]["budget"]["costLimitCode"] == "E_BUDGET_TASK"


@pytest.mark.parametrize(
    ("own_spent", "others_spent", "code"),
    [(3.0, 0.0, "E_BUDGET_TASK"), (0.5, 29.5, "E_BUDGET_DAILY")],
)
def test_spec_pull_keeps_the_budget_code(env, own_spent, others_spent, code):
    _spend(env, env.dispatch_id, 901, own_spent)
    if others_spent:
        _spend(env, 999, 902, others_spent)

    resp = _pull(env)

    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == code


def test_other_assembly_errors_still_read_as_agent_invalid(env):
    # 领取之后、拉规格之前被取消：派发不在执行中，属于坏语境，不是预算。
    env.service.cancel_dispatch(env.pid, env.dispatch_id, idempotency_key="c", source="desktop_ui")

    resp = _pull(env)

    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "E_SPEC_AGENT_INVALID"


@pytest.mark.parametrize("code", ["E_BUDGET_TIME", "E_MATTER_NOT_FOUND", "E_INVALID_STATE"])
def test_only_the_two_budget_codes_pass_through(env, monkeypatch, code):
    # 组装抛出的别的码（含同样以 E_BUDGET_ 开头的）一律改写，防止放行范围被写宽。
    def boom(job, *, settings=None):
        raise MatterError(code, "assembly failed")

    monkeypatch.setattr("src.matters.run_spec.assemble_item_spec", boom)

    resp = _pull(env)

    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "E_SPEC_AGENT_INVALID"
