"""`POST /api/matters/{matter_id}/item-closures` 和 `GET /api/decisions` 里的确认关闭卡
（阶段 6 契约 3.3、3.5）。

候选条件、重放、跳过的规则钉在 `tests/matters/test_item_closure.py`；这里只钉边界：路由挂上了、
鉴权、请求和返回的形状、错误码，以及卡片经接口出来之后拿它的内容能作答。全程临时库，数据虚构。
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
from src.api.routers import decisions as decisions_router
from src.api.routers.matters import get_matter_service
from src.api.schemas.decisions import DecisionListData

from tests.decisions.closure_flow import DAY_MS, MONDAY_10AM, Flow, la

TUESDAY_5PM = la(2026, 12, 15, 17)
ROUTE = "/api/matters/{matter_id}/item-closures"


@pytest.fixture
def env(tmp_path, monkeypatch):
    flow = Flow(tmp_path)
    settings = SimpleNamespace(sync_store_db_path=flow.db, custom_agents_enabled=True)
    # 聊天库指到一个不存在的文件：读模型把它当空库，不会去读真实的那个。
    monkeypatch.setenv("AI_CHAT_DB_PATH", str(tmp_path / "ai_chat.db"))
    monkeypatch.setattr(decisions_router, "time", SimpleNamespace(time=lambda: flow.now / 1000))
    overrides = {
        verify_cf_access: lambda: None,
        get_settings: lambda: settings,
        get_matter_service: lambda: flow.service,
    }
    app.dependency_overrides.update(overrides)
    with TestClient(app) as client:
        pid = flow.matter("供应商比价")
        yield SimpleNamespace(http=client, flow=flow, pid=pid)
    for dep in overrides:
        app.dependency_overrides.pop(dep, None)


def _settled(env, title: str = "把报价单发给财务") -> tuple[int, int]:
    item = env.flow.item(env.pid, title)
    return item, env.flow.settle(env.pid, item)


def _post(env, decision: str, items, *, pid: str | None = None, mutation: dict | None = None, **extra):
    body = {
        "decision": decision,
        "items": [{"item_id": item, "dispatch_id": dispatch} for item, dispatch in items],
        "mutation": mutation or {"source": "desktop_ui", "idempotency_key": env.flow.key("answer")},
        **extra,
    }
    return env.http.post(ROUTE.format(matter_id=pid or env.pid), json=body)


def test_route_is_registered_behind_cf_access():
    route = next(
        r
        for r in app.routes
        if getattr(r, "path", None) == ROUTE and "POST" in getattr(r, "methods", ())
    )
    assert verify_cf_access in [d.call for d in route.dependant.dependencies]
    assert route.response_model.__name__ == "SuccessEnvelope[MatterItemClosuresData]"
    # 只有这一个方法：没有读取、撤销或删除的出口。
    assert [r.methods for r in app.routes if getattr(r, "path", None) == ROUTE] == [{"POST"}]


def test_close_returns_the_contract_shape(env):
    item, dispatch = _settled(env)
    waiting = env.flow.item(env.pid, "订场地", status="waiting")
    waiting_dispatch = env.flow.settle(env.pid, waiting)

    response = _post(env, "close", [(item, dispatch), (waiting, waiting_dispatch)])

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "success" and body["error"] is None
    assert body["data"] == {
        "closed": [item],
        "declined": [],
        "skipped": [{"item_id": waiting, "code": "not_candidate"}],
        "version": env.flow.version(env.pid),
    }
    assert env.flow.get_item(env.pid, item)["status"] == "done"
    # 操作者由接口记成 user，来源取请求里的。
    event = env.flow.events(env.pid)[-1]
    assert (event["kind"], event["actor_kind"], event["source"]) == ("item_updated", "user", "desktop_ui")


def test_decline_returns_the_contract_shape(env):
    item, dispatch = _settled(env)
    version = env.flow.version(env.pid)

    response = _post(env, "decline", [(item, dispatch)])

    assert response.status_code == 200, response.text
    assert response.json()["data"] == {
        "closed": [],
        "declined": [item],
        "skipped": [],
        "version": version,
    }
    assert env.flow.get_item(env.pid, item)["status"] == "open"
    # 新的事件种类经时间线接口原样出来，载荷里有派发编号。
    timeline = env.http.get(f"/api/matters/{env.pid}/timeline").json()["data"]["items"]
    assert (timeline[0]["kind"], timeline[0]["item_id"]) == ("item_close_declined", item)
    assert timeline[0]["payload"]["dispatch_id"] == dispatch


def test_replay_with_a_new_idempotency_key_returns_the_same_result(env):
    item, dispatch = _settled(env)
    first = _post(env, "close", [(item, dispatch)])
    events = len(env.flow.events(env.pid))

    again = _post(env, "close", [(item, dispatch)])

    assert again.status_code == 200
    assert again.json()["data"] == first.json()["data"]
    assert len(env.flow.events(env.pid)) == events


def test_nothing_handled_is_409_invalid_state(env):
    item, dispatch = _settled(env)
    env.flow.tick()
    env.flow.patch_item(env.pid, item, {"title": "改过的标题"})

    response = _post(env, "close", [(item, dispatch)])

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "E_INVALID_STATE"
    assert env.flow.get_item(env.pid, item)["status"] == "open"


def test_ids_from_another_matter_cannot_close_anything(env):
    other = env.flow.matter("年会筹备")
    foreign = env.flow.item(other, "订酒店")
    foreign_dispatch = env.flow.settle(other, foreign)

    response = _post(env, "close", [(foreign, foreign_dispatch)])

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "E_INVALID_STATE"
    assert env.flow.get_item(other, foreign)["status"] == "open"


def test_unknown_matter_is_404(env):
    item, dispatch = _settled(env)

    response = _post(env, "close", [(item, dispatch)], pid="MAT-9999")

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "E_MATTER_NOT_FOUND"


@pytest.mark.parametrize(
    "items",
    [
        [],
        [(n, n) for n in range(1, 12)],
        [(1, 1), (1, 2)],
        [(0, 1)],
        [(1, 0)],
    ],
    ids=["empty", "eleven", "repeated-item", "item-id-zero", "dispatch-id-zero"],
)
def test_bad_items_are_invalid_arg(env, items):
    response = _post(env, "close", items)

    assert response.status_code in (400, 422)
    assert response.json()["error"]["code"] == "E_INVALID_ARG"


def test_ten_items_are_accepted_by_the_request_model(env):
    item, dispatch = _settled(env)
    filler = [(1000 + n, 1000 + n) for n in range(9)]

    response = _post(env, "close", [(item, dispatch), *filler])

    assert response.status_code == 200, response.text
    assert response.json()["data"]["closed"] == [item]
    assert len(response.json()["data"]["skipped"]) == 9


@pytest.mark.parametrize(
    "patch",
    [
        {"decision": "reopen"},
        {"decision": "undo"},
        # 请求里夹带别的字段：不能借这个接口改标题、改状态或指定完成时间。
        {"status": "canceled"},
        {"completed_at": 1},
        {"item_ids": [1]},
    ],
)
def test_request_takes_only_the_three_contract_fields(env, patch):
    item, dispatch = _settled(env)

    response = _post(env, patch.pop("decision", "close"), [(item, dispatch)], **patch)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "E_INVALID_ARG"
    assert env.flow.get_item(env.pid, item)["status"] == "open"


def test_item_refs_take_no_extra_fields(env):
    item, dispatch = _settled(env)

    response = env.http.post(
        ROUTE.format(matter_id=env.pid),
        json={
            "decision": "close",
            "items": [{"item_id": item, "dispatch_id": dispatch, "title": "顺手改个标题"}],
            "mutation": {"source": "desktop_ui", "idempotency_key": "k"},
        },
    )

    assert response.status_code == 422
    assert env.flow.get_item(env.pid, item)["title"] == "把报价单发给财务"


def test_mutation_envelope_is_required_and_expected_version_is_optional(env):
    item, dispatch = _settled(env)
    url = ROUTE.format(matter_id=env.pid)
    refs = [{"item_id": item, "dispatch_id": dispatch}]

    missing = env.http.post(url, json={"decision": "close", "items": refs})
    assert missing.status_code == 422

    mismatch = env.http.post(
        url,
        json={"decision": "close", "items": refs, "mutation": {"source": "desktop_ui", "idempotency_key": "a"}},
        headers={"Idempotency-Key": "b"},
    )
    assert mismatch.status_code == 409
    assert mismatch.json()["error"]["code"] == "E_IDEMPOTENCY_CONFLICT"
    assert env.flow.get_item(env.pid, item)["status"] == "open"

    ok = env.http.post(
        url,
        json={
            "decision": "close",
            "items": refs,
            "mutation": {
                "source": "desktop_ui",
                "idempotency_key": "c",
                "expected_version": env.flow.version(env.pid),
            },
        },
        headers={"Idempotency-Key": "c"},
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["data"]["closed"] == [item]


# ── 卡片经接口出来，再拿它的内容作答 ──────────────────────────────────────────


def test_close_card_from_decisions_can_be_answered_with_its_own_content(env):
    item = env.flow.item(env.pid, "把报价单发给财务")
    dispatch = env.flow.settle_at(env.pid, item, MONDAY_10AM)
    env.flow.now = TUESDAY_5PM

    response = env.http.get("/api/decisions?kind=close")

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    DecisionListData.model_validate(data)
    assert [s["source"] for s in data["sources"]][-1] == "closure"
    assert len(data["sources"]) == 7
    (card,) = data["items"]
    assert card["id"] == f"closure:{env.pid}:{dispatch}"
    assert set(card) >= {"review", "reminder", "answer", "approve", "start", "close"}
    assert card["close"] == {
        "items": [
            {
                "item_id": item,
                "item_title": "把报价单发给财务",
                "dispatch_id": dispatch,
                "seen_at_ms": MONDAY_10AM,
            }
        ]
    }
    via = card["answer_via"]
    assert (via["route"], via["matter_public_id"]) == ("matter_item_closure", env.pid)

    answered = _post(
        env,
        "close",
        [(e["item_id"], e["dispatch_id"]) for e in card["close"]["items"]],
        pid=via["matter_public_id"],
    )

    assert answered.status_code == 200, answered.text
    assert env.http.get("/api/decisions?kind=close").json()["data"]["items"] == []
    # 事项页的牌堆用 ?matter= 取，同样拿不到了。
    assert env.http.get(f"/api/decisions?matter={env.pid}").json()["data"]["items"] == []


def test_decisions_matter_filter_returns_the_close_card(env):
    item = env.flow.item(env.pid)
    dispatch = env.flow.settle_at(env.pid, item, MONDAY_10AM)
    env.flow.now = TUESDAY_5PM + DAY_MS

    data = env.http.get(f"/api/decisions?matter={env.pid}").json()["data"]

    assert [i["id"] for i in data["items"]] == [f"closure:{env.pid}:{dispatch}"]
    assert env.http.get("/api/decisions?matter=MAT-9999").json()["data"]["items"] == []


def test_decisions_still_rejects_unknown_kinds(env):
    response = env.http.get("/api/decisions?kind=close,closure")

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "E_INVALID_ARG"
