"""决策读模型的第七个来源：收尾提议（阶段 6 契约 3.2、3.3；安全线 S1）。

候选的数据条件钉在 ``tests/matters/test_item_closure.py``；这里钉读模型自己的部分：什么时候
提议（安静期、收尾时刻、提议留多久、暂停）、卡片的形状和编号、排序、过滤、两个上限、
来源失败、只读。期望值一律手写。派发和采纳走真实的服务层，其余来源的行直接写表。
"""

from __future__ import annotations

import sqlite3

import pytest

from src.api.schemas.decisions import DecisionListData
from src.decisions import read_model
from src.decisions.read_model import build_decisions
from src.llm_agent.client import LLMClient
from src.notify.center import NotifyCenter

from tests.decisions.closure_flow import DAY_MS, HOUR_MS, MONDAY_10AM, Flow, la
from tests.decisions.conftest import FakeGateway, find, ids

TUESDAY_5PM = la(2026, 12, 15, 17)
WEDNESDAY_5PM = la(2026, 12, 16, 17)


@pytest.fixture
def flow(world, tmp_path) -> Flow:
    # 和 ``world`` 是同一个事项库：事项、行动项、派发经服务层建，别的来源的行经 ``world`` 写表。
    return Flow(tmp_path)


def run(world, *, now_ms, **kwargs):
    return build_decisions(
        sync_db_path=world.sync_db,
        chat_db_path=world.chat_db,
        custom_agents_enabled=True,
        now_ms=now_ms,
        transport=FakeGateway().transport,
        **kwargs,
    )


def closure_ids(world, **kwargs) -> list[str]:
    return [i for i in ids(run(world, **kwargs)["items"]) if i.startswith("closure:")]


# ── 什么时候提议（C7、C8、暂停）───────────────────────────────────────────────


def test_proposed_at_the_first_wrap_up_after_a_quiet_day(world, flow):
    pid = flow.matter()
    item = flow.item(pid)
    dispatch = flow.settle_at(pid, item, MONDAY_10AM)

    # 当天傍晚不提：安静期没满。第二个工作日 17:00 之前也不提。
    assert closure_ids(world, now_ms=MONDAY_10AM) == []
    assert closure_ids(world, now_ms=la(2026, 12, 14, 17)) == []
    assert closure_ids(world, now_ms=MONDAY_10AM + DAY_MS) == []
    assert closure_ids(world, now_ms=TUESDAY_5PM - 1) == []

    data = run(world, now_ms=TUESDAY_5PM)

    assert ids(data["items"]) == [f"closure:{pid}:{dispatch}"]
    assert data["items"][0]["waiting_since_ms"] == TUESDAY_5PM


def test_quiet_period_is_exactly_24_hours(world, flow):
    pid = flow.matter()
    on_time = flow.item(pid, "定预算")
    late = flow.item(pid, "订场地")
    # 周一 17:00 整看过的，周二 17:00 正好满 24 小时；晚一毫秒的要等周三。
    flow.settle_at(pid, on_time, la(2026, 12, 14, 17))
    flow.settle_at(pid, late, la(2026, 12, 14, 17) + 3001)

    def shown(now_ms):
        cards = [i for i in run(world, now_ms=now_ms)["items"] if i["kind"] == "close"]
        return [entry["item_id"] for card in cards for entry in card["close"]["items"]]

    assert shown(TUESDAY_5PM - 1) == []
    assert shown(TUESDAY_5PM) == [on_time]
    assert shown(WEDNESDAY_5PM - 1) == [on_time]
    assert shown(WEDNESDAY_5PM) == [on_time, late]


def test_result_seen_on_friday_is_proposed_on_monday(world, flow):
    pid = flow.matter()
    item = flow.item(pid)
    flow.settle_at(pid, item, la(2026, 12, 18, 12))

    assert closure_ids(world, now_ms=la(2026, 12, 19, 17)) == []
    assert closure_ids(world, now_ms=la(2026, 12, 20, 17)) == []
    assert closure_ids(world, now_ms=la(2026, 12, 21, 17) - 1) == []
    assert len(closure_ids(world, now_ms=la(2026, 12, 21, 17))) == 1


def test_wrap_up_follows_the_work_hours_and_zone_in_settings(world, flow):
    pid = flow.matter()
    item = flow.item(pid)
    flow.settle_at(pid, item, MONDAY_10AM)

    flow.settings(work_end="15:30")
    assert closure_ids(world, now_ms=la(2026, 12, 15, 14, 30) - 1) == []
    assert len(closure_ids(world, now_ms=la(2026, 12, 15, 14, 30))) == 1

    # 换成东京时区：周一 10:00（洛杉矶）是东京周二 03:00，满 24 小时后的第一个 17:00
    # 是东京周三 17:00，也就是洛杉矶周三 00:00。
    flow.settings(work_end="18:00", timezone="Asia/Tokyo")
    assert closure_ids(world, now_ms=la(2026, 12, 16, 0) - 1) == []
    assert len(closure_ids(world, now_ms=la(2026, 12, 16, 0))) == 1


def test_unanswered_card_stays_for_14_days_after_the_result_was_seen(world, flow):
    pid = flow.matter()
    item = flow.item(pid)
    dispatch = flow.settle_at(pid, item, MONDAY_10AM)
    card = f"closure:{pid}:{dispatch}"

    assert closure_ids(world, now_ms=MONDAY_10AM + 7 * DAY_MS) == [card]
    assert closure_ids(world, now_ms=MONDAY_10AM + 14 * DAY_MS) == [card]
    assert closure_ids(world, now_ms=MONDAY_10AM + 14 * DAY_MS + 1) == []
    assert closure_ids(world, now_ms=MONDAY_10AM + 60 * DAY_MS) == []


def test_automatically_accepted_inbox_results_are_proposed_too(world, flow):
    inbox = str(flow.service.open_inbox(source="desktop_ui")["matter"]["public_id"])
    item = flow.item(inbox)
    dispatch, _ = flow.deliver(inbox, item, profile="autonomous")

    assert closure_ids(world, now_ms=TUESDAY_5PM - 1) == []
    [card] = [c for c in run(world, now_ms=TUESDAY_5PM)["items"] if c["kind"] == "close"]
    assert card["matter"]["builtin"] == "inbox"
    assert card["close"]["items"][0]["dispatch_id"] == dispatch


def test_paused_proposes_nothing(world, flow):
    pid = flow.matter()
    flow.settle_at(pid, flow.item(pid), MONDAY_10AM)
    flow.settings(paused=True)

    data = run(world, now_ms=TUESDAY_5PM)

    assert data["items"] == []
    assert data["sources"][6] == {
        "source": "closure",
        "status": "ok",
        "error_code": None,
        "truncated": False,
    }

    flow.settings(paused=False)
    assert len(closure_ids(world, now_ms=TUESDAY_5PM)) == 1


def test_no_work_days_means_no_wrap_up_and_no_card(world, flow):
    pid = flow.matter()
    flow.settle_at(pid, flow.item(pid), MONDAY_10AM)
    flow.settings(work_days=[])

    assert closure_ids(world, now_ms=MONDAY_10AM + 10 * DAY_MS) == []


# ── 卡片的形状和编号 ──────────────────────────────────────────────────────────


def test_full_card_shape(world, flow):
    pid = flow.matter("供应商比价")
    first = flow.item(pid, "把报价单发给财务")
    second = flow.item(pid, "给第二家回电话")
    first_dispatch = flow.settle_at(pid, first, MONDAY_10AM)
    second_dispatch = flow.settle_at(pid, second, MONDAY_10AM + 2 * DAY_MS)
    # 第二条周三 10:00 看过，周四 17:00 提议。
    now = la(2026, 12, 17, 17)

    data = run(world, now_ms=now)

    assert data["items"] == [
        {
            "id": f"closure:{pid}:{second_dispatch}",
            "kind": "close",
            "bucket": "waiting",
            "urgency": "info",
            # 卡内各条提议时刻里最早的那个。
            "waiting_since_ms": TUESDAY_5PM,
            "answerable": "yes",
            "answerable_reason": None,
            "matter": {"public_id": pid, "title": "供应商比价", "priority": "p1", "builtin": None},
            "basis": {
                "matter_version": flow.version(pid),
                "anchored_matter_version": None,
                # 卡内最晚的「看过」时刻。
                "source_updated_at_ms": MONDAY_10AM + 2 * DAY_MS,
                "attempt": None,
            },
            "answer_via": {
                "route": "matter_item_closure",
                "matter_public_id": pid,
                "update_id": None,
                "signal_id": None,
                "dispatch_id": None,
                "session_id": None,
                "expected_version": None,
                "suggestion_id": None,
                "draft_id": None,
            },
            "source_ref": {"table": "matter_item_dispatch", "row_id": second_dispatch},
            "review": None,
            "reminder": None,
            "answer": None,
            "approve": None,
            "start": None,
            "close": {
                "items": [
                    {
                        "item_id": first,
                        "item_title": "把报价单发给财务",
                        "dispatch_id": first_dispatch,
                        "seen_at_ms": MONDAY_10AM,
                    },
                    {
                        "item_id": second,
                        "item_title": "给第二家回电话",
                        "dispatch_id": second_dispatch,
                        "seen_at_ms": MONDAY_10AM + 2 * DAY_MS,
                    },
                ]
            },
            "send": None,
        }
    ]
    assert [s["source"] for s in data["sources"]] == [
        "proposal", "attention", "dispatch", "agent_run", "chat_session", "suggestion", "closure",
        "item_draft",
    ]
    assert data["sources"][6] == {
        "source": "closure",
        "status": "ok",
        "error_code": None,
        "truncated": False,
    }
    DecisionListData.model_validate(data)


def test_one_card_per_matter(world, flow):
    first = flow.matter("供应商比价")
    second = flow.matter("年会筹备")
    a = flow.item(first, "定预算")
    b = flow.item(second, "订场地")
    c = flow.item(first, "发邀请")
    da = flow.settle_at(first, a, MONDAY_10AM)
    db = flow.settle_at(second, b, MONDAY_10AM + HOUR_MS)
    dc = flow.settle_at(first, c, MONDAY_10AM + 2 * HOUR_MS)

    items = run(world, now_ms=TUESDAY_5PM)["items"]

    assert sorted(ids(items)) == sorted([f"closure:{first}:{dc}", f"closure:{second}:{db}"])
    assert [(e["item_id"], e["dispatch_id"]) for e in find(items, f"closure:{first}:{dc}")["close"]["items"]] == [
        (a, da),
        (c, dc),
    ]
    assert [e["item_id"] for e in find(items, f"closure:{second}:{db}")["close"]["items"]] == [b]


def test_card_id_changes_when_a_later_item_joins(world, flow):
    pid = flow.matter()
    early = flow.item(pid, "定预算")
    later = flow.item(pid, "订场地")
    early_dispatch = flow.settle_at(pid, early, MONDAY_10AM)
    later_dispatch = flow.settle_at(pid, later, MONDAY_10AM + DAY_MS)

    # 周二傍晚只有第一条到了提议时刻；第二条周三傍晚加进来，是一张新卡。
    assert closure_ids(world, now_ms=TUESDAY_5PM) == [f"closure:{pid}:{early_dispatch}"]
    assert closure_ids(world, now_ms=WEDNESDAY_5PM - 1) == [f"closure:{pid}:{early_dispatch}"]
    assert closure_ids(world, now_ms=WEDNESDAY_5PM) == [f"closure:{pid}:{later_dispatch}"]


def test_item_ticked_off_on_the_matter_page_leaves_the_card(world, flow):
    pid = flow.matter()
    kept = flow.item(pid, "定预算")
    ticked = flow.item(pid, "订场地")
    kept_dispatch = flow.settle_at(pid, kept, MONDAY_10AM)
    flow.settle_at(pid, ticked, MONDAY_10AM + HOUR_MS)
    flow.now = TUESDAY_5PM
    flow.patch_item(pid, ticked, {"status": "done", "completed_at": TUESDAY_5PM})

    items = run(world, now_ms=TUESDAY_5PM + HOUR_MS)["items"]

    assert ids(items) == [f"closure:{pid}:{kept_dispatch}"]
    assert [e["item_id"] for e in items[0]["close"]["items"]] == [kept]


# ── 过滤、排序、去重 ──────────────────────────────────────────────────────────


def test_kind_and_matter_filters(world, flow):
    first = flow.matter("供应商比价")
    second = flow.matter("年会筹备")
    d1 = flow.settle_at(first, flow.item(first), MONDAY_10AM)
    d2 = flow.settle_at(second, flow.item(second, "订场地"), MONDAY_10AM + HOUR_MS)
    sid = world.suggestion(flow.matter_id(second))

    assert ids(run(world, now_ms=TUESDAY_5PM, kinds=frozenset({"close"}))["items"]) == [
        f"closure:{first}:{d1}",
        f"closure:{second}:{d2}",
    ]
    assert ids(run(world, now_ms=TUESDAY_5PM, kinds=frozenset({"start"}))["items"]) == [
        f"suggestion:{sid}"
    ]
    assert ids(run(world, now_ms=TUESDAY_5PM, matter=first)["items"]) == [f"closure:{first}:{d1}"]
    assert ids(run(world, now_ms=TUESDAY_5PM, matter=second)["items"]) == [
        f"suggestion:{sid}",
        f"closure:{second}:{d2}",
    ]
    assert run(world, now_ms=TUESDAY_5PM, bucket="expired")["items"] == []


def test_close_sorts_last_within_the_same_urgency_and_is_cut_first(world, flow):
    closing = flow.matter("供应商比价")
    dispatch = flow.settle_at(closing, flow.item(closing), MONDAY_10AM)
    # 确认关闭卡等得最久、事项优先级最高，同等紧急程度里仍排最后。
    flow.sql("UPDATE matter SET priority='p0' WHERE public_id=?", (closing,))
    other = flow.matter_id(flow.matter("年会筹备"))
    warn_start = world.suggestion(other, urgency="now", created_at=TUESDAY_5PM + 4 * HOUR_MS)
    info_start = world.suggestion(other, urgency="today", created_at=TUESDAY_5PM + 3 * HOUR_MS)
    proposal = world.update(other, created_at=TUESDAY_5PM + 2 * HOUR_MS)
    signal = world.attention(other, severity="info", first_opened_at=TUESDAY_5PM + HOUR_MS)
    now = TUESDAY_5PM + 5 * HOUR_MS

    data = run(world, now_ms=now)

    assert ids(data["items"]) == [
        f"suggestion:{warn_start}",
        f"signal:{signal}",
        f"proposal:{proposal}",
        f"suggestion:{info_start}",
        f"closure:{closing}:{dispatch}",
    ]

    cut = run(world, now_ms=now, limit=4)
    assert ids(cut["items"]) == ids(data["items"])[:4]
    assert cut["total"] == 5 and cut["has_more"] is True


def test_close_cards_among_themselves_sort_by_waiting_time(world, flow):
    first = flow.matter("供应商比价")
    second = flow.matter("年会筹备")
    # 编号小的事项后到提议时刻：顺序看的是等待时长，不是编号。
    early = flow.settle_at(second, flow.item(second, "订场地"), MONDAY_10AM)
    late = flow.settle_at(first, flow.item(first), MONDAY_10AM + DAY_MS)

    assert ids(run(world, now_ms=WEDNESDAY_5PM)["items"]) == [
        f"closure:{second}:{early}",
        f"closure:{first}:{late}",
    ]


def test_close_card_takes_no_part_in_dedupe(world, flow):
    pid = flow.matter()
    dispatch = flow.settle_at(pid, flow.item(pid), MONDAY_10AM)
    # 只有确认关闭卡、没有待审提案时，needs_review 提醒照常列出。
    signal = world.attention(flow.matter_id(pid), kind="needs_review")

    assert sorted(ids(run(world, now_ms=TUESDAY_5PM)["items"])) == sorted(
        [f"signal:{signal}", f"closure:{pid}:{dispatch}"]
    )


def test_matter_with_a_pending_proposal_gets_no_close_card(world, flow):
    pid = flow.matter()
    flow.settle_at(pid, flow.item(pid), MONDAY_10AM)
    proposal = world.update(flow.matter_id(pid))

    assert ids(run(world, now_ms=TUESDAY_5PM)["items"]) == [f"proposal:{proposal}"]


# ── 两个上限 ──────────────────────────────────────────────────────────────────


def test_a_card_lists_at_most_ten_and_the_rest_follow_once_those_are_handled(world, flow):
    pid = flow.matter()
    pairs = []
    for n in range(12):
        item = flow.item(pid, f"任务 {n}")
        pairs.append((item, flow.settle_at(pid, item, MONDAY_10AM + n * 60_000)))

    card = run(world, now_ms=TUESDAY_5PM)["items"][0]

    # 按看过的先后取前十条；编号取的是卡内最大的派发编号，不是全部候选里最大的。
    assert [(e["item_id"], e["dispatch_id"]) for e in card["close"]["items"]] == pairs[:10]
    assert card["id"] == f"closure:{pid}:{pairs[9][1]}"
    assert card["source_ref"]["row_id"] == pairs[9][1]
    assert card["basis"]["source_updated_at_ms"] == MONDAY_10AM + 9 * 60_000

    flow.now = TUESDAY_5PM
    flow.answer(pid, "close", pairs[:10])
    rest = run(world, now_ms=TUESDAY_5PM + 60_000)["items"]

    assert ids(rest) == [f"closure:{pid}:{pairs[11][1]}"]
    assert [(e["item_id"], e["dispatch_id"]) for e in rest[0]["close"]["items"]] == pairs[10:]


def test_source_cap_marks_truncated(world, flow, monkeypatch):
    monkeypatch.setattr(read_model, "MATTER_SOURCE_LIMIT", 2)
    pid = flow.matter()
    pairs = []
    for n in range(3):
        item = flow.item(pid, f"任务 {n}")
        pairs.append((item, flow.settle_at(pid, item, MONDAY_10AM + n * 60_000)))

    data = run(world, now_ms=TUESDAY_5PM)

    # 留下的是最早看过的两条。
    assert [e["item_id"] for e in data["items"][0]["close"]["items"]] == [pairs[0][0], pairs[1][0]]
    assert data["sources"][6]["truncated"] is True
    assert data["has_more"] is True

    monkeypatch.setattr(read_model, "MATTER_SOURCE_LIMIT", 3)
    exact = run(world, now_ms=TUESDAY_5PM)
    assert exact["sources"][6]["truncated"] is False and exact["has_more"] is False


# ── 来源失败、只读 ────────────────────────────────────────────────────────────


def test_closure_source_failure_leaves_the_rest(world, flow, monkeypatch):
    pid = flow.matter()
    flow.settle_at(pid, flow.item(pid), MONDAY_10AM)
    other = flow.matter_id(flow.matter("年会筹备"))
    proposal = world.update(other)
    sid = world.suggestion(other)

    def boom(*_args, **_kwargs):
        raise sqlite3.OperationalError("no such column at /Users/someone/secret/sync_store.db")

    monkeypatch.setattr(read_model, "closure_candidates", boom)
    data = run(world, now_ms=TUESDAY_5PM)

    assert sorted(ids(data["items"])) == sorted([f"proposal:{proposal}", f"suggestion:{sid}"])
    assert [s["status"] for s in data["sources"]] == ["ok"] * 6 + ["failed", "ok"]
    assert data["sources"][6] == {
        "source": "closure",
        "status": "failed",
        "error_code": "E_SOURCE_READ_FAILED",
        "truncated": False,
    }
    assert "secret" not in str(data)


def test_other_sources_failing_do_not_stop_the_close_card(world, flow, monkeypatch):
    pid = flow.matter()
    dispatch = flow.settle_at(pid, flow.item(pid), MONDAY_10AM)

    def boom(*_args):
        raise RuntimeError("x")

    for reader in ("_read_proposals", "_read_attention", "_read_dispatches", "_read_suggestions"):
        monkeypatch.setattr(read_model, reader, boom)

    data = run(world, now_ms=TUESDAY_5PM)

    assert ids(data["items"]) == [f"closure:{pid}:{dispatch}"]
    assert data["sources"][6]["status"] == "ok"


def test_reading_writes_nothing_calls_no_model_and_sends_no_notification(world, flow, monkeypatch):
    pid = flow.matter()
    flow.settle_at(pid, flow.item(pid), MONDAY_10AM)
    flow.settle_at(pid, flow.item(pid, "订场地"), MONDAY_10AM + HOUR_MS)
    calls: list[str] = []

    def record(name):
        def called(*_args, **_kwargs):
            calls.append(name)
            raise AssertionError(f"{name} must not be called while reading")

        return called

    monkeypatch.setattr(LLMClient, "classify", record("model.classify"))
    monkeypatch.setattr(LLMClient, "run_tool_loop", record("model.run_tool_loop"))
    monkeypatch.setattr(NotifyCenter, "publish", record("notify.publish"))
    monkeypatch.setattr("src.proactive.deliver.deliver", record("proactive.deliver"))
    before = world.snapshot()

    for now in (MONDAY_10AM, TUESDAY_5PM, TUESDAY_5PM + 30 * DAY_MS):
        run(world, now_ms=now)
        run(world, now_ms=now, kinds=frozenset({"close"}))
        run(world, now_ms=now, matter=pid)

    assert len(closure_ids(world, now_ms=TUESDAY_5PM)) == 1
    assert world.snapshot() == before
    assert calls == []


def test_candidate_query_refuses_to_write_on_the_read_model_connection(world, flow):
    with read_model._matter_conn(world.sync_db) as conn:
        with pytest.raises(sqlite3.OperationalError, match="readonly"):
            conn.execute("UPDATE matter_item SET status='done'")
