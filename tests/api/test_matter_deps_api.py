"""依赖接口三条和归属接口里的 `blocked_by`（阶段 3 契约 12.1、9.4）。

规则、闸门、事件钉在 `tests/matters/test_item_deps.py`；这里只钉边界：路由挂上了、鉴权、
请求和返回的形状、错误码、行动项的返回模型没有加 `blocked_by`。全程临时库，数据虚构。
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
from src.api.routers.matters import get_matter_service
from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.service import MatterService


@pytest.fixture
def env(tmp_path):
    path = str(tmp_path / "deps-api.db")
    SyncStore(path)
    settings = SimpleNamespace(sync_store_db_path=path)
    overrides = {
        verify_cf_access: lambda: None,
        get_settings: lambda: settings,
        get_matter_service: lambda: MatterService(MatterRepository(path)),
    }
    app.dependency_overrides.update(overrides)
    with TestClient(app) as client:
        service = MatterService(MatterRepository(path))
        pid = service.create_matter({"title": "年会筹备"}, idempotency_key="m", source="desktop_ui")[
            "matter"
        ]["public_id"]
        yield SimpleNamespace(http=client, service=service, pid=pid, n=iter(range(1, 1000)))
    for dep in overrides:
        app.dependency_overrides.pop(dep, None)


def _version(env) -> int:
    return int(env.service.get_matter(env.pid)["matter"]["version"])


def _mutation(env, **extra) -> dict:
    return {
        "source": "desktop_ui",
        "idempotency_key": f"k-{next(env.n)}",
        "expected_version": _version(env),
        **extra,
    }


def _item(env, title: str, kind: str = "action") -> int:
    return int(
        env.service.create_item(
            env.pid, {"kind": kind, "title": title}, expected_version=_version(env),
            idempotency_key=f"item-{next(env.n)}", source="desktop_ui",
        )["item"]["id"]
    )


def _add(env, item_id: int, depends_on: int, mutation: dict | None = None):
    return env.http.post(
        f"/api/matters/{env.pid}/item-deps",
        json={"item_id": item_id, "depends_on_item_id": depends_on, "mutation": mutation or _mutation(env)},
    )


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/api/matters/{matter_id}/item-deps"),
        ("POST", "/api/matters/{matter_id}/item-deps"),
        ("DELETE", "/api/matters/{matter_id}/item-deps/{dep_id}"),
    ],
)
def test_routes_are_registered_behind_cf_access(method, path):
    route = next(
        r
        for r in app.routes
        if getattr(r, "path", None) == path and method in getattr(r, "methods", ())
    )
    assert verify_cf_access in [d.call for d in route.dependant.dependencies]
    assert route.response_model.__name__.startswith("SuccessEnvelope[")


def test_add_list_remove(env):
    a, b = _item(env, "订场地"), _item(env, "定预算")

    added = _add(env, a, b)

    assert added.status_code == 201, added.text
    data = added.json()["data"]
    dep = data["dep"]
    assert {k: dep[k] for k in ("item_id", "depends_on_item_id", "depends_on_title", "depends_on_status")} == {
        "item_id": a, "depends_on_item_id": b, "depends_on_title": "定预算", "depends_on_status": "open",
    }
    assert data["version"] == _version(env) and len(data["event_ids"]) == 1

    listed = env.http.get(f"/api/matters/{env.pid}/item-deps")
    assert listed.status_code == 200
    items = listed.json()["data"]["items"]
    assert items == [dep]
    assert set(items[0]) == {
        "dep_id", "item_id", "depends_on_item_id", "depends_on_title", "depends_on_status", "created_at",
    }

    removed = env.http.request(
        "DELETE",
        f"/api/matters/{env.pid}/item-deps/{dep['dep_id']}",
        json={"mutation": _mutation(env)},
    )
    assert removed.status_code == 200, removed.text
    assert removed.json()["data"]["version"] == _version(env)
    assert env.http.get(f"/api/matters/{env.pid}/item-deps").json()["data"]["items"] == []


def test_writes_require_expected_version_like_item_writes(env):
    a, b = _item(env, "订场地"), _item(env, "定预算")
    mutation = _mutation(env)
    mutation.pop("expected_version")

    response = _add(env, a, b, mutation)

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "E_INVALID_ARG"


def test_stale_version_on_an_untouched_target_is_rebased(env):
    a, b = _item(env, "订场地"), _item(env, "定预算")
    stale = _mutation(env)
    _item(env, "别的行动项")

    assert _add(env, a, b, stale).status_code == 201


@pytest.mark.parametrize(
    ("case", "status", "code"),
    [
        ("self", 400, "E_INVALID_ARG"),
        ("note", 400, "E_INVALID_ARG"),
        ("missing", 404, "E_CHILD_NOT_FOUND"),
        ("cycle", 409, "E_DEP_CYCLE"),
    ],
)
def test_refusals_map_to_http(env, case, status, code):
    a, b = _item(env, "订场地"), _item(env, "定预算")
    if case == "self":
        pair = (a, a)
    elif case == "note":
        pair = (a, _item(env, "备注", kind="note"))
    elif case == "missing":
        pair = (a, 99_999)
    else:
        assert _add(env, a, b).status_code == 201
        pair = (b, a)

    response = _add(env, *pair)

    assert response.status_code == status, response.text
    assert response.json()["error"]["code"] == code


def test_unknown_dep_and_matter_are_404(env):
    gone = env.http.request(
        "DELETE", f"/api/matters/{env.pid}/item-deps/99999", json={"mutation": _mutation(env)}
    )
    assert gone.status_code == 404 and gone.json()["error"]["code"] == "E_CHILD_NOT_FOUND"
    missing = env.http.get("/api/matters/MAT-9999/item-deps")
    assert missing.status_code == 404 and missing.json()["error"]["code"] == "E_MATTER_NOT_FOUND"


def test_dispatch_route_returns_409_dep_blocked(env):
    a, b = _item(env, "订场地"), _item(env, "定预算")
    _add(env, a, b)

    response = env.http.post(
        f"/api/matters/{env.pid}/items/{a}/dispatch",
        json={"mutation": {"source": "desktop_ui", "idempotency_key": "d"}},
    )

    assert response.status_code == 409
    error = response.json()["error"]
    assert error["code"] == "E_DEP_BLOCKED"
    assert str(b) in error["message"] and "定预算" not in error["message"]


def test_owner_route_returns_blocked_by_and_no_dispatch(env):
    a, b = _item(env, "订场地"), _item(env, "定预算")
    _add(env, a, b)

    response = env.http.post(
        f"/api/matters/{env.pid}/items/{a}/owner",
        json={"owner": "agent", "mutation": {"source": "desktop_ui", "idempotency_key": "o"}},
    )

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["item"]["owner_kind"] == "agent"
    assert data["dispatch"] is None and data["dispatch_error_code"] is None
    assert data["blocked_by"] == [{"item_id": b, "title": "定预算", "status": "open"}]


def test_item_payloads_do_not_carry_blocked_by(env):
    """行动项投影被聊天工具和对外 MCP 工具共用，阻塞信息只从依赖接口和归属接口给（12.1）。"""
    a, b = _item(env, "订场地"), _item(env, "定预算")
    _add(env, a, b)

    items = env.http.get(f"/api/matters/{env.pid}/items").json()["data"]["items"]
    detail = env.service.get_matter(env.pid, include=("items",))

    for item in [*items, *detail["items"]]:
        assert "blocked_by" not in item
