"""`/api/assistant` 的建议出口和设置接口，以及行动项归属接口（阶段 2 契约 9.4、5.2）。

服务层的状态机、幂等和并发钉在 `tests/matters/test_matter_suggestions.py`；这里只钉边界：
路由挂上了、鉴权、请求和返回的形状、错误码、「稍后」的落点、设置的校验、归属的四种情形。
"""

from __future__ import annotations

import os
import sqlite3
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
from src.api.routers.assistant import get_suggestion_service
from src.api.routers.matters import get_matter_service
from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.service import MatterService
from src.matters.organize import refresh_organize_suggestions
from src.matters.suggestions import MatterSuggestionService
from src.proactive.clock import next_brief_at
from src.proactive.settings import DEFAULT_PROACTIVE_SETTINGS, load_proactive_settings


@pytest.fixture
def env(tmp_path):
    path = str(tmp_path / "assistant-api.db")
    SyncStore(path)
    settings = SimpleNamespace(sync_store_db_path=path)
    overrides = {
        verify_cf_access: lambda: None,
        get_settings: lambda: settings,
        get_matter_service: lambda: MatterService(MatterRepository(path)),
        get_suggestion_service: lambda: MatterSuggestionService(MatterRepository(path)),
    }
    app.dependency_overrides.update(overrides)
    with TestClient(app) as client:
        service = MatterSuggestionService(MatterRepository(path))
        matter = service.create_matter(
            {"title": "供应商比价"}, idempotency_key="seed", source="desktop_ui"
        )["matter"]
        yield SimpleNamespace(http=client, path=path, service=service, pid=matter["public_id"])
    for dep in overrides:
        app.dependency_overrides.pop(dep, None)


def _mutation(key: str = "k-1") -> dict:
    return {"source": "desktop_ui", "idempotency_key": key}


def _suggest(env, **overrides) -> int:
    values = {
        "kind": "task",
        "found_by": "triage",
        "source_kind": "email",
        "dedupe_key": f"thread:{time.time_ns()}",
        "title": "把报价单发给财务",
        "why": "供应商周三来信催报价",
        "matter_public_id": env.pid,
    }
    values.update(overrides)
    return int(env.service.create_or_merge_suggestion(**values)["suggestion"]["id"])


def _post(env, path: str, body: dict | None = None):
    return env.http.post(path, json=body if body is not None else {"mutation": _mutation()})


# ── 鉴权和挂载 ────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("POST", "/api/assistant/suggestions/{suggestion_id}/start"),
        ("POST", "/api/assistant/suggestions/{suggestion_id}/later"),
        ("POST", "/api/assistant/suggestions/{suggestion_id}/decline"),
        ("POST", "/api/assistant/suggestions/{suggestion_id}/organize"),
        ("POST", "/api/assistant/suggestions/{suggestion_id}/undo"),
        ("POST", "/api/assistant/item-drafts/{draft_id}/send"),
        ("POST", "/api/assistant/item-drafts/{draft_id}/undo"),
        ("POST", "/api/assistant/item-drafts/{draft_id}/settle"),
        ("POST", "/api/assistant/item-drafts/{draft_id}/drop"),
        ("GET", "/api/assistant/settings"),
        ("PUT", "/api/assistant/settings"),
        ("POST", "/api/matters/{matter_id}/items/{item_id}/owner"),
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


def test_routes_reject_unauthenticated_requests(env, monkeypatch):
    import src.api.auth as auth_mod

    app.dependency_overrides.pop(verify_cf_access, None)
    monkeypatch.setattr(auth_mod, "AUTH_DISABLED", False)
    item_id = _item(env)
    for method, path, body in [
        ("GET", "/api/assistant/settings", None),
        ("PUT", "/api/assistant/settings", {"paused": True}),
        ("POST", "/api/assistant/suggestions/1/start", {"owner": "me", "mutation": _mutation()}),
        ("POST", "/api/assistant/suggestions/1/later", {"mutation": _mutation()}),
        ("POST", "/api/assistant/suggestions/1/decline", {"mutation": _mutation()}),
        ("POST", "/api/assistant/suggestions/1/organize", {"mutation": _mutation()}),
        ("POST", "/api/assistant/suggestions/1/undo", {"mutation": _mutation()}),
        (
            "POST",
            f"/api/matters/{env.pid}/items/{item_id}/owner",
            {"owner": "agent", "mutation": _mutation()},
        ),
    ]:
        response = env.http.request(method, path, json=body)
        assert response.status_code in (401, 403), f"{method} {path}"
        assert response.json()["error"]["code"] == "E_AUTH_FAILED"
    assert load_proactive_settings(env.path)["paused"] is False
    assert _dispatches(env, item_id) == []


# ── 整理收集箱、撤销 ──────────────────────────────────────────────────────────


def _organize(env) -> int:
    for n in range(3):
        sid = _suggest(
            env, dedupe_key=f"topic:{n}", title=f"任务 {n}", matter_public_id=None,
            new_matter_title="客户培训",
        )
        assert _post(env, f"/api/assistant/suggestions/{sid}/start", {
            "owner": "me", "mutation": _mutation(),
        }).status_code == 200
    refresh_organize_suggestions(env.service)
    with sqlite3.connect(env.path) as conn:
        return int(conn.execute("SELECT id FROM matter_suggestion WHERE kind='organize'").fetchone()[0])


def test_organize_moves_the_tasks_into_a_new_matter_and_undo_moves_them_back(env):
    sid = _organize(env)
    data = _post(env, f"/api/assistant/suggestions/{sid}/organize").json()["data"]
    assert (data["suggestion"]["kind"], data["suggestion"]["state"]) == ("organize", "started")
    assert data["matter"]["title"] == "客户培训"
    assert data["suggestion"]["started_matter_public_id"] == data["matter"]["public_id"]
    assert len(env.service.list_items(data["matter"]["public_id"])) == 3

    assert _post(env, f"/api/assistant/suggestions/{sid}/undo").status_code == 200
    assert env.service.list_items(data["matter"]["public_id"]) == []


def test_organize_reports_tasks_that_cannot_move(env):
    sid = _organize(env)
    busy = _suggest(env, title="在做的", matter_public_id=None, new_matter_title="客户培训")
    _post(env, f"/api/assistant/suggestions/{busy}/start", {"owner": "agent", "mutation": _mutation()})
    response = _post(env, f"/api/assistant/suggestions/{sid}/organize")
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "E_ITEM_MOVE_BLOCKED"


def test_undo_needs_a_started_suggestion(env):
    response = _post(env, f"/api/assistant/suggestions/{_suggest(env)}/undo")
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "E_INVALID_STATE"
    assert _post(env, "/api/assistant/suggestions/999/undo").status_code == 404


# ── 开始 ──────────────────────────────────────────────────────────────────────


def test_start_me_creates_an_action_item_owned_by_me(env):
    sid = _suggest(env)

    response = _post(env, f"/api/assistant/suggestions/{sid}/start", {
        "owner": "me", "mutation": _mutation(),
    })

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert set(data) == {"suggestion", "matter", "item", "dispatch", "dispatch_error_code"}
    suggestion = data["suggestion"]
    assert suggestion["id"] == sid
    assert suggestion["state"] == "started"
    assert suggestion["started_owner"] == "me"
    assert suggestion["started_matter_public_id"] == env.pid
    assert suggestion["matter_public_id"] == env.pid
    assert suggestion["started_item_id"] == data["item"]["id"]
    assert suggestion["resolved_at_ms"] is not None
    assert set(suggestion) == {
        "id", "kind", "state", "found_by", "matter_public_id", "title", "why", "next_step",
        "new_matter_title", "urgency", "proposed_owner", "source_kind", "later_until_ms",
        "started_owner", "started_item_id", "started_matter_public_id", "started_dispatch_id",
        "resolved_at_ms", "created_at_ms", "updated_at_ms",
    }
    assert data["item"]["owner_kind"] == "user"
    assert data["item"]["found_by"] == "triage"
    assert data["matter"]["public_id"] == env.pid
    assert data["dispatch"] is None and data["dispatch_error_code"] is None


@pytest.mark.parametrize(
    ("autonomy", "profile"), [("proactive", "autonomous"), ("careful", "propose_only")]
)
def test_start_agent_dispatches_once_with_the_profile_of_the_autonomy_setting(
    env, autonomy, profile
):
    saved = env.http.put("/api/assistant/settings", json={"autonomy": autonomy})
    assert saved.status_code == 200
    sid = _suggest(env)

    first = _post(env, f"/api/assistant/suggestions/{sid}/start", {
        "owner": "agent", "mutation": _mutation("a"),
    })
    again = _post(env, f"/api/assistant/suggestions/{sid}/start", {
        "owner": "agent", "mutation": _mutation("b"),
    })

    assert first.status_code == 200, first.text
    data = first.json()["data"]
    assert data["item"]["owner_kind"] == "agent"
    assert data["dispatch"]["exec_profile"] == profile
    assert data["suggestion"]["started_dispatch_id"] == data["dispatch"]["id"]
    # 已经开始过的建议原样返回上一次的结果（契约 4.3 第 1 步）。
    assert again.status_code == 200
    assert again.json()["data"]["item"]["id"] == data["item"]["id"]
    assert again.json()["data"]["dispatch"]["id"] == data["dispatch"]["id"]


def test_start_matter_kind_creates_a_new_matter(env):
    sid = _suggest(env, kind="matter", matter_public_id=None, new_matter_title="年度审计准备")

    data = _post(env, f"/api/assistant/suggestions/{sid}/start", {
        "owner": "me", "mutation": _mutation(),
    }).json()["data"]

    assert data["matter"]["title"] == "年度审计准备"
    assert data["matter"]["public_id"] != env.pid
    assert data["suggestion"]["matter_public_id"] is None
    assert data["suggestion"]["started_matter_public_id"] == data["matter"]["public_id"]


def test_start_missing_suggestion_is_404(env):
    response = _post(env, "/api/assistant/suggestions/999/start", {
        "owner": "me", "mutation": _mutation(),
    })
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "E_NOT_FOUND"


def test_start_declined_suggestion_is_409(env):
    sid = _suggest(env)
    assert _post(env, f"/api/assistant/suggestions/{sid}/decline").status_code == 200

    response = _post(env, f"/api/assistant/suggestions/{sid}/start", {
        "owner": "me", "mutation": _mutation(),
    })
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "E_INVALID_STATE"


def test_start_on_an_archived_matter_is_409(env):
    sid = _suggest(env)
    version = env.service.get_matter(env.pid)["matter"]["version"]
    env.service.archive(
        env.pid, expected_version=version, idempotency_key="arch", source="desktop_ui"
    )

    response = _post(env, f"/api/assistant/suggestions/{sid}/start", {
        "owner": "me", "mutation": _mutation(),
    })
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "E_INVALID_STATE"


@pytest.mark.parametrize(
    "body",
    [
        {"owner": "someone", "mutation": _mutation()},
        {"owner": "me"},
        {"owner": "me", "mutation": _mutation(), "found_by": "triage"},
    ],
)
def test_start_rejects_bad_bodies(env, body):
    sid = _suggest(env)

    response = _post(env, f"/api/assistant/suggestions/{sid}/start", body)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "E_INVALID_ARG"
    with env.service.repository.connect() as conn:
        assert env.service.repository.get_suggestion(conn, sid)["state"] == "pending"


# ── 稍后 ──────────────────────────────────────────────────────────────────────


def test_later_lands_on_the_next_brief_time_from_settings(env):
    env.http.put("/api/assistant/settings", json={
        "timezone": "Asia/Tokyo", "brief_time": "07:15", "work_days": [1, 2, 3, 4, 5, 6, 7],
    })
    sid = _suggest(env)
    before_ms = int(time.time() * 1000)

    response = _post(env, f"/api/assistant/suggestions/{sid}/later")

    assert response.status_code == 200, response.text
    suggestion = response.json()["data"]["suggestion"]
    assert suggestion["state"] == "later"
    settings = load_proactive_settings(env.path)
    assert suggestion["later_until_ms"] == next_brief_at(before_ms, settings)
    # 用的是保存的设置，不是缺省值。
    assert suggestion["later_until_ms"] != next_brief_at(before_ms, DEFAULT_PROACTIVE_SETTINGS)
    assert response.json()["data"]["item"] is None


def test_later_missing_is_404_and_closed_is_409(env):
    assert _post(env, "/api/assistant/suggestions/999/later").status_code == 404
    sid = _suggest(env)
    _post(env, f"/api/assistant/suggestions/{sid}/decline")

    response = _post(env, f"/api/assistant/suggestions/{sid}/later")
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "E_INVALID_STATE"


def test_later_requires_the_mutation_envelope(env):
    sid = _suggest(env)
    response = env.http.post(f"/api/assistant/suggestions/{sid}/later", json={})
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "E_INVALID_ARG"


# ── 不需要 ────────────────────────────────────────────────────────────────────


def test_decline_marks_declined(env):
    sid = _suggest(env)

    response = _post(env, f"/api/assistant/suggestions/{sid}/decline")

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["suggestion"]["state"] == "declined"
    assert data["matter"] is None and data["item"] is None and data["dispatch"] is None


def test_decline_missing_is_404_and_started_is_409(env):
    assert _post(env, "/api/assistant/suggestions/999/decline").status_code == 404
    sid = _suggest(env)
    _post(env, f"/api/assistant/suggestions/{sid}/start", {"owner": "me", "mutation": _mutation()})

    response = _post(env, f"/api/assistant/suggestions/{sid}/decline")
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "E_INVALID_STATE"


# ── 设置 ──────────────────────────────────────────────────────────────────────


def test_get_settings_returns_the_defaults(env):
    response = env.http.get("/api/assistant/settings")

    assert response.status_code == 200
    assert response.json()["data"] == DEFAULT_PROACTIVE_SETTINGS


def test_put_settings_merges_a_partial_patch_and_returns_everything(env):
    response = env.http.put(
        "/api/assistant/settings", json={"paused": True, "daily_budget_usd": 7.5}
    )

    assert response.status_code == 200, response.text
    expected = {**DEFAULT_PROACTIVE_SETTINGS, "paused": True, "daily_budget_usd": 7.5}
    assert response.json()["data"] == expected
    assert env.http.get("/api/assistant/settings").json()["data"] == expected

    cleared = env.http.put("/api/assistant/settings", json={"timezone": "Asia/Tokyo"})
    assert cleared.json()["data"]["paused"] is True
    assert cleared.json()["data"]["timezone"] == "Asia/Tokyo"


@pytest.mark.parametrize(
    ("patch", "key"),
    [
        ({"surprise": 1}, "surprise"),
        ({"daily_budget_usd": 0.3}, "daily_budget_usd"),
        ({"paused": "true"}, "paused"),
        ({"check_in_interval_min": 45}, "check_in_interval_min"),
        ({"timezone": "Mars/Base"}, "timezone"),
        ({"work_start": "18:00", "work_end": "09:00"}, "work_end"),
        ({"quiet_start": "08:00"}, "quiet_start"),
    ],
)
def test_put_settings_rejects_unknown_keys_bad_values_and_cross_key_conflicts(env, patch, key):
    response = env.http.put("/api/assistant/settings", json=patch)

    assert response.status_code == 400
    error = response.json()["error"]
    assert error["code"] == "E_INVALID_ARG"
    assert error["message"].startswith(f"{key}:")
    # 没有写入任何一项。
    assert env.http.get("/api/assistant/settings").json()["data"] == DEFAULT_PROACTIVE_SETTINGS


def test_put_settings_body_must_be_an_object(env):
    response = env.http.put("/api/assistant/settings", json=[1, 2])
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "E_INVALID_ARG"


# ── 归属 ──────────────────────────────────────────────────────────────────────


def _item(env, *, kind: str = "action", status: str | None = None) -> int:
    version = env.service.get_matter(env.pid)["matter"]["version"]
    data = {"kind": kind, "title": "回签补充协议"}
    if status:
        data["status"] = status
    return int(
        env.service.create_item(
            env.pid, data, expected_version=version,
            idempotency_key=f"item-{time.time_ns()}", source="desktop_ui",
        )["item"]["id"]
    )


def _owner(env, item_id: int, owner: str, key: str = "o-1", pid: str | None = None):
    return env.http.post(
        f"/api/matters/{pid or env.pid}/items/{item_id}/owner",
        json={"owner": owner, "mutation": _mutation(key)},
    )


def _dispatches(env, item_id: int) -> list[dict]:
    return env.service.list_dispatches(env.pid, item_id=item_id)


def test_owner_me_only_changes_the_label(env):
    item_id = _item(env)

    response = _owner(env, item_id, "me")

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["item"]["owner_kind"] == "user"
    assert data["dispatch"] is None and data["dispatch_error_code"] is None
    assert _dispatches(env, item_id) == []


def test_owner_agent_dispatches_once_with_the_default_profile(env):
    item_id = _item(env)

    response = _owner(env, item_id, "agent")

    assert response.status_code == 200, response.text
    data = response.json()["data"]
    assert data["item"]["owner_kind"] == "agent"
    assert data["dispatch"]["state"] == "queued"
    assert data["dispatch"]["exec_profile"] == "autonomous"
    assert data["dispatch_error_code"] is None
    assert data["version"] == env.service.get_matter(env.pid)["matter"]["version"]
    assert [d["id"] for d in _dispatches(env, item_id)] == [data["dispatch"]["id"]]

    # 同一个键重试：不改第二次，也不再派。
    retried = _owner(env, item_id, "agent")
    assert retried.status_code == 200
    assert retried.json()["data"]["dispatch"]["id"] == data["dispatch"]["id"]
    assert len(_dispatches(env, item_id)) == 1


def test_owner_agent_with_an_active_dispatch_returns_it_and_back_to_me_keeps_it(env):
    item_id = _item(env)
    active = env.service.dispatch_item(
        env.pid, item_id, idempotency_key="manual-dispatch", source="desktop_ui"
    )["dispatch"]

    to_agent = _owner(env, item_id, "agent", key="o-agent")
    back = _owner(env, item_id, "me", key="o-me")

    assert to_agent.status_code == 200, to_agent.text
    assert to_agent.json()["data"]["dispatch"]["id"] == active["id"]
    # 没有再派一次：不是派了之后撞 E_DISPATCH_ACTIVE 被收进错误码。
    assert to_agent.json()["data"]["dispatch_error_code"] is None
    assert len(_dispatches(env, item_id)) == 1
    assert back.status_code == 200
    assert back.json()["data"]["item"]["owner_kind"] == "user"
    # 拿回来不取消正在跑的派发（契约 5.2）。
    assert [(d["id"], d["state"]) for d in _dispatches(env, item_id)] == [(active["id"], "queued")]


@pytest.mark.parametrize("status", ["done", "canceled"])
def test_owner_agent_on_a_finished_item_is_409_and_changes_nothing(env, status):
    item_id = _item(env, status=status)

    response = _owner(env, item_id, "agent")

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "E_INVALID_STATE"
    item = next(i for i in env.service.list_items(env.pid) if i["id"] == item_id)
    assert item["owner_kind"] is None
    assert _dispatches(env, item_id) == []
    # 已结束的行动项改成「我的」照常可以。
    assert _owner(env, item_id, "me", key="o-me").status_code == 200


@pytest.mark.parametrize("owner", ["me", "agent"])
def test_owner_on_a_non_action_item_is_400(env, owner):
    item_id = _item(env, kind="note")

    response = _owner(env, item_id, owner)

    assert response.status_code == 400
    assert response.json()["error"]["code"] == "E_INVALID_ARG"
    assert _dispatches(env, item_id) == []


def test_owner_missing_matter_or_item_is_404(env):
    item_id = _item(env)

    missing_matter = _owner(env, item_id, "agent", pid="MAT-9999")
    missing_item = _owner(env, 99999, "agent")

    assert missing_matter.status_code == 404
    assert missing_matter.json()["error"]["code"] == "E_MATTER_NOT_FOUND"
    assert missing_item.status_code == 404
    assert missing_item.json()["error"]["code"] == "E_CHILD_NOT_FOUND"


def test_owner_rejects_unknown_owner_and_found_by(env):
    item_id = _item(env)
    for body in (
        {"owner": "someone", "mutation": _mutation()},
        {"owner": "me", "found_by": "triage", "mutation": _mutation()},
    ):
        response = env.http.post(f"/api/matters/{env.pid}/items/{item_id}/owner", json=body)
        assert response.status_code == 422
        assert response.json()["error"]["code"] == "E_INVALID_ARG"


# ── 写好的回信 ────────────────────────────────────────────────────────────────


def _draft(env) -> int:
    """一份等发送的回信，直接写表：怎么写出来的钉在 `tests/matters/test_item_reply_draft.py`。"""
    item_id = _item(env)
    with sqlite3.connect(env.path) as conn:
        conn.execute(
            "INSERT INTO email_metadata (internal_id, message_id, subject, sender, date_received, "
            "mailbox) VALUES (7, '<7@example.test>', '报价', 'Amy <amy@example.test>', "
            "'2027-01-18T07:00:00+00:00', '收件箱')"
        )
        return int(
            conn.execute(
                "INSERT INTO matter_item_draft (matter_id, item_id, channel, source_ref, to_json, "
                "cc_json, subject, body, state, created_at, updated_at) VALUES "
                "((SELECT matter_id FROM matter_item WHERE id=?), ?, 'email', 'email:7', "
                "'[\"amy@example.test\"]', '[]', 'Re: 报价', '可以。', 'ready', 1, 1)",
                (item_id, item_id),
            ).lastrowid
        )


def test_item_draft_send_undo_settle_and_drop(env):
    draft_id = _draft(env)
    base = f"/api/assistant/item-drafts/{draft_id}"
    sent = _post(env, f"{base}/send", {"body": "可以，周三见。", "mutation": _mutation()})
    assert sent.status_code == 200
    assert sent.json()["data"] == {
        "id": draft_id, "state": "sending", "error_code": None, "error_message": None,
        "undo_ms": 10_000,
    }
    again = _post(env, f"{base}/send")
    assert again.status_code == 409
    assert again.json()["data"] == {"reason": "sending"}
    assert _post(env, f"{base}/settle").json()["data"]["state"] == "sending"
    assert _post(env, f"{base}/undo").json()["data"]["state"] == "ready"
    assert _post(env, f"{base}/drop").json()["data"]["state"] == "dropped"
    assert _post(env, f"{base}/send").json()["data"] == {"reason": "gone"}


def test_item_draft_errors(env):
    draft_id = _draft(env)
    base = f"/api/assistant/item-drafts/{draft_id}"
    assert _post(env, f"{base}/send", {"body": "  ", "mutation": _mutation()}).status_code == 400
    assert _post(env, f"{base}/send", {"to": "x@example.test", "mutation": _mutation()}).status_code == 422
    assert _post(env, "/api/assistant/item-drafts/999/send").status_code == 404
