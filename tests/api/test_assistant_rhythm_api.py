"""`/api/assistant` 的简报、状态、度量四条路由（阶段 2 契约 9.4）。

聚合和取值的细节钉在 `tests/proactive/`；这里只钉边界：路由挂上了、鉴权、返回形状、
400 和 404。
"""

from __future__ import annotations

import os
import time
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")

from src.api.app import app
from src.api.auth import verify_cf_access
from src.api.deps import get_settings
from src.mail.sync_store import SyncStore
from src.proactive import runs
from src.proactive.settings import save_proactive_settings


@pytest.fixture
def env(tmp_path):
    path = str(tmp_path / "assistant-rhythm.db")
    SyncStore(path)
    save_proactive_settings(path, {"timezone": "UTC"})
    settings = SimpleNamespace(sync_store_db_path=path)
    overrides = {verify_cf_access: lambda: None, get_settings: lambda: settings}
    app.dependency_overrides.update(overrides)
    with TestClient(app) as client:
        yield SimpleNamespace(http=client, path=path)
    for dep in overrides:
        app.dependency_overrides.pop(dep, None)


def _today_utc() -> str:
    return datetime.now(timezone.utc).date().isoformat()


def _brief_row(path, day: str) -> int:
    run_id = runs.start_run(path, kind="brief", local_day=day, now_ms=1, slot_key=f"brief:{day}")
    runs.finish_run(
        path, run_id, status="ok", now_ms=2,
        output={
            "v": 1, "local_day": day,
            "counts": {"decisions_waiting": 1, "suggestions_open": 0, "due_today": 0, "overdue": 0, "deferred": 0},
            "top": [{"type": "suggestion", "suggestion_id": 404}],
        },
    )
    return run_id


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/api/assistant/brief"),
        ("POST", "/api/assistant/brief/{run_id}/seen"),
        ("GET", "/api/assistant/status"),
        ("GET", "/api/assistant/metrics"),
    ],
)
def test_routes_are_registered_behind_cf_access(method, path):
    route = next(
        r for r in app.routes if getattr(r, "path", None) == path and method in getattr(r, "methods", ())
    )
    assert verify_cf_access in [d.call for d in route.dependant.dependencies]
    assert route.response_model.__name__.startswith("SuccessEnvelope[")


def test_routes_reject_unauthenticated_requests(env, monkeypatch):
    import src.api.auth as auth_mod

    app.dependency_overrides.pop(verify_cf_access, None)
    monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)
    for method, path in [
        ("GET", "/api/assistant/brief"),
        ("POST", "/api/assistant/brief/1/seen"),
        ("GET", "/api/assistant/status"),
        ("GET", "/api/assistant/metrics"),
    ]:
        assert env.http.request(method, path).status_code in (401, 403), f"{method} {path}"


def test_brief_defaults_to_today_in_the_settings_timezone(env):
    response = env.http.get("/api/assistant/brief")
    assert response.status_code == 200
    data = response.json()["data"]
    assert data == {
        "local_day": _today_utc(), "run_id": None, "generated_at_ms": None,
        "seen_at_ms": None, "counts": None, "top": [],
    }


def test_brief_for_a_given_day_drops_gone_entries(env):
    run_id = _brief_row(env.path, "2027-01-18")
    data = env.http.get("/api/assistant/brief", params={"day": "2027-01-18"}).json()["data"]
    assert (data["run_id"], data["generated_at_ms"], data["counts"]["decisions_waiting"]) == (run_id, 2, 1)
    assert data["top"] == []  # 建议 404 不存在


@pytest.mark.parametrize("day", ["2027-1-18", "2027-02-30", "today", "2027-01-18T00:00"])
def test_brief_rejects_a_bad_day(env, day):
    response = env.http.get("/api/assistant/brief", params={"day": day})
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "E_INVALID_ARG"


def test_seen_and_404(env):
    run_id = _brief_row(env.path, "2027-01-18")
    first = env.http.post(f"/api/assistant/brief/{run_id}/seen")
    assert first.status_code == 200
    seen_at = first.json()["data"]["seen_at_ms"]
    assert abs(seen_at - time.time() * 1000) < 60_000
    assert env.http.post(f"/api/assistant/brief/{run_id}/seen").json()["data"] == {"seen_at_ms": seen_at}
    missing = env.http.post("/api/assistant/brief/999/seen")
    assert missing.status_code == 404 and missing.json()["error"]["code"] == "E_NOT_FOUND"


def test_status_shape(env):
    data = env.http.get("/api/assistant/status").json()["data"]
    assert set(data) == {
        "paused", "timezone", "local_day", "zone", "budget", "notifications", "triage", "brief",
        "next_check_in_at_ms", "task_budget",
    }
    assert (data["timezone"], data["local_day"]) == ("UTC", _today_utc())
    assert data["budget"]["limit_usd"] == 20.0 and data["notifications"] == {"limit": 6, "sent": 0}


def test_metrics_window_and_400(env):
    data = env.http.get("/api/assistant/metrics").json()["data"]
    assert len(data["days"]) == 7 and data["days"][0]["local_day"] == _today_utc()
    assert len(env.http.get("/api/assistant/metrics", params={"days": 30}).json()["data"]["days"]) == 30
    for days in (0, 31):
        response = env.http.get("/api/assistant/metrics", params={"days": days})
        assert response.status_code == 400
        assert response.json()["error"]["code"] == "E_INVALID_ARG"
