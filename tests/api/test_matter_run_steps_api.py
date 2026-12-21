"""行动项运行的步骤（事项重构阶段 1B 契约 6.1 到 6.4）。

写入 ``POST /api/matters/{id}/item-dispatches/{dispatch_id}/steps``（本地令牌腿）与
读取 ``GET /api/matters/{id}/run-steps`` 都经路由发请求；断言落在接口返回、SSE 载荷和
快照上。全程 tmp_path 建库，不碰 userData 的真实库。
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

import src.api.auth as auth_mod
from src.api.app import app
from src.api.auth import verify_cf_access, verify_local_token
from src.api.deps import get_settings
from src.api.routers import matter_steps, matters
from src.api.routers.matters import get_matter_run_service, get_matter_service
from src.api.schemas.matters import MatterRunStepsSnapshotDto
from src.mail.sync_store import SyncStore
from src.matters.models import MatterItemDispatchState
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.matters.service import MatterService
from src.sync.async_jobs import AsyncJobRepository

T0 = 1_766_000_000_000
WINDOW_MS = 15 * 60 * 1000


@pytest.fixture
def published(monkeypatch):
    calls: list[tuple[str, dict]] = []
    monkeypatch.setattr(
        "src.matters.run_steps.safe_publish",
        lambda event_type, **kwargs: calls.append((event_type, kwargs["data"])),
    )
    return calls


@pytest.fixture
def env(tmp_path, published):
    path = tmp_path / "run-steps.db"
    SyncStore(str(path))
    clock = {"now": T0}
    settings = SimpleNamespace(sync_store_db_path=str(path))
    run_service = MatterRunService(MatterRepository(path))
    service = MatterService(MatterRepository(path), clock_ms=lambda: clock["now"])
    app.dependency_overrides[verify_cf_access] = lambda: None
    app.dependency_overrides[verify_local_token] = lambda: None
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_matter_service] = lambda: service
    app.dependency_overrides[get_matter_run_service] = lambda: run_service
    matter = run_service.create_matter(
        {"title": "Steps Matter"}, idempotency_key="m", source="desktop_ui"
    )
    pid = str(matter["matter"]["public_id"])
    item = run_service.create_item(
        pid,
        {"kind": "action", "title": "整理报价"},
        expected_version=matter["version"],
        idempotency_key="i",
        source="desktop_ui",
    )
    item_id = int(item["item"]["id"])
    dispatch = run_service.dispatch_item(
        pid, item_id, idempotency_key="d", source="desktop_ui"
    )["dispatch"]
    job = AsyncJobRepository(str(path)).claim_next(types=AsyncJobRepository.AGENT_JOB_TYPES)
    assert run_service.mark_dispatch_started(int(dispatch["id"]), async_job_id=job.job_id) == "started"
    with TestClient(app) as client:
        yield SimpleNamespace(
            client=client,
            path=path,
            pid=pid,
            item_id=item_id,
            dispatch_id=int(dispatch["id"]),
            job_id=job.job_id,
            clock=clock,
            run_service=run_service,
        )
    app.dependency_overrides.clear()


def _url(env, dispatch_id: int | None = None) -> str:
    return f"/api/matters/{env.pid}/item-dispatches/{dispatch_id or env.dispatch_id}/steps"


def _start(env, call_id: str, *, tool_name: str = "email_search", job_id=None, **extra):
    body = {"job_id": job_id or env.job_id, "phase": "start", "call_id": call_id}
    body["tool_name"] = tool_name
    body.update(extra)
    return env.client.post(_url(env), json=body)


def _end(env, call_id: str, *, ok: bool = True, job_id=None, **extra):
    body = {"job_id": job_id or env.job_id, "phase": "end", "call_id": call_id, "ok": ok}
    body.update(extra)
    return env.client.post(_url(env), json=body)


def _snapshot(env) -> list[dict]:
    resp = env.client.get(f"/api/matters/{env.pid}/run-steps")
    assert resp.status_code == 200
    return resp.json()["data"]["items"]


def _set_dispatch(env, **columns) -> None:
    assignments = ", ".join(f"{name}=?" for name in columns)
    with sqlite3.connect(env.path) as conn:
        conn.execute(
            f"UPDATE matter_item_dispatch SET {assignments} WHERE id=?",
            (*columns.values(), env.dispatch_id),
        )


def _step_rows(env) -> list[tuple]:
    with sqlite3.connect(env.path) as conn:
        return conn.execute(
            "SELECT job_id, call_id, caption, state FROM matter_step ORDER BY id"
        ).fetchall()


# ── 写入：鉴权与校验 ─────────────────────────────────────────────────────────


def test_write_without_local_token_is_403(env, monkeypatch):
    app.dependency_overrides.pop(verify_local_token)
    monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)
    monkeypatch.setattr(auth_mod, "_LOCAL_API_TOKEN", "tok-secret")

    assert _start(env, "c1").status_code == 403
    assert _step_rows(env) == []

    ok = env.client.post(
        _url(env),
        json={"job_id": env.job_id, "phase": "start", "call_id": "c1", "tool_name": "t"},
        headers={auth_mod.LOCAL_TOKEN_HEADER: "tok-secret"},
    )
    assert ok.status_code == 200


def test_write_route_hangs_only_on_the_local_token_leg():
    route = next(
        r for r in app.routes
        if getattr(r, "path", "") == "/api/matters/{matter_id}/item-dispatches/{dispatch_id}/steps"
    )
    calls = {dep.call for dep in route.dependant.dependencies}
    assert verify_local_token in calls
    assert verify_cf_access not in calls


def test_body_with_an_output_field_is_rejected(env, published):
    resp = _end(env, "c1", output="工具返回的正文")

    assert resp.status_code == 422
    assert _step_rows(env) == []
    assert published == []


def test_dispatch_of_another_matter_is_404(env):
    other = env.run_service.create_matter(
        {"title": "Other"}, idempotency_key="m2", source="desktop_ui"
    )
    other_pid = other["matter"]["public_id"]
    resp = env.client.post(
        f"/api/matters/{other_pid}/item-dispatches/{env.dispatch_id}/steps",
        json={"job_id": env.job_id, "phase": "start", "call_id": "c1", "tool_name": "t"},
    )

    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "E_CHILD_NOT_FOUND"


def test_job_id_other_than_the_current_run_is_409(env):
    resp = _start(env, "c1", job_id=env.job_id + 1000)

    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "E_INVALID_STATE"
    assert _step_rows(env) == []


def test_start_is_rejected_once_the_dispatch_is_not_running_but_end_still_lands(env):
    assert _start(env, "c1").status_code == 200
    _set_dispatch(env, state=MatterItemDispatchState.FAILED.value, ended_at=T0)

    late_start = _start(env, "c2")
    assert late_start.status_code == 409
    assert late_start.json()["error"]["code"] == "E_INVALID_STATE"

    late_end = _end(env, "c1", ok=True, duration_ms=12)
    assert late_end.status_code == 200
    assert late_end.json()["data"] == {"applied": True, "seq": 5}
    assert _step_rows(env) == [(env.job_id, "c1", None, "done")]


def test_phase_specific_required_fields_are_400(env):
    assert env.client.post(
        _url(env), json={"job_id": env.job_id, "phase": "start", "call_id": "c1"}
    ).status_code == 400
    assert env.client.post(
        _url(env), json={"job_id": env.job_id, "phase": "end", "call_id": "c1"}
    ).status_code == 400


def test_call_id_outside_the_charset_is_rejected(env):
    assert _start(env, "c1<script>").status_code == 422
    assert _start(env, "x" * 129).status_code == 422


def test_tool_name_outside_the_charset_is_stored_as_unknown(env):
    assert _start(env, "c1", tool_name="邮件 搜索").status_code == 200

    assert _snapshot(env)[0]["steps"][0]["tool_name"] == "unknown"


# ── 序号 ──────────────────────────────────────────────────────────────────


def test_start_then_end_allocates_one_to_five(env, published):
    assert _start(env, "c1", caption="查报价").json()["data"] == {"applied": True, "seq": 3}
    assert _end(env, "c1", duration_ms=40).json()["data"] == {"applied": True, "seq": 5}

    events = [e for _, data in published for e in data["events"]]
    assert [(e["seq"], e["type"]) for e in events] == [
        (1, "step-add"),
        (2, "step-start"),
        (3, "tool-start"),
        (4, "tool-end"),
        (5, "step-done"),
    ]
    assert _snapshot(env)[0]["seq"] == 5


def test_interleaved_calls_keep_the_sequence_contiguous(env, published):
    _start(env, "a")
    _start(env, "b")
    _end(env, "b", ok=False)
    _end(env, "a")

    seqs = [e["seq"] for _, data in published for e in data["events"]]
    assert seqs == list(range(1, 11))
    types = [e["type"] for _, data in published for e in data["events"]]
    assert types[6:8] == ["tool-end", "step-failed"]


def test_end_before_start_emits_five_events_and_the_late_start_emits_none(env, published):
    first = _end(env, "c1", ok=True, duration_ms=7)
    late = _start(env, "c1")

    assert first.json()["data"] == {"applied": True, "seq": 5}
    assert late.json()["data"] == {"applied": False}
    assert len(published) == 1
    assert [e["type"] for e in published[0][1]["events"]] == [
        "step-add", "step-start", "tool-start", "tool-end", "step-done",
    ]


def test_repeated_writes_are_not_applied(env, published):
    _start(env, "c1")
    _end(env, "c1")

    assert _start(env, "c1").json()["data"] == {"applied": False}
    assert _end(env, "c1").json()["data"] == {"applied": False}
    assert len(published) == 2


# ── 工作说明 ────────────────────────────────────────────────────────────────


def test_caption_drops_control_and_bidi_characters_and_folds_whitespace(env):
    raw = "查\x00报价\u202e单\x85\n\t  <b>供应商</b>\u2066 \x9b合同\x7f"

    _start(env, "c1", caption=raw)

    assert _snapshot(env)[0]["steps"][0]["caption"] == "查报价单 <b>供应商</b> 合同"


def test_caption_is_cut_to_120_characters(env):
    _start(env, "c1", caption="字" * 300)

    assert _snapshot(env)[0]["steps"][0]["caption"] == "字" * 120


# ── 保留 ──────────────────────────────────────────────────────────────────


def test_first_start_of_a_new_round_drops_the_previous_rounds_rows(env):
    _start(env, "old-1")
    _end(env, "old-1")
    new_job = env.job_id + 1
    _set_dispatch(env, async_job_id=new_job)

    assert _start(env, "new-1", job_id=new_job).json()["data"]["seq"] == 3

    assert [(job, call) for job, call, _, _ in _step_rows(env)] == [(new_job, "new-1")]


def test_writes_beyond_200_rows_per_round_are_dropped(env):
    with sqlite3.connect(env.path) as conn:
        matter_id = conn.execute(
            "SELECT matter_id FROM matter_item_dispatch WHERE id=?", (env.dispatch_id,)
        ).fetchone()[0]
        conn.executemany(
            "INSERT INTO matter_step (matter_id, item_id, dispatch_id, job_id, call_id, "
            "tool_name, state, start_seq, started_at, created_at) "
            "VALUES (?,?,?,?,?,'t','running',?,?,?)",
            [
                (matter_id, env.item_id, env.dispatch_id, env.job_id, f"c{n}", n * 3, T0, T0)
                for n in range(1, 201)
            ],
        )

    assert _start(env, "c201").json()["data"] == {"applied": False}
    assert _end(env, "c1").json()["data"] == {"applied": True, "seq": 602}
    assert len(_step_rows(env)) == 200


def test_steps_cascade_with_the_dispatch(env):
    _start(env, "c1")
    with sqlite3.connect(env.path) as conn:
        conn.execute("PRAGMA foreign_keys=ON")
        conn.execute("DELETE FROM matter_item_dispatch WHERE id=?", (env.dispatch_id,))

    assert _step_rows(env) == []


# ── 快照 ──────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("state", "ended", "outcome"),
    [
        ("queued", False, "queued"),
        ("running", False, "running"),
        ("awaiting_input", False, "awaiting_input"),
        ("proposed", False, "completed"),
        ("done", True, "completed"),
        ("failed", True, "failed"),
        ("canceled", True, "stopped"),
    ],
)
def test_dispatch_state_maps_to_outcome(env, state, ended, outcome):
    _set_dispatch(env, state=state, ended_at=T0 if ended else None)

    [snap] = _snapshot(env)

    assert snap["dispatch_state"] == state
    assert snap["outcome"] == outcome
    assert snap["run_id"] == f"job:{env.job_id}"


def test_dispatch_state_literal_covers_every_dispatch_state():
    annotation = MatterRunStepsSnapshotDto.model_fields["dispatch_state"].annotation
    assert set(annotation.__args__) == {s.value for s in MatterItemDispatchState}


def test_running_steps_read_as_stopped_once_the_round_is_over(env):
    _start(env, "open")
    _start(env, "closed")
    _end(env, "closed", ok=False)

    [running] = _snapshot(env)
    assert [s["state"] for s in running["steps"]] == ["running", "failed"]

    _set_dispatch(
        env,
        state="failed",
        ended_at=T0,
        error_json='{"code": "E_BUDGET_TIME", "message": "x"}',
    )
    [failed] = _snapshot(env)
    assert [s["state"] for s in failed["steps"]] == ["stopped", "failed"]
    assert failed["error_code"] == "E_BUDGET_TIME"
    assert failed["ended_at_ms"] == T0


def test_fifteen_minute_window_boundary(env):
    _set_dispatch(env, state="done", ended_at=T0)

    env.clock["now"] = T0 + WINDOW_MS
    assert len(_snapshot(env)) == 1
    env.clock["now"] = T0 + WINDOW_MS + 1
    assert _snapshot(env) == []


def test_proposed_dispatch_leaves_the_snapshot_after_the_window(env):
    """跑完待审也是跑完了：收尾时刻（没有 ended_at 时取 updated_at）过了 15 分钟就退出。"""
    _set_dispatch(env, state="proposed", ended_at=None, updated_at=T0)

    env.clock["now"] = T0 + WINDOW_MS
    assert [s["outcome"] for s in _snapshot(env)] == ["completed"]
    env.clock["now"] = T0 + WINDOW_MS + 1
    assert _snapshot(env) == []


def test_awaiting_input_dispatch_stays_past_the_window(env):
    _set_dispatch(env, state="awaiting_input", ended_at=None, updated_at=T0)

    env.clock["now"] = T0 + WINDOW_MS + 1

    assert [s["outcome"] for s in _snapshot(env)] == ["awaiting_input"]


def test_queued_dispatch_has_no_steps(env):
    _start(env, "c1")
    _set_dispatch(env, state="queued", async_job_id=env.job_id + 1)

    [snap] = _snapshot(env)

    assert snap["outcome"] == "queued"
    assert snap["steps"] == []
    assert snap["seq"] == 0
    assert snap["started_at_ms"] is None
    assert snap["ended_at_ms"] is None


def test_snapshot_fields_carry_no_tool_output(env):
    _start(env, "c1", caption="查报价")
    _end(env, "c1", duration_ms=40)

    [snap] = _snapshot(env)

    assert set(snap) == {
        "run_id", "job_id", "dispatch_id", "item_id", "dispatch_state", "outcome",
        "error_code", "started_at_ms", "ended_at_ms", "seq", "steps",
        "plan_goal", "plan_steps", "end_class", "resumable", "budget_usd", "spent_usd",
        "waiting_on",
    }
    assert snap["steps"] == [
        {
            "call_id": "c1",
            "tool_name": "email_search",
            "caption": "查报价",
            "state": "done",
            "started_at_ms": T0,
            "duration_ms": 40,
            "step_id": None,
            "parent_call_id": None,
            "live": None,
        }
    ]


def test_read_route_has_the_same_auth_as_the_matters_router():
    def calls(router):
        return [dep.dependency for dep in router.dependencies]

    assert calls(matter_steps.router) == calls(matters.router) == [verify_cf_access]


def test_read_requires_auth(env, monkeypatch):
    app.dependency_overrides.pop(verify_cf_access)
    monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)

    resp = env.client.get(f"/api/matters/{env.pid}/run-steps")

    assert resp.status_code in (401, 403)


# ── SSE ───────────────────────────────────────────────────────────────────


def test_publish_happens_after_commit(env, monkeypatch):
    seen: list[int] = []

    def publish(event_type, **kwargs):
        with sqlite3.connect(env.path) as conn:
            seen.append(conn.execute("SELECT COUNT(*) FROM matter_step").fetchone()[0])

    monkeypatch.setattr("src.matters.run_steps.safe_publish", publish)

    _start(env, "c1")

    assert seen == [1]


def test_sse_payload_fields_are_exactly_the_contracted_ones(env, published):
    _start(env, "c1", caption="查报价")
    _end(env, "c1", ok=True, duration_ms=40)

    assert [event_type for event_type, _ in published] == ["matter.run.step"] * 2
    for _, data in published:
        assert set(data) == {"public_id", "item_id", "dispatch_id", "run_id", "events"}
        assert data["public_id"] == env.pid
        assert data["item_id"] == env.item_id
        assert data["dispatch_id"] == env.dispatch_id
        assert data["run_id"] == f"job:{env.job_id}"
    events = [e for _, data in published for e in data["events"]]
    base = {"seq", "at_ms", "type", "call_id"}
    expected_extra = {
        "step-add": {"tool_name"},
        "step-start": {"caption"},
        "tool-start": {"tool_name"},
        "tool-end": {"ok", "duration_ms"},
        "step-done": set(),
    }
    for event in events:
        assert set(event) == base | expected_extra[event["type"]]
    assert events[1]["caption"] == "查报价"
    assert events[3]["ok"] is True and events[3]["duration_ms"] == 40


def test_rejected_and_unapplied_writes_publish_nothing(env, published):
    _start(env, "c1", job_id=env.job_id + 1)
    _start(env, "c2")
    _start(env, "c2")

    assert len(published) == 1


def test_step_writes_do_not_broadcast_matter_changed(env, monkeypatch):
    """步骤写入不让事项整体刷新（契约 6.6：运行中事项缓存的重取不打断步骤流）。"""
    changed: list[str] = []
    monkeypatch.setattr(
        "src.matters.service.safe_publish",
        lambda event_type, **kwargs: changed.append(event_type),
    )

    _start(env, "c1")
    _end(env, "c1")

    assert changed == []
