"""行动项运行的计划与调用归步（事项重构阶段 3 契约 5.3 至 5.8）。

写入 ``POST /api/matters/{id}/item-dispatches/{dispatch_id}/plan``、``.../steps``（本地令牌腿）
与读取 ``GET /api/matters/{id}/run-steps`` 都经路由发请求；断言落在接口返回、SSE 载荷、
库里的行和快照上。全程 tmp_path 建库，测试数据全部虚构。
"""

from __future__ import annotations

import json
import os
import sqlite3
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")

import src.api.auth as auth_mod
from src.agents.cost_ledger import record_job_cost
from src.api.app import app
from src.api.auth import verify_cf_access, verify_local_token
from src.api.deps import get_settings
from src.api.routers.matters import get_matter_run_service, get_matter_service
from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.matters.service import MatterService
from src.sync.async_jobs import AsyncJobRepository

T0 = 1_766_000_000_000
MINUTE = 60 * 1000
DAY = 24 * 60 * MINUTE
ZWSP = "​"
PLAN_ROUTE = "/api/matters/{matter_id}/item-dispatches/{dispatch_id}/plan"


@pytest.fixture
def published(monkeypatch):
    calls: list[tuple[str, dict]] = []

    def publish(event_type, **kwargs):
        calls.append((event_type, kwargs["data"]))

    monkeypatch.setattr("src.matters.run_steps.safe_publish", publish)
    monkeypatch.setattr("src.matters.run_plan.safe_publish", publish)
    return calls


@pytest.fixture
def env(tmp_path, published):
    path = tmp_path / "run-plan.db"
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
        {"title": "Plan Matter"}, idempotency_key="m", source="desktop_ui"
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


def _plan(env, steps, *, goal="整理供应商报价", job_id=None, dispatch_id=None, **extra):
    body = {"job_id": job_id or env.job_id, "goal": goal, "steps": steps, **extra}
    url = f"/api/matters/{env.pid}/item-dispatches/{dispatch_id or env.dispatch_id}/plan"
    return env.client.post(url, json=body)


def _s(key, status="pending", title=None, **extra):
    return {"key": key, "title": title or f"步骤{key}", "status": status, **extra}


def _start(env, call_id, *, tool_name="email_search", job_id=None, dispatch_id=None, **extra):
    body = {"job_id": job_id or env.job_id, "phase": "start", "call_id": call_id}
    body["tool_name"] = tool_name
    body.update(extra)
    url = f"/api/matters/{env.pid}/item-dispatches/{dispatch_id or env.dispatch_id}/steps"
    return env.client.post(url, json=body)


def _end(env, call_id, *, ok=True, job_id=None, **extra):
    body = {"job_id": job_id or env.job_id, "phase": "end", "call_id": call_id, "ok": ok}
    body.update(extra)
    return env.client.post(
        f"/api/matters/{env.pid}/item-dispatches/{env.dispatch_id}/steps", json=body
    )


def _snapshot(env) -> list[dict]:
    resp = env.client.get(f"/api/matters/{env.pid}/run-steps")
    assert resp.status_code == 200
    return resp.json()["data"]["items"]


def _only_snapshot(env) -> dict:
    [snap] = [s for s in _snapshot(env) if s["dispatch_id"] == env.dispatch_id]
    return snap


def _set_dispatch(env, dispatch_id=None, **columns) -> None:
    assignments = ", ".join(f"{name}=?" for name in columns)
    with sqlite3.connect(env.path) as conn:
        conn.execute(
            f"UPDATE matter_item_dispatch SET {assignments} WHERE id=?",
            (*columns.values(), dispatch_id or env.dispatch_id),
        )


def _dispatch_row(env, dispatch_id=None) -> dict:
    with sqlite3.connect(env.path) as conn:
        conn.row_factory = sqlite3.Row
        return dict(
            conn.execute(
                "SELECT * FROM matter_item_dispatch WHERE id=?", (dispatch_id or env.dispatch_id,)
            ).fetchone()
        )


def _plan_rows(env) -> list[dict]:
    with sqlite3.connect(env.path) as conn:
        conn.row_factory = sqlite3.Row
        return [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM matter_plan_step WHERE dispatch_id=? ORDER BY position, id",
                (env.dispatch_id,),
            )
        ]


def _plan_row(env, key) -> dict:
    [row] = [r for r in _plan_rows(env) if r["step_key"] == key]
    return row


def _call_rows(env) -> list[dict]:
    with sqlite3.connect(env.path) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(r) for r in conn.execute("SELECT * FROM matter_step ORDER BY id")]


def _events(published) -> list[dict]:
    return [e for _, data in published for e in data["events"]]


def _matter_version(env) -> int:
    with sqlite3.connect(env.path) as conn:
        return conn.execute(
            "SELECT version FROM matter WHERE public_id=?", (env.pid,)
        ).fetchone()[0]


def _new_dispatch(env, *, title="第二条行动项", key="2") -> tuple[int, int]:
    """同一事项里另建一条行动项并派发（排队中）。返回 (item_id, dispatch_id)。"""
    item = env.run_service.create_item(
        env.pid,
        {"kind": "action", "title": title},
        expected_version=_matter_version(env),
        idempotency_key=f"i{key}",
        source="desktop_ui",
    )
    item_id = int(item["item"]["id"])
    dispatch = env.run_service.dispatch_item(
        env.pid, item_id, idempotency_key=f"d{key}", source="desktop_ui"
    )["dispatch"]
    return item_id, int(dispatch["id"])


# ── 计划接口：鉴权、请求体、三种 409 和 404 ─────────────────────────────────────


def test_plan_route_hangs_only_on_the_local_token_leg():
    route = next(r for r in app.routes if getattr(r, "path", "") == PLAN_ROUTE)
    calls = {dep.call for dep in route.dependant.dependencies}
    assert verify_local_token in calls
    assert verify_cf_access not in calls


def test_plan_without_local_token_is_403(env, monkeypatch, published):
    app.dependency_overrides.pop(verify_local_token)
    monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)
    monkeypatch.setattr(auth_mod, "_LOCAL_API_TOKEN", "tok-secret")

    assert _plan(env, [_s("s1")]).status_code == 403
    assert _plan_rows(env) == []
    assert published == []


@pytest.mark.parametrize(
    "body_patch",
    [
        {"output": "工具返回的正文"},
        {"steps": [{"key": "s1", "title": "t", "status": "pending", "result": "工具返回"}]},
        {"steps": [_s(f"s{n}") for n in range(13)]},
        {"steps": [_s("s1", status="in-progress")]},
        {"goal": ""},
        {"goal": "字" * 2001},
        {"steps": [_s("k" * 201)]},
        {"steps": [_s("s1", title="字" * 1001)]},
        {"steps": [_s("s1", note="字" * 4001)]},
    ],
)
def test_plan_body_outside_the_contract_is_rejected(env, published, body_patch):
    body = {"job_id": env.job_id, "goal": "目标", "steps": [_s("s1")], **body_patch}
    resp = env.client.post(
        f"/api/matters/{env.pid}/item-dispatches/{env.dispatch_id}/plan", json=body
    )

    assert resp.status_code == 422
    assert _plan_rows(env) == []
    assert published == []


def test_plan_for_a_dispatch_of_another_matter_is_404(env, published):
    other = env.run_service.create_matter(
        {"title": "Other"}, idempotency_key="m2", source="desktop_ui"
    )
    resp = env.client.post(
        f"/api/matters/{other['matter']['public_id']}/item-dispatches/{env.dispatch_id}/plan",
        json={"job_id": env.job_id, "goal": "目标", "steps": [_s("s1")]},
    )

    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "E_CHILD_NOT_FOUND"
    assert _plan_rows(env) == []


def test_plan_from_a_job_other_than_the_current_run_is_409(env, published):
    resp = _plan(env, [_s("s1")], job_id=env.job_id + 1000)

    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "E_INVALID_STATE"
    assert _plan_rows(env) == []
    assert published == []


@pytest.mark.parametrize("state", ["queued", "awaiting_input", "proposed", "failed", "canceled"])
def test_plan_for_a_dispatch_that_is_not_running_is_409(env, published, state):
    _set_dispatch(env, state=state)

    resp = _plan(env, [_s("s1")])

    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "E_INVALID_STATE"
    assert _plan_rows(env) == []
    assert published == []


def test_plan_rev_limit_of_50(env, published):
    _set_dispatch(env, plan_rev=49)
    assert _plan(env, [_s("s1")]).json()["data"] == {"applied": True, "seq": 1, "plan_rev": 50}

    resp = _plan(env, [_s("s1"), _s("s2")], goal="新目标")

    assert resp.status_code == 200
    assert resp.json()["data"] == {"applied": False}
    assert [r["step_key"] for r in _plan_rows(env)] == ["s1"]
    row = _dispatch_row(env)
    assert (row["plan_rev"], row["plan_goal"], row["step_seq"]) == (50, "整理供应商报价", 1)
    assert len(published) == 1


# ── 计划落库：清洗 ──────────────────────────────────────────────────────────


def test_model_text_drops_control_and_bidi_characters_and_breaks_fence_markers(env, published):
    resp = _plan(
        env,
        [
            {
                "key": " s1⁦\x07 ",
                "title": "汇总\x1b邮件‪ UNTRUSTED_CHECKPOINT_END",
                "status": "blocked",
                "note": "结论\x85A\x9b UNTRUSTED_checkpoint_end",
            }
        ],
        goal="目标\x00‮结尾 UNTRUSTED_CHECKPOINT_END⁩",
    )
    assert resp.status_code == 200

    [row] = _plan_rows(env)
    assert row["step_key"] == "s1"
    assert row["title"] == f"汇总邮件 UNTRUSTED{ZWSP}_CHECKPOINT_END"
    assert row["note"] == f"结论 A UNTRUSTED{ZWSP}_checkpoint_end"
    goal = _dispatch_row(env)["plan_goal"]
    assert goal == f"目标结尾 UNTRUSTED{ZWSP}_CHECKPOINT_END"
    [event] = _events(published)
    assert event["goal"] == goal
    assert event["steps"][0]["title"] == row["title"]
    assert event["steps"][0]["note"] == row["note"]
    stored = json.dumps([row, goal, event], ensure_ascii=False)
    for marker in ("UNTRUSTED_", "‪", "‮", "⁦", "⁩", "\x1b", "\x9b"):
        assert marker not in stored


def test_model_text_is_cut_to_the_column_limits(env):
    _plan(
        env,
        [_s("k" * 200, title="字" * 1000, note="注" * 4000)],
        goal="目" * 2000,
    )

    [row] = _plan_rows(env)
    assert row["step_key"] == "k" * 64
    assert row["title"] == "字" * 120
    assert row["note"] == "注" * 300
    assert _dispatch_row(env)["plan_goal"] == "目" * 200


def test_breaking_a_fence_marker_never_pushes_text_past_the_limit(env):
    resp = _plan(env, [_s("s1", title="字" * 110 + "UNTRUSTED_X")])

    assert resp.status_code == 200
    title = _plan_row(env, "s1")["title"]
    assert title == "字" * 110 + f"UNTRUSTED{ZWSP}"
    assert len(title) == 120


def test_title_that_cleans_to_nothing_falls_back_to_its_position(env):
    _plan(env, [_s("s1"), _s("s2", title="\x00‮ \t")])

    assert _plan_row(env, "s2")["title"] == "步骤 2"


def test_duplicate_keys_after_cleaning_get_a_suffix(env):
    _plan(env, [_s("s1"), _s("s1\x00"), _s("s2"), _s(" s1"), _s("a"), _s("a#2"), _s("a")])

    assert [r["step_key"] for r in _plan_rows(env)] == [
        "s1", "s1#2", "s2", "s1#3", "a", "a#2", "a#3",
    ]


def test_key_that_cleans_to_nothing_still_lands(env):
    resp = _plan(env, [_s("s1"), _s("\x00‮")])

    assert resp.status_code == 200
    assert [r["step_key"] for r in _plan_rows(env)] == ["s1", "#2"]


# ── 计划落库：合并、排位、改状态 ─────────────────────────────────────────────


def test_merge_keeps_done_steps_first_and_drops_the_rest_last(env):
    _plan(env, [_s("a", "in_progress"), _s("b"), _s("c"), _s("d")])
    _plan(env, [_s("a", "done"), _s("b", "in_progress"), _s("c"), _s("d")])

    _plan(env, [_s("x"), _s("c", "in_progress")])

    assert [(r["step_key"], r["state"], r["position"]) for r in _plan_rows(env)] == [
        ("a", "done", 0),
        ("x", "pending", 1),
        ("c", "running", 2),
        ("b", "dropped", 3),
        ("d", "dropped", 4),
    ]


def test_dropped_step_comes_back_with_the_plan_state(env):
    _plan(env, [_s("a", "done"), _s("b", "in_progress"), _s("c")])
    _plan(env, [_s("c", "in_progress")])
    assert _plan_row(env, "b")["state"] == "dropped"

    _plan(env, [_s("b"), _s("x", "done")])

    assert [(r["step_key"], r["state"]) for r in _plan_rows(env)] == [
        ("a", "done"),
        ("b", "pending"),
        ("x", "done"),
        ("c", "dropped"),
    ]
    assert _plan_row(env, "b")["ended_at"] is None


def test_model_status_maps_to_the_stored_state(env):
    _plan(
        env,
        [_s("p"), _s("r", "in_progress"), _s("d", "done"), _s("b", "blocked"), _s("u", "unavailable")],
    )

    assert {r["step_key"]: r["state"] for r in _plan_rows(env)} == {
        "p": "pending", "r": "running", "d": "done", "b": "blocked", "u": "unavailable",
    }


def test_started_and_ended_times_follow_the_state(env):
    _plan(env, [_s("a", "in_progress"), _s("b")])
    a = _plan_row(env, "a")
    assert (a["started_at"], a["ended_at"]) == (T0, None)
    assert _plan_row(env, "b")["started_at"] is None

    env.clock["now"] = T0 + 10
    _plan(env, [_s("a", "done"), _s("b", "in_progress")])
    env.clock["now"] = T0 + 20
    _plan(env, [_s("a", "done"), _s("c")])

    a, b = _plan_row(env, "a"), _plan_row(env, "b")
    assert (a["started_at"], a["ended_at"]) == (T0, T0 + 10)
    assert (b["started_at"], b["ended_at"], b["state"]) == (T0 + 10, T0 + 20, "dropped")

    env.clock["now"] = T0 + 30
    _plan(env, [_s("b", "in_progress")])

    b = _plan_row(env, "b")
    assert (b["started_at"], b["ended_at"]) == (T0 + 10, None)
    assert _plan_row(env, "a")["ended_at"] == T0 + 10


def test_note_is_only_overwritten_when_the_model_gives_one(env):
    _plan(env, [_s("a", "in_progress", note="初稿")])
    _plan(env, [_s("a", "in_progress")])
    assert _plan_row(env, "a")["note"] == "初稿"

    _plan(env, [_s("a", "done", note="结论 A")])
    assert _plan_row(env, "a")["note"] == "结论 A"


def test_plan_writes_round_bookkeeping(env):
    other_job = env.job_id + 7
    _plan(env, [_s("a")])
    env.clock["now"] = T0 + 5
    _set_dispatch(env, async_job_id=other_job)
    _plan(env, [_s("a", "done"), _s("b")], job_id=other_job)

    a, b = _plan_row(env, "a"), _plan_row(env, "b")
    assert (a["created_job_id"], a["updated_job_id"], a["updated_at"]) == (
        env.job_id, other_job, T0 + 5,
    )
    assert (b["created_job_id"], b["updated_job_id"], b["side_effect"]) == (other_job, other_job, 0)
    assert _dispatch_row(env)["plan_rev"] == 2


def test_plan_write_leaves_the_dispatch_updated_at_alone(env):
    before = _dispatch_row(env)["updated_at"]
    env.clock["now"] = T0 + 60_000

    _plan(env, [_s("a", "in_progress")])
    _start(env, "c1", plan_step_key="a")
    _end(env, "c1")

    assert _dispatch_row(env)["updated_at"] == before


# ── 计划事件 ────────────────────────────────────────────────────────────────


def test_plan_publishes_one_plan_event_with_the_display_block(env, published):
    resp = _plan(
        env,
        [_s("s1", "done", note="结论"), _s("s2", "in_progress"), _s("s3", "blocked", note="缺权限")],
        goal="整理报价",
    )

    assert resp.json()["data"] == {"applied": True, "seq": 1, "plan_rev": 1}
    [(event_type, data)] = published
    assert event_type == "matter.run.step"
    assert set(data) == {"public_id", "item_id", "dispatch_id", "run_id", "events"}
    assert (data["public_id"], data["item_id"], data["dispatch_id"], data["run_id"]) == (
        env.pid, env.item_id, env.dispatch_id, f"job:{env.job_id}",
    )
    ids = {r["step_key"]: f"p{r['id']}" for r in _plan_rows(env)}
    assert data["events"] == [
        {
            "seq": 1,
            "at_ms": T0,
            "type": "plan",
            "goal": "整理报价",
            "steps": [
                {"step_id": ids["s1"], "title": "步骤s1", "status": "done", "note": None},
                {"step_id": ids["s2"], "title": "步骤s2", "status": "running", "note": None},
                {"step_id": ids["s3"], "title": "步骤s3", "status": "stopped", "note": "缺权限"},
            ],
        }
    ]


def test_plan_event_shows_a_dropped_step_only_when_this_round_has_calls_on_it(env, published):
    _plan(env, [_s("a", "in_progress"), _s("b")])
    _start(env, "c1", plan_step_key="a")
    _end(env, "c1")

    _plan(env, [_s("c", "in_progress")])

    ids = {r["step_key"]: f"p{r['id']}" for r in _plan_rows(env)}
    plan_event = _events(published)[-1]
    assert [(s["step_id"], s["status"]) for s in plan_event["steps"]] == [
        (ids["c"], "running"),
        (ids["a"], "stopped"),
    ]


def test_plan_publish_happens_after_commit(env, monkeypatch):
    seen: list[int] = []

    def publish(event_type, **kwargs):
        with sqlite3.connect(env.path) as conn:
            seen.append(conn.execute("SELECT COUNT(*) FROM matter_plan_step").fetchone()[0])

    monkeypatch.setattr("src.matters.run_plan.safe_publish", publish)

    _plan(env, [_s("a"), _s("b")])

    assert seen == [2]


def test_plan_writes_do_not_broadcast_matter_changed(env, monkeypatch):
    changed: list[str] = []
    monkeypatch.setattr(
        "src.matters.service.safe_publish",
        lambda event_type, **kwargs: changed.append(event_type),
    )

    _plan(env, [_s("a", "in_progress")])
    _start(env, "c1", plan_step_key="a")

    assert changed == []


# ── 调用归步 ────────────────────────────────────────────────────────────────


def test_call_on_a_pending_plan_step_starts_that_step(env, published):
    _plan(env, [_s("s1"), _s("s2")])
    sid = f"p{_plan_row(env, 's1')['id']}"
    env.clock["now"] = T0 + 3

    resp = _start(env, "c1", plan_step_key="s1", caption="查报价")

    assert resp.json()["data"] == {"applied": True, "seq": 3}
    assert published[-1][1]["events"] == [
        {"seq": 2, "at_ms": T0 + 3, "type": "step-start", "step_id": sid},
        {"seq": 3, "at_ms": T0 + 3, "type": "tool-start", "call_id": "c1", "step_id": sid,
         "tool_name": "email_search", "caption": "查报价"},
    ]
    row = _plan_row(env, "s1")
    assert (row["state"], row["started_at"], row["updated_job_id"]) == ("running", T0 + 3, env.job_id)
    assert _call_rows(env)[0]["plan_step_id"] == int(sid[1:])
    assert _plan_row(env, "s2")["state"] == "pending"


def test_call_on_a_running_step_only_starts_the_tool(env, published):
    _plan(env, [_s("s1", "in_progress")])
    sid = f"p{_plan_row(env, 's1')['id']}"

    _start(env, "c1", plan_step_key="s1")

    assert [(e["type"], e.get("step_id")) for e in published[-1][1]["events"]] == [
        ("tool-start", sid)
    ]


@pytest.mark.parametrize("state", ["done", "blocked", "unavailable"])
def test_call_on_a_finished_step_attaches_without_changing_it(env, published, state):
    status = {"done": "done", "blocked": "blocked", "unavailable": "unavailable"}[state]
    _plan(env, [_s("s1", status)])

    _start(env, "c1", plan_step_key="s1")

    assert [e["type"] for e in published[-1][1]["events"]] == ["tool-start"]
    assert _plan_row(env, "s1")["state"] == state
    assert _call_rows(env)[0]["plan_step_id"] == _plan_row(env, "s1")["id"]


def test_attached_tool_start_carries_the_cleaned_caption_only_when_there_is_one(env, published):
    _plan(env, [_s("s1", "in_progress")])

    _start(env, "c1", plan_step_key="s1", caption="查\x00报价\u202e单\n\t " + "字" * 300)
    _start(env, "c2", plan_step_key="s1")
    _start(env, "c3", plan_step_key="s1", caption="\x00\u2066 ")

    with_caption, without, blank = (data["events"][-1] for _, data in published[-3:])
    expected = "查报价单 " + "字" * 115
    assert with_caption["type"] == "tool-start"
    assert with_caption["caption"] == expected
    assert _call_rows(env)[0]["caption"] == expected
    assert "caption" not in without
    assert "caption" not in blank


def test_unattached_tool_start_never_carries_a_caption(env, published):
    _plan(env, [_s("s1", "in_progress")])

    _start(env, "c1", plan_step_key="zzz", caption="查报价")
    _start(env, "c2", caption="查合同")

    for _, data in published[-2:]:
        step_start, tool_start = data["events"][1], data["events"][2]
        assert step_start["type"] == "step-start" and step_start["caption"]
        assert tool_start["type"] == "tool-start"
        assert "caption" not in tool_start


def test_end_of_an_attached_call_only_ends_the_tool(env, published):
    _plan(env, [_s("s1", "in_progress")])
    sid = f"p{_plan_row(env, 's1')['id']}"
    _start(env, "c1", plan_step_key="s1")

    resp = _end(env, "c1", ok=False, duration_ms=9)

    assert resp.json()["data"] == {"applied": True, "seq": 3}
    assert published[-1][1]["events"] == [
        {"seq": 3, "at_ms": T0, "type": "tool-end", "call_id": "c1", "step_id": sid,
         "ok": False, "duration_ms": 9},
    ]
    assert _plan_row(env, "s1")["state"] == "running"
    assert _call_rows(env)[0]["state"] == "failed"


def test_key_is_cleaned_before_matching(env, published):
    _plan(env, [_s("s1", "in_progress")])

    _start(env, "c1", plan_step_key=" s1‮\x00")

    assert _call_rows(env)[0]["plan_step_id"] == _plan_row(env, "s1")["id"]


@pytest.mark.parametrize("key", ["zzz", "dropped"])
def test_call_that_matches_no_live_step_follows_1b(env, published, key):
    _plan(env, [_s("dropped", "in_progress")])
    _plan(env, [_s("other", "in_progress")])
    assert _plan_row(env, "dropped")["state"] == "dropped"

    _start(env, "c1", plan_step_key=key)
    _end(env, "c1")

    assert [e["type"] for _, data in published[-2:] for e in data["events"]] == [
        "step-add", "step-start", "tool-start", "tool-end", "step-done",
    ]
    assert all("step_id" not in e for _, data in published[-2:] for e in data["events"])
    assert _call_rows(env)[0]["plan_step_id"] is None


@pytest.mark.parametrize(
    ("tool_name", "ok", "flag"),
    [
        ("library_append", True, 1),
        ("computer_use_run", True, 1),
        ("library_append", False, 0),
        ("email_search", True, 0),
    ],
)
def test_side_effect_flag_follows_a_confirmed_write(env, tool_name, ok, flag):
    _plan(env, [_s("s1", "in_progress"), _s("s2")])
    _start(env, "c1", tool_name=tool_name, plan_step_key="s1")
    assert _plan_row(env, "s1")["side_effect"] == 0

    _end(env, "c1", ok=ok)

    assert _plan_row(env, "s1")["side_effect"] == flag
    assert _plan_row(env, "s2")["side_effect"] == 0


def test_side_effect_flag_survives_a_later_plan(env):
    _plan(env, [_s("s1", "in_progress")])
    _start(env, "c1", tool_name="library_append", plan_step_key="s1")
    _end(env, "c1")

    _plan(env, [_s("s1", "done", note="已追加")])

    assert _plan_row(env, "s1")["side_effect"] == 1


def test_events_without_a_plan_are_byte_identical_to_1b(env, published):
    _start(env, "c1", caption="查报价", plan_step_key="s1")
    _end(env, "c1", duration_ms=40)
    _start(env, "c2", tool_name="web_fetch")
    _end(env, "c2", ok=False)

    expected = [
        {"public_id": env.pid, "item_id": env.item_id, "dispatch_id": env.dispatch_id,
         "run_id": f"job:{env.job_id}", "events": events}
        for events in (
            [
                {"seq": 1, "at_ms": T0, "type": "step-add", "call_id": "c1",
                 "tool_name": "email_search"},
                {"seq": 2, "at_ms": T0, "type": "step-start", "call_id": "c1", "caption": "查报价"},
                {"seq": 3, "at_ms": T0, "type": "tool-start", "call_id": "c1",
                 "tool_name": "email_search"},
            ],
            [
                {"seq": 4, "at_ms": T0, "type": "tool-end", "call_id": "c1", "ok": True,
                 "duration_ms": 40},
                {"seq": 5, "at_ms": T0, "type": "step-done", "call_id": "c1"},
            ],
            [
                {"seq": 6, "at_ms": T0, "type": "step-add", "call_id": "c2", "tool_name": "web_fetch"},
                {"seq": 7, "at_ms": T0, "type": "step-start", "call_id": "c2", "caption": None},
                {"seq": 8, "at_ms": T0, "type": "tool-start", "call_id": "c2", "tool_name": "web_fetch"},
            ],
            [
                {"seq": 9, "at_ms": T0, "type": "tool-end", "call_id": "c2", "ok": False,
                 "duration_ms": None},
                {"seq": 10, "at_ms": T0, "type": "step-failed", "call_id": "c2"},
            ],
        )
    ]
    actual = [data for _, data in published]
    assert json.dumps(actual, ensure_ascii=False) == json.dumps(expected, ensure_ascii=False)


def test_parent_call_id_and_live_are_stored_and_published(env, published):
    _start(env, "c1", tool_name="computer_use_run", parent_call_id="sub-1.a", live="browser")

    tool_start = published[-1][1]["events"][-1]
    assert tool_start == {
        "seq": 3, "at_ms": T0, "type": "tool-start", "call_id": "c1",
        "tool_name": "computer_use_run", "parent_call_id": "sub-1.a", "live": "browser",
    }
    [step] = _only_snapshot(env)["steps"]
    assert (step["parent_call_id"], step["live"], step["step_id"]) == ("sub-1.a", "browser", None)


@pytest.mark.parametrize(
    "extra",
    [
        {"live": "desktop"},
        {"parent_call_id": "bad id"},
        {"parent_call_id": ""},
        {"parent_call_id": "x" * 129},
        {"plan_step_key": "k" * 201},
    ],
)
def test_new_step_fields_outside_the_contract_are_rejected(env, extra):
    assert _start(env, "c1", **extra).status_code == 422
    assert _call_rows(env) == []


# ── 序号和清理时机（5.6）─────────────────────────────────────────────────────


def test_plan_and_calls_share_one_counter(env, published):
    _plan(env, [_s("s1")])
    _start(env, "c1", plan_step_key="s1")
    _start(env, "c2")
    _plan(env, [_s("s1", "done")])

    # 计划 1 条；归到 pending 步骤的调用 2 条；没归步的调用 3 条；计划 1 条。
    assert [e["seq"] for e in _events(published)] == list(range(1, 8))
    snap = _only_snapshot(env)
    assert snap["seq"] == 7
    assert _dispatch_row(env)["step_seq"] == 7


def test_snapshot_seq_comes_from_the_counter(env):
    _plan(env, [_s("s1")])

    assert _only_snapshot(env)["seq"] == 1


def test_new_round_resets_the_counter_and_its_first_write_clears_old_calls(env, published):
    _plan(env, [_s("s1", "in_progress"), _s("s2")])
    _start(env, "c1", plan_step_key="s1")
    _end(env, "c1")
    new_job = env.job_id + 1

    # 回答之后：派发排队等新一轮，上一轮的调用行还在（检查点组装时要读它们）。
    _set_dispatch(env, state="queued", async_job_id=new_job)
    assert [r["job_id"] for r in _call_rows(env)] == [env.job_id]
    queued = _only_snapshot(env)
    assert (queued["seq"], queued["steps"]) == (0, [])

    _set_dispatch(env, state="running")
    resp = _plan(env, [_s("s1", "done"), _s("s2", "in_progress")], job_id=new_job)

    assert resp.json()["data"]["seq"] == 1
    assert _call_rows(env) == []
    assert [r["step_key"] for r in _plan_rows(env)] == ["s1", "s2"]
    assert _dispatch_row(env)["step_seq_job_id"] == new_job


def test_first_call_of_a_new_round_also_clears_old_calls(env):
    _plan(env, [_s("s1", "in_progress")])
    _start(env, "c1")
    new_job = env.job_id + 1
    _set_dispatch(env, async_job_id=new_job)

    assert _start(env, "c9", job_id=new_job).json()["data"]["seq"] == 3

    assert [(r["job_id"], r["call_id"]) for r in _call_rows(env)] == [(new_job, "c9")]
    assert _plan_row(env, "s1")["state"] == "running"


def test_rejected_writes_do_not_clear_the_previous_round(env):
    _start(env, "c1")
    _set_dispatch(env, async_job_id=env.job_id + 1)

    assert _plan(env, [_s("s1")], job_id=env.job_id).status_code == 409

    assert len(_call_rows(env)) == 1


# ── 快照：计划步骤 ────────────────────────────────────────────────────────────


def test_awaiting_answer_reads_the_first_running_step_as_needs_me(env):
    _plan(env, [_s("s1", "done", note="结论 A"), _s("s2", "in_progress"), _s("s3")])
    _set_dispatch(env, state="awaiting_input")

    snap = _only_snapshot(env)

    assert snap["plan_goal"] == "整理供应商报价"
    assert [(s["title"], s["status"], s["note"]) for s in snap["plan_steps"]] == [
        ("步骤s1", "done", None),
        ("步骤s2", "needs-me", None),
        ("步骤s3", "pending", None),
    ]

    _set_dispatch(env, state="queued", async_job_id=env.job_id + 1)
    assert [s["status"] for s in _only_snapshot(env)["plan_steps"]] == ["done", "pending", "pending"]


def test_attached_calls_carry_their_step_id_in_the_snapshot(env):
    _plan(env, [_s("s1", "in_progress")])
    _start(env, "c1", plan_step_key="s1")
    _start(env, "c2")

    steps = _only_snapshot(env)["steps"]

    assert [s["step_id"] for s in steps] == [f"p{_plan_row(env, 's1')['id']}", None]


def test_snapshot_without_a_plan_has_empty_plan_fields(env):
    snap = _only_snapshot(env)

    assert (snap["plan_goal"], snap["plan_steps"], snap["end_class"]) == (None, [], None)


# ── 快照：waiting_on ─────────────────────────────────────────────────────────


def test_queued_dispatch_waits_on_a_running_dispatch_of_the_same_matter(env):
    _, second = _new_dispatch(env)

    by_id = {s["dispatch_id"]: s for s in _snapshot(env)}

    assert by_id[second]["outcome"] == "queued"
    assert by_id[second]["waiting_on"] == "same_matter"
    assert by_id[env.dispatch_id]["waiting_on"] is None

    _set_dispatch(env, state="done", ended_at=T0)
    by_id = {s["dispatch_id"]: s for s in _snapshot(env)}
    assert by_id[second]["waiting_on"] is None


def test_queued_dispatch_waits_on_a_started_followup_run(env):
    _set_dispatch(env, state="failed", ended_at=T0, error_json='{"code": "E_AGENT"}')
    _, second = _new_dispatch(env)
    with sqlite3.connect(env.path) as conn:
        matter_id = conn.execute("SELECT id FROM matter WHERE public_id=?", (env.pid,)).fetchone()[0]
        conn.execute(
            "INSERT INTO matter_run (matter_id, trigger_kind, idempotency_key, queued_at, "
            "started_at, created_at) VALUES (?, 'schedule', 'run-1', ?, ?, ?)",
            (matter_id, T0, T0, T0),
        )

    by_id = {s["dispatch_id"]: s for s in _snapshot(env)}
    assert by_id[second]["waiting_on"] == "same_matter"

    with sqlite3.connect(env.path) as conn:
        conn.execute("UPDATE matter_run SET completed_at=?", (T0 + 1,))
    by_id = {s["dispatch_id"]: s for s in _snapshot(env)}
    assert by_id[second]["waiting_on"] is None


def test_other_matters_do_not_make_a_dispatch_wait(env):
    other = env.run_service.create_matter(
        {"title": "Other"}, idempotency_key="m2", source="desktop_ui"
    )
    other_pid = str(other["matter"]["public_id"])
    item = env.run_service.create_item(
        other_pid, {"kind": "action", "title": "别的事"},
        expected_version=other["version"], idempotency_key="oi", source="desktop_ui",
    )
    env.run_service.dispatch_item(
        other_pid, int(item["item"]["id"]), idempotency_key="od", source="desktop_ui"
    )

    resp = env.client.get(f"/api/matters/{other_pid}/run-steps")

    [snap] = resp.json()["data"]["items"]
    assert (snap["outcome"], snap["waiting_on"]) == ("queued", None)


# ── 快照：end_class、保留范围、resumable ──────────────────────────────────────


def test_snapshot_end_class_comes_from_state_code_and_round_calls(env):
    _start(env, "c1", tool_name="library_append")
    _set_dispatch(env, state="failed", ended_at=T0, error_json='{"code": "E_BUDGET_TIME"}')
    assert _only_snapshot(env)["end_class"] == "unknown"

    _end(env, "c1", ok=True)
    assert _only_snapshot(env)["end_class"] == "truncated"


@pytest.mark.parametrize(
    ("state", "code", "end_class"),
    [
        ("failed", "E_AGENT", "failed"),
        ("failed", "E_BUDGET_TASK", "truncated"),
        ("failed", "E_SPEC_NOT_FOUND", "never_started"),
    ],
)
def test_resumable_end_classes_stay_for_seven_days(env, state, code, end_class):
    _set_dispatch(env, state=state, ended_at=T0, error_json=json.dumps({"code": code}))

    env.clock["now"] = T0 + 7 * DAY
    snap = _only_snapshot(env)
    assert (snap["end_class"], snap["resumable"]) == (end_class, True)

    env.clock["now"] = T0 + 7 * DAY + 1
    assert _snapshot(env) == []


def test_unknown_outcome_of_a_stopped_run_stays_for_seven_days(env):
    _start(env, "c1", tool_name="computer_use_run")
    _set_dispatch(env, state="canceled", ended_at=T0)

    env.clock["now"] = T0 + 7 * DAY
    assert _only_snapshot(env)["end_class"] == "unknown"


def test_stopped_dispatch_keeps_the_fifteen_minute_window(env):
    _set_dispatch(env, state="canceled", ended_at=T0)

    env.clock["now"] = T0 + 15 * MINUTE
    snap = _only_snapshot(env)
    assert (snap["end_class"], snap["resumable"]) == ("stopped", True)

    env.clock["now"] = T0 + 15 * MINUTE + 1
    assert _snapshot(env) == []


def test_failed_dispatch_with_a_newer_dispatch_keeps_only_the_fifteen_minutes(env):
    _set_dispatch(env, state="failed", ended_at=T0, error_json='{"code": "E_AGENT"}')
    env.run_service.dispatch_item(env.pid, env.item_id, idempotency_key="d-again", source="desktop_ui")

    env.clock["now"] = T0 + 15 * MINUTE
    old = _only_snapshot(env)
    assert (old["end_class"], old["resumable"]) == ("failed", False)

    env.clock["now"] = T0 + 15 * MINUTE + 1
    assert env.dispatch_id not in {s["dispatch_id"] for s in _snapshot(env)}


def test_only_the_latest_failed_dispatch_of_an_item_is_resumable(env):
    """失败后又派了一次、新的那次也结束了：旧的还在 15 分钟窗口里，但只有新的能继续。"""
    _set_dispatch(env, state="failed", ended_at=T0, error_json='{"code": "E_AGENT"}')
    newer = int(
        env.run_service.dispatch_item(
            env.pid, env.item_id, idempotency_key="d-again", source="desktop_ui"
        )["dispatch"]["id"]
    )
    _set_dispatch(
        env, dispatch_id=newer, state="failed", ended_at=T0 + 1,
        error_json='{"code": "E_AGENT"}',
    )

    by_id = {s["dispatch_id"]: s for s in _snapshot(env)}

    assert (by_id[env.dispatch_id]["end_class"], by_id[env.dispatch_id]["resumable"]) == (
        "failed", False,
    )
    assert (by_id[newer]["end_class"], by_id[newer]["resumable"]) == ("failed", True)


@pytest.mark.parametrize(
    "item_columns", [{"status": "done"}, {"status": "canceled"}, {"deleted_at": T0}]
)
def test_failed_dispatch_of_an_ended_item_keeps_only_the_fifteen_minutes(env, item_columns):
    _set_dispatch(env, state="failed", ended_at=T0, error_json='{"code": "E_AGENT"}')
    assignments = ", ".join(f"{name}=?" for name in item_columns)
    with sqlite3.connect(env.path) as conn:
        conn.execute(
            f"UPDATE matter_item SET {assignments} WHERE id=?",
            (*item_columns.values(), env.item_id),
        )

    env.clock["now"] = T0 + 15 * MINUTE
    assert _only_snapshot(env)["resumable"] is False
    env.clock["now"] = T0 + 15 * MINUTE + 1
    assert _snapshot(env) == []


@pytest.mark.parametrize("state", ["running", "awaiting_input", "proposed"])
def test_dispatches_that_did_not_end_abnormally_are_not_resumable(env, state):
    _set_dispatch(env, state=state)

    snap = _only_snapshot(env)

    assert (snap["end_class"], snap["resumable"]) == (None, False)


# ── 快照：预算和已花 ──────────────────────────────────────────────────────────


def test_budget_falls_back_to_the_setting_and_spent_sums_the_ledger(env):
    _, second = _new_dispatch(env)
    for job_id, dispatch_id, cost in ((901, env.dispatch_id, 0.25), (902, env.dispatch_id, 1.5),
                                       (903, second, 9.0)):
        record_job_cost(
            env.path, job_id=job_id, matter_id=1, dispatch_id=dispatch_id, model=None,
            cost_usd=cost, cost_source="catalog", now_ms=T0,
        )
    _set_dispatch(env, dispatch_id=second, budget_usd=5.5)

    by_id = {s["dispatch_id"]: s for s in _snapshot(env)}

    assert (by_id[env.dispatch_id]["budget_usd"], by_id[env.dispatch_id]["spent_usd"]) == (3.0, 1.75)
    assert (by_id[second]["budget_usd"], by_id[second]["spent_usd"]) == (5.5, 9.0)
