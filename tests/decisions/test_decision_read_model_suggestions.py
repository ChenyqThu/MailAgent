"""决策读模型的第六个来源：助手建议（阶段 2 契约 9.3、4.1）。

期望值一律手写。造数直接写 ``matter_suggestion``，这样每条进入条件的边界都能精确摆出来。
"""

from __future__ import annotations

import sqlite3

import pytest

from src.api.schemas.decisions import DecisionListData
from src.decisions import read_model
from src.decisions.read_model import build_decisions

from tests.decisions.conftest import DAY_MS, HOUR_MS, NOW_MS, FakeGateway, find, ids


def run(world, *, now_ms=NOW_MS, **kwargs):
    return build_decisions(
        sync_db_path=world.sync_db,
        chat_db_path=world.chat_db,
        custom_agents_enabled=True,
        now_ms=now_ms,
        transport=FakeGateway().transport,
        **kwargs,
    )


# ── 进入条件和返回形状 ─────────────────────────────────────────────────────────


def test_pending_task_suggestion_card_shape(world):
    mid, pid = world.matter("供应商比价", priority="p2", version=6)
    resource = {"provider": "mailagent", "kind": "email", "external_key": "email:42"}
    sid = world.suggestion(
        mid,
        title="把报价单发给财务",
        why="供应商周三来信催报价",
        next_step="先核对第 3 版报价",
        urgency="today",
        proposed_owner="agent",
        source_resource=resource,
    )

    data = run(world)

    assert data["items"] == [
        {
            "id": f"suggestion:{sid}",
            "kind": "start",
            "bucket": "waiting",
            "urgency": "info",
            "waiting_since_ms": NOW_MS - HOUR_MS,
            "answerable": "yes",
            "answerable_reason": None,
            "matter": {"public_id": pid, "title": "供应商比价", "priority": "p2", "builtin": None},
            "basis": {
                "matter_version": 6,
                "anchored_matter_version": None,
                "source_updated_at_ms": NOW_MS - HOUR_MS + 1000,
                "attempt": None,
            },
            "answer_via": {
                "route": "matter_suggestion",
                "matter_public_id": pid,
                "update_id": None,
                "signal_id": None,
                "dispatch_id": None,
                "session_id": None,
                "expected_version": None,
                "suggestion_id": sid,
                "draft_id": None,
            },
            "source_ref": {"table": "matter_suggestion", "row_id": sid},
            "review": None,
            "reminder": None,
            "answer": None,
            "approve": None,
            "start": {
                "suggestion_id": sid,
                "suggestion_kind": "task",
                "title": "把报价单发给财务",
                "why": "供应商周三来信催报价",
                "next_step": "先核对第 3 版报价",
                "new_matter_title": None,
                "found_by": "triage",
                "urgency": "today",
                "proposed_owner": "agent",
                "source_kind": "email",
                "source_resource": resource,
                "intake_count": 1,
                "later_until_ms": None,
                "created_at_ms": NOW_MS - HOUR_MS,
                "organize_items": [],
            },
            "close": None,
            "send": None,
        }
    ]
    assert data["sources"][5] == {
        "source": "suggestion",
        "status": "ok",
        "error_code": None,
        "truncated": False,
    }
    DecisionListData.model_validate(data)


def test_matter_suggestion_has_no_matter(world):
    sid = world.suggestion(
        kind="matter",
        new_matter_title="年度审计准备",
        source_kind="quick_add",
        found_by="quick_add",
        why=None,
        next_step=None,
    )

    item = find(run(world)["items"], f"suggestion:{sid}")

    assert item["matter"] is None
    assert item["basis"]["matter_version"] is None
    assert item["answer_via"]["matter_public_id"] is None
    assert item["answer_via"]["suggestion_id"] == sid
    assert item["start"]["suggestion_kind"] == "matter"
    assert item["start"]["new_matter_title"] == "年度审计准备"
    assert item["start"]["source_resource"] is None


def test_organize_card_lists_the_open_inbox_tasks_of_its_topic(world):
    inbox, pid = world.matter("收集箱")
    ids = [world.item(inbox, f"任务 {n}") for n in range(4)]
    for item_id in ids:
        world.suggestion(inbox, state="started", new_matter_title="客户培训", resolved_at=NOW_MS)
    with sqlite3.connect(world.sync_db) as conn:
        conn.execute("UPDATE matter SET builtin='inbox' WHERE id=?", (inbox,))
        rows = conn.execute("SELECT id FROM matter_suggestion ORDER BY id").fetchall()
        for (suggestion_id,), item_id in zip(rows, ids):
            conn.execute(
                "UPDATE matter_suggestion SET started_item_id=? WHERE id=?", (item_id, suggestion_id)
            )
        conn.execute("UPDATE matter_item SET status='done' WHERE id=?", (ids[0],))
    sid = world.suggestion(
        inbox, kind="organize", title="把「客户培训」的任务归成一个事项",
        new_matter_title="客户培训", why=None, next_step=None,
    )

    data = run(world)
    item = find(data["items"], f"suggestion:{sid}")

    assert item["kind"] == "start" and item["matter"]["builtin"] == "inbox"
    assert item["answer_via"]["matter_public_id"] == pid
    assert item["start"]["suggestion_kind"] == "organize"
    assert item["start"]["organize_items"] == [
        {"item_id": i, "item_title": f"任务 {n}"} for n, i in enumerate(ids) if n > 0
    ]
    DecisionListData.model_validate(data)


@pytest.mark.parametrize(("urgency", "expected"), [("now", "warn"), ("today", "info"), ("later", "info")])
def test_urgency_maps_now_to_warn_and_the_rest_to_info(world, urgency, expected):
    mid, _ = world.matter()
    sid = world.suggestion(mid, urgency=urgency)

    assert find(run(world)["items"], f"suggestion:{sid}")["urgency"] == expected


def test_only_pending_and_due_later_enter(world):
    mid, _ = world.matter()
    pending = world.suggestion(mid)
    due = world.suggestion(
        mid, state="later", later_until=NOW_MS - HOUR_MS, created_at=NOW_MS - 3 * DAY_MS
    )
    due_exactly_now = world.suggestion(mid, state="later", later_until=NOW_MS)
    world.suggestion(mid, state="later", later_until=NOW_MS + 1)
    for state in ("started", "declined", "expired"):
        world.suggestion(mid, state=state, resolved_at=NOW_MS - HOUR_MS)

    data = run(world)

    assert sorted(ids(data["items"])) == sorted(
        [f"suggestion:{pending}", f"suggestion:{due}", f"suggestion:{due_exactly_now}"]
    )
    got = find(data["items"], f"suggestion:{due}")
    # 到期的 later 从 later_until 起算等待时长，状态仍是 later（契约 4.1）。
    assert got["waiting_since_ms"] == NOW_MS - HOUR_MS
    assert got["start"]["later_until_ms"] == NOW_MS - HOUR_MS


def test_due_later_waits_from_later_until_not_created_at(world):
    mid, _ = world.matter()
    # 很早建、刚到期的 later 按 later_until 算等待起点，排在较晚建的 pending 之后。
    due_later = world.suggestion(
        mid, state="later", later_until=NOW_MS - 60_000, created_at=NOW_MS - 10 * DAY_MS
    )
    pending = world.suggestion(mid, created_at=NOW_MS - HOUR_MS)

    data = run(world)

    assert ids(data["items"]) == [f"suggestion:{pending}", f"suggestion:{due_later}"]
    assert find(data["items"], f"suggestion:{due_later}")["waiting_since_ms"] == NOW_MS - 60_000


def test_later_reappears_once_its_time_has_come(world):
    mid, _ = world.matter()
    sid = world.suggestion(mid, state="later", later_until=NOW_MS + DAY_MS)

    assert ids(run(world)["items"]) == []
    assert ids(run(world, now_ms=NOW_MS + DAY_MS)["items"]) == [f"suggestion:{sid}"]


def test_task_suggestion_of_archived_or_deleted_matter_is_hidden(world):
    archived, _ = world.matter(archived=True)
    deleted, _ = world.matter(deleted=True)
    world.suggestion(archived)
    world.suggestion(deleted)
    new_matter = world.suggestion(kind="matter", new_matter_title="新的事项")

    assert ids(run(world)["items"]) == [f"suggestion:{new_matter}"]


@pytest.mark.parametrize("status", ["done", "canceled"])
def test_task_suggestion_of_a_finished_matter_is_hidden(world, status):
    finished, _ = world.matter(status=status)
    world.suggestion(finished)
    kept = [world.suggestion(world.matter(status=other)[0]) for other in ("active", "waiting")]

    assert sorted(ids(run(world)["items"])) == sorted(f"suggestion:{sid}" for sid in kept)


# ── kind 和 matter 过滤 ───────────────────────────────────────────────────────


def test_default_kind_includes_start_and_kind_start_returns_only_suggestions(world):
    mid, pid = world.matter()
    proposal = world.update(mid)
    sid = world.suggestion(mid)

    assert set(ids(run(world)["items"])) == {f"proposal:{proposal}", f"suggestion:{sid}"}
    assert ids(run(world, kinds=frozenset({"start"}))["items"]) == [f"suggestion:{sid}"]
    assert ids(run(world, kinds=frozenset({"review"}))["items"]) == [f"proposal:{proposal}"]


def test_matter_filter_keeps_only_that_matters_task_suggestions(world):
    mid, pid = world.matter()
    other, _ = world.matter()
    mine = world.suggestion(mid)
    world.suggestion(other)
    world.suggestion(kind="matter", new_matter_title="新的事项")

    assert ids(run(world, matter=pid)["items"]) == [f"suggestion:{mine}"]


# ── 排序：同等紧急程度内建议卡在后 ────────────────────────────────────────────


def test_start_sorts_after_other_kinds_of_the_same_urgency(world):
    mid, _ = world.matter(priority="p3")
    # 建议等得最久、事项优先级最高，同等紧急程度里仍排在后面。
    urgent_mid, _ = world.matter(priority="p0")
    old_info = world.suggestion(urgent_mid, created_at=NOW_MS - 30 * DAY_MS, urgency="today")
    old_warn = world.suggestion(urgent_mid, created_at=NOW_MS - 30 * DAY_MS, urgency="now")
    proposal = world.update(mid, created_at=NOW_MS - HOUR_MS)
    warn_signal = world.attention(mid, severity="warn", first_opened_at=NOW_MS - HOUR_MS)
    critical = world.attention(mid, severity="critical", first_opened_at=NOW_MS - HOUR_MS)
    info_signal = world.attention(mid, severity="info", first_opened_at=NOW_MS - 2 * HOUR_MS)

    order = ids(run(world)["items"])

    assert order == [
        f"signal:{critical}",
        f"signal:{warn_signal}",
        f"suggestion:{old_warn}",
        f"signal:{info_signal}",
        f"proposal:{proposal}",
        f"suggestion:{old_info}",
    ]


def test_start_tier_does_not_change_order_among_other_kinds(world):
    mid, _ = world.matter()
    first = world.update(mid, created_at=NOW_MS - 3 * HOUR_MS)
    signal = world.attention(mid, severity="info", first_opened_at=NOW_MS - 2 * HOUR_MS)
    last = world.update(mid, created_at=NOW_MS - HOUR_MS)
    without = ids(run(world)["items"])

    world.suggestion(mid, created_at=NOW_MS - 10 * DAY_MS)
    with_suggestion = [i for i in ids(run(world)["items"]) if not i.startswith("suggestion:")]

    assert without == with_suggestion == [f"proposal:{first}", f"signal:{signal}", f"proposal:{last}"]


def test_suggestions_by_age_within_their_tier(world):
    mid, _ = world.matter()
    newer = world.suggestion(mid, created_at=NOW_MS - HOUR_MS)
    older = world.suggestion(mid, created_at=NOW_MS - 2 * HOUR_MS)
    due_later = world.suggestion(mid, state="later", later_until=NOW_MS - 30 * 60_000)

    assert ids(run(world)["items"]) == [
        f"suggestion:{older}",
        f"suggestion:{newer}",
        f"suggestion:{due_later}",
    ]


def test_limit_cuts_suggestions_first_within_the_same_urgency(world):
    mid, _ = world.matter()
    sid = world.suggestion(mid, created_at=NOW_MS - 10 * DAY_MS)
    proposal = world.update(mid, created_at=NOW_MS - HOUR_MS)

    data = run(world, limit=1)

    assert ids(data["items"]) == [f"proposal:{proposal}"]
    assert data["total"] == 2 and data["has_more"] is True
    assert f"suggestion:{sid}" not in ids(data["items"])


# ── 去重、上限、失败、只读 ────────────────────────────────────────────────────


def test_start_cards_do_not_take_part_in_d1(world):
    mid, _ = world.matter()
    proposal = world.update(mid)
    world.attention(mid, kind="needs_review")
    sid = world.suggestion(mid)

    assert sorted(ids(run(world)["items"])) == sorted([f"proposal:{proposal}", f"suggestion:{sid}"])

    # 只有建议、没有待审提案时，needs_review 提醒照常列出：建议不算「已有提案」。
    other, _ = world.matter()
    kept = world.attention(other, kind="needs_review")
    other_sid = world.suggestion(other)
    got = set(ids(run(world)["items"]))
    assert {f"signal:{kept}", f"suggestion:{other_sid}"} <= got


def test_suggestion_source_cap_marks_truncated(world, monkeypatch):
    monkeypatch.setattr(read_model, "MATTER_SOURCE_LIMIT", 1)
    mid, _ = world.matter()
    first = world.suggestion(mid, created_at=NOW_MS - 2 * HOUR_MS)
    world.suggestion(mid, created_at=NOW_MS - HOUR_MS)

    data = run(world)

    assert ids(data["items"]) == [f"suggestion:{first}"]
    assert data["sources"][5]["truncated"] is True
    assert data["has_more"] is True


def test_suggestion_source_failure_leaves_the_rest(world, monkeypatch):
    mid, _ = world.matter()
    proposal = world.update(mid)
    world.suggestion(mid)

    def boom(*_args):
        raise RuntimeError("no such table: matter_suggestion")

    monkeypatch.setattr(read_model, "_read_suggestions", boom)
    data = run(world)

    assert ids(data["items"]) == [f"proposal:{proposal}"]
    assert [s["status"] for s in data["sources"]] == ["ok"] * 5 + ["failed", "ok", "ok"]


def test_reading_suggestions_changes_nothing(world):
    mid, _ = world.matter()
    world.suggestion(mid)
    world.suggestion(mid, state="later", later_until=NOW_MS - HOUR_MS)
    before = world.snapshot()

    run(world)
    run(world, kinds=frozenset({"start"}))

    assert world.snapshot() == before
