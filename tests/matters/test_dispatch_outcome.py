"""五类非正常结束的分类（事项重构阶段 3 契约 10.1）：表里每一行一个用例。"""

from __future__ import annotations

import pytest

from src.matters.dispatch_outcome import classify_dispatch_end
from src.matters.models import SIDE_EFFECT_TOOL_NAMES


def _call(tool_name="email_search", state="done"):
    return {"tool_name": tool_name, "state": state}


UNCONFIRMED_WRITE = _call("library_append", "running")


# 第 1 条：状态不是 failed、canceled。
@pytest.mark.parametrize("state", ["queued", "running", "awaiting_input", "proposed", "done"])
def test_states_other_than_failed_or_canceled_are_normal(state):
    assert classify_dispatch_end(state, "E_AGENT", [UNCONFIRMED_WRITE]) is None


# 第 2 条：评审结果。排在第 3 条之前，带未确认写入也一样。
@pytest.mark.parametrize("code", ["proposal_rejected", "proposal_superseded"])
def test_review_outcomes_are_not_abnormal_ends(code):
    assert classify_dispatch_end("canceled", code, []) is None
    assert classify_dispatch_end("canceled", code, [UNCONFIRMED_WRITE]) is None


# 第 3 条：有未确认的带副作用调用，不论错误码、不论失败还是被停止。
@pytest.mark.parametrize("tool_name", SIDE_EFFECT_TOOL_NAMES)
@pytest.mark.parametrize(
    ("state", "code"),
    [
        ("canceled", None),  # 用户停止
        ("failed", "E_RUN_STOPPED"),  # 停止路由
        ("failed", "E_BUDGET_TIME"),  # 超时
        ("failed", "E_BUDGET_TASK"),
        ("failed", "E_GATEWAY_DOWN"),  # 传输中断
        ("failed", "claim_expired"),  # 进程被杀后收敛
        ("failed", "E_SPEC_NOT_FOUND"),
        ("failed", "E_AGENT"),
        ("failed", None),
    ],
)
def test_unconfirmed_side_effect_call_is_unknown_whatever_the_end(tool_name, state, code):
    calls = [_call(), _call(tool_name, "running")]

    assert classify_dispatch_end(state, code, calls) == "unknown"


@pytest.mark.parametrize("call_state", ["done", "failed"])
def test_confirmed_side_effect_calls_do_not_make_it_unknown(call_state):
    calls = [_call("library_append", call_state)]

    assert classify_dispatch_end("failed", "E_BUDGET_TIME", calls) == "truncated"


def test_running_read_only_call_does_not_make_it_unknown():
    assert classify_dispatch_end("canceled", None, [_call("email_search", "running")]) == "stopped"


# 第 4 条：被停止。
@pytest.mark.parametrize(("state", "code"), [("canceled", None), ("canceled", ""), ("failed", "E_RUN_STOPPED")])
def test_stopped(state, code):
    assert classify_dispatch_end(state, code, [_call()]) == "stopped"


# 第 5 条：被截断。
@pytest.mark.parametrize("code", ["E_BUDGET_TASK", "E_BUDGET_DAILY", "E_BUDGET_TIME", "E_RUN_TIMEOUT"])
def test_truncated(code):
    assert classify_dispatch_end("failed", code, [_call()]) == "truncated"


# 第 6 条：从未开始。
@pytest.mark.parametrize(
    "code",
    [
        "E_ENQUEUE_FAILED",
        "E_DISPATCH_CLAIM_FAILED",
        "E_ITEM_DISPATCH_MISSING",
        "E_SPEC_AGENT_INVALID",
        "E_SPEC_NOT_FOUND",
        "E_SPEC_FORBIDDEN",
        "E_SPEC_ALREADY_CLAIMED",
        "E_SPEC_FETCH_FAILED",
        "E_NOT_IMPLEMENTED",
    ],
)
def test_never_started(code):
    assert classify_dispatch_end("failed", code, []) == "never_started"


def test_gateway_down_with_nothing_written_this_round_never_started():
    assert classify_dispatch_end("failed", "E_GATEWAY_DOWN", []) == "never_started"


def test_gateway_down_after_a_call_or_a_plan_write_failed():
    assert classify_dispatch_end("failed", "E_GATEWAY_DOWN", [_call()]) == "failed"
    assert (
        classify_dispatch_end("failed", "E_GATEWAY_DOWN", [], round_has_plan_write=True)
        == "failed"
    )


# 第 7 条：其余失败。
@pytest.mark.parametrize(
    "code",
    [
        "E_AGENT",
        "E_UPSTREAM",
        "E_QUOTA",
        "E_PRIVACY_MASK_FAILED",
        "no_report",
        "E_GATEWAY_HTTP_502",
        "claim_expired",
        "E_WORKER_CRASH:RuntimeError",
        None,
    ],
)
def test_other_failures(code):
    assert classify_dispatch_end("failed", code, [_call()]) == "failed"


def test_canceled_with_a_code_outside_the_table_is_not_classified():
    assert classify_dispatch_end("canceled", "E_SOMETHING_ELSE", []) is None
