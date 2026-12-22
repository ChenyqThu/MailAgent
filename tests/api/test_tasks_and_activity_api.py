"""任务页和今日页的两个只读接口：`GET /api/matters/tasks`、`GET /api/assistant/activity`。

取数的规则钉在 `tests/matters/test_task_list.py`、`tests/proactive/test_activity.py`；这里只钉
边界：路由挂上了、鉴权、返回的形状、聊天库不在时照样返回。全程临时库，数据虚构。
"""

from __future__ import annotations

import os
import time
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")

from src.api.app import app
from src.api.auth import verify_cf_access
from src.api.deps import get_settings
from src.api.schemas.assistant import SuggestionDto
from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.service import Actor
from src.matters.suggestions import MatterSuggestionService

ROUTES = ("/api/matters/tasks", "/api/assistant/activity")


@pytest.fixture
def env(tmp_path, monkeypatch):
    path = str(tmp_path / "tasks-api.db")
    monkeypatch.setenv("AI_CHAT_DB_PATH", str(tmp_path / "no-chat.db"))
    SyncStore(path)
    settings = SimpleNamespace(sync_store_db_path=path)
    overrides = {verify_cf_access: lambda: None, get_settings: lambda: settings}
    app.dependency_overrides.update(overrides)
    service = MatterSuggestionService(MatterRepository(path))
    created = service.create_matter({"title": "年会筹备"}, idempotency_key="m", source="desktop_ui")
    with TestClient(app) as client:
        yield SimpleNamespace(
            http=client, service=service, pid=str(created["matter"]["public_id"])
        )
    for dep in overrides:
        app.dependency_overrides.pop(dep, None)


def _suggest(env, title: str) -> int:
    created = env.service.create_or_merge_suggestion(
        kind="task", found_by="triage", source_kind="email", dedupe_key=title, title=title,
        matter_public_id=env.pid,
    )
    return int(created["suggestion"]["id"])


def _get(env, path: str) -> dict:
    response = env.http.get(path)
    assert response.status_code == 200, response.text
    return response.json()["data"]


@pytest.mark.parametrize("path", ROUTES)
def test_routes_are_behind_cf_access(env, monkeypatch, path):
    import src.api.auth as auth_mod

    route = next(r for r in app.routes if getattr(r, "path", None) == path)
    assert route.response_model.__name__.startswith("SuccessEnvelope[")
    app.dependency_overrides.pop(verify_cf_access, None)
    monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)
    assert env.http.get(path).status_code in (401, 403)


def test_tasks_returns_items_and_later_suggestions(env):
    env.service.auto_start_suggestion(_suggest(env, "回复供应商"), owner="me")
    until = int(time.time() * 1000) + 3_600_000
    later_id = _suggest(env, "确认菜单")
    env.service.later_suggestion(later_id, later_until_ms=until, actor=Actor(kind="user"))

    data = _get(env, "/api/matters/tasks")
    assert set(data) == {"items", "later", "truncated"}
    [item] = data["items"]
    assert (item["title"], item["matter_public_id"], item["matter_title"]) == (
        "回复供应商", env.pid, "年会筹备",
    )
    assert (item["matter_builtin"], item["latest_dispatch"], item["blocked"]) == (None, None, False)
    assert (item["source_kind"], item["waiting_on_name"]) == ("email", None)
    [later] = data["later"]
    assert set(later) == set(SuggestionDto.model_fields) | {"matter_title", "matter_builtin"}
    assert (later["id"], later["later_until_ms"], later["matter_public_id"], later["matter_title"]) == (
        later_id, until, env.pid, "年会筹备",
    )


def test_activity_answers_without_a_chat_db(env):
    sid = _suggest(env, "回复供应商")
    env.service.auto_start_suggestion(sid, owner="me")
    data = _get(env, "/api/assistant/activity")
    assert set(data) == {"since_ms", "looked", "done"}
    assert data["looked"]["email"] == {"seen": 0, "tasks": 0, "attached": 0}
    [entry] = data["done"]
    assert (entry["kind"], entry["title"]) == ("task_added", "回复供应商")
    assert entry["undo"] == {"type": "suggestion", "suggestion_id": sid}


def test_both_answer_with_no_data(env):
    assert _get(env, "/api/matters/tasks") == {"items": [], "later": [], "truncated": False}
    assert _get(env, "/api/assistant/activity")["done"] == []
