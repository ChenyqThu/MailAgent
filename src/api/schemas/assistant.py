"""Pydantic models for `/api/assistant`（阶段 2 契约 9.4）。

时刻一律毫秒、后缀 ``_ms``，空值写 null。建议的 ``title``、``why``、``next_step``、
``new_matter_title`` 来自模型或用户粘贴的原文，前端只按纯文本显示（契约 S7）。
"""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel

from src.api.schemas.decisions import DecisionItemDto
from src.api.schemas.matters import MatterDto, MutationEnvelope, StrictModel


class SuggestionStartRequest(StrictModel):
    owner: Literal["me", "agent"]
    mutation: MutationEnvelope


class SuggestionDto(BaseModel):
    id: int
    kind: Literal["task", "matter", "organize"]
    state: Literal["pending", "later", "started", "declined", "expired"]
    found_by: Literal["triage", "quick_add"]
    matter_public_id: Optional[str]
    title: str
    why: Optional[str]
    next_step: Optional[str]
    new_matter_title: Optional[str]
    urgency: Literal["now", "today", "later"]
    proposed_owner: Literal["me", "agent"]
    source_kind: Literal["email", "teams", "quick_add", "calendar"]
    later_until_ms: Optional[int]
    started_owner: Optional[Literal["me", "agent"]]
    started_item_id: Optional[int]
    started_matter_public_id: Optional[str]
    started_dispatch_id: Optional[int]
    resolved_at_ms: Optional[int]
    created_at_ms: int
    updated_at_ms: int


class SuggestionMutationData(BaseModel):
    suggestion: SuggestionDto
    matter: Optional[MatterDto]
    item: Optional[dict[str, Any]]
    dispatch: Optional[dict[str, Any]]
    dispatch_error_code: Optional[str]


class ItemDraftSendRequest(StrictModel):
    #: 用户当场改过的正文；不带就发写好的那份。空白和超长由服务层判，返回 400。
    body: Optional[str] = None
    mutation: MutationEnvelope


class ItemDraftData(BaseModel):
    id: int
    state: Literal["ready", "sending", "sent", "dropped", "stale"]
    #: 最近一次没发成或结果不确定的原因。
    error_code: Optional[str]
    error_message: Optional[str]
    #: 撤回窗口，只有「发送」的回包带。
    undo_ms: Optional[int] = None


class QuickAddRequest(StrictModel):
    #: 1 到 4000 字。空白和超长由服务层判，返回 400（契约 9.4）。
    text: str
    mutation: MutationEnvelope


class QuickAddData(BaseModel):
    """快速添加的结果（契约 9.4）。``items`` 是这次建出的建议对应的 start 卡，形状和
    ``GET /api/decisions`` 的一致；``fallback`` 为真时是按行拆的。同一个幂等键重放时原样返回
    上一次的结果。"""

    run_id: Optional[int]
    fallback: bool
    fallback_reason: Optional[Literal["model_failed", "model_output_invalid"]]
    items: list[DecisionItemDto]


class ProactiveSettingsDto(BaseModel):
    """`sync_state['assistant.proactive.v1']` 合并缺省值后的全量（契约 8.2）。"""

    paused: bool
    triage_model: str
    daily_budget_usd: float
    daily_notification_limit: int
    timezone: Optional[str]
    work_days: list[int]
    work_start: str
    work_end: str
    quiet_enabled: bool
    quiet_start: str
    quiet_end: str
    brief_time: str
    check_in_interval_min: int
    #: 行动项运行的每任务上限（阶段 3 契约 3.7）
    task_budget_usd: float
    #: 行动项运行的任务每日总额
    task_daily_budget_usd: float
    #: 被规则放行的邮件的撤销窗口秒数（阶段 4 契约 3.5）
    rule_send_window_seconds: int
    #: 在场感知开关；关掉后后端视为「不知道」（阶段 5 契约 3.5）
    presence_enabled: bool
    #: 离开多少分钟回来才给补课：15、30、60、120、240 之一
    catch_up_after_min: int
    #: 两个全局快捷键的总开关
    global_shortcuts_enabled: bool
    #: 能撤回的事先问还是直接做：careful、proactive 之一
    autonomy: str
    #: 单独设过放手程度的智能体：编号 → careful / proactive
    agent_autonomy: dict[str, str]


class BriefCountsDto(BaseModel):
    """简报生成时的计数（契约 6.2）。``deferred`` 是上一份简报之后因超上限或不在工作时段
    没有发出的主动通知条数。"""

    decisions_waiting: int
    suggestions_open: int
    due_today: int
    overdue: int
    deferred: int


class BriefEntryDto(BaseModel):
    """简报的一条重点，读的时候按编号重新取的当前值（契约 9.4）。

    ``ref``：``suggestion:{id}``、决策卡 id（``proposal:{id}``、``dispatch:{id}``）、
    ``item:{public_id}:{item_id}`` 或 ``matter:{public_id}``。``title`` 是建议标题、提案摘要
    （没有摘要时是事项标题）、行动项或事项标题，按纯文本显示。
    """

    type: Literal["suggestion", "decision", "due"]
    ref: str
    title: str
    next_step: Optional[str]
    matter_public_id: Optional[str]
    matter_title: Optional[str]
    matter_builtin: Optional[Literal["inbox"]]
    due_at_ms: Optional[int]
    urgency: Optional[Literal["now", "today", "later"]]


class BriefData(BaseModel):
    """某个本地日的简报。还没有生成好时 ``run_id``、``generated_at_ms``、``seen_at_ms``、
    ``counts`` 为 null，``top`` 为空。"""

    local_day: str
    run_id: Optional[int]
    generated_at_ms: Optional[int]
    seen_at_ms: Optional[int]
    counts: Optional[BriefCountsDto]
    top: list[BriefEntryDto]


class BriefSeenData(BaseModel):
    seen_at_ms: int


class ProactiveBudgetStatusDto(BaseModel):
    limit_usd: float
    spent_usd: float
    #: 当天已被预算拦下（之后当天不再调模型）
    blocked: bool
    #: 当天按兜底价计费的分诊调用次数；非 0 时花费含估算
    fallback_charged_calls: int


class ProactiveNotificationStatusDto(BaseModel):
    limit: int
    #: 当天已发的主动通知条数（契约 7.3 的口径）
    sent: int


class ProactiveTriageStatusDto(BaseModel):
    #: 排队等分诊的信号数
    queued: int
    #: 当天失败的分诊调用次数
    failed_today: int
    last_run_at_ms: Optional[int]
    last_status: Optional[Literal["running", "ok", "skipped", "failed", "blocked"]]
    #: 代码，不是句子（契约 6.7）
    last_error_code: Optional[str]


class ProactiveBriefStatusDto(BaseModel):
    run_id: Optional[int]
    generated_at_ms: Optional[int]


class TaskBudgetStatusDto(BaseModel):
    """行动项运行的任务每日总额（阶段 3 契约 8.8），和主动预算分开。"""

    #: 设置里的任务每日总额
    limit_usd: float
    #: 当天（设置时区的本地日）所有行动项运行已花
    spent_usd: float


class ProactiveStatusData(BaseModel):
    paused: bool
    #: 当前生效的时区名（设置为空时是系统时区）
    timezone: str
    local_day: str
    zone: Literal["quiet", "work", "off_hours", "non_work_day"]
    budget: ProactiveBudgetStatusDto
    notifications: ProactiveNotificationStatusDto
    triage: ProactiveTriageStatusDto
    brief: ProactiveBriefStatusDto
    next_check_in_at_ms: Optional[int]
    task_budget: TaskBudgetStatusDto


class ProactiveMetricsDayDto(BaseModel):
    """一个本地日的度量（契约 11）。``notification_limit``、``budget_usd`` 取当前设置。"""

    local_day: str
    notifications_sent: int
    notification_limit: int
    proactive_cost_usd: float
    budget_usd: float
    quick_add_cost_usd: float
    fallback_charged_calls: int
    intakes_recorded: int
    intakes_ignored_by_rule: int
    intakes_triaged_by_model: int
    suggestions_created: int
    suggestions_started: int
    suggestions_declined: int
    suggestions_expired: int
    check_ins: int
    check_ins_skipped_no_change: int


class ProactiveMetricsWindowDto(BaseModel):
    """整个窗口的汇总。分母为 0 时比率为 null。"""

    adoption_rate: Optional[float]
    started: int
    declined: int
    skip_rate: Optional[float]


class ProactiveMetricsData(BaseModel):
    timezone: str
    #: 新的在前
    days: list[ProactiveMetricsDayDto]
    window: ProactiveMetricsWindowDto


# ── 在场、补课（阶段 5 契约 3.1、3.4）────────────────────────────────────────

PresenceValue = Literal["at_desk", "away", "unknown"]


class AmbientCatchUpDto(BaseModel):
    """离开期间新进入等待、此刻仍在等的决策卡数。"""

    from_ms: int
    to_ms: int
    new_count: int


class AmbientData(BaseModel):
    """托盘图标、弹窗状态句和补课共用的只读汇总。"""

    #: 等待中的决策卡数（同 ``GET /api/decisions?bucket=waiting`` 的 total）
    needs_me: int
    #: 执行态为 queued 或 running 的行动项派发数
    working: int
    presence: PresenceValue
    #: 没有未看的离开、或离开期间没有新卡时为 null
    catch_up: Optional[AmbientCatchUpDto]
    generated_at_ms: int


class PresenceReportRequest(StrictModel):
    """只收这一个枚举值，多带任何键都是 422（契约 S4）。"""

    state: Literal["at_desk", "away"]


class PresenceReportData(BaseModel):
    presence: PresenceValue
    catch_up: Optional[AmbientCatchUpDto]


class CatchUpSeenData(BaseModel):
    ok: bool


# ── 任务页的稍后、今日页的「已替你做的」───────────────────────────────────────


class LaterSuggestionDto(SuggestionDto):
    """放到稍后、还没到时间的建议。没有归属的事项时后两个字段为 null。"""

    matter_title: Optional[str]
    matter_builtin: Optional[Literal["inbox"]]


class MatterTasksData(BaseModel):
    """`GET /api/matters/tasks`。``items`` 是行动项的现有字段，加 ``undo_suggestion_id``、
    ``matter_public_id``、``matter_title``、``matter_builtin``、``latest_dispatch``、``blocked``、
    ``source_kind``、``waiting_on_name``、``waiting_since``（从什么时候开始等这个人，毫秒）。"""

    items: list[dict[str, Any]]
    later: list[LaterSuggestionDto]
    #: 没做完的超过上限，只给了最近改动的那些
    truncated: bool


class ActivityLookedDto(BaseModel):
    """邮件按封数，Teams 按会话数。``tasks`` 和 ``attached`` 不重叠。"""

    seen: int
    tasks: int
    attached: int


class ActivityLookedByKindDto(BaseModel):
    email: ActivityLookedDto
    teams: ActivityLookedDto


class ActivityUndoSuggestionDto(BaseModel):
    type: Literal["suggestion"]
    suggestion_id: int


class ActivityUndoReopenDto(BaseModel):
    type: Literal["reopen"]
    item_id: int


class ActivityUndoUpdateDto(BaseModel):
    """撤回自动采纳的交付：任务改回原来的样子。"""

    type: Literal["update"]
    matter_public_id: str
    update_id: int


class ActivityDoneDto(BaseModel):
    """没有先问就做的一件事。任务类的填事项和 ``item_id``；``agent_write`` 只填智能体、工具和
    次数，``at_ms`` 是最近一次。"""

    key: str
    kind: Literal["task_added", "task_finished", "task_delivered", "agent_write"]
    at_ms: int
    title: Optional[str]
    matter_public_id: Optional[str]
    matter_title: Optional[str]
    matter_builtin: Optional[Literal["inbox"]]
    item_id: Optional[int]
    undo: Optional[ActivityUndoSuggestionDto | ActivityUndoReopenDto | ActivityUndoUpdateDto]
    #: 只有 ``task_finished`` 有
    reason: Optional[Literal["replied_email", "replied_teams", "invite_answered", "conflict_gone"]]
    agent_id: Optional[str]
    #: 智能体已删除时为 null
    agent_name: Optional[str]
    tool_name: Optional[str]
    count: Optional[int]


class AssistantActivityData(BaseModel):
    #: 上一个工作日的下班时刻
    since_ms: int
    looked: ActivityLookedByKindDto
    #: 今天（设置时区的本地日）的，新的在前
    done: list[ActivityDoneDto]


__all__ = [
    "ActivityDoneDto",
    "ActivityLookedByKindDto",
    "ActivityLookedDto",
    "ActivityUndoReopenDto",
    "ActivityUndoSuggestionDto",
    "ActivityUndoUpdateDto",
    "AmbientCatchUpDto",
    "AmbientData",
    "AssistantActivityData",
    "BriefCountsDto",
    "BriefData",
    "BriefEntryDto",
    "BriefSeenData",
    "CatchUpSeenData",
    "ItemDraftData",
    "ItemDraftSendRequest",
    "LaterSuggestionDto",
    "MatterTasksData",
    "PresenceReportData",
    "PresenceReportRequest",
    "ProactiveBriefStatusDto",
    "ProactiveBudgetStatusDto",
    "ProactiveMetricsData",
    "ProactiveMetricsDayDto",
    "ProactiveMetricsWindowDto",
    "ProactiveNotificationStatusDto",
    "ProactiveSettingsDto",
    "ProactiveStatusData",
    "ProactiveTriageStatusDto",
    "QuickAddData",
    "QuickAddRequest",
    "SuggestionDto",
    "SuggestionMutationData",
    "SuggestionStartRequest",
    "TaskBudgetStatusDto",
]
