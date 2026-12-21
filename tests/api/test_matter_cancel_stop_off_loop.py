"""取消执行中的派发、跟进时，向 Gateway 发停止不在事件循环上做（阶段 3 契约 4.7）。

停止最多等 5 秒；在事件循环上同步发，Gateway 卡住时这几秒里同进程的其他请求全被压住。替身
停止函数记下调用它的线程里有没有正在跑的事件循环。全程临时库，不碰任何真实端口。
"""

from __future__ import annotations

import asyncio
import os
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")

from src.agents import gateway_stop
from src.api.app import app
from src.api.auth import verify_cf_access
from src.api.deps import get_settings
from src.api.routers.matters import get_matter_run_service, get_matter_service
from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.sync.async_jobs import AsyncJobRepository

TOKEN = "claim-token-off-loop"


def _on_event_loop() -> bool:
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return False
    return True


@pytest.fixture
def env(tmp_path, monkeypatch):
    path = tmp_path / "cancel-off-loop.db"
    SyncStore(str(path))
    service = MatterRunService(MatterRepository(path))
    matter = service.create_matter({"title": "展会物料"}, idempotency_key="m", source="desktop_ui")
    pid = str(matter["matter"]["public_id"])
    item = service.create_item(
        pid, {"kind": "action", "title": "核对印刷报价"},
        expected_version=matter["version"], idempotency_key="i", source="desktop_ui",
    )
    stops: list = []
    monkeypatch.setattr(
        gateway_stop, "post_agent_run_stop",
        lambda job_id, claim_token: stops.append((job_id, _on_event_loop())) or True,
    )
    overrides = {
        verify_cf_access: lambda: None,
        get_settings: lambda: SimpleNamespace(sync_store_db_path=str(path)),
        get_matter_service: lambda: service,
        get_matter_run_service: lambda: service,
    }
    app.dependency_overrides.update(overrides)
    with TestClient(app) as client:
        yield SimpleNamespace(
            client=client, service=service, pid=pid, item_id=int(item["item"]["id"]),
            jobs=AsyncJobRepository(str(path)), stops=stops,
        )
    for dep in overrides:
        app.dependency_overrides.pop(dep, None)


def test_canceling_a_running_dispatch_sends_the_stop_off_the_event_loop(env):
    dispatch = env.service.dispatch_item(
        env.pid, env.item_id, idempotency_key="d", source="desktop_ui"
    )["dispatch"]
    job = env.jobs.claim_next(types=env.jobs.AGENT_JOB_TYPES)
    assert env.service.mark_dispatch_started(dispatch["id"], async_job_id=job.job_id) == "started"
    env.jobs.set_claim_token(job.job_id, TOKEN)

    resp = env.client.post(
        f"/api/matters/{env.pid}/item-dispatches/{dispatch['id']}/cancel",
        json={"mutation": {"source": "desktop_ui", "idempotency_key": "c"}},
    )

    assert resp.status_code == 200
    assert resp.json()["data"]["dispatch"]["state"] == "canceled"
    assert env.stops == [(job.job_id, False)]


def test_canceling_a_running_followup_sends_the_stop_off_the_event_loop(env):
    run = env.service.enqueue_run(env.pid, idempotency_key="r", source="desktop_ui")["run"]
    env.jobs.claim_next(types=frozenset({"matter_followup"}))
    assert env.service.mark_started(run["id"]) == "started"
    env.jobs.set_claim_token(run["async_job_id"], TOKEN)

    resp = env.client.post(
        f"/api/matters/{env.pid}/runs/{run['id']}/cancel",
        json={"mutation": {"source": "desktop_ui", "idempotency_key": "c"}},
    )

    assert resp.status_code == 200
    assert env.stops == [(run["async_job_id"], False)]
