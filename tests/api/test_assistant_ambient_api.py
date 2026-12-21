"""`/api/assistant` 的在场上报、补课和托盘汇总三条路由，以及设置保存后的事件（阶段 5 契约 3.1、3.4、3.5）。

纯函数的边界钉在 `tests/proactive/test_proactive_presence.py`；这里钉路由：挂在鉴权后面、
请求体只收一个枚举值（S4）、读模型某个来源失败时照样返回、事件的 scope。
"""

from __future__ import annotations

import os
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")

from src.api.app import app
from src.api.auth import verify_cf_access
from src.api.deps import get_settings
from src.api.routers import assistant as assistant_router
from src.decisions import read_model
from src.proactive.settings import save_proactive_settings

from tests.decisions.conftest import HOUR_MS, NOW_MS, World

MIN = 60_000
ROUTES = [
    ("GET", "/api/assistant/ambient"),
    ("POST", "/api/assistant/presence"),
    ("POST", "/api/assistant/catch-up/seen"),
]


@pytest.fixture
def env(tmp_path, monkeypatch):
    world = World(tmp_path)
    save_proactive_settings(world.sync_db, {"timezone": "UTC"})
    clock = SimpleNamespace(now=NOW_MS)
    events: list[tuple[str, dict]] = []
    monkeypatch.setenv("AI_CHAT_DB_PATH", world.chat_db)
    monkeypatch.setattr(assistant_router, "_now_ms", lambda: clock.now)
    monkeypatch.setattr(
        assistant_router, "safe_publish", lambda event, data=None, **_: events.append((event, data))
    )
    settings = SimpleNamespace(sync_store_db_path=world.sync_db, custom_agents_enabled=False)
    overrides = {verify_cf_access: lambda: None, get_settings: lambda: settings}
    app.dependency_overrides.update(overrides)
    with TestClient(app) as client:
        yield SimpleNamespace(http=client, world=world, clock=clock, events=events)
    for dep in overrides:
        app.dependency_overrides.pop(dep, None)


def _new_matter_suggestion(world: World, created_at: int) -> int:
    return world.suggestion(kind="matter", new_matter_title="新事项", created_at=created_at)


def _ambient(env) -> dict:
    response = env.http.get("/api/assistant/ambient")
    assert response.status_code == 200
    return response.json()["data"]


@pytest.mark.parametrize(("method", "path"), ROUTES)
def test_routes_are_registered_behind_cf_access(method, path):
    route = next(
        r for r in app.routes if getattr(r, "path", None) == path and method in getattr(r, "methods", ())
    )
    assert verify_cf_access in [d.call for d in route.dependant.dependencies]


def test_routes_reject_unauthenticated_requests(env, monkeypatch):
    import src.api.auth as auth_mod

    app.dependency_overrides.pop(verify_cf_access, None)
    monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)
    for method, path in ROUTES:
        response = env.http.request(method, path, json={"state": "at_desk"})
        assert response.status_code in (401, 403), f"{method} {path}"


# ── 在场上报（S4）────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "body",
    [
        {"state": "at_desk", "app": "Mail"},
        {"state": "away", "window_title": "x"},
        {"state": "unknown"},
        {"state": "focus"},
        {"state": None},
        {"state": 1},
        {},
        ["at_desk"],
    ],
)
def test_presence_rejects_extra_keys_and_bad_values(env, body):
    response = env.http.post("/api/assistant/presence", json=body)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "E_INVALID_ARG"
    assert _ambient(env)["presence"] == "unknown"


def test_presence_reports_and_ambient_reads_it_back(env):
    response = env.http.post("/api/assistant/presence", json={"state": "away"})
    assert response.status_code == 200
    assert response.json()["data"] == {"presence": "away", "catch_up": None}
    assert _ambient(env)["presence"] == "away"
    env.clock.now += 3 * MIN + 1
    assert _ambient(env)["presence"] == "unknown"
    assert env.events == []


def test_presence_disabled_reads_as_unknown(env):
    env.http.post("/api/assistant/presence", json={"state": "at_desk"})
    save_proactive_settings(env.world.sync_db, {"presence_enabled": False})
    assert _ambient(env)["presence"] == "unknown"


def test_a_gap_becomes_one_catch_up_that_can_be_dismissed(env):
    start = NOW_MS
    env.http.post("/api/assistant/presence", json={"state": "at_desk"})
    _new_matter_suggestion(env.world, start - MIN)  # 离开之前就在等，不算
    _new_matter_suggestion(env.world, start + 10 * MIN)
    _new_matter_suggestion(env.world, start + 20 * MIN)

    env.clock.now = start + 2 * HOUR_MS  # 中间没有上报：应用关着、休眠都走这条
    response = env.http.post("/api/assistant/presence", json={"state": "at_desk"})
    expected = {"from_ms": start, "to_ms": start + 2 * HOUR_MS, "new_count": 2}
    assert response.json()["data"] == {"presence": "at_desk", "catch_up": expected}
    assert env.events == [("assistant.changed", {"scope": "presence"})]
    assert _ambient(env)["catch_up"] == expected

    env.clock.now += MIN
    env.http.post("/api/assistant/presence", json={"state": "at_desk"})
    assert len(env.events) == 1  # 心跳不重复发

    seen = env.http.post("/api/assistant/catch-up/seen")
    assert (seen.status_code, seen.json()["data"]) == (200, {"ok": True})
    assert env.events[-1] == ("assistant.changed", {"scope": "presence"})
    assert _ambient(env)["catch_up"] is None


def test_catch_up_seen_without_an_away_still_succeeds(env):
    response = env.http.post("/api/assistant/catch-up/seen")
    assert (response.status_code, response.json()["data"]) == (200, {"ok": True})
    assert env.events == []


# ── 托盘汇总 ─────────────────────────────────────────────────────────────────


def test_ambient_counts_waiting_cards_and_running_dispatches(env):
    mid, _ = env.world.matter("示例事项")
    env.world.update(mid)
    env.world.suggestion(mid)
    env.world.dispatch(mid, env.world.item(mid), state="queued")
    env.world.dispatch(mid, env.world.item(mid), state="running")
    env.world.dispatch(mid, env.world.item(mid), state="done", ended=True)
    data = _ambient(env)
    assert data == {
        "needs_me": 2, "working": 2, "presence": "unknown", "catch_up": None,
        "generated_at_ms": NOW_MS,
    }


def test_ambient_still_answers_when_one_read_model_source_fails(env, monkeypatch):
    mid, _ = env.world.matter("示例事项")
    env.world.update(mid)
    env.world.suggestion(mid)

    def broken(*args, **kwargs):
        raise RuntimeError("source down")

    monkeypatch.setattr(read_model, "_read_suggestions", broken)
    assert _ambient(env)["needs_me"] == 1


# ── 设置保存后的事件（契约 3.5）──────────────────────────────────────────────


def test_saving_settings_publishes_scope_settings(env):
    response = env.http.put("/api/assistant/settings", json={"presence_enabled": False})
    assert response.status_code == 200
    assert response.json()["data"]["presence_enabled"] is False
    assert env.events == [("assistant.changed", {"scope": "settings"})]


def test_rejected_settings_publish_nothing(env):
    response = env.http.put("/api/assistant/settings", json={"catch_up_after_min": 45})
    assert response.status_code == 400
    assert env.events == []
