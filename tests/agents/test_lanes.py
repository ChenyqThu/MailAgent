"""通道分类和占用键两个纯函数（阶段 3 契约 4.1、4.3）。"""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from src.agents.lanes import LANE_CAPACITY, lane_of, occupancy_keys


@pytest.mark.parametrize(
    "job_type, params, lane",
    [
        # 交互：用户派发的行动项；手动的跟进和自定义助手。
        ("matter_item_run", {}, "interactive"),
        ("matter_item_run", {"trigger_kind": "schedule"}, "interactive"),
        ("matter_followup", {"trigger_kind": "manual"}, "interactive"),
        ("agent_run", {"trigger_kind": "manual"}, "interactive"),
        # 后台：助手自己开始的行动项和其余。
        ("matter_item_run", {"trigger_kind": "auto"}, "background"),
        ("matter_followup", {"trigger_kind": "schedule"}, "background"),
        ("matter_followup", {"trigger_kind": "event"}, "background"),
        ("matter_followup", {"trigger_kind": "condition"}, "background"),
        ("agent_run", {"trigger_kind": "cron"}, "background"),
        ("agent_run", {"trigger_kind": "email_filter"}, "background"),
        ("agent_run", {"trigger_kind": "calendar_event_change"}, "background"),
        ("agent_run", {"trigger_kind": "calendar_before_start"}, "background"),
        ("contact_governance", {"trigger_kind": "manual"}, "background"),
        ("contact_governance", {}, "background"),
        # 认不出的一律后台。
        ("agent_run", {}, "background"),
        ("matter_followup", None, "background"),
        ("resync", {"trigger_kind": "manual"}, "background"),
        ("something_new", {"trigger_kind": "manual"}, "background"),
    ],
)
def test_lane_of_follows_the_contract_table(job_type, params, lane):
    assert lane_of(job_type, params) == lane


def test_lane_capacity_defaults():
    assert dict(LANE_CAPACITY) == {"interactive": 2, "background": 1}


def _job(job_type: str, *, target_key: str = "t", **params):
    return SimpleNamespace(job_type=job_type, target_key=target_key, params=params)


@pytest.mark.parametrize(
    "job, keys",
    [
        (_job("matter_followup", matter_id=7), {"matter:7"}),
        (_job("matter_item_run", matter_id=7, dispatch_id=3), {"matter:7"}),
        (_job("agent_run", target_key="weekly-digest", agent_id="weekly-digest"), {"agent:weekly-digest"}),
        (_job("contact_governance", target_key="global"), {"contact_directory"}),
        (
            _job("matter_item_run", matter_id=7, computer_use_draft={"goal": "填表"}),
            {"matter:7", "computer"},
        ),
        (_job("matter_item_run", matter_id=7, computer_use_draft=None), {"matter:7"}),
        (_job("resync"), set()),
    ],
)
def test_occupancy_keys_follow_the_contract_table(job, keys):
    assert occupancy_keys(job) == frozenset(keys)


def test_followup_and_dispatch_of_one_matter_share_a_key_and_other_matters_do_not():
    followup = occupancy_keys(_job("matter_followup", matter_id=1))
    dispatch = occupancy_keys(_job("matter_item_run", matter_id=1))
    other = occupancy_keys(_job("matter_item_run", matter_id=2))
    assert followup & dispatch
    assert not dispatch & other
