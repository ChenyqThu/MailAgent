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

from src.api.app import app
from src.api.auth import verify_cf_access
from src.api.deps import get_settings
from src.api.routers.matters import get_matter_service
from src.mail.sync_store import SyncStore
from src.matters.repository import MatterRepository
from src.matters.run_service import MatterRunService
from src.matters.service import MatterService


@pytest.fixture
def client(tmp_path):
    path = tmp_path / "sync.db"
    SyncStore(str(path))
    settings = SimpleNamespace(sync_store_db_path=str(path))
    app.dependency_overrides[verify_cf_access] = lambda: None
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_matter_service] = lambda: MatterService(
        MatterRepository(path)
    )
    with TestClient(app) as test_client:
        yield test_client, settings
    app.dependency_overrides.clear()


def _mutation(key: str, version: int | None = None):
    payload = {"source": "desktop_ui", "idempotency_key": key}
    if version is not None:
        payload["expected_version"] = version
    return payload


def test_matter_rest_smoke(client):
    http, _ = client
    created = http.post(
        "/api/matters",
        json={"title": "API Matter", "mutation": _mutation("create")},
    )
    assert created.status_code == 201
    matter = created.json()["data"]["matter"]

    listed = http.get("/api/matters")
    assert listed.status_code == 200
    assert listed.json()["data"]["items"][0]["public_id"] == matter["public_id"]

    detail = http.get(
        f"/api/matters/{matter['public_id']}?include=items,timeline,updates"
    )
    assert detail.status_code == 200

    patched = http.patch(
        f"/api/matters/{matter['public_id']}",
        json={"status": "active", "mutation": _mutation("patch", matter["version"])},
    )
    assert patched.status_code == 200
    version = patched.json()["data"]["version"]

    trashed = http.post(
        f"/api/matters/{matter['public_id']}/trash",
        json={"mutation": _mutation("trash", version)},
    )
    assert trashed.status_code == 200
    version = trashed.json()["data"]["version"]

    restored = http.post(
        f"/api/matters/{matter['public_id']}/restore",
        json={"mutation": _mutation("restore", version)},
    )
    assert restored.status_code == 200
    assert restored.json()["data"]["matter"]["deleted_at"] is None


def test_version_conflict_error_shape(client):
    http, _ = client
    matter = http.post(
        "/api/matters", json={"title": "Conflict", "mutation": _mutation("c")}
    ).json()["data"]["matter"]
    http.patch(
        f"/api/matters/{matter['public_id']}",
        json={"title": "first", "mutation": _mutation("p1", 1)},
    )
    response = http.patch(
        f"/api/matters/{matter['public_id']}",
        json={"title": "second", "mutation": _mutation("p2", 1)},
    )
    payload = response.json()
    assert response.status_code == 409
    assert payload["status"] == "error"
    assert payload["data"] is None
    assert payload["error"]["code"] == "E_VERSION_CONFLICT"
    assert payload["error"]["hint"]


def test_p2_resource_stakeholder_relation_lookup_and_search_api(client):
    http, _ = client
    first = http.post(
        "/api/matters", json={"title": "Searchable Alpha", "mutation": _mutation("p2-first")}
    ).json()["data"]
    second = http.post(
        "/api/matters", json={"title": "Target", "mutation": _mutation("p2-second")}
    ).json()["data"]
    public_id = first["matter"]["public_id"]

    linked_response = http.post(
        f"/api/matters/{public_id}/resources",
        json={
            "provider": "mailagent",
            "external_key": "email:77",
            "kind": "email",
            "mutation": _mutation("p2-resource", first["version"]),
        },
    )
    assert linked_response.status_code == 201
    linked = linked_response.json()["data"]
    resource_id = linked["resources"][0]["resource"]["id"]

    lookup = http.get(
        "/api/matters/links/by-resource?provider=mailagent&keys=email:77"
    )
    assert lookup.status_code == 200
    assert lookup.json()["data"]["results"]["email:77"][0]["resource_id"] == resource_id

    stakeholder = http.post(
        f"/api/matters/{public_id}/stakeholders",
        json={
            "display_name": "Needle Person",
            "email": "person@example.com",
            "mutation": _mutation("p2-stakeholder", linked["version"]),
        },
    )
    assert stakeholder.status_code == 201
    stakeholder_data = stakeholder.json()["data"]

    relation = http.post(
        f"/api/matters/{public_id}/relations",
        json={
            "target_public_id": second["matter"]["public_id"],
            "relation_type": "related_to",
            "mutation": _mutation("p2-relation", stakeholder_data["version"]),
        },
    )
    assert relation.status_code == 201
    assert len(http.get(f"/api/matters/{public_id}/relations").json()["data"]["items"]) == 1

    search = http.get("/api/matters?q=Needle")
    assert search.status_code == 200
    hit = search.json()["data"]["items"][0]
    assert hit["public_id"] == public_id
    assert "stakeholders" in hit["matched_fields"]


def test_bulk_resource_suggestion_endpoint(client):
    """整批口的 REST 面：一次版本推进 + 混入非法 id 不整批失败 + 值域由 schema 挡住。"""
    http, _ = client
    created = http.post(
        "/api/matters", json={"title": "Bulk API", "mutation": _mutation("bulk-create")}
    ).json()["data"]
    public_id = created["matter"]["public_id"]

    version = created["version"]
    resource_ids = []
    for index in (91, 92, 93):
        linked = http.post(
            f"/api/matters/{public_id}/resources",
            json={
                "provider": "mailagent",
                "external_key": f"email:{index}",
                "kind": "email",
                "mutation": _mutation(f"bulk-link-{index}", version),
            },
        ).json()["data"]
        resource_ids.append(linked["resources"][0]["resource"]["id"])
        version = linked["version"]

    response = http.post(
        f"/api/matters/{public_id}/resource-suggestions/bulk",
        json={
            "action": "confirm",
            "resource_ids": [*resource_ids[:2], 424_242],
            "mutation": _mutation("bulk-confirm", version),
        },
    )
    assert response.status_code == 200
    data = response.json()["data"]
    assert data["counts"] == {"applied": 2, "skipped": 1}
    assert data["skipped"] == [{"resource_id": 424_242, "reason": "not_linked"}]
    assert data["version"] == version + 1

    # 还有一条没处置 ⇒ 这一批真要落库 ⇒ 旧版本号必须 409（对照：整批都无事可做时不校验
    # 版本，见 test_matter_suggestion_bulk.py::test_bulk_with_nothing_applicable_keeps_the_version）。
    stale = http.post(
        f"/api/matters/{public_id}/resource-suggestions/bulk",
        json={
            "action": "reject",
            "resource_ids": resource_ids[2:],
            "mutation": _mutation("bulk-stale", version),
        },
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "E_VERSION_CONFLICT"

    bad_action = http.post(
        f"/api/matters/{public_id}/resource-suggestions/bulk",
        json={
            "action": "delete",
            "resource_ids": resource_ids,
            "mutation": _mutation("bulk-bad", data["version"]),
        },
    )
    assert bad_action.status_code == 422

    empty = http.post(
        f"/api/matters/{public_id}/resource-suggestions/bulk",
        json={
            "action": "confirm",
            "resource_ids": [],
            "mutation": _mutation("bulk-empty", data["version"]),
        },
    )
    assert empty.status_code == 422


def test_list_projects_bounded_stakeholder_summary_in_one_batch(client):
    """清单端点的头像组投影（design `list.jsx` 行 2 的 AvatarStack）。

    钉三件事：① 等待中的干系人排在前（与 context_snapshot 同口径）② 预览有界、
    `stakeholder_count` 仍是**总数**，UI 才能显示 `+N` ③ 没有干系人的事项也带这两个键
    （缺键与「零干系人」在前端是两种渲染，不能靠 undefined 兜）。
    """
    http, _ = client
    created = http.post(
        "/api/matters", json={"title": "Avatars", "mutation": _mutation("stk-create")}
    ).json()["data"]
    public_id = created["matter"]["public_id"]
    version = created["version"]
    empty = http.post(
        "/api/matters", json={"title": "No people", "mutation": _mutation("stk-empty")}
    ).json()["data"]

    # 8 个 > preview_limit(6)，其中最后一个才是「正在等他」——它必须被排到预览首位。
    for index in range(8):
        response = http.post(
            f"/api/matters/{public_id}/stakeholders",
            json={
                "display_name": f"Person {index}",
                "email": f"person{index}@example.com",
                "is_waiting_on": index == 7,
                "mutation": _mutation(f"stk-{index}", version),
            },
        )
        assert response.status_code == 201
        version = response.json()["data"]["version"]

    items = http.get("/api/matters").json()["data"]["items"]
    by_id = {item["public_id"]: item for item in items}

    row = by_id[public_id]
    assert row["stakeholder_count"] == 8
    assert len(row["stakeholder_summary"]) == 6
    assert row["stakeholder_summary"][0] == {
        "display_name": "Person 7",
        "email_normalized": "person7@example.com",
        "is_waiting_on": True,
    }
    assert [person["display_name"] for person in row["stakeholder_summary"][1:]] == [
        f"Person {index}" for index in range(5)
    ]

    blank = by_id[empty["matter"]["public_id"]]
    assert blank["stakeholder_summary"] == []
    assert blank["stakeholder_count"] == 0


def test_list_projects_next_action_in_one_batch(client):
    """清单端点的「下一步」投影（design `list.jsx` 行 2）。

    钉四件事：① 优先级 action(open/in_progress) > action(waiting) > blocker
    ② 同档取 `position, id` 靠前的那条 ③ 三档都没有 ⇒ `next_action` 为 None（状态派生
    的 monitoring/done/missing 留给前端单源）④ 一次列表调用就把整页算完（不按行发请求）。
    """
    http, _ = client

    def make(title: str, key: str) -> tuple[str, int]:
        payload = http.post(
            "/api/matters", json={"title": title, "mutation": _mutation(key)}
        ).json()["data"]
        return payload["matter"]["public_id"], payload["version"]

    def add_item(public_id: str, version: int, key: str, **item: object) -> int:
        response = http.post(
            f"/api/matters/{public_id}/items",
            json={**item, "mutation": _mutation(key, version)},
        )
        assert response.status_code == 201, response.text
        return int(response.json()["data"]["version"])

    # ① 三档同时在场 —— 必须挑出可执行的那条，而不是排在更前面的 blocker。
    mixed, version = make("Mixed", "na-mixed")
    version = add_item(mixed, version, "na-mixed-blk", kind="blocker", title="Blocked", position=0)
    version = add_item(
        mixed, version, "na-mixed-wait", kind="action", title="Waiting", status="waiting", position=1
    )
    version = add_item(
        mixed,
        version,
        "na-mixed-ready",
        kind="action",
        title="Ready",
        status="in_progress",
        position=2,
        due_at=1_800_000_000_000,
    )

    # ② 同档两条 —— 取 position 靠前的。
    ordered, version = make("Ordered", "na-ordered")
    version = add_item(
        ordered, version, "na-ordered-b", kind="action", title="Second", status="open", position=5
    )
    version = add_item(
        ordered, version, "na-ordered-a", kind="action", title="First", status="open", position=1
    )

    # 等待档只在没有可执行 action 时才出头。
    waiting, version = make("Waiting", "na-waiting")
    version = add_item(
        waiting, version, "na-waiting-done", kind="action", title="Done", status="done", position=0
    )
    version = add_item(
        waiting, version, "na-waiting-w", kind="action", title="Ping Bob", status="waiting", position=1
    )

    # ③ 只有 note ⇒ 三档都不命中。
    barren, version = make("Barren", "na-barren")
    version = add_item(barren, version, "na-barren-note", kind="note", title="FYI")

    by_id = {item["public_id"]: item for item in http.get("/api/matters").json()["data"]["items"]}
    assert by_id[mixed]["next_action"] == {
        "kind": "action",
        "title": "Ready",
        "due_at": 1_800_000_000_000,
    }
    assert by_id[ordered]["next_action"]["title"] == "First"
    assert by_id[waiting]["next_action"] == {
        "kind": "waiting",
        "title": "Ping Bob",
        "due_at": None,
    }
    assert by_id[barren]["next_action"] is None


def test_next_action_falls_back_to_blocker_and_skips_deleted(client):
    """blocker 是最后一档；软删的条目不参与（清单不能拿删掉的行当下一步）。"""
    http, _ = client
    created = http.post(
        "/api/matters", json={"title": "Blocked", "mutation": _mutation("na-blk")}
    ).json()["data"]
    public_id = created["matter"]["public_id"]
    version = created["version"]

    action = http.post(
        f"/api/matters/{public_id}/items",
        json={
            "kind": "action",
            "title": "Doomed",
            "status": "open",
            "position": 0,
            "mutation": _mutation("na-blk-act", version),
        },
    ).json()["data"]
    version = action["version"]
    blocker = http.post(
        f"/api/matters/{public_id}/items",
        json={
            "kind": "blocker",
            "title": "Legal review",
            "position": 1,
            "mutation": _mutation("na-blk-blk", version),
        },
    )
    assert blocker.status_code == 201
    version = blocker.json()["data"]["version"]

    listed = http.get("/api/matters").json()["data"]["items"]
    assert next(row for row in listed if row["public_id"] == public_id)["next_action"]["kind"] == (
        "action"
    )

    item_id = action["item"]["id"]
    removed = http.request(
        "DELETE",
        f"/api/matters/{public_id}/items/{item_id}",
        json={"mutation": _mutation("na-blk-del", version)},
    )
    assert removed.status_code == 200, removed.text

    listed = http.get("/api/matters").json()["data"]["items"]
    assert next(row for row in listed if row["public_id"] == public_id)["next_action"] == {
        "kind": "blocker",
        "title": "Legal review",
        "due_at": None,
    }


def test_patch_accepts_priority_and_goal_checks_over_the_wire(client):
    """0813 轮 3：详情页改优先级 / 存完成标志走的是 REST，而 DTO 白名单漏了这两个字段
    ⇒ 422 extra_forbidden。goal_checks 的既有用例全在 service 层直调（见
    test_matter_goal_checks.py），一条都碰不到 wire —— 这正是漏抄能瞒过整套测试的原因。"""
    http, _ = client
    created = http.post(
        "/api/matters",
        json={"title": "Wire patch", "mutation": _mutation("wp-create")},
    )
    assert created.status_code == 201
    matter = created.json()["data"]["matter"]
    public_id = matter["public_id"]

    patched = http.patch(
        f"/api/matters/{public_id}",
        json={
            "priority": "p0",
            "goal_checks": [
                {"t": "合同已签署", "done": False},
                {"t": "款项已到账", "done": True},
            ],
            "mutation": _mutation("wp-patch", matter["version"]),
        },
    )
    assert patched.status_code == 200, patched.text
    after = patched.json()["data"]["matter"]
    assert after["priority"] == "p0"
    assert after["goal_checks"] == [
        {"t": "合同已签署", "done": False},
        {"t": "款项已到账", "done": True},
    ]

    # 真落库（不是只在响应里回声）。
    reread = http.get(f"/api/matters/{public_id}").json()["data"]["matter"]
    assert reread["priority"] == "p0"
    assert [row["t"] for row in reread["goal_checks"]] == ["合同已签署", "款项已到账"]


def test_create_accepts_goal_checks_over_the_wire(client):
    """0813 轮 3 O2：goal_checks 进创建面 —— gateway matter_create 与 REST create 都能带
    「完成标志」落库（D7 微调：create 时 agent 可写，update 面仍 user-only 不动）。"""
    http, _ = client
    created = http.post(
        "/api/matters",
        json={
            "title": "Wire create",
            "background": "Apollo 一期已过评审，进入交付",
            "goal": "把 Apollo 一期交付推进到验收通过",
            "goal_checks": [
                {"t": "验收报告签字", "done": False},
                {"t": "尾款到账"},
            ],
            "mutation": _mutation("wc-create"),
        },
    )
    assert created.status_code == 201, created.text
    matter = created.json()["data"]["matter"]
    assert matter["goal_checks"] == [
        {"t": "验收报告签字", "done": False},
        {"t": "尾款到账", "done": False},
    ]

    # 真落库（不是只在响应里回声）。
    reread = http.get(f"/api/matters/{matter['public_id']}").json()["data"]["matter"]
    assert reread["goal_checks"] == matter["goal_checks"]

    # 值域仍归 service 的 normalize_goal_checks（400 E_INVALID_ARG），DTO 不抄第二份。
    bad = http.post(
        "/api/matters",
        json={
            "title": "Wire create bad",
            "goal_checks": [{"t": "x" * 500}],
            "mutation": _mutation("wc-create-bad"),
        },
    )
    assert bad.status_code == 400, bad.text


def test_background_and_goal_are_two_independent_columns_over_the_wire(client):
    """v61 —— 线上契约就是两个字段：各自能单独 PATCH，改一个不动另一个。

    🔴 这条钉的是**破坏性变更本身**：老的 `description` 键必须被 DTO 拒（422），
    否则升级后的老客户端会以为自己写成功了、实际什么都没落库。
    """
    http, _ = client
    created = http.post(
        "/api/matters",
        json={
            "title": "Two columns",
            "background": "原来的背景",
            "goal": "原来的目标",
            "mutation": _mutation("two-col"),
        },
    )
    assert created.status_code == 201, created.text
    matter = created.json()["data"]["matter"]
    public_id = matter["public_id"]
    assert (matter["background"], matter["goal"]) == ("原来的背景", "原来的目标")

    patched = http.patch(
        f"/api/matters/{public_id}",
        json={"goal": "改过的目标", "mutation": _mutation("two-col-p", matter["version"])},
    )
    assert patched.status_code == 200, patched.text
    after = http.get(f"/api/matters/{public_id}").json()["data"]["matter"]
    assert after["goal"] == "改过的目标"
    assert after["background"] == "原来的背景"

    # 退役的老键：DTO extra=forbid ⇒ 422，不是「收下了但没人读」。
    stale = http.patch(
        f"/api/matters/{public_id}",
        json={
            "description": "老客户端",
            "mutation": _mutation("two-col-legacy", after["version"]),
        },
    )
    assert stale.status_code == 422, stale.text


def test_patch_still_rejects_fields_the_service_does_not_consume(client):
    """白名单放宽两个字段 ≠ 变成自由字典：DTO 仍 extra=forbid（422），值域仍归 service（400）。"""
    http, _ = client
    matter = http.post(
        "/api/matters",
        json={"title": "Wire patch guard", "mutation": _mutation("wpg-create")},
    ).json()["data"]["matter"]

    unknown = http.patch(
        f"/api/matters/{matter['public_id']}",
        json={"totally_unknown": 1, "mutation": _mutation("wpg-unknown", matter["version"])},
    )
    assert unknown.status_code == 422
    assert "Extra inputs are not permitted" in unknown.json()["error"]["message"]

    bad_priority = http.patch(
        f"/api/matters/{matter['public_id']}",
        json={"priority": "p9", "mutation": _mutation("wpg-prio", matter["version"])},
    )
    assert bad_priority.status_code == 400, bad_priority.text
    assert bad_priority.json()["error"]["code"] == "E_INVALID_ARG"

    # goal_checks 的两层分工（有意，不是漏）：元素形状由 DTO 判（422），值域/条数由
    # normalize_goal_checks 单判（400）—— 两侧 code 都是 E_INVALID_ARG，DTO 只是更窄。
    bad_goal_shape = http.patch(
        f"/api/matters/{matter['public_id']}",
        json={"goal_checks": ["not an object"], "mutation": _mutation("wpg-goal", matter["version"])},
    )
    assert bad_goal_shape.status_code == 422, bad_goal_shape.text
    assert bad_goal_shape.json()["error"]["code"] == "E_INVALID_ARG"

    bad_goal_value = http.patch(
        f"/api/matters/{matter['public_id']}",
        json={
            "goal_checks": [{"t": "x" * 500, "done": False}],
            "mutation": _mutation("wpg-goal-len", matter["version"]),
        },
    )
    assert bad_goal_value.status_code == 400, bad_goal_value.text
    assert bad_goal_value.json()["error"]["code"] == "E_INVALID_ARG"


def test_reorder_stakeholders_http_roundtrip_and_persists_order(client):
    """P1-7: PUT /stakeholders/order returns reordered IDs (list[int]) and persists order."""
    http, _ = client
    created = http.post(
        "/api/matters",
        json={"title": "Stakeholder Reorder", "mutation": _mutation("sr-create")},
    )
    assert created.status_code == 201, created.text
    matter = created.json()["data"]["matter"]
    public_id = matter["public_id"]
    version = matter["version"]

    first = http.post(
        f"/api/matters/{public_id}/stakeholders",
        json={"display_name": "First", "person_key": "first@test", "mutation": _mutation("sr-1", version)},
    )
    assert first.status_code == 201, first.text
    s1_id = first.json()["data"]["stakeholder"]["id"]
    version = first.json()["data"]["version"]

    second = http.post(
        f"/api/matters/{public_id}/stakeholders",
        json={"display_name": "Second", "person_key": "second@test", "mutation": _mutation("sr-2", version)},
    )
    assert second.status_code == 201, second.text
    s2_id = second.json()["data"]["stakeholder"]["id"]
    version = second.json()["data"]["version"]

    reordered = http.put(
        f"/api/matters/{public_id}/stakeholders/order",
        json={
            "items": [
                {"id": s2_id, "sort_order": 0},
                {"id": s1_id, "sort_order": 1},
            ],
            "mutation": _mutation("sr-order", version),
        },
    )
    assert reordered.status_code == 200, reordered.text
    assert reordered.json()["data"]["reordered"] == [s2_id, s1_id]

    listed = http.get(f"/api/matters/{public_id}/stakeholders")
    assert listed.status_code == 200, listed.text
    assert [row["id"] for row in listed.json()["data"]["items"]] == [s2_id, s1_id]


def test_legacy_string_waiting_context_normalizes_on_list_and_detail(client):
    """Historical DB rows with JSON-encoded plain string waiting_context must not 500."""
    http, settings = client
    m1 = http.post(
        "/api/matters",
        json={"title": "Legacy Waiting String", "mutation": _mutation("wc-str")},
    ).json()["data"]["matter"]
    m2 = http.post(
        "/api/matters",
        json={"title": "Legacy Waiting Blank", "mutation": _mutation("wc-blank")},
    ).json()["data"]["matter"]

    with sqlite3.connect(settings.sync_store_db_path) as conn:
        conn.execute(
            "UPDATE matter SET waiting_context_json = ? WHERE public_id = ?",
            (json.dumps("等 Lucien 确认", ensure_ascii=False), m1["public_id"]),
        )
        conn.execute(
            "UPDATE matter SET waiting_context_json = ? WHERE public_id = ?",
            (json.dumps("   "), m2["public_id"]),
        )
        conn.commit()

    listed = http.get("/api/matters")
    assert listed.status_code == 200, listed.text
    by_id = {item["public_id"]: item for item in listed.json()["data"]["items"]}
    assert by_id[m1["public_id"]]["waiting_context"] == {"note": "等 Lucien 确认"}
    assert by_id[m2["public_id"]]["waiting_context"] is None

    detail = http.get(f"/api/matters/{m1['public_id']}")
    assert detail.status_code == 200, detail.text
    assert detail.json()["data"]["matter"]["waiting_context"] == {"note": "等 Lucien 确认"}


def test_proposal_accept_string_waiting_context_normalizes_to_note_dict(client):
    """Agent field proposals carrying a plain-string waiting_context normalize to {note}."""
    http, settings = client
    created = http.post(
        "/api/matters",
        json={"title": "Proposal Waiting", "mutation": _mutation("pw-create")},
    ).json()["data"]
    public_id = created["matter"]["public_id"]

    run_service = MatterRunService(MatterRepository(settings.sync_store_db_path))
    run = run_service.enqueue_run(
        public_id,
        expected_version=created["version"],
        idempotency_key="pw-run",
        source="desktop_ui",
    )["run"]
    assert run_service.mark_started(run["id"]) == "started"
    proposal = run_service.propose_update(
        public_id,
        run["id"],
        {
            "summary": "等待审批结论",
            "changes": [
                {
                    "id": "chg_wc",
                    "kind": "field",
                    "target": {"entity": "matter", "field": "waiting_context"},
                    "after": "等审批",
                    "sources": [],
                }
            ],
        },
    )
    update_id = proposal["update_id"]
    assert update_id is not None

    accepted = http.post(
        f"/api/matters/{public_id}/updates/{update_id}/accept",
        json={
            "selected_change_ids": ["chg_wc"],
            "mutation": _mutation("pw-accept", created["version"]),
        },
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.json()["data"]["matter"]["waiting_context"] == {"note": "等审批"}

    listed = http.get("/api/matters")
    assert listed.status_code == 200, listed.text
    hit = next(i for i in listed.json()["data"]["items"] if i["public_id"] == public_id)
    assert hit["waiting_context"] == {"note": "等审批"}


def test_manual_patch_update_detail_returns_dict_changes(client):
    """Manual PATCH updates store changes as a dict and must validate on GET detail."""
    http, _ = client
    created = http.post(
        "/api/matters",
        json={"title": "Manual Update Detail", "mutation": _mutation("mud-create")},
    ).json()["data"]
    public_id = created["matter"]["public_id"]

    patched = http.patch(
        f"/api/matters/{public_id}",
        json={"status": "active", "mutation": _mutation("mud-patch", created["version"])},
    )
    assert patched.status_code == 200, patched.text

    updates = http.get(f"/api/matters/{public_id}/updates")
    assert updates.status_code == 200, updates.text
    items = updates.json()["data"]["items"]
    assert len(items) == 1
    update_id = items[0]["id"]

    detail = http.get(f"/api/matters/{public_id}/updates/{update_id}")
    assert detail.status_code == 200, detail.text
    assert detail.json()["data"]["update"]["changes"] == {"status": "active"}


def test_tag_rename_reports_whether_it_merged(client):
    http, _ = client
    for title, tag in (("A", "old"), ("B", "taken")):
        created = http.post(
            "/api/matters",
            json={"title": title, "tags": [tag], "mutation": _mutation(f"create:{title}")},
        )
        assert created.status_code == 201

    merged = http.post(
        "/api/matters/tags/old/rename",
        json={"name": "taken", "mutation": _mutation("rename:merge")},
    )
    assert merged.status_code == 200
    assert merged.json()["data"]["merged"] is True

    plain = http.post(
        "/api/matters/tags/taken/rename",
        json={"name": "fresh", "mutation": _mutation("rename:plain")},
    )
    assert plain.status_code == 200
    assert plain.json()["data"]["merged"] is False
