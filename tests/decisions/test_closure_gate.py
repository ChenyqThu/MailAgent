"""阶段 6 验收门 1：收尾提议（契约 6.3）。

    一条行动项的派发结果被用户在界面上采纳，此后 24 小时没有针对它的任何事件。到下一个
    收尾时刻之后，读模型返回一张含它的确认关闭卡，之前不返回。对这张卡答「关闭」后，它的
    状态是已完成，卡不再返回，库里没有新增任何派发、任务、延迟发送和通知。换一条同样的
    行动项答「不用了」，卡不再返回；它再被派发、结果再被采纳并满足时间条件后，卡重新返回。

用假时钟走完这条时间线。派发、交付、采纳、作答都走真实的服务层，读走真实的读模型。
"""

from __future__ import annotations

from src.decisions.read_model import build_decisions
from src.llm_agent.client import LLMClient
from src.notify.center import NotifyCenter

from tests.decisions.closure_flow import DAY_MS, MONDAY_10AM, Flow, la
from tests.decisions.conftest import FakeGateway


def _close_cards(flow: Flow, world, now_ms: int) -> list[dict]:
    data = build_decisions(
        sync_db_path=world.sync_db,
        chat_db_path=world.chat_db,
        custom_agents_enabled=True,
        now_ms=now_ms,
        transport=FakeGateway().transport,
    )
    assert data["sources"][6]["status"] == "ok"
    return [item for item in data["items"] if item["kind"] == "close"]


def _listed(cards: list[dict]) -> list[tuple[int, int]]:
    return [(e["item_id"], e["dispatch_id"]) for card in cards for e in card["close"]["items"]]


def test_gate_1_wrap_up_proposal(world, tmp_path, monkeypatch):
    flow = Flow(tmp_path)
    outward: list[str] = []

    def record(name, real=None):
        def called(*args, **kwargs):
            outward.append(name)
            if real is None:
                raise AssertionError(f"{name} must not be called")
            return real(*args, **kwargs)

        return called

    monkeypatch.setattr(LLMClient, "classify", record("model"))
    monkeypatch.setattr(LLMClient, "run_tool_loop", record("model"))
    monkeypatch.setattr("src.proactive.deliver.deliver", record("deliver"))
    # 交付提案时现有流程会发一条「待审阅」通知，所以这一处放行并计数，下面按阶段比较。
    monkeypatch.setattr(NotifyCenter, "publish", record("notify", NotifyCenter.publish))

    pid = flow.matter("供应商比价")
    to_close = flow.item(pid, "把报价单发给财务")
    to_decline = flow.item(pid, "给第二家回电话")
    tuesday_5pm = la(2026, 12, 15, 17)

    # 周一 10:00，两条行动项的派发结果先后被用户在界面上采纳。
    close_dispatch = flow.settle_at(pid, to_close, MONDAY_10AM)
    decline_dispatch = flow.settle_at(pid, to_decline, MONDAY_10AM + 60_000)
    assert flow.get_item(pid, to_close)["status"] == "open"

    # 到下一个收尾时刻之前不返回：刚采纳、当天傍晚、满 24 小时、周二 17:00 前一毫秒。
    for now in (flow.now, la(2026, 12, 14, 17), MONDAY_10AM + DAY_MS + 60_000, tuesday_5pm - 1):
        assert _close_cards(flow, world, now) == []

    # 周二 17:00 起返回一张卡，含这两条。
    cards = _close_cards(flow, world, tuesday_5pm)
    assert len(cards) == 1
    assert _listed(cards) == [(to_close, close_dispatch), (to_decline, decline_dispatch)]
    assert cards[0]["matter"]["public_id"] == pid

    # 答「关闭」：状态已完成，库里没有新增派发、任务、延迟发送和通知。
    flow.now = tuesday_5pm + 10 * 60_000
    rows_before, outward_before = flow.counts(), list(outward)
    closed = flow.answer(pid, "close", [(to_close, close_dispatch)])

    assert closed["closed"] == [to_close]
    item = flow.get_item(pid, to_close)
    assert (item["status"], item["completed_at"]) == ("done", flow.now)
    assert flow.counts() == rows_before
    assert outward == outward_before
    assert _listed(_close_cards(flow, world, flow.now)) == [(to_decline, decline_dispatch)]

    # 另一条答「不用了」：行动项不动，卡不再返回，同样没有对外动作。
    flow.tick(60_000)
    declined = flow.answer(pid, "decline", [(to_decline, decline_dispatch)])

    assert declined["declined"] == [to_decline]
    assert flow.get_item(pid, to_decline)["status"] == "open"
    assert flow.counts() == rows_before
    assert outward == outward_before
    for now in (flow.now, la(2026, 12, 16, 17), la(2026, 12, 22, 17)):
        assert _close_cards(flow, world, now) == []

    # 周三 11:00 它再被派发，结果再被采纳：满 24 小时后的第一个收尾时刻（周四 17:00）重新返回。
    again_dispatch = flow.settle_at(pid, to_decline, la(2026, 12, 16, 11))
    assert again_dispatch != decline_dispatch
    thursday_5pm = la(2026, 12, 17, 17)

    assert _close_cards(flow, world, la(2026, 12, 16, 17)) == []
    assert _close_cards(flow, world, thursday_5pm - 1) == []
    cards = _close_cards(flow, world, thursday_5pm)
    assert _listed(cards) == [(to_decline, again_dispatch)]
    assert cards[0]["id"] == f"closure:{pid}:{again_dispatch}"
    assert cards[0]["waiting_since_ms"] == thursday_5pm

    # 已关闭的那条始终没有回来；读了这么多次，模型和主动投递一次都没被调用。
    assert flow.get_item(pid, to_close)["status"] == "done"
    assert "model" not in outward and "deliver" not in outward
