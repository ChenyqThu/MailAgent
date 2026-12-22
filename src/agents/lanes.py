"""运行循环的两条通道和占用键（阶段 3 契约 4.1、4.3、4.5）。

两个纯函数，调度器每一拍按任务类型和参数现算，不落库：

- ``lane_of``：任务进哪条通道。用户刚点过的进交互通道，其余进后台通道；认不出的一律后台。
  助手自己开始的行动项派发带 ``trigger_kind='auto'``，走后台，不占用户点的任务要用的位。
- ``occupancy_keys``：任务占用哪些键。同键的任务同一时刻最多一个在跑：同一事项的锚定运行
  （定时跟进、行动项运行）、同一个助手的两次运行、联系人治理、带电脑操作草稿的派发。
  收集箱里的任务互不相干，各占各的键，由派发入队时写进参数的 ``occupancy_key`` 说明。
"""

from __future__ import annotations

from typing import TYPE_CHECKING, Any, FrozenSet, Literal, Mapping, Optional

if TYPE_CHECKING:
    from src.sync.async_jobs import AsyncJob

Lane = Literal["interactive", "background"]

INTERACTIVE: Lane = "interactive"
BACKGROUND: Lane = "background"

#: 助手自己开始的派发，写在任务参数的 ``trigger_kind`` 里。
TRIGGER_AUTO = "auto"

#: 每条通道的并发上限（契约 4.1，Q5 的默认值）。两条通道不互相借位。
LANE_CAPACITY: Mapping[str, int] = {INTERACTIVE: 2, BACKGROUND: 1}

#: 联系人治理是全局的一件事，一次一个。
CONTACT_DIRECTORY_KEY = "contact_directory"
#: 电脑操作的浮层和活动状态只有一份（契约 4.5）。
COMPUTER_KEY = "computer"


def lane_of(job_type: str, params: Optional[Mapping[str, Any]]) -> Lane:
    """任务进哪条通道（契约 4.1 的表）。"""
    trigger_kind = (params or {}).get("trigger_kind")
    if job_type == "matter_item_run":
        return BACKGROUND if trigger_kind == TRIGGER_AUTO else INTERACTIVE
    if job_type in ("matter_followup", "agent_run") and trigger_kind == "manual":
        return INTERACTIVE
    return BACKGROUND


def occupancy_keys(job: "AsyncJob") -> FrozenSet[str]:
    """任务占用的键（契约 4.3 的表）。没有键的任务只受通道并发限制。"""
    params = job.params or {}
    keys = set()
    if job.job_type in ("matter_followup", "matter_item_run"):
        keys.add(params.get("occupancy_key") or f"matter:{params.get('matter_id')}")
    elif job.job_type == "agent_run":
        keys.add(f"agent:{job.target_key}")
    elif job.job_type == "contact_governance":
        keys.add(CONTACT_DIRECTORY_KEY)
    if params.get("computer_use_draft"):
        keys.add(COMPUTER_KEY)
    return frozenset(keys)
