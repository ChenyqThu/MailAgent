"""收尾提议的候选条件和作答（阶段 6 契约 3.1、3.5、3.6；安全线 S2、S3、S4）。

候选条件每条一组「差这一条就不是候选」的用例；作答接口的服务层：关闭、不用了、重放、
跳过、冲突。派发、交付、采纳都走真实的服务层（`tests/decisions/closure_flow.py`），
时间由假时钟给。全程临时库，数据虚构。
"""

from __future__ import annotations

import pathlib
import sqlite3
from unittest.mock import patch

import pytest

from src.matters.closure import CLOSE_ITEMS_PER_CARD, CLOSURE_DECISIONS
from src.matters.events import ITEM_CLOSE_DECLINED
from src.matters.item_deps import add_item_dep, blocked_by
from src.matters.service import Actor, MatterError

from tests.decisions.closure_flow import DAY_MS, HOUR_MS, Flow

ROOT = pathlib.Path(__file__).resolve().parents[2]


@pytest.fixture
def flow(tmp_path) -> Flow:
    return Flow(tmp_path)


def _refused(code: str, fn, *args, **kwargs) -> MatterError:
    with pytest.raises(MatterError) as exc:
        fn(*args, **kwargs)
    assert exc.value.code == code
    return exc.value


# ── 候选条件 ──────────────────────────────────────────────────────────────────


def test_result_accepted_in_the_ui_is_a_candidate_right_away(flow):
    pid = flow.matter("供应商比价")
    item = flow.item(pid, "把报价单发给财务")
    dispatch = flow.settle(pid, item)

    # 采纳这个事务里挂在这条行动项上的事件（结算、提案里对它的改动）都和派发结束是同一个
    # 时刻，不算「之后的动静」。
    at_accept = [e["kind"] for e in flow.events(pid) if e["item_id"] == item and e["happened_at"] == flow.now]
    assert at_accept == ["item_dispatch_settled", "item_updated"]
    assert flow.candidates() == [
        {
            "dispatch_id": dispatch,
            "item_id": item,
            "matter_id": 1,
            "seen_at": flow.now,
            "item_title": "把报价单发给财务",
            "matter_public_id": pid,
            "matter_title": "供应商比价",
            "matter_priority": "p1",
            "matter_builtin": None,
            "matter_version": flow.version(pid),
        }
    ]


@pytest.mark.parametrize(
    ("status", "is_candidate"),
    [("open", True), ("in_progress", True), ("waiting", False), ("blocked", False)],
)
def test_c1_only_open_and_in_progress_items(flow, status, is_candidate):
    pid = flow.matter()
    item = flow.item(pid, status=status)
    flow.settle(pid, item)

    assert flow.candidate_items() == ([item] if is_candidate else [])


@pytest.mark.parametrize(
    "statement",
    [
        "UPDATE matter_item SET status='done' WHERE id=?",
        "UPDATE matter_item SET status='canceled' WHERE id=?",
        "UPDATE matter_item SET deleted_at=1 WHERE id=?",
    ],
)
def test_c1_finished_or_deleted_items_are_not_candidates(flow, statement):
    pid = flow.matter()
    item = flow.item(pid)
    flow.settle(pid, item)
    assert flow.candidate_items() == [item]

    # 直接改行，不留事件：只让 C1 一条不成立。
    flow.sql(statement, (item,))

    assert flow.candidate_items() == []


def test_c1_item_without_a_status_counts_as_open(flow):
    pid = flow.matter()
    item = flow.item(pid)
    flow.settle(pid, item)
    flow.sql("UPDATE matter_item SET status=NULL WHERE id=?", (item,))

    assert flow.candidate_items() == [item]


@pytest.mark.parametrize("how", ["archive", "trash", "done", "canceled"])
def test_c2_matter_must_be_in_progress(flow, how):
    pid = flow.matter()
    item = flow.item(pid)
    flow.settle(pid, item)
    other = flow.matter("年会筹备")
    kept = flow.item(other, "订场地")
    flow.settle(other, kept)
    flow.tick()

    mutation = {
        "expected_version": flow.version(pid),
        "idempotency_key": flow.key("matter"),
        "source": "desktop_ui",
    }
    if how in ("archive", "trash"):
        getattr(flow.service, how)(pid, **mutation)
    else:
        flow.service.patch_matter(pid, {"status": how}, **mutation)

    # 这些事件不挂在行动项上，所以只有 C2 不成立；别的事项不受影响。
    assert flow.candidate_items() == [kept]


@pytest.mark.parametrize(
    ("state", "ended"),
    [
        ("queued", False),
        ("running", False),
        ("awaiting_input", False),
        ("proposed", False),
        ("failed", True),
        ("canceled", True),
    ],
)
def test_c3_only_the_latest_dispatch_counts(flow, state, ended):
    pid = flow.matter()
    item = flow.item(pid)
    flow.settle(pid, item)
    assert flow.candidate_items() == [item]

    # 更新的一次派发，不带任何事件：只让 C3 一条不成立。
    flow.sql(
        "INSERT INTO matter_item_dispatch (matter_id, item_id, state, executor_kind, executor_id, "
        "exec_profile, created_by_kind, dispatched_at, ended_at, created_at, updated_at) "
        "VALUES (1, ?, ?, 'agent', 'matter_followup', 'propose_only', 'user', ?, ?, ?, ?)",
        (item, state, flow.now, flow.now if ended else None, flow.now, flow.now),
    )

    assert flow.candidate_items() == []


def test_c3_a_result_the_user_rejected_in_the_ui_is_not_seen_and_accepted(flow):
    pid = flow.matter()
    item = flow.item(pid)
    dispatch_id, update_id = flow.deliver(pid, item)
    flow.tick()

    flow.service.reject_update(
        pid, update_id, reason="", expected_version=flow.version(pid),
        idempotency_key=flow.key("reject"), source="desktop_ui",
    )

    # 驳回同样由用户在界面上结算，结算事件的操作者和来源都对得上，只有派发状态不是 done。
    settled = [e for e in flow.events(pid) if e["kind"] == "item_dispatch_settled"]
    assert [(e["actor_kind"], e["source"], e["payload"]["accepted"]) for e in settled] == [
        ("user", "desktop_ui", False)
    ]
    with flow.service.repository.connect() as conn:
        assert flow.service.repository.get_dispatch(conn, dispatch_id)["state"] == "canceled"
    assert flow.candidate_items() == []


@pytest.mark.parametrize(
    ("source", "actor"),
    [
        # 后台代为采纳一份本该等人审的结果。
        ("agent_run", Actor(kind="system")),
        # 对话里让助手代为采纳：操作者同样记成 user，只有来源不同。
        ("ai_gateway", Actor()),
        ("mcp", Actor()),
        ("desktop_ui", Actor(kind="agent")),
    ],
)
def test_c4_a_result_waiting_for_review_must_be_accepted_by_the_user_in_the_ui(flow, source, actor):
    pid = flow.matter()
    item = flow.item(pid)
    flow.settle(pid, item, source=source, actor=actor)

    assert flow.candidate_items() == []


def test_c4_a_result_accepted_automatically_in_the_autonomous_profile_counts(flow):
    pid = flow.matter()
    item = flow.item(pid)
    dispatch_id, _ = flow.deliver(pid, item, profile="autonomous")

    assert [(c["item_id"], c["dispatch_id"], c["seen_at"]) for c in flow.candidates()] == [
        (item, dispatch_id, flow.now)
    ]


def test_c4_autonomous_results_accepted_by_someone_else_do_not_count(flow):
    pid = flow.matter()
    item = flow.item(pid)
    flow.deliver(pid, item, profile="autonomous")
    # 结算事件的操作者不是自动采纳那一档会写下的。
    flow.sql("UPDATE matter_event SET actor_kind='agent' WHERE kind='item_dispatch_settled'")

    assert flow.candidate_items() == []


def test_inbox_tasks_are_candidates_too(flow):
    inbox = str(flow.service.open_inbox(source="desktop_ui")["matter"]["public_id"])
    seen, automatic = flow.item(inbox, "订场地"), flow.item(inbox, "发邀请")
    flow.settle(inbox, seen)
    flow.tick()
    flow.deliver(inbox, automatic, profile="autonomous")

    assert flow.candidate_items() == [seen, automatic]


def test_c6_in_the_inbox_only_the_tasks_own_proposal_holds_it_back(flow):
    inbox = str(flow.service.open_inbox(source="desktop_ui")["matter"]["public_id"])
    done, waiting = flow.item(inbox, "订场地"), flow.item(inbox, "发邀请")
    first = flow.settle(inbox, done)
    flow.tick()
    flow.deliver(inbox, waiting)

    # 「发邀请」的结果在等审，不耽误「订场地」收尾。
    assert flow.candidate_items() == [done]

    flow.sql("UPDATE matter_update SET review_status='pending' WHERE item_dispatch_id=?", (first,))
    assert flow.candidate_items() == []


def test_c5_editing_the_item_afterwards_is_new_activity(flow):
    pid = flow.matter()
    item = flow.item(pid)
    quiet = flow.item(pid, "订场地")
    flow.settle(pid, item)
    flow.settle(pid, quiet)
    flow.tick()

    flow.patch_item(pid, item, {"title": "把第二版报价单发给财务"})

    # 别的行动项上的动静不算。
    assert flow.candidate_items() == [quiet]


def test_c5_dispatching_again_is_new_activity_until_that_result_is_accepted(flow):
    pid = flow.matter()
    item = flow.item(pid)
    first = flow.settle(pid, item)
    flow.tick()

    second, update_id = flow.deliver(pid, item)
    assert flow.candidate_items() == []

    flow.tick()
    flow.accept(pid, update_id)
    assert [(c["item_id"], c["dispatch_id"], c["seen_at"]) for c in flow.candidates()] == [
        (item, second, flow.now)
    ]
    assert second != first


@pytest.mark.parametrize(("is_stale", "is_candidate"), [(0, False), (1, True)])
def test_c6_a_fresh_pending_proposal_holds_the_whole_matter_back(flow, is_stale, is_candidate):
    pid = flow.matter()
    item = flow.item(pid)
    flow.settle(pid, item)
    other = flow.matter("年会筹备")
    kept = flow.item(other, "订场地")
    flow.settle(other, kept)

    flow.sql(
        "INSERT INTO matter_update (matter_id, review_status, is_stale, summary, "
        "anchored_matter_version, created_by_kind, created_at) "
        "VALUES (1, 'pending', ?, '把截止日改到周五', 1, 'agent', ?)",
        (is_stale, flow.now),
    )

    assert flow.candidate_items() == ([item, kept] if is_candidate else [kept])


def test_candidates_filters_and_order(flow):
    pid = flow.matter()
    first = flow.item(pid, "订场地")
    second = flow.item(pid, "定预算")
    flow.settle(pid, first)
    first_seen = flow.now
    flow.tick(HOUR_MS)
    flow.settle(pid, second)
    second_seen = flow.now
    other = flow.matter("年会筹备")
    third = flow.item(other, "发邀请")
    flow.tick(HOUR_MS)
    flow.settle(other, third)

    assert flow.candidate_items() == [first, second, third]
    assert flow.candidate_items(matter_id=1) == [first, second]
    assert flow.candidate_items(limit=2) == [first, second]
    # 时间下界含端点。
    assert flow.candidate_items(since_ms=second_seen) == [second, third]
    assert flow.candidate_items(since_ms=second_seen + 1) == [third]
    assert flow.candidate_items(since_ms=first_seen - DAY_MS) == [first, second, third]


def test_same_moment_candidates_are_ordered_by_item_id(flow):
    pid = flow.matter()
    items = [flow.item(pid, f"任务 {n}") for n in range(3)]
    for item in reversed(items):
        flow.settle(pid, item)
    flow.sql("UPDATE matter_item_dispatch SET ended_at=?, updated_at=?", (flow.now, flow.now))

    assert flow.candidate_items() == items


# ── 作答：关闭 ────────────────────────────────────────────────────────────────


def test_close_marks_the_item_done_through_the_ordinary_item_update(flow):
    pid = flow.matter()
    item = flow.item(pid)
    dispatch = flow.settle(pid, item)
    flow.tick(DAY_MS)
    before = len(flow.events(pid))

    result = flow.answer(pid, "close", [(item, dispatch)])

    assert result == {"closed": [item], "declined": [], "skipped": [], "version": flow.version(pid)}
    closed = flow.get_item(pid, item)
    assert closed["status"] == "done"
    assert closed["completed_at"] == flow.now
    assert closed["deleted_at"] is None
    events = flow.events(pid)
    assert len(events) == before + 1
    event = events[-1]
    assert event["kind"] == "item_updated"
    assert event["item_id"] == item
    assert event["dedupe_key"] == f"item_close:{item}:{dispatch}"
    assert (event["actor_kind"], event["source"]) == ("user", "desktop_ui")
    assert event["payload"]["fields"] == ["completed_at", "status"]
    assert flow.candidate_items() == []


def test_close_records_the_source_and_actor_of_the_request(flow):
    pid = flow.matter()
    item = flow.item(pid)
    dispatch = flow.settle(pid, item)
    flow.tick(DAY_MS)

    flow.answer(pid, "close", [(item, dispatch)], source="tray_popover", actor=Actor(actor_id="owner"))

    event = flow.events(pid)[-1]
    assert (event["source"], event["actor_kind"], event["actor_id"]) == ("tray_popover", "user", "owner")


def test_close_can_be_undone_from_the_matter_page_and_is_not_proposed_again(flow):
    pid = flow.matter()
    item = flow.item(pid)
    dispatch = flow.settle(pid, item)
    flow.tick(DAY_MS)
    flow.answer(pid, "close", [(item, dispatch)])
    flow.tick()

    flow.patch_item(pid, item, {"status": "open", "completed_at": None})

    reopened = flow.get_item(pid, item)
    assert (reopened["status"], reopened["completed_at"]) == ("open", None)
    assert flow.candidate_items() == []


def test_close_triggers_nothing_outward_and_does_not_start_the_successor(flow):
    pid = flow.matter()
    item = flow.item(pid, "定预算")
    successor = flow.item(pid, "订场地", owner_kind="agent")
    add_item_dep(
        flow.service, pid, successor, item,
        expected_version=None, idempotency_key=flow.key("dep"), source="desktop_ui",
    )
    dispatch = flow.settle(pid, item)
    flow.tick(DAY_MS)
    before = flow.counts()
    assert before["matter_item_dispatch"] == 1 and before["async_jobs"] == 1

    with patch("src.matters.service.safe_publish") as publish:
        flow.answer(pid, "close", [(item, dispatch)])

    assert flow.counts() == before
    # 后置任务解除了阻塞，但没有被派发。
    with flow.service.repository.connect() as conn:
        assert blocked_by(conn, successor) == []
    assert flow.service.list_dispatches(pid, item_id=successor) == []
    assert flow.get_item(pid, successor)["status"] == "open"
    # 提交后只广播了事项刷新。
    assert [call.args[0] for call in publish.call_args_list] == ["matter.changed"]


def test_close_changes_only_status_and_completed_at(flow):
    pid = flow.matter()
    item = flow.item(pid, "定预算", priority="p0", description="先问财务")
    dispatch = flow.settle(pid, item)
    flow.tick(DAY_MS)
    before = flow.get_item(pid, item)

    flow.answer(pid, "close", [(item, dispatch)])

    after = flow.get_item(pid, item)
    changed = {key for key in before if before[key] != after[key]}
    # 另外两列是行自己的记账（改动时刻和行版本）。
    assert changed == {"status", "completed_at", "updated_at", "version"}


# ── 作答：服务端重新核对（S4）────────────────────────────────────────────────


def test_answer_rechecks_every_item_and_skips_the_ones_that_no_longer_qualify(flow):
    pid = flow.matter()
    good = flow.item(pid, "定预算")
    edited = flow.item(pid, "订场地")
    redone = flow.item(pid, "发邀请")
    never = flow.item(pid, "写总结")
    good_dispatch = flow.settle(pid, good)
    edited_dispatch = flow.settle(pid, edited)
    old_dispatch = flow.settle(pid, redone)
    flow.tick()
    redone_dispatch = flow.settle(pid, redone)
    other = flow.matter("年会筹备")
    foreign = flow.item(other, "订酒店")
    foreign_dispatch = flow.settle(other, foreign)
    flow.tick(DAY_MS)
    flow.patch_item(pid, edited, {"title": "订另一个场地"})
    flow.tick()

    result = flow.answer(
        pid,
        "close",
        [
            (foreign, foreign_dispatch),  # 别的事项的行动项
            (edited, edited_dispatch),  # 提议之后又有新动静
            (redone, old_dispatch),  # 带来的不是最新那次派发
            (never, good_dispatch),  # 没有派发过，借了别人的派发编号
            (good, good_dispatch),
        ],
    )

    assert result["closed"] == [good]
    assert result["skipped"] == [
        {"item_id": foreign, "code": "not_candidate"},
        {"item_id": edited, "code": "not_candidate"},
        {"item_id": redone, "code": "not_candidate"},
        {"item_id": never, "code": "not_candidate"},
    ]
    assert flow.get_item(other, foreign)["status"] == "open"
    for item in (edited, redone, never):
        assert flow.get_item(pid, item)["status"] == "open"
    # 没被跳过的那条照常是候选：最新的派发编号带对了就能关。
    assert flow.candidate_items(matter_id=1) == [redone]
    assert flow.answer(pid, "close", [(redone, redone_dispatch)])["closed"] == [redone]


@pytest.mark.parametrize("decision", CLOSURE_DECISIONS)
def test_nothing_handled_is_a_conflict_and_writes_nothing(flow, decision):
    pid = flow.matter()
    item = flow.item(pid)
    dispatch = flow.settle(pid, item)
    flow.tick(DAY_MS)
    flow.patch_item(pid, item, {"title": "改过的标题"})
    flow.tick()
    version, events = flow.version(pid), len(flow.events(pid))

    _refused("E_INVALID_STATE", flow.answer, pid, decision, [(item, dispatch)])

    assert (flow.version(pid), len(flow.events(pid))) == (version, events)
    assert flow.get_item(pid, item)["status"] == "open"


def test_partly_skipped_is_still_a_success(flow):
    pid = flow.matter()
    good = flow.item(pid, "定预算")
    waiting = flow.item(pid, "订场地", status="waiting")
    good_dispatch = flow.settle(pid, good)
    waiting_dispatch = flow.settle(pid, waiting)
    flow.tick(DAY_MS)

    result = flow.answer(pid, "close", [(waiting, waiting_dispatch), (good, good_dispatch)])

    assert result["closed"] == [good]
    assert result["skipped"] == [{"item_id": waiting, "code": "not_candidate"}]
    assert flow.get_item(pid, waiting)["status"] == "waiting"


def test_item_changed_between_the_check_and_the_close_is_a_conflict(flow, monkeypatch):
    pid = flow.matter()
    raced = flow.item(pid, "定预算")
    calm = flow.item(pid, "订场地")
    raced_dispatch = flow.settle(pid, raced)
    calm_dispatch = flow.settle(pid, calm)
    flow.tick(DAY_MS)
    real_update = flow.service.update_item
    stale_version = flow.version(pid)

    def racing_update(public_id, item_id, patch_data, **mutation):
        if item_id == raced and "title" not in patch_data:
            # 核对通过之后、关闭落库之前，这条行动项在别处被改了。
            real_update(
                public_id, raced, {"title": "预算改成两版"},
                expected_version=stale_version, idempotency_key="race", source="desktop_ui",
            )
        return real_update(public_id, item_id, patch_data, **mutation)

    monkeypatch.setattr(flow.service, "update_item", racing_update)

    result = flow.answer(pid, "close", [(raced, raced_dispatch), (calm, calm_dispatch)])

    assert result["closed"] == [calm]
    assert result["skipped"] == [{"item_id": raced, "code": "conflict"}]
    assert result["version"] == flow.version(pid)
    assert flow.get_item(pid, raced)["status"] == "open"
    assert flow.get_item(pid, calm)["status"] == "done"


def test_other_errors_from_the_item_update_are_not_swallowed(flow, monkeypatch):
    pid = flow.matter()
    item = flow.item(pid)
    dispatch = flow.settle(pid, item)

    def broken(*_args, **_kwargs):
        raise MatterError("E_CHILD_NOT_FOUND", "item not found")

    monkeypatch.setattr(flow.service, "update_item", broken)

    _refused("E_CHILD_NOT_FOUND", flow.answer, pid, "close", [(item, dispatch)])


def test_explicit_expected_version_is_honoured(flow):
    pid = flow.matter()
    item = flow.item(pid)
    dispatch = flow.settle(pid, item)

    _refused(
        "E_INVALID_STATE",
        flow.answer, pid, "close", [(item, dispatch)], expected_version=flow.version(pid) + 5,
    )
    assert flow.get_item(pid, item)["status"] == "open"

    result = flow.answer(pid, "close", [(item, dispatch)], expected_version=flow.version(pid))
    assert result["closed"] == [item]


# ── 作答：不用了 ──────────────────────────────────────────────────────────────


def test_decline_only_appends_an_event(flow):
    pid = flow.matter()
    item = flow.item(pid)
    other = flow.item(pid, "订场地")
    dispatch = flow.settle(pid, item)
    other_dispatch = flow.settle(pid, other)
    flow.tick(DAY_MS)
    matter_before = flow.service.get_matter(pid)["matter"]
    item_before = flow.get_item(pid, item)
    events_before = len(flow.events(pid))
    counts_before = flow.counts()

    with patch("src.matters.service.safe_publish") as publish:
        result = flow.answer(pid, "decline", [(item, dispatch), (other, other_dispatch)])

    assert result == {
        "closed": [],
        "declined": [item, other],
        "skipped": [],
        "version": matter_before["version"],
    }
    # 不改事项版本和 last_activity_at，不动行动项。
    assert flow.service.get_matter(pid)["matter"] == matter_before
    assert flow.get_item(pid, item) == item_before
    assert flow.counts() == counts_before
    added = flow.events(pid)[events_before:]
    assert [(e["kind"], e["item_id"], e["dedupe_key"]) for e in added] == [
        (ITEM_CLOSE_DECLINED, item, f"item_close_declined:{item}:{dispatch}"),
        (ITEM_CLOSE_DECLINED, other, f"item_close_declined:{other}:{other_dispatch}"),
    ]
    first = added[0]
    assert (first["actor_kind"], first["source"], first["happened_at"]) == ("user", "desktop_ui", flow.now)
    assert first["payload"]["dispatch_id"] == dispatch
    # 载荷只有派发编号，外加事件写入口统一补的三个键。
    assert set(first["payload"]) == {"dispatch_id", "source", "reason", "idempotency_key"}
    assert [call.args[0] for call in publish.call_args_list] == ["matter.changed"]
    assert flow.candidate_items() == []


def test_declined_item_is_proposed_again_only_after_a_new_accepted_result(flow):
    pid = flow.matter()
    item = flow.item(pid)
    first = flow.settle(pid, item)
    flow.tick(DAY_MS)
    flow.answer(pid, "decline", [(item, first)])
    flow.tick(30 * DAY_MS)
    assert flow.candidate_items() == []

    second, update_id = flow.deliver(pid, item)
    assert flow.candidate_items() == []
    flow.tick()
    flow.accept(pid, update_id)

    assert [(c["item_id"], c["dispatch_id"]) for c in flow.candidates()] == [(item, second)]
    # 上一次的「不用了」只对上一次派发算数。
    flow.tick(DAY_MS)
    assert flow.answer(pid, "close", [(item, second)])["closed"] == [item]


# ── 作答：重放 ────────────────────────────────────────────────────────────────


def test_replaying_a_close_returns_the_first_result_without_writing(flow):
    pid = flow.matter()
    item = flow.item(pid)
    dispatch = flow.settle(pid, item)
    flow.tick(DAY_MS)
    first = flow.answer(pid, "close", [(item, dispatch)])
    flow.tick()
    events = len(flow.events(pid))

    again = flow.answer(pid, "close", [(item, dispatch)])

    assert again == first
    assert len(flow.events(pid)) == events
    assert flow.get_item(pid, item)["completed_at"] == flow.now - 1000


def test_replaying_a_close_after_the_item_was_reopened_does_not_close_it_again(flow):
    pid = flow.matter()
    item = flow.item(pid)
    dispatch = flow.settle(pid, item)
    flow.tick(DAY_MS)
    flow.answer(pid, "close", [(item, dispatch)])
    flow.tick()
    flow.patch_item(pid, item, {"status": "open", "completed_at": None})
    flow.tick()

    again = flow.answer(pid, "close", [(item, dispatch)])

    assert again["closed"] == [item]
    assert flow.get_item(pid, item)["status"] == "open"


def test_replaying_a_decline_returns_the_first_result_without_writing(flow):
    pid = flow.matter()
    item = flow.item(pid)
    dispatch = flow.settle(pid, item)
    flow.tick(DAY_MS)
    first = flow.answer(pid, "decline", [(item, dispatch)])
    flow.tick()
    events = len(flow.events(pid))

    again = flow.answer(pid, "decline", [(item, dispatch)])

    assert again == first
    assert len(flow.events(pid)) == events


def test_an_answered_item_keeps_its_first_answer_whatever_is_sent_later(flow):
    pid = flow.matter()
    declined = flow.item(pid, "定预算")
    closed = flow.item(pid, "订场地")
    declined_dispatch = flow.settle(pid, declined)
    closed_dispatch = flow.settle(pid, closed)
    flow.tick(DAY_MS)
    flow.answer(pid, "decline", [(declined, declined_dispatch)])
    flow.answer(pid, "close", [(closed, closed_dispatch)])
    flow.tick()
    events = len(flow.events(pid))

    # 一张过时的卡反着再答一遍。
    assert flow.answer(pid, "close", [(declined, declined_dispatch)])["declined"] == [declined]
    assert flow.answer(pid, "decline", [(closed, closed_dispatch)])["closed"] == [closed]

    assert flow.get_item(pid, declined)["status"] == "open"
    assert flow.get_item(pid, closed)["status"] == "done"
    assert len(flow.events(pid)) == events


def test_an_answer_recorded_under_another_matter_is_not_replayed_here(flow):
    pid = flow.matter()
    item = flow.item(pid)
    dispatch = flow.settle(pid, item)
    other = flow.matter("年会筹备")
    flow.settle(other, flow.item(other, "订场地"))
    flow.tick(DAY_MS)
    flow.answer(pid, "close", [(item, dispatch)])

    # 同一对编号拿到别的事项名下去答：不算重放，也不是那件事项的候选。
    _refused("E_INVALID_STATE", flow.answer, other, "close", [(item, dispatch)])


# ── 作答：参数 ────────────────────────────────────────────────────────────────


def test_answer_argument_errors(flow):
    pid = flow.matter()
    item = flow.item(pid)
    dispatch = flow.settle(pid, item)

    _refused("E_MATTER_NOT_FOUND", flow.answer, "MAT-9999", "close", [(item, dispatch)])
    _refused("E_INVALID_ARG", flow.answer, pid, "close", [(item, dispatch), (item, dispatch + 1)])
    _refused("E_INVALID_ARG", flow.answer, pid, "reopen", [(item, dispatch)])
    _refused("E_INVALID_ARG", flow.answer, pid, "close", [(item, dispatch)], actor=Actor(kind="robot"))
    assert flow.get_item(pid, item)["status"] == "open"


def test_a_full_card_can_be_closed_in_one_answer(flow):
    pid = flow.matter()
    pairs = []
    for n in range(CLOSE_ITEMS_PER_CARD):
        item = flow.item(pid, f"任务 {n}")
        pairs.append((item, flow.settle(pid, item)))
    flow.tick(DAY_MS)

    result = flow.answer(pid, "close", pairs)

    assert result["closed"] == [item for item, _ in pairs]
    assert result["skipped"] == []
    assert result["version"] == flow.version(pid)
    with sqlite3.connect(flow.db) as conn:
        done = conn.execute("SELECT COUNT(*) FROM matter_item WHERE status='done'").fetchone()[0]
    assert done == CLOSE_ITEMS_PER_CARD


# ── S2：只有界面的接口能作答 ──────────────────────────────────────────────────


def _mentions(directory: pathlib.Path, needles: tuple[str, ...], suffixes: tuple[str, ...]) -> list[str]:
    found = []
    for path in sorted(directory.rglob("*")):
        if path.suffix in suffixes and "__pycache__" not in path.parts:
            text = path.read_text(encoding="utf-8", errors="ignore")
            if any(needle in text for needle in needles):
                found.append(str(path.relative_to(ROOT)))
    return found


def test_the_write_function_is_only_reachable_from_the_closure_route():
    assert _mentions(ROOT / "src", ("answer_item_closures",), (".py",)) == [
        "src/api/routers/matter_closure.py",
        "src/matters/closure.py",
    ]
    # 模块本身也只被读模型（只读的候选查询）、新路由和它的请求模型引用。
    assert _mentions(ROOT / "src", ("matters.closure", "matters import closure"), (".py",)) == [
        "src/api/routers/matter_closure.py",
        "src/api/schemas/matter_closure.py",
        "src/decisions/read_model.py",
    ]


def test_read_model_imports_only_the_read_side():
    source = (ROOT / "src/decisions/read_model.py").read_text(encoding="utf-8")

    assert "closure_candidates" in source
    assert "answer_item_closures" not in source


def test_no_gateway_or_mcp_tool_can_answer_a_closure():
    needles = ("item-closures", "item_closures", "itemClosures", "matter_closure", "item_close")
    assert _mentions(ROOT / "frontend/src/ai-gateway", needles, (".ts", ".tsx")) == []
    assert _mentions(ROOT / "src/skills", needles, (".py",)) == []
    assert _mentions(ROOT / "src/proactive", needles, (".py",)) == []
    assert _mentions(ROOT / "src/agents", needles, (".py",)) == []
