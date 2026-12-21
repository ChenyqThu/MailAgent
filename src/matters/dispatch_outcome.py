"""行动项派发的五类非正常结束（事项重构阶段 3 契约 10.1）。

不加列：派发行已有状态和 `error_json.code`，本轮调用行已有工具名和状态，读取时现推。
读取方是步骤快照（`run_steps.list_run_steps`）、「继续」的前置条件和受阻通知。
"""

from __future__ import annotations

from typing import Any, Iterable, Literal, Mapping, Optional

from src.matters.models import SIDE_EFFECT_TOOL_NAMES, MatterItemDispatchState

EndClass = Literal["failed", "stopped", "truncated", "unknown", "never_started"]

#: 评审结果，不是非正常结束（`service_dispatch._settle_dispatch_for_update`）。
_REVIEW_CODES = frozenset({"proposal_rejected", "proposal_superseded"})
_TRUNCATED_CODES = frozenset({"E_BUDGET_TASK", "E_BUDGET_DAILY", "E_BUDGET_TIME", "E_RUN_TIMEOUT"})
_NEVER_STARTED_CODES = frozenset(
    {"E_ENQUEUE_FAILED", "E_DISPATCH_CLAIM_FAILED", "E_ITEM_DISPATCH_MISSING", "E_NOT_IMPLEMENTED"}
)


def classify_dispatch_end(
    state: str,
    error_code: Optional[str],
    round_calls: Iterable[Mapping[str, Any]],
    *,
    round_has_plan_write: bool = False,
) -> Optional[EndClass]:
    """按契约 10.1 的顺序判，第一条成立的生效；正常结束返回 None。

    `round_calls` 是本轮的调用行（要 `tool_name`、`state` 两个键）。
    `round_has_plan_write` 是本轮有没有写过计划：`E_GATEWAY_DOWN` 只在本轮既没有调用行、
    也没有计划写入时才算「从未开始」。
    """
    if state not in (MatterItemDispatchState.FAILED.value, MatterItemDispatchState.CANCELED.value):
        return None
    canceled = state == MatterItemDispatchState.CANCELED.value
    if canceled and error_code in _REVIEW_CODES:
        return None
    calls = list(round_calls)
    # 开始了、既没确认成功也没确认是正常失败的写入：不论这一轮怎么结束，都可能已经生效。
    if any(
        call["tool_name"] in SIDE_EFFECT_TOOL_NAMES and call["state"] == "running"
        for call in calls
    ):
        return "unknown"
    if (canceled and not error_code) or (not canceled and error_code == "E_RUN_STOPPED"):
        return "stopped"
    if canceled:
        # 契约表里没有这一格：取消只写 proposal_* 两个码（已在上面排除）。
        return None
    code = error_code or ""
    if code in _TRUNCATED_CODES:
        return "truncated"
    if (
        code in _NEVER_STARTED_CODES
        or code.startswith("E_SPEC_")
        or (code == "E_GATEWAY_DOWN" and not calls and not round_has_plan_write)
    ):
        return "never_started"
    return "failed"
