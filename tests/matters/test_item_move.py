"""把行动项移到另一个事项：跟着走的东西、不能移的情况、依赖、来源资料、撤销、幂等。

派发、交付、采纳走真实的服务层（`tests/decisions/closure_flow.py`）。全程临时库，数据虚构。
"""

from __future__ import annotations

import os
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

os.environ.setdefault("MAILAGENT_API_AUTH_DISABLED", "true")
os.environ.setdefault("MAILAGENT_API_DEV", "true")
os.environ.setdefault("MAILAGENT_API_HOST", "127.0.0.1")

from src.agents.cost_ledger import record_job_cost
from src.api.app import app
from src.api.auth import verify_cf_access
from src.api.routers.matters import get_matter_service
from src.matters.attention import AttentionService
from src.matters.item_deps import add_item_dep, list_item_deps
from src.matters.item_move import move_items
from src.matters.repository import MatterRepository
from src.matters.run_plan import record_plan
from src.matters.run_steps import record_step
from src.matters.service import MatterError
from tests.decisions.closure_flow import DAY_MS, Flow


@pytest.fixture
def flow(tmp_path, monkeypatch) -> Flow:
    monkeypatch.setattr("src.matters.run_steps.safe_publish", lambda *a, **k: None)
    monkeypatch.setattr("src.matters.run_plan.safe_publish", lambda *a, **k: None)
    return Flow(tmp_path)


def _move(flow: Flow, pid: str, items, target: str | None, **kwargs):
    kwargs.setdefault("expected_version", None)
    kwargs.setdefault("idempotency_key", flow.key("move"))
    return move_items(flow.service, pid, items, target, source="desktop_ui", **kwargs)


def _undo(flow: Flow, result):
    undo = result["undo"]
    data = undo["input"]
    assert (undo["tool"], data["operation"]) == ("matter_item_mutate", "move")
    return _move(
        flow, data["public_id"], data["item_ids"], data["target_public_id"],
        expected_version=data["expected_version"], reverses_event_id=data["reverses_event_id"],
    )


def _refused(code: str, fn, *args, **kwargs) -> MatterError:
    with pytest.raises(MatterError) as exc:
        fn(*args, **kwargs)
    assert exc.value.code == code
    return exc.value


def _rows(flow: Flow, sql: str, params=()) -> list[tuple]:
    with flow.service.repository.connect() as conn:
        return [tuple(row) for row in conn.execute(sql, params)]


def _snapshot(flow: Flow) -> dict[str, list[tuple]]:
    """被拒绝或回滚之后必须一个字节都没变的表。"""
    tables = [
        row[0]
        for row in _rows(
            flow,
            "SELECT name FROM sqlite_master WHERE type='table' AND "
            "(name LIKE 'matter%' OR name IN ('agent_job_cost', 'sync_state')) "
            "AND name NOT LIKE '%fts%'",
        )
    ]
    return {table: _rows(flow, f"SELECT * FROM {table}") for table in tables}


def _items(flow: Flow, pid: str) -> list[int]:
    return sorted(int(i["id"]) for i in flow.service.list_items(pid))


def _dep(flow: Flow, pid: str, item: int, upstream: int) -> int:
    return int(
        add_item_dep(
            flow.service, pid, item, upstream, expected_version=None, **flow._mutation("dep")
        )["dep"]["dep_id"]
    )


# ── 跟着走的 ─────────────────────────────────────────────────────────────────


def test_everything_the_item_owns_moves_with_it(flow):
    source, target = flow.matter("年会筹备"), flow.matter("供应商比价")
    item = flow.item(source, checklist=[{"id": "s1", "text": "问价", "done": False}])
    other = flow.item(source, "留下的")
    dispatch = flow.dispatch(source, item)
    dispatch_id, job = int(dispatch["id"]), int(dispatch["async_job_id"])
    flow.service.mark_dispatch_started(dispatch_id, async_job_id=job)
    record_plan(flow.service, source, dispatch_id, {
        "job_id": job, "goal": "比价",
        "steps": [{"key": "a", "title": "收报价", "status": "in_progress"}],
    })
    record_step(flow.service, source, dispatch_id, {
        "job_id": job, "phase": "start", "call_id": "c1", "tool_name": "email_search",
        "plan_step_key": "a",
    })
    record_job_cost(
        flow.db, job_id=job, matter_id=flow.matter_id(source), dispatch_id=dispatch_id, model=None,
        cost_usd=0.1, cost_source="catalog", now_ms=flow.now,
    )
    report = flow.service.report_item_dispatch(
        source, dispatch_id, {"summary": "已经比完", "changes": []}
    )
    flow.accept(source, int(report["update_id"]))
    flow.patch_item(source, item, {"due_at": flow.now - 2 * DAY_MS})
    attention = AttentionService(flow.service.repository, clock_ms=lambda: flow.now)
    attention.reconcile()
    history = [e["kind"] for e in flow.events(source)]
    versions = flow.version(source), flow.version(target)
    before = flow.get_item(source, item)

    result = _move(flow, source, [item], target)

    target_id = flow.matter_id(target)
    for table, column in (
        ("matter_item", "id"), ("matter_item_dispatch", "item_id"), ("matter_step", "item_id"),
    ):
        assert set(
            _rows(flow, f"SELECT matter_id FROM {table} WHERE {column}=?", (item,))
        ) == {(target_id,)}, table
    for table in ("matter_plan_step", "agent_job_cost"):
        assert set(
            _rows(flow, f"SELECT matter_id FROM {table} WHERE dispatch_id=?", (dispatch_id,))
        ) == {(target_id,)}, table
    assert _rows(
        flow, "SELECT matter_id FROM matter_update WHERE item_dispatch_id=?", (dispatch_id,)
    ) == [(target_id,)]
    assert set(
        _rows(flow, "SELECT matter_id FROM matter_attention WHERE subject_key=?", (f"item:{item}",))
    ) == {(target_id,)}
    moved = flow.get_item(target, item)
    assert [c["text"] for c in moved["checklist"]] == ["问价"]
    # 「已经等了几天」「多久没动」从这个时刻算，移动不算动过。
    assert moved["updated_at"] == before["updated_at"]
    assert _items(flow, source) == [other] and _items(flow, target) == [item]

    assert (flow.version(source), flow.version(target)) == (versions[0] + 1, versions[1] + 1)
    assert result["matter"]["public_id"] == source and result["version"] == versions[0] + 1
    assert result["target"]["public_id"] == target
    # 历史留在原事项，两边各记一条。
    assert [e["kind"] for e in flow.events(source)] == [*history, "item_moved_out"]
    assert [e["kind"] for e in flow.events(target)] == ["matter_created", "item_moved_in"]
    out, moved_in = flow.events(source)[-1], flow.events(target)[-1]
    assert out["payload"]["matter_public_id"] == target
    assert moved_in["payload"]["matter_public_id"] == source
    assert moved_in["payload"]["items"] == [{"id": item, "title": moved["title"]}]
    # 提醒跟着任务，不会在原事项里再开一条。
    attention.reconcile()
    assert {
        s["matter"]["public_id"] for s in attention.list_attention(state="open")
    } == {target}


def test_a_moved_failed_dispatch_can_still_be_continued(flow):
    source = flow.matter()
    item = flow.item(source)
    dispatch = flow.dispatch(source, item, profile="autonomous")
    flow.service.mark_dispatch_started(int(dispatch["id"]), async_job_id=int(dispatch["async_job_id"]))
    with flow.service.repository.connect() as conn:
        may_save = flow.service._dispatch_may_save_reply_draft(
            conn, flow.service.repository.get_dispatch(conn, int(dispatch["id"]))
        )
    assert may_save is True
    flow.service.fail_dispatch(int(dispatch["id"]), code="E_AGENT", message="x")

    _move(flow, source, [item], None)
    inbox = flow.service.open_inbox(source="desktop_ui")["matter"]["public_id"]
    resumed = flow.service.resume_dispatch(
        inbox, int(dispatch["id"]), expected_version=None, **flow._mutation("resume")
    )["dispatch"]

    assert resumed["state"] == "queued"
    with flow.service.repository.connect() as conn:
        # 派发事件留在原事项，冻结在里面的自主档位照样读得到。
        assert flow.service._dispatch_may_save_reply_draft(
            conn, flow.service.repository.get_dispatch(conn, int(dispatch["id"]))
        )


def test_moving_to_the_inbox_creates_it_on_first_use(flow):
    source = flow.matter()
    item = flow.item(source)
    result = _move(flow, source, [item], None)
    assert result["target"]["builtin"] == "inbox"
    assert flow.events(source)[-1]["payload"]["matter_builtin"] == "inbox"
    # 从收集箱再移出去。
    back = _move(flow, result["target"]["public_id"], [item], source)
    assert _items(flow, source) == [item]
    assert back["matter"]["builtin"] == "inbox"


def test_waiting_person_is_matched_or_cleared(flow):
    source, target, empty = flow.matter("甲"), flow.matter("乙"), flow.matter("丙")
    people = {}
    for pid in (source, target):
        people[pid] = flow.service.create_stakeholder(
            pid, {"display_name": "Amy", "email_normalized": "amy@example.test"},
            expected_version=flow.version(pid), **flow._mutation("person"),
        )["stakeholder"]["id"]
    item = flow.item(source, status="waiting", waiting_on_stakeholder_id=people[source])

    moved = _move(flow, source, [item], target)
    assert flow.get_item(target, item)["waiting_on_stakeholder_id"] == people[target]
    assert moved["warnings"] == []
    cleared = _move(flow, target, [item], empty)
    assert flow.get_item(empty, item)["waiting_on_stakeholder_id"] is None
    assert cleared["warnings"] == ["waiting_on_cleared"]
    _undo(flow, cleared)
    assert flow.get_item(target, item)["waiting_on_stakeholder_id"] == people[target]


# ── 不能移的 ─────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("state", ["queued", "running", "awaiting_input", "proposed"])
def test_busy_items_cannot_move_and_nothing_changes(flow, state):
    source, target = flow.matter("甲"), flow.matter("乙")
    busy, idle = flow.item(source, "在做的"), flow.item(source, "闲着的")
    if state == "proposed":
        flow.deliver(source, busy)
    else:
        dispatch = flow.dispatch(source, busy)
        if state != "queued":
            flow.service.mark_dispatch_started(
                int(dispatch["id"]), async_job_id=int(dispatch["async_job_id"])
            )
        if state == "awaiting_input":
            flow.service.report_item_dispatch(
                source, int(dispatch["id"]), {"needs_input": {"question": "选哪家？"}}
            )
    assert _rows(flow, "SELECT state FROM matter_item_dispatch") == [(state,)]
    before = _snapshot(flow)

    error = _refused("E_ITEM_MOVE_BLOCKED", _move, flow, source, [idle, busy], target)

    reason = {"queued": "running", "proposed": "pending_review"}.get(state, state)
    assert error.data == {"items": [{"item_id": busy, "reason": reason}]}
    assert _snapshot(flow) == before


def test_items_touched_by_an_unreviewed_followup_proposal_cannot_move(flow):
    source, target = flow.matter("甲"), flow.matter("乙")
    touched, untouched = flow.item(source, "被改的"), flow.item(source, "没被改的")
    flow.sql(
        "INSERT INTO matter_update (matter_id, review_status, summary, anchored_matter_version, "
        "changes_json, created_by_kind, created_at) VALUES (?, 'pending', 'x', ?, ?, 'agent', 1)",
        (
            flow.matter_id(source), flow.version(source),
            '[{"id":"c","kind":"action","target":{"id":%d},"after":{"status":"done"}}]' % touched,
        ),
    )
    error = _refused("E_ITEM_MOVE_BLOCKED", _move, flow, source, [touched], target)
    assert error.data == {"items": [{"item_id": touched, "reason": "pending_review"}]}
    _move(flow, source, [untouched], target)
    # 移走一条没被它碰到的任务，不作废这份提案。
    assert _rows(flow, "SELECT is_stale FROM matter_update") == [(0,)]


def test_finished_or_failed_dispatches_do_not_block(flow):
    source, target = flow.matter("甲"), flow.matter("乙")
    settled, failed, canceled = (flow.item(source, t) for t in ("采纳过", "失败过", "取消过"))
    flow.settle(source, settled)
    one = flow.dispatch(source, failed)
    flow.service.fail_dispatch(int(one["id"]), code="E_AGENT", message="x")
    two = flow.dispatch(source, canceled)
    flow.service.cancel_dispatch(
        source, int(two["id"]), expected_version=None, **flow._mutation("cancel")
    )
    _move(flow, source, [settled, failed, canceled], target)
    assert _items(flow, target) == sorted([settled, failed, canceled])


def test_invalid_moves_are_refused_as_a_whole(flow):
    source, target, closed = flow.matter("甲"), flow.matter("乙"), flow.matter("丙")
    item, deleted, foreign = flow.item(source), flow.item(source, "删掉的"), flow.item(target)
    note = int(
        flow.service.create_item(
            source, {"kind": "note", "title": "备注"},
            expected_version=flow.version(source), **flow._mutation("note"),
        )["item"]["id"]
    )
    flow.service.delete_item(
        source, deleted, expected_version=flow.version(source), **flow._mutation("del")
    )
    flow.service.archive(closed, expected_version=flow.version(closed), **flow._mutation("arc"))
    before = _snapshot(flow)

    _refused("E_CHILD_NOT_FOUND", _move, flow, source, [item, deleted], target)
    _refused("E_CHILD_NOT_FOUND", _move, flow, source, [item, foreign], target)
    _refused("E_INVALID_ARG", _move, flow, source, [item, note], target)
    _refused("E_INVALID_ARG", _move, flow, source, [item], source)
    _refused("E_INVALID_ARG", _move, flow, source, [], target)
    _refused("E_INVALID_ARG", _move, flow, source, list(range(1, 102)), target)
    _refused("E_INVALID_STATE", _move, flow, source, [item], closed)
    _refused("E_MATTER_NOT_FOUND", _move, flow, source, [item], "MAT-9999")
    # 目标是还不存在的收集箱时，失败也不留下一个空收集箱。
    _refused("E_CHILD_NOT_FOUND", _move, flow, source, [deleted], None)
    assert _snapshot(flow) == before


def test_a_failure_while_writing_leaves_both_matters_untouched(flow):
    source, target = flow.matter("甲"), flow.matter("乙")
    items = [flow.item(source, "一"), flow.item(source, "二")]
    before = _snapshot(flow)
    real = MatterRepository.insert_event

    def fail_on_moved_in(self, conn, values):
        if values["kind"] == "item_moved_in":
            raise RuntimeError("disk full")
        return real(self, conn, values)

    with patch.object(MatterRepository, "insert_event", fail_on_moved_in), patch(
        "src.matters.service.safe_publish"
    ) as publish, pytest.raises(RuntimeError):
        _move(flow, source, items, target)
    assert _snapshot(flow) == before
    assert publish.call_args_list == []


def test_stale_version_conflicts_only_when_the_same_item_changed(flow):
    source, target = flow.matter("甲"), flow.matter("乙")
    item, other = flow.item(source, "一"), flow.item(source, "二")
    seen = flow.version(source)
    flow.patch_item(source, other, {"title": "改了别的"})
    flow.patch_item(source, item, {"title": "改了这条"})
    _refused(
        "E_VERSION_CONFLICT", _move, flow, source, [item], target, expected_version=seen
    )
    _move(flow, source, [item], target, expected_version=flow.version(source))


# ── 依赖 ─────────────────────────────────────────────────────────────────────


def test_dependencies_inside_the_group_move_and_split_ones_are_removed(flow):
    source, target = flow.matter("甲"), flow.matter("乙")
    a, b, c, d = (flow.item(source, t) for t in "一二三四")
    kept = _dep(flow, source, b, a)
    _dep(flow, source, b, c)  # b 等留下的 c
    _dep(flow, source, d, a)  # 留下的 d 等 a
    stays = _dep(flow, source, d, c)

    result = _move(flow, source, [a, b], target)

    assert result["removed_dependency_count"] == 2
    assert [dep["dep_id"] for dep in list_item_deps(flow.service, target)] == [kept]
    assert [dep["dep_id"] for dep in list_item_deps(flow.service, source)] == [stays]


def test_undo_puts_items_order_and_dependencies_back(flow):
    source, target = flow.matter("甲"), flow.matter("乙")
    a, b, c = (flow.item(source, t, position=p) for p, t in enumerate("一二三", start=5))
    deps = [_dep(flow, source, b, a), _dep(flow, source, c, b)]
    moved = _move(flow, source, [b], target)
    assert moved["removed_dependency_count"] == 2

    back = _undo(flow, moved)

    assert back["restored_dependency_count"] == 2
    assert [d["dep_id"] for d in list_item_deps(flow.service, source)] == deps
    assert {i["id"]: i["position"] for i in flow.service.list_items(source)} == {a: 5, b: 6, c: 7}
    assert _items(flow, target) == []
    event = flow.events(target)[-1]
    assert event["kind"] == "item_moved_out"
    assert event["reverses_event_id"] == moved["event_ids"][0]


def test_undo_does_not_restore_a_dependency_that_would_loop(flow):
    source, target = flow.matter("甲"), flow.matter("乙")
    a, b, c = (flow.item(source, t) for t in "一二三")
    _dep(flow, source, b, a)
    kept = _dep(flow, source, c, b)
    moved = _move(flow, source, [b], target)
    _dep(flow, source, a, c)  # 移走期间 a 改成等 c：b→a→c→b 会成环

    back = _undo(flow, moved)

    assert back["restored_dependency_count"] == 1
    live = {(d["item_id"], d["depends_on_item_id"]) for d in list_item_deps(flow.service, source)}
    assert live == {(a, c), (b, a)}
    assert kept not in [d["dep_id"] for d in list_item_deps(flow.service, source)]


def test_undo_only_accepts_the_move_that_took_the_items_out(flow):
    source, target, third = flow.matter("甲"), flow.matter("乙"), flow.matter("丙")
    a, b = flow.item(source, "一"), flow.item(source, "二")
    event = _move(flow, source, [a], target)["event_ids"][0]
    _refused("E_INVALID_ARG", _move, flow, target, [a], third, reverses_event_id=event)
    _refused("E_INVALID_ARG", _move, flow, source, [b], target, reverses_event_id=event)
    _refused("E_INVALID_ARG", _move, flow, target, [a], source, reverses_event_id=99999)


# ── 来源资料 ─────────────────────────────────────────────────────────────────


def _resource(flow: Flow, pid: str) -> int:
    return int(
        flow.service.add_resource(
            pid,
            {"provider": "web", "kind": "url", "external_key": "https://example.test/a",
             "canonical_url": "https://example.test/a", "title": "报价"},
            expected_version=flow.version(pid), **flow._mutation("res"),
        )["resources"][0]["resource"]["id"]
    )


def _linked(flow: Flow, pid: str) -> list[int]:
    return [int(r["resource"]["id"]) for r in flow.service.list_resources(pid)]


def test_source_resource_is_linked_in_the_target_and_undo_takes_it_back(flow):
    source, target = flow.matter("甲"), flow.matter("乙")
    resource = _resource(flow, source)
    item = flow.item(source, source_resource_id=resource)
    moved = _move(flow, source, [item], target)
    assert _linked(flow, source) == [resource] and _linked(flow, target) == [resource]

    _undo(flow, moved)
    assert _linked(flow, source) == [resource] and _linked(flow, target) == []
    # 再移一次：恢复之前解除的那条关联，不报唯一约束错误。
    _move(flow, source, [item], target)
    assert _linked(flow, target) == [resource]


def test_undo_keeps_a_link_that_was_there_before_the_move(flow):
    source, target = flow.matter("甲"), flow.matter("乙")
    resource = _resource(flow, source)
    assert _resource(flow, target) == resource
    item = flow.item(source, source_resource_id=resource)
    _undo(flow, _move(flow, source, [item], target))
    assert _linked(flow, target) == [resource]


# ── 幂等、广播、接口 ─────────────────────────────────────────────────────────


def test_replay_returns_the_same_outcome_without_writing(flow):
    source, target = flow.matter("甲"), flow.matter("乙")
    a, b = flow.item(source, "一"), flow.item(source, "二")
    _dep(flow, source, b, a)
    with patch("src.matters.service.safe_publish") as publish:
        first = _move(flow, source, [b], target, idempotency_key="same")
    assert {c.kwargs["data"]["public_id"] for c in publish.call_args_list} == {source, target}
    before = _snapshot(flow)
    with patch("src.matters.service.safe_publish") as publish:
        again = _move(flow, source, [b], target, idempotency_key="same")
    assert publish.call_args_list == []
    assert _snapshot(flow) == before
    for key in ("item_ids", "removed_dependency_count", "restored_dependency_count", "warnings"):
        assert again[key] == first[key], key
    assert again["target"]["public_id"] == target
    # 同一把钥匙不能拿去做别的事。
    _refused(
        "E_IDEMPOTENCY_CONFLICT", flow.service.update_item, source, a, {"title": "x"},
        expected_version=flow.version(source), idempotency_key="same", source="desktop_ui",
    )


def test_a_moved_task_gets_no_close_proposal_from_before_the_move(flow):
    """在原事项里答过「不用了」，移走之后不能再问一遍；移动本身也算这条任务有了动静。"""
    source, target = flow.matter("甲"), flow.matter("乙")
    items = [flow.item(source, "一"), flow.item(source, "二")]
    for item in items:
        flow.settle(source, item)
    assert flow.candidate_items() == items
    flow.tick()
    _move(flow, source, items, target)
    assert flow.candidate_items() == []


def test_move_api(flow):
    source = flow.matter("甲")
    item, busy = flow.item(source, "一"), flow.item(source, "二")
    flow.dispatch(source, busy)
    app.dependency_overrides[verify_cf_access] = lambda: {"email": "local"}
    app.dependency_overrides[get_matter_service] = lambda: flow.service
    try:
        client = TestClient(app)
        url = f"/api/matters/{source}/items/move"

        def post(ids, key, **body):
            return client.post(
                url,
                json={"item_ids": ids, "mutation": {"source": "desktop_ui", "idempotency_key": key}}
                | body,
            )

        blocked = post([busy], "a", target_public_id=None)
        assert blocked.status_code == 409
        assert blocked.json()["error"]["code"] == "E_ITEM_MOVE_BLOCKED"
        # 目标必须写明：漏写不能当成「移进收集箱」。
        assert post([item], "b").status_code == 422 or "error" in post([item], "b").json()
        assert _items(flow, source) == [item, busy]

        moved = post([item], "c", target_public_id=None)
        assert moved.status_code == 200
        data = moved.json()["data"]
        assert data["target"]["builtin"] == "inbox" and data["item_ids"] == [item]
        undo = data["undo"]["input"]
        back = client.post(
            f"/api/matters/{undo['public_id']}/items/move",
            json={
                "item_ids": undo["item_ids"],
                "target_public_id": undo["target_public_id"],
                "mutation": {
                    "source": "desktop_ui", "idempotency_key": "d",
                    "expected_version": undo["expected_version"],
                    "reverses_event_id": undo["reverses_event_id"],
                },
            },
        )
        assert back.status_code == 200, back.text
        assert _items(flow, source) == [item, busy]
    finally:
        app.dependency_overrides.clear()
