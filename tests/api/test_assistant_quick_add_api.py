"""`POST /api/assistant/quick-add`（阶段 2 契约 9.4、10.6）。

服务层的拆分、校验、回落、记账钉在 `tests/matters/test_matter_quick_add.py`；这里只钉边界：
路由挂上了、鉴权、请求校验（400 和 422）、返回体的形状和 `GET /api/decisions` 的 start 卡一致、
幂等的重放和 409。模型调用一律换成桩。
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
from src.api.auth import verify_cf_access
from src.api.deps import get_settings
from src.decisions.read_model import build_decisions
from src.llm_agent.client import LLMCallError, LLMResult
from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.service import MatterService

PATH = "/api/assistant/quick-add"


class StubClient:
    def __init__(self, *responses):
        self.responses = list(responses)
        self.calls: list[dict] = []

    async def classify(self, **kwargs):
        self.calls.append(kwargs)
        response = self.responses.pop(0)
        if isinstance(response, BaseException):
            raise response
        return LLMResult(
            tool_input=response, input_tokens=10, output_tokens=5,
            cache_creation_input_tokens=0, cache_read_input_tokens=0,
            model="acme-fictional-model-9", latency_ms=1,
        )

    async def close(self):
        pass


@pytest.fixture
def env(tmp_path, monkeypatch):
    path = str(tmp_path / "quick-add-api.db")
    SyncStore(path)
    settings = SimpleNamespace(sync_store_db_path=path)
    stub = SimpleNamespace(client=StubClient())
    # quick_add 在调用时才导入 LLMClient，换掉模块属性就拿到桩。
    monkeypatch.setattr("src.llm_agent.client.LLMClient", lambda: stub.client)
    overrides = {verify_cf_access: lambda: None, get_settings: lambda: settings}
    app.dependency_overrides.update(overrides)
    with TestClient(app) as client:
        matter = MatterService(MatterRepository(path)).create_matter(
            {"title": "供应商比价"}, idempotency_key="seed", source="desktop_ui"
        )["matter"]
        yield SimpleNamespace(http=client, path=path, stub=stub, pid=matter["public_id"])
    for dep in overrides:
        app.dependency_overrides.pop(dep, None)


def _body(text: str = "跟进报价", key: str = "qa-1", **extra) -> dict:
    return {"text": text, "mutation": {"source": "desktop_ui", "idempotency_key": key}, **extra}


def _count(path: str, table: str) -> int:
    with sqlite3.connect(path) as conn:
        return int(conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0])


def test_route_is_registered_behind_cf_access():
    route = next(
        r for r in app.routes if getattr(r, "path", None) == PATH and "POST" in r.methods
    )
    assert verify_cf_access in [d.call for d in route.dependant.dependencies]
    assert route.response_model.__name__ == "SuccessEnvelope[QuickAddData]"


def test_rejects_unauthenticated_requests(env, monkeypatch):
    import src.api.auth as auth_mod

    app.dependency_overrides.pop(verify_cf_access, None)
    monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)
    env.stub.client = StubClient({"tasks": [{"title": "跟进报价", "owner_hint": "me"}]})

    response = env.http.post(PATH, json=_body())

    assert response.status_code in (401, 403)
    assert response.json()["error"]["code"] == "E_AUTH_FAILED"
    assert env.stub.client.calls == []
    assert _count(env.path, "proactive_run") == 0


def test_returns_start_cards_shaped_like_the_decision_queue(env):
    env.stub.client = StubClient({"tasks": [
        {"title": "把报价单发给财务", "matter_public_id": env.pid, "owner_hint": "me"},
        {"title": "预订差旅", "new_matter_title": "示例市出差", "owner_hint": "agent"},
    ]})

    response = env.http.post(PATH, json=_body())

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert set(data) == {"run_id", "fallback", "fallback_reason", "items"}
    assert data["fallback"] is False and data["fallback_reason"] is None
    assert isinstance(data["run_id"], int)
    items = data["items"]
    assert [i["kind"] for i in items] == ["start", "start"]
    assert [i["start"]["title"] for i in items] == ["把报价单发给财务", "预订差旅"]
    assert [i["start"]["suggestion_kind"] for i in items] == ["task", "task"]
    assert [i["start"]["proposed_owner"] for i in items] == ["me", "agent"]
    assert all(i["start"]["found_by"] == "quick_add" for i in items)
    assert items[0]["matter"]["public_id"] == env.pid
    assert items[0]["matter"]["builtin"] is None and items[1]["matter"]["builtin"] == "inbox"
    assert [i["start"]["new_matter_title"] for i in items] == [None, "示例市出差"]
    # 和牌堆读到的是同一张卡。
    queue = build_decisions(
        sync_db_path=env.path, chat_db_path=os.path.join(os.path.dirname(env.path), "none.db"),
        custom_agents_enabled=False, now_ms=items[0]["start"]["created_at_ms"],
    )["items"]
    assert items == [card for card in queue if card["id"] in {i["id"] for i in items}]


def test_fallback_is_reported(env):
    env.stub.client = StubClient(LLMCallError("boom"))

    data = env.http.post(PATH, json=_body("整理发票\n预约体检")).json()["data"]

    assert data["fallback"] is True and data["fallback_reason"] == "model_failed"
    assert [i["start"]["title"] for i in data["items"]] == ["整理发票", "预约体检"]
    assert all(i["matter"]["builtin"] == "inbox" for i in data["items"])


def test_replay_returns_the_same_body_without_calling_the_model(env):
    env.stub.client = StubClient({"tasks": [{"title": "跟进报价", "owner_hint": "me"}]})
    first = env.http.post(PATH, json=_body()).json()["data"]
    env.stub.client = StubClient()

    again = env.http.post(PATH, json=_body())

    assert again.status_code == 200
    assert again.json()["data"] == first
    assert env.stub.client.calls == []


def test_same_key_with_a_different_text_is_409(env):
    env.stub.client = StubClient({"tasks": [{"title": "跟进报价", "owner_hint": "me"}]})
    env.http.post(PATH, json=_body())
    env.stub.client = StubClient()

    response = env.http.post(PATH, json=_body("另一件事"))

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "E_IDEMPOTENCY_CONFLICT"
    assert env.stub.client.calls == []


@pytest.mark.parametrize("text", ["", "  \n ", "长" * 4001])
def test_empty_or_too_long_text_is_400(env, text):
    response = env.http.post(PATH, json=_body(text))

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "E_INVALID_ARG"
    assert _count(env.path, "proactive_run") == 0
    assert _count(env.path, "matter_suggestion") == 0


@pytest.mark.parametrize(
    "body",
    [
        {"text": "跟进报价"},
        _body(matter_public_id="MAT-0001"),
        {"text": 12, "mutation": {"source": "desktop_ui", "idempotency_key": "k"}},
    ],
)
def test_schema_level_rejections_are_422(env, body):
    response = env.http.post(PATH, json=body)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "E_INVALID_ARG"
    assert _count(env.path, "proactive_run") == 0
