"""停止接线（阶段 3 契约 4.6、4.7）：``post_agent_run_stop``、取消派发和取消跟进发停止、两个仓储方法。

Gateway 用替身（换掉 ``gateway_stop.httpx``），不碰任何真实端口。全程临时库，测试数据全部虚构。
"""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from loguru import logger

from src.agents import gateway_stop
from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.sync.async_jobs import AsyncJobRepository

TOKEN = "claim-token-for-stop"
# 夹具会把它换成记录函数；失败用例要真的走一遍它的失败分支。
_real_post = gateway_stop.post_agent_run_stop


class _Resp:
    def __init__(self, status_code, body=None, bad_json=False):
        self.status_code = status_code
        self._body = body
        self._bad_json = bad_json

    def json(self):
        if self._bad_json:
            raise ValueError("not json")
        return self._body


def _fake_httpx(monkeypatch, *, resp=None, raise_exc=None):
    calls: list[dict] = []

    def post(url, json=None, timeout=None):
        calls.append({"url": url, "json": json, "timeout": timeout})
        if raise_exc is not None:
            raise raise_exc
        return resp

    monkeypatch.setattr(gateway_stop, "httpx", SimpleNamespace(post=post))
    return calls


@pytest.fixture
def log_lines():
    lines: list[str] = []
    sink = logger.add(lambda message: lines.append(str(message)), level="DEBUG")
    yield lines
    logger.remove(sink)


# ── post_agent_run_stop ──────────────────────────────────────────────────────


def test_stop_posts_job_id_and_token_to_the_loopback_route(monkeypatch):
    monkeypatch.setenv("MAILAGENT_AI_GATEWAY_PORT", "18411")
    calls = _fake_httpx(monkeypatch, resp=_Resp(200, {"stopped": True}))

    assert gateway_stop.post_agent_run_stop(12, TOKEN) is True
    assert calls == [{
        "url": "http://127.0.0.1:18411/api/ai/agent-run/stop",
        "json": {"jobId": 12, "claimToken": TOKEN},
        "timeout": 5.0,
    }]


def test_not_stopped_is_false_without_a_warning(monkeypatch, log_lines):
    _fake_httpx(monkeypatch, resp=_Resp(200, {"stopped": False}))

    assert gateway_stop.post_agent_run_stop(12, TOKEN) is False
    assert not any("[gateway-stop]" in line for line in log_lines)


@pytest.mark.parametrize(
    "kwargs",
    [
        {"resp": _Resp(400, {"error": {"code": "E_INVALID_ARG"}})},
        {"resp": _Resp(200, bad_json=True)},
        {"raise_exc": ConnectionRefusedError("down")},
        {"raise_exc": TimeoutError("slow")},
    ],
)
def test_stop_failures_log_one_warning_without_the_token(monkeypatch, log_lines, kwargs):
    _fake_httpx(monkeypatch, **kwargs)

    assert gateway_stop.post_agent_run_stop(12, TOKEN) is False
    warnings = [line for line in log_lines if "[gateway-stop]" in line]
    assert len(warnings) == 1 and "WARNING" in warnings[0] and "job_id=12" in warnings[0]
    assert TOKEN not in "\n".join(log_lines)


# ── 仓储方法 ─────────────────────────────────────────────────────────────────


@pytest.fixture
def repo(tmp_path):
    path = tmp_path / "stop.db"
    SyncStore(str(path))
    return AsyncJobRepository(str(path))


def _enqueue(repo, n: int, job_type: str = "agent_run") -> int:
    job_id, _ = repo.enqueue(
        job_type=job_type, target_kind="agent", target_key=f"a{n}",
        params={"agent_id": f"a{n}", "trigger_kind": "cron"}, idempotency_key=f"k{n}",
    )
    return job_id


def test_get_claim_token(repo):
    job_id = _enqueue(repo, 1)
    assert repo.get_claim_token(job_id) is None
    repo.set_claim_token(job_id, TOKEN)
    assert repo.get_claim_token(job_id) == TOKEN
    assert repo.get_claim_token(9999) is None


def test_list_running_claims_only_lists_running_jobs_with_a_token(repo):
    with_token = _enqueue(repo, 1)
    without_token = _enqueue(repo, 2)
    finished = _enqueue(repo, 3)
    queued = _enqueue(repo, 4)
    for job_id in (with_token, without_token, finished):
        assert repo.claim_job(job_id)
    repo.set_claim_token(with_token, "t1")
    repo.set_claim_token(finished, "t3")
    repo.set_claim_token(queued, "t4")
    repo.mark_terminal(finished, status="succeeded")

    assert repo.list_running_claims(repo.AGENT_JOB_TYPES) == [(with_token, "t1")]
    assert repo.list_running_claims(frozenset({"matter_followup"})) == []
    assert repo.list_running_claims(frozenset()) == []


# ── serve-api 一侧：取消派发、取消跟进 ───────────────────────────────────────


@pytest.fixture
def env(tmp_path, monkeypatch):
    path = tmp_path / "cancel-stop.db"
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
        lambda job_id, claim_token: stops.append((job_id, claim_token)) or True,
    )
    return SimpleNamespace(
        service=service, pid=pid, item_id=int(item["item"]["id"]),
        jobs=AsyncJobRepository(str(path)), stops=stops,
    )


def _running_dispatch(env, *, token=TOKEN) -> dict:
    dispatch = env.service.dispatch_item(
        env.pid, env.item_id, idempotency_key="d", source="desktop_ui"
    )["dispatch"]
    job = env.jobs.claim_next(types=env.jobs.AGENT_JOB_TYPES)
    assert env.service.mark_dispatch_started(dispatch["id"], async_job_id=job.job_id) == "started"
    if token:
        env.jobs.set_claim_token(job.job_id, token)
    return {**dispatch, "async_job_id": job.job_id}


def _cancel(env, dispatch_id):
    return env.service.cancel_dispatch(env.pid, dispatch_id, idempotency_key="c", source="desktop_ui")


def test_canceling_a_running_dispatch_stops_its_round(env):
    dispatch = _running_dispatch(env)

    result = _cancel(env, dispatch["id"])

    assert result["dispatch"]["state"] == "canceled"
    assert env.stops == [(dispatch["async_job_id"], TOKEN)]


def test_canceling_a_queued_dispatch_sends_no_stop(env):
    dispatch = env.service.dispatch_item(
        env.pid, env.item_id, idempotency_key="d", source="desktop_ui"
    )["dispatch"]

    _cancel(env, dispatch["id"])

    assert env.stops == []
    assert env.jobs.get(dispatch["async_job_id"]).status == "aborted"


def test_canceling_while_awaiting_an_answer_sends_no_stop(env):
    dispatch = _running_dispatch(env)
    env.service.deliver_dispatch(dispatch["id"], question={"question": "选哪家印刷厂？"})

    _cancel(env, dispatch["id"])

    assert env.stops == []


def test_a_running_dispatch_without_a_token_yet_sends_no_stop(env):
    dispatch = _running_dispatch(env, token=None)

    _cancel(env, dispatch["id"])

    assert env.stops == []


def test_a_failing_stop_does_not_fail_the_cancel(env, monkeypatch, log_lines):
    dispatch = _running_dispatch(env)
    monkeypatch.setattr(gateway_stop, "post_agent_run_stop", _real_post)
    _fake_httpx(monkeypatch, raise_exc=ConnectionRefusedError("down"))

    result = _cancel(env, dispatch["id"])

    assert result["dispatch"]["state"] == "canceled"
    text = "\n".join(log_lines)
    assert f"job_id={dispatch['async_job_id']}" in text
    assert TOKEN not in text


def test_canceling_a_running_followup_stops_it_by_job_and_token(env):
    run = env.service.enqueue_run(env.pid, idempotency_key="r", source="desktop_ui")["run"]
    env.jobs.claim_next(types=frozenset({"matter_followup"}))
    assert env.service.mark_started(run["id"]) == "started"
    env.jobs.set_claim_token(run["async_job_id"], TOKEN)

    env.service.cancel_run(env.pid, run["id"], idempotency_key="c", source="desktop_ui")

    assert env.stops == [(run["async_job_id"], TOKEN)]
    assert not hasattr(MatterRunService, "_post_run_stop")

