"""Pydantic DTOs for the Matters REST surface."""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from src.matters.models import (
    MATTER_ITEM_DISPATCH_ANSWER_MAX_CHARS,
    MATTER_PROGRESS_BODY_MAX_CHARS,
    MATTER_PROGRESS_MAX_REFS,
    MATTER_PROGRESS_TITLE_MAX_CHARS,
    MATTER_RESOURCE_SUMMARY_MAX_CHARS,
    MATTER_STAKEHOLDER_REORDER_MAX,
    MATTER_SUGGESTION_BULK_MAX,
    MatterPlanModelStatus,
    MatterProgressKind,
    MatterRunStatus,
    MatterRunTrigger,
    MatterStakeholderTier,
    MatterSuggestionBulkAction,
    MatterTagColor,
    MatterTagShape,
)


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class MutationEnvelope(StrictModel):
    source: str = Field(min_length=1, max_length=64)
    idempotency_key: str = Field(min_length=1, max_length=256)
    expected_version: int | None = Field(default=None, ge=1)
    reason: str | None = Field(default=None, max_length=2000)
    reverses_event_id: int | None = Field(default=None, ge=1)


class MatterUndoDescriptor(StrictModel):
    tool: str = Field(min_length=1, max_length=128)
    input: dict[str, Any]
    label: str = Field(min_length=1, max_length=500)


class MutationOnly(StrictModel):
    mutation: MutationEnvelope


class PermanentDeleteRequest(StrictModel):
    confirmation: str = Field(min_length=1, max_length=128)
    mutation: MutationEnvelope


class MatterSourceResource(StrictModel):
    provider: str = "mailagent"
    kind: str = "email"
    internal_id: int = Field(ge=1)
    link_scope: str = Field(default="thread", pattern="^(thread|single)$")


class MatterCreateRequest(StrictModel):
    title: str | None = Field(default=None, max_length=500)
    # v61：背景与目标是**两个独立字段**（DB 同名两列）。合存单字段 + `## 背景` /
    # `## 目标` 小标题分段的老形状已下线 —— 这是一次**破坏性**的线上契约变更。
    background: str = ""
    goal: str = ""
    matter_type: str | None = Field(default=None, max_length=128)
    tags: list[str] = Field(default_factory=list)
    status: str = "inbox"
    health: str = "unknown"
    priority: str = "p1"
    due_at: int | None = None
    waiting_context: dict[str, Any] | None = None
    # 完成标志（0813 轮 3 O2）：**创建面**开放 —— 与 background / goal 同一 D7 语义（create 时
    # agent 可写、之后只有 user 能改；patch 面见 MatterPatchRequest 上方注释）。值域
    # （文本长度/条数/形状）仍由 service 的 `normalize_goal_checks` 单判（400 E_INVALID_ARG）。
    goal_checks: list[dict[str, Any]] | None = None
    source_resource: MatterSourceResource | None = None
    mutation: MutationEnvelope


class MatterPatchRequest(StrictModel):
    title: str | None = Field(default=None, max_length=500)
    background: str | None = None
    goal: str | None = None
    matter_type: str | None = Field(default=None, max_length=128)
    # 这里只声明**线上形状**；值域（合法 priority / goal check 文本长度与条数）仍由 service
    # 的 `_require_value` / `normalize_goal_checks` 单判（400 E_INVALID_ARG），与
    # MatterCreateRequest 的 `priority: str` 同形 —— 在 DTO 里再抄一份枚举 = 又一份会漂的
    # 手抄清单，正是本 bug（DTO 漏了这两个字段导致改优先级/存完成标志恒 422）的病根。
    priority: str | None = None
    tags: list[str] | None = None
    goal_checks: list[dict[str, Any]] | None = None
    status: str | None = None
    health: str | None = None
    current_summary: str | None = None
    due_at: int | None = None
    waiting_context: dict[str, Any] | None = None
    next_attention_at: int | None = None
    attention_reason: str | None = None
    # P4 绑定三键（D2）：agent_profile_id 显式 null = 解绑。
    agent_profile_id: str | None = Field(default=None, max_length=128)
    agent_enabled: bool | None = None
    matter_instructions: str | None = Field(default=None, max_length=4000)
    mutation: MutationEnvelope


class MatterItemCreateRequest(StrictModel):
    kind: str
    title: str = Field(min_length=1, max_length=500)
    description: str | None = None
    position: int = 0
    status: str | None = None
    priority: str | None = None
    owner_kind: str | None = None
    owner_id: str | None = None
    waiting_on_stakeholder_id: int | None = None
    due_at: int | None = None
    completed_at: int | None = None
    checklist: list[dict[str, Any]] = Field(default_factory=list)
    #: per-行动项执行档（v71）。只有 kind='action' 能设，值域由 service 单判。
    exec_profile: str | None = None
    source_resource_id: int | None = None
    source_locator: dict[str, Any] | None = None
    mutation: MutationEnvelope


class MatterItemPatchRequest(StrictModel):
    kind: str | None = None
    title: str | None = Field(default=None, max_length=500)
    description: str | None = None
    position: int | None = None
    status: str | None = None
    priority: str | None = None
    owner_kind: str | None = None
    owner_id: str | None = None
    waiting_on_stakeholder_id: int | None = None
    due_at: int | None = None
    completed_at: int | None = None
    checklist: list[dict[str, Any]] | None = None
    exec_profile: str | None = None
    source_resource_id: int | None = None
    source_locator: dict[str, Any] | None = None
    mutation: MutationEnvelope


class MatterItemDispatchRequest(StrictModel):
    """把一条行动项派给执行器（task 08-25 批次 3）。

    两个字段都可缺省：`executor_id` 缺省 = 内建跟进 Agent；`profile` 缺省 = 取 item 的
    `exec_profile`，仍缺省 = 按自主档位（主动 `autonomous`，谨慎 `propose_only`）。
    🔴 值域（执行器存不存在 / 启没启用、执行档词表）由 service 单判 —— 在 DTO 里再抄一份
    枚举就是又一份会漂的手抄清单（PATCH 白名单那个 bug 的病根）。
    """

    executor_id: str | None = Field(default=None, max_length=128)
    profile: str | None = None
    mutation: MutationEnvelope


class MatterItemOwnerRequest(StrictModel):
    """行动项归属「我的 / 交给助手」（阶段 2 契约 9.4）。"""

    owner: Literal["me", "agent"]
    mutation: MutationEnvelope


class MatterItemDispatchAnswerRequest(StrictModel):
    """owner 回答 agent 的反问。回答后开新一轮 run（不是唤醒旧 run，见 service 注释）。"""

    text: str = Field(min_length=1, max_length=MATTER_ITEM_DISPATCH_ANSWER_MAX_CHARS)
    mutation: MutationEnvelope


class MatterItemDispatchResumeRequest(StrictModel):
    """「继续」一条非正常结束的派发（阶段 3 契约 10.4）。同一条派发再开一轮，档位不变。

    `extra_budget_usd`：给这个任务追加的预算（受阻于每任务上限时必须给）。
    `acknowledge_unknown`：上一轮结果未知时，owner 确认已经核对过。
    """

    mutation: MutationEnvelope
    extra_budget_usd: float | None = Field(default=None, ge=0.5, le=100)
    acknowledge_unknown: bool = False


class MatterItemDepCreateRequest(StrictModel):
    """让 `item_id`（后置）依赖 `depends_on_item_id`（前置），两条都是同一事项的行动项（阶段 3 契约 9.1）。"""

    item_id: int = Field(ge=1)
    depends_on_item_id: int = Field(ge=1)
    mutation: MutationEnvelope


class MatterItemsMoveRequest(StrictModel):
    """把一条或多条行动项移到另一个事项。要么都成、要么都不成。

    撤销用返回里的 `undo`：反方向再移一次，`mutation.reverses_event_id` 是「移出」那条事件。
    """

    item_ids: list[int] = Field(min_length=1, max_length=100)
    #: null = 移进收集箱。
    target_public_id: str | None
    mutation: MutationEnvelope


class MatterNoteCreateRequest(StrictModel):
    title: str | None = Field(default=None, max_length=500)
    text: str | None = None
    mutation: MutationEnvelope


class MatterProgressCreateRequest(StrictModel):
    """curated 进展条目的新增（task 08-25）。

    🔴 值域与长度上限都从 `src/matters/models.py` 取，不在这里手抄第二份。
    `actor_kind` / `source` 不在 schema 里 —— 服务端从 mutation 信封与调用者身份盖章，
    调用方结构性不可伪造「这条是 Agent 写的」。
    """

    kind: MatterProgressKind
    title: str = Field(min_length=1, max_length=MATTER_PROGRESS_TITLE_MAX_CHARS)
    body: str | None = Field(default=None, max_length=MATTER_PROGRESS_BODY_MAX_CHARS)
    #: 叙事时间，epoch **毫秒**（缺省 = 现在）。秒值服务端恒拒不换算（§2.2）。
    happened_at: int | None = None
    refs: list[dict[str, Any]] = Field(
        default_factory=list, max_length=MATTER_PROGRESS_MAX_REFS
    )
    mutation: MutationEnvelope


class MatterProgressPatchRequest(StrictModel):
    """进展条目的编辑。`deleted_at` 有意不在写面上 —— 删除 / 恢复走各自的端点。"""

    kind: MatterProgressKind | None = None
    title: str | None = Field(
        default=None, min_length=1, max_length=MATTER_PROGRESS_TITLE_MAX_CHARS
    )
    body: str | None = Field(default=None, max_length=MATTER_PROGRESS_BODY_MAX_CHARS)
    happened_at: int | None = None
    refs: list[dict[str, Any]] | None = Field(
        default=None, max_length=MATTER_PROGRESS_MAX_REFS
    )
    mutation: MutationEnvelope


class MatterResourceCreateRequest(StrictModel):
    resource_id: int | None = Field(default=None, ge=1)
    provider: str | None = None
    external_key: str | None = None
    kind: str | None = None
    canonical_url: str | None = None
    title: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
    access_policy: str = "allowed"
    relation_type: str | None = None
    pinned: bool = False
    confidence: float | None = Field(default=None, ge=0, le=1)
    provenance: dict[str, Any] = Field(default_factory=dict)
    confirmed: bool = False
    sub_state: str = "none"
    source_resource: MatterSourceResource | None = None
    mutation: MutationEnvelope


class MatterResourcePatchRequest(StrictModel):
    scope: str | None = None
    access_policy: str | None = None
    pinned: bool | None = None
    relation_type: str | None = None
    sub_state: str | None = None
    confirmed: bool | None = None
    mutation: MutationEnvelope


class MatterSuggestionBulkRequest(StrictModel):
    """整批确认 / 忽略资料建议。`resource_ids` 里混进已处置 / 不属于本事项的 id 不算错误
    （服务端逐条分类计数返回），故这里只校验形状与上限。

    🔴 动作值域与条数上限都从 `src/matters/models.py` 取，不在这里手抄第二份。"""

    action: MatterSuggestionBulkAction
    resource_ids: list[int] = Field(min_length=1, max_length=MATTER_SUGGESTION_BULK_MAX)
    mutation: MutationEnvelope


class MatterStakeholderCreateRequest(StrictModel):
    person_key: str | None = None
    display_name: str | None = None
    email: str | None = None
    organization: str | None = None
    role: str | None = None
    relationship: str | None = None
    is_waiting_on: bool = False
    #: v60 —— 在**这件事**里的重要度。缺省 `normal`（核心组是给 owner 一眼扫的短名单，
    #: 默认进核心会让它当场失去意义）。`sort_order` **不接受逐条传**，见 reorder 端点。
    tier: MatterStakeholderTier | None = None
    last_contact_at: int | None = None
    source_resource_id: int | None = None
    mutation: MutationEnvelope


class MatterStakeholderPatchRequest(StrictModel):
    display_name: str | None = None
    email: str | None = None
    organization: str | None = None
    role: str | None = None
    relationship: str | None = None
    is_waiting_on: bool | None = None
    tier: MatterStakeholderTier | None = None
    last_contact_at: int | None = None
    source_resource_id: int | None = None
    mutation: MutationEnvelope


class MatterStakeholderReorderItem(StrictModel):
    id: int = Field(ge=1)
    sort_order: int = Field(ge=0)
    #: 省略 = 不改档（纯组内重排）；给了 = 顺带换组（跨组拖拽）。
    tier: MatterStakeholderTier | None = None


class MatterStakeholderReorderRequest(StrictModel):
    """整批重排 / 换组。

    🔴 一次拖拽同时改多行（被拖的那行 + 让位的所有行）。逐条 PATCH 意味着一次拖拽发
    N 个带 `expected_version` 的请求，第 2 个必定撞版本冲突 —— 那正是 0812 dogfood P0
    「不管点哪个都是 matter version changed」的形状。整批一个事务、一次 CAS。
    """

    items: list[MatterStakeholderReorderItem] = Field(
        min_length=1, max_length=MATTER_STAKEHOLDER_REORDER_MAX
    )
    mutation: MutationEnvelope


class MatterRelationCreateRequest(StrictModel):
    target_public_id: str
    relation_type: str | None = None
    confidence: float | None = Field(default=None, ge=0, le=1)
    provenance: dict[str, Any] = Field(default_factory=dict)
    confirmed: bool = False
    mutation: MutationEnvelope


class MatterRelationPatchRequest(StrictModel):
    relation_type: str | None = None
    confidence: float | None = Field(default=None, ge=0, le=1)
    confirmed: bool | None = None
    mutation: MutationEnvelope


# ── P4: Updates 评审 / Runs / 提案（D6/D9/D10）─────────────────────────────────


class MatterUpdateEditedChange(StrictModel):
    """编辑后接受的单条编辑（D9）：只引用原 change id，**不许新 target**（extra=forbid）。"""

    change_id: str = Field(min_length=1, max_length=64)
    after: Any = None
    text: str | None = Field(default=None, max_length=2000)
    edit_reason: str | None = Field(default=None, max_length=2000)


class MatterUpdateAcceptRequest(StrictModel):
    selected_change_ids: list[str] | None = Field(default=None, max_length=50)
    edited_changes: list[MatterUpdateEditedChange] | None = Field(
        default=None, max_length=50
    )
    edited_summary: str | None = Field(default=None, max_length=2000)
    mutation: MutationEnvelope


class MatterUpdateRejectRequest(StrictModel):
    reason: str = Field(default="", max_length=2000)
    mutation: MutationEnvelope


class MatterUpdateUndoRequest(StrictModel):
    """撤销助手自动写进任务的结果。`expected_version` 可以不给。"""

    mutation: MutationEnvelope


class MatterProposalSource(StrictModel):
    """提案证据源（gateway matter_update_propose 工具入参形状，lane ② 契约）。

    二选一：``resource_id`` 指本事项**已关联**的资源；``change_id`` 指同一份提案里正在
    **新建**关联的那条 ``kind=resource`` change（那时还没有 resource_id）。两者都不给 /
    都给 → 服务端按越界处理（source 丢弃，fact 随之整条丢弃）。
    """

    resource_id: int | None = Field(default=None, ge=1)
    change_id: str | None = Field(default=None, min_length=1, max_length=64)
    locator: dict[str, Any] | None = None
    evidence: str | None = Field(default=None, max_length=2000)


class MatterProposalNewResource(StrictModel):
    """提案里**新建**的一份外部资料的身份（0812）。

    键名逐个取自 ``resource`` 表既有列 / ``MatterService._upsert_resource`` 既有入参 ——
    不另造命名。值域裁决全在服务端 ``src/matters/resource_proposal.py``（provider 白名单
    = builtin + 已连接 connector，external_key 按 provider 既有约定，mailagent 侧还验存在
    性）；这里只做长度与非空。

    🔴 ``StrictModel`` = ``extra="forbid"``：gateway zod 加了字段而这里没加 → 每一条带该
    字段的提案在 REST 边界 **422**，而两侧单测与 typecheck 全绿。四份手抄的一致性闸见
    ``tests/matters/test_matters_contract_parity.py``。
    """

    provider: str = Field(min_length=1, max_length=64)
    kind: str = Field(min_length=1, max_length=32)
    external_key: str = Field(min_length=1, max_length=512)
    title: str | None = Field(default=None, max_length=500)
    canonical_url: str | None = Field(default=None, max_length=2000)
    #: 这份资料**在说什么**（1-3 句，H3§6）。落库进 ``resource.sum``；邮件/会话类模型写了
    #: 也不生效（``resource_proposal._optional_summary`` 丢弃 → 邮件侧 ai_summary 权威）。
    summary: str | None = Field(default=None, max_length=MATTER_RESOURCE_SUMMARY_MAX_CHARS)
    #: 检出到新版本时「这一版相对上一版变了什么」的一句话（H3§5.4）。落进版本轨迹最新
    #: 一行的 ``diff_text``；这份资料还没有过版本变化时无处可落，静默丢弃（不新建行 ——
    #: 没有"上一版"就没有差异）。邮件/会话类在归一层就丢（邮件不会有新版本）。
    diff: str | None = Field(default=None, max_length=MATTER_RESOURCE_SUMMARY_MAX_CHARS)


class MatterProposalProgress(StrictModel):
    """提案里**记一条进展**（task 08-25，`kind=progress` 的载荷）。

    跟进 run 拿不到进展写工具（结构红线 §1），提案是它维护脉络的唯一通道，且只有「追加」
    这一种形态 —— 更正既有条目要 owner 在场，走事项对话。

    🔴 值域裁决全在服务端（`run_service._validate_changes` 剔一轮 +
    `service._progress_insert_fields` backstop）；这里只做形状与长度。
    """

    kind: MatterProgressKind
    title: str = Field(min_length=1, max_length=MATTER_PROGRESS_TITLE_MAX_CHARS)
    body: str | None = Field(default=None, max_length=MATTER_PROGRESS_BODY_MAX_CHARS)
    #: 叙事时间，epoch **毫秒**（缺省 = 接受的那一刻）。秒值在 propose 侧就被剔除。
    happened_at: int | None = None
    refs: list[dict[str, Any]] = Field(
        default_factory=list, max_length=MATTER_PROGRESS_MAX_REFS
    )


class MatterProposalChange(StrictModel):
    """D6 Change 形状。🔴 matter_id/run_id/from|to_event_id/anchored_matter_version
    不在 schema 里 —— 全部服务端从 run 语境盖章，模型结构性不可传（extra=forbid）。"""

    id: str = Field(min_length=1, max_length=64)
    kind: str = Field(pattern="^(fact|inference|field|action|resource|progress)$")
    target: dict[str, Any] | None = None
    #: ``kind=resource`` 的第二形态：新建一条资料关联（与 ``target.id`` 的"确认既有"互斥）。
    resource: MatterProposalNewResource | None = None
    #: ``kind=progress`` 的载荷（task 08-25）。
    progress: MatterProposalProgress | None = None
    operation: str | None = Field(default=None, pattern="^(add|replace|remove)$")
    before: Any = None
    after: Any = None
    text: str | None = Field(default=None, max_length=2000)
    reason: str | None = Field(default=None, max_length=2000)
    is_inference: bool | None = None
    sources: list[MatterProposalSource] = Field(default_factory=list, max_length=5)


class MatterProposalRequest(StrictModel):
    summary: str | None = Field(default=None, max_length=2000)
    changes: list[MatterProposalChange] = Field(default_factory=list, max_length=20)
    open_questions: list[str] | None = Field(default=None, max_length=5)
    confidence: float | None = Field(default=None, ge=0, le=1)


class MatterItemReportQuestion(StrictModel):
    """行动项 run 的反问载荷（`needs_input`）。

    选项是可选的：能列清楚就列（owner 一键选），列不清楚就只问一句话。
    """

    question: str = Field(min_length=1, max_length=MATTER_ITEM_DISPATCH_ANSWER_MAX_CHARS)
    options: list[str] = Field(default_factory=list, max_length=8)


class MatterItemReplyDraft(StrictModel):
    """写好等用户发的回信：收件人和主题由服务端按原消息推算。长度和附件在不在由服务层判。"""

    body: str
    #: 要带的邮件附件编号，只有回邮件时能带。
    attachment_ids: list[int] = Field(default_factory=list, max_length=10)


class MatterItemReportRequest(StrictModel):
    """`matter_item_report` 工具入参原样（task 08-25 批次 3）。

    锚字段（matter / dispatch）全在 path，模型结构性传不进来（extra=forbid）。
    🔴 「changes/summary 与 needs_input 二选一且必居其一」**不在这里判**：分支约束一律下沉
    `run_service.report_item_dispatch`（D11 —— schema 顶层分支两次把整条工具链打瘫的前科）。
    """

    summary: str | None = Field(default=None, max_length=2000)
    changes: list[MatterProposalChange] = Field(default_factory=list, max_length=20)
    needs_input: MatterItemReportQuestion | None = None
    #: 和 `summary` 一起交。任务来源不是邮件或 Teams 消息时服务层拒绝。
    reply_draft: MatterItemReplyDraft | None = None


class MatterRunStepRequest(StrictModel):
    """Gateway 上报一次工具调用的开始或结束（事项重构阶段 1B 契约 6.3）。

    🔴 extra=forbid，且**没有任何字段能装工具返回内容**：多带一个 `output` 整个请求被拒。
    `tool_name` 不设字符集约束 —— 不合规的名字由后端存成 `unknown`，不让整次上报失败。
    「`start` 必带 `tool_name`、`end` 必带 `ok`」在 `run_steps.record_step` 里判。
    """

    job_id: int = Field(ge=1)
    phase: Literal["start", "end"]
    call_id: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.:-]+$")
    tool_name: str | None = None
    caption: str | None = None
    ok: bool | None = None
    duration_ms: int | None = Field(default=None, ge=0)
    #: 上报时刻进行中的计划步骤（模型写的编号，阶段 3 契约 5.4）；对不上时按 1B 处理。
    plan_step_key: str | None = Field(default=None, max_length=200)
    parent_call_id: str | None = Field(
        default=None, min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_.:-]+$"
    )
    live: Literal["browser", "computer"] | None = None


class MatterRunPlanStepRequest(StrictModel):
    key: str = Field(min_length=1, max_length=200)
    title: str = Field(min_length=1, max_length=1000)
    status: MatterPlanModelStatus
    note: str | None = Field(default=None, max_length=4000)


class MatterRunPlanRequest(StrictModel):
    """Gateway 上报模型最近一次成功的 `plan_update`（阶段 3 契约 5.3）。

    🔴 extra=forbid，没有任何字段能装工具返回。目标、编号、标题、备注都是模型文字，
    这里只限长度，清洗在 `run_plan.record_plan` 里做。
    """

    job_id: int = Field(ge=1)
    goal: str = Field(min_length=1, max_length=2000)
    steps: list[MatterRunPlanStepRequest] = Field(default_factory=list, max_length=12)


# ── Response DTOs (SuccessEnvelope[T]) ────────────────────────────────────────


class MatterNotifyLevelData(BaseModel):
    level: Literal["all", "high", "off"]


class MatterAgentDefaultsData(BaseModel):
    model_config = ConfigDict(extra="allow")

    defaults: dict[str, Any] = Field(default_factory=dict)


class MatterNextActionDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    kind: str
    title: str
    due_at: Optional[int] = None


class MatterStakeholderSummaryDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    display_name: Optional[str] = None
    email_normalized: Optional[str] = None
    is_waiting_on: bool = False


class MatterDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: int
    public_id: str
    title: str
    background: str = ""
    goal: str = ""
    matter_type: Optional[str] = None
    tags: list[str] = Field(default_factory=list)
    goal_checks: Optional[list[dict[str, Any]]] = None
    status: str
    health: str
    priority: str
    owner_id: Optional[str] = None
    source: str
    due_at: Optional[int] = None
    waiting_context: Optional[dict[str, Any]] = None
    next_attention_at: Optional[int] = None
    attention_reason: Optional[str] = None
    last_activity_at: Optional[int] = None
    latest_accepted_update_id: Optional[int] = None
    current_summary: Optional[str] = None
    summary_at: Optional[int] = None
    summary_by_kind: Optional[str] = None
    summary_by_id: Optional[str] = None
    version: int
    archived_at: Optional[int] = None
    archived_by_kind: Optional[str] = None
    archived_by_id: Optional[str] = None
    deleted_at: Optional[int] = None
    deleted_by_kind: Optional[str] = None
    deleted_by_id: Optional[str] = None
    purge_after: Optional[int] = None
    created_at: int
    updated_at: int
    agent_profile_id: Optional[str] = None
    agent_enabled: Optional[int | bool] = None
    matter_instructions: Optional[str] = None
    schedule_json: Optional[str] = None
    attention_signals: Optional[list[dict[str, Any]]] = None
    items: Optional[list[dict[str, Any]]] = None
    matched_fields: Optional[list[str]] = None
    snippets: Optional[dict[str, str]] = None
    stakeholder_summary: Optional[list[MatterStakeholderSummaryDto]] = None
    stakeholder_count: Optional[int] = None
    next_action: Optional[MatterNextActionDto] = None
    builtin: Optional[Literal["inbox"]] = Field(
        default=None,
        description="Built-in matter. The inbox holds tasks without a matter; its own fields are read-only.",
    )


class MatterInboxDto(BaseModel):
    matter: MatterDto
    open_item_count: int


class MatterListData(BaseModel):
    items: list[MatterDto]
    next_cursor: Optional[str] = None
    #: 收集箱不在 `items` 里。还没用到过时是 null。
    inbox: Optional[MatterInboxDto] = None


class MatterDetailData(BaseModel):
    model_config = ConfigDict(extra="allow")

    matter: MatterDto
    items: Optional[list[dict[str, Any]]] = None
    progress: Optional[list[dict[str, Any]]] = None
    timeline: Optional[list[dict[str, Any]]] = None
    updates: Optional[list[dict[str, Any]]] = None
    resources: Optional[list[dict[str, Any]]] = None
    stakeholders: Optional[list[dict[str, Any]]] = None
    relations: Optional[list[dict[str, Any]]] = None
    followup: Optional[dict[str, Any]] = None


class MatterMutationData(BaseModel):
    model_config = ConfigDict(extra="allow")

    matter: Optional[MatterDto] = None
    version: Optional[int] = None
    event_ids: list[int] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    undo: Optional[dict[str, Any]] = None
    item: Optional[dict[str, Any]] = None
    progress: Optional[dict[str, Any]] = None
    dispatch: Optional[dict[str, Any]] = None
    resource: Optional[dict[str, Any]] = None
    link: Optional[dict[str, Any]] = None
    stakeholder: Optional[dict[str, Any]] = None
    relation: Optional[dict[str, Any]] = None
    signal: Optional[dict[str, Any]] = None
    reordered: Optional[list[int]] = None
    deleted: Optional[bool] = None
    public_id: Optional[str] = None


class MatterUpdateUndoPartsDto(BaseModel):
    """撤销碰到的东西：改过的字段，新建的子任务、进展和资料。"""

    fields: list[str]
    item_ids: list[int]
    progress_ids: list[int]
    resource_ids: list[int]


class MatterUpdateUndoData(MatterMutationData):
    """`restored` 是改回去或去掉的，`kept` 是后来有人动过、留着没碰的。"""

    restored: MatterUpdateUndoPartsDto
    kept: MatterUpdateUndoPartsDto


class MatterItemDepBlockerDto(BaseModel):
    """一个没完成的前置任务。`title` 是行动项标题，按纯文本显示。"""

    item_id: int
    title: str
    status: str


class MatterItemOwnerData(MatterMutationData):
    """改成「交给助手」时顺带派发的结果；没有派发时两项都是 null（阶段 2 契约 9.4）。

    `blocked_by` 只在被没完成的前置任务挡住、因此没有派发时出现（阶段 3 契约 9.4）。
    """

    dispatch_error_code: Optional[str] = None
    blocked_by: Optional[list[MatterItemDepBlockerDto]] = None


class MatterItemDepDto(BaseModel):
    """一条活着的前置依赖：`item_id` 是后置，`depends_on_*` 是前置（阶段 3 契约 12.1）。

    `depends_on_title` 是行动项标题，按纯文本显示。
    """

    dep_id: int
    item_id: int
    depends_on_item_id: int
    depends_on_title: str
    depends_on_status: str
    created_at: int


class MatterItemDepsListData(BaseModel):
    items: list[MatterItemDepDto]


class MatterItemDepMutationData(MatterMutationData):
    dep: Optional[MatterItemDepDto] = None


class MatterItemsMoveData(MatterMutationData):
    """`matter` 是原事项，`target` 是目标事项。`warnings` 里的 `waiting_on_cleared` 表示目标
    事项里没有原来在等的那个人，等待对象已清空。"""

    target: Optional[MatterDto] = None
    item_ids: list[int] = Field(default_factory=list)
    #: 前置依赖只能在同一个事项里，一头移走时去掉了几条。
    removed_dependency_count: int = 0
    #: 撤销移动时补回来几条。
    restored_dependency_count: int = 0


class MatterPermanentDeleteData(BaseModel):
    model_config = ConfigDict(extra="allow")

    deleted: bool
    public_id: str


class MatterDuplicateCandidatesData(BaseModel):
    items: list[dict[str, Any]]


class MatterCreateDraftSourceDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    internal_id: int
    thread_id: Optional[str] = None
    link_scope: str


class MatterCreateDraftBodyDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    title: str
    matter_type: Optional[str] = None
    background: str
    goal: str
    resources: list[dict[str, Any]]
    stakeholders: list[dict[str, Any]]
    duplicate_candidates: list[dict[str, Any]]


class MatterCreateDraftResearchDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    thread_email_count: int
    related_email_count: int
    notion_status: str
    warnings: list[dict[str, Any]]


class MatterCreateDraftData(BaseModel):
    model_config = ConfigDict(extra="allow")

    source: MatterCreateDraftSourceDto
    draft: MatterCreateDraftBodyDto
    research: MatterCreateDraftResearchDto


class MatterResourceLinkHitDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    public_id: str
    title: str
    status: str
    health: str
    priority: str
    link_id: int
    resource_id: int
    pinned: bool
    sub_state: str
    archived_at: Optional[int] = None
    available: Optional[bool] = None


class MatterResourceLookupData(BaseModel):
    results: dict[str, list[MatterResourceLinkHitDto]]


class MatterUpdateSummaryDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: int
    review_status: str
    summary: Optional[str] = None
    created_at: int
    change_count: int
    is_stale: bool
    agent_run_id: Optional[int] = None
    confidence: Optional[float] = None
    anchored_matter_version: int
    created_by_kind: str


class MatterUpdateWriteDto(BaseModel):
    """派发结果写下的一样东西。`kind` 是写入事件的种类，`summary` 表示总结成了事项的当前状态。"""

    kind: str
    title: Optional[str] = None
    fields: list[str]
    item_id: Optional[int] = None
    resource_id: Optional[int] = None


class MatterUpdateDroppedDto(BaseModel):
    """没写进去的一条。`reason` 为空是老记录，当时没有留下原因；`label` 按纯文本显示。"""

    kind: str
    reason: Optional[str] = None
    label: Optional[str] = None


class MatterUpdateOutcomeDto(BaseModel):
    """派发结果最后落成了什么。`undone_kept` 不为空表示已撤销，内容是撤销时没有动的部分。"""

    writes: list[MatterUpdateWriteDto]
    dropped: list[MatterUpdateDroppedDto]
    reply_drafted: bool
    undone_kept: Optional[MatterUpdateUndoPartsDto] = None


class MatterUpdateDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: int
    matter_id: int
    review_status: str
    summary: Optional[str] = None
    created_at: int
    agent_run_id: Optional[int] = None
    confidence: Optional[float] = None
    anchored_matter_version: int
    created_by_kind: str
    from_event_id: Optional[int] = None
    to_event_id: Optional[int] = None
    original_proposal: dict[str, Any]
    reviewed_result: Optional[dict[str, Any]] = None
    changes: list[dict[str, Any]] | dict[str, Any]
    accepted_change_ids: Optional[list[str]] = None
    citations: list[dict[str, Any]]
    is_stale: Optional[bool | int] = None
    stale_at: Optional[int] = None
    stale_reason: Optional[str] = None
    change_count: Optional[int] = None
    #: 只有单条读取时才带，派发交付的提案才有。
    outcome: Optional[MatterUpdateOutcomeDto] = None


class MatterUpdatesListData(BaseModel):
    model_config = ConfigDict(extra="allow")

    items: list[MatterUpdateSummaryDto]
    next_cursor: Optional[int] = None


class MatterPendingUpdatesEntryDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    matter_public_id: str
    updates: list[MatterUpdateDto]


class MatterLiveUpdatesData(BaseModel):
    model_config = ConfigDict(extra="allow")

    items: list[MatterPendingUpdatesEntryDto]


class MatterUpdateDetailData(BaseModel):
    model_config = ConfigDict(extra="allow")

    update: MatterUpdateDto


class MatterDispatchesListData(BaseModel):
    items: list[dict[str, Any]]


class MatterExportData(BaseModel):
    model_config = ConfigDict(extra="allow")

    export_version: Any
    exported_at: Optional[str] = None
    matter: dict[str, Any]
    items: list[dict[str, Any]]
    progress: list[dict[str, Any]]
    stakeholders: list[dict[str, Any]]
    resources: list[dict[str, Any]]


class MatterTagDefinitionDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    name: str
    color: MatterTagColor
    shape: MatterTagShape
    created_at: Optional[int]
    usage_count: int
    inferred: bool = False


class MatterTagsListData(BaseModel):
    items: list[MatterTagDefinitionDto]


class MatterTagMutationData(BaseModel):
    model_config = ConfigDict(extra="allow")

    tag: MatterTagDefinitionDto = Field(
        default_factory=lambda: MatterTagDefinitionDto(
            name="",
            color=MatterTagColor.ACCENT,
            shape=MatterTagShape.CIRCLE,
            created_at=None,
            usage_count=0,
        )
    )
    deleted: bool = False
    name: str = ""
    event_ids: list[int] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    affected_count: int = 0
    # 改名：新名字原本就存在（含只在废纸篓事项上出现的），两个标签合成了一个，不能撤销。
    merged: bool = False


class MatterContextSnapshotData(BaseModel):
    model_config = ConfigDict(extra="allow")

    matter: dict[str, Any]
    items: list[dict[str, Any]]
    stakeholders: list[dict[str, Any]]
    progress: list[dict[str, Any]]
    resources: list[dict[str, Any]]
    resource_counts: dict[str, int]
    events: list[dict[str, Any]]


class MatterItemsListData(BaseModel):
    items: list[dict[str, Any]]


class MatterTimelineData(BaseModel):
    items: list[dict[str, Any]]
    next_cursor: Optional[int] = None


class MatterProgressListData(BaseModel):
    items: list[dict[str, Any]]


class MatterResourcesListData(BaseModel):
    items: list[dict[str, Any]]


class MatterResourceCandidatesData(BaseModel):
    model_config = ConfigDict(extra="allow")

    items: list[dict[str, Any]]
    local_candidate_count: Optional[int] = None


class MatterResourceAttachmentsData(BaseModel):
    model_config = ConfigDict(extra="allow")

    items: list[dict[str, Any]]


class MatterResourceVersionsData(BaseModel):
    model_config = ConfigDict(extra="allow")

    tracks_versions: bool
    items: list[dict[str, Any]]


class MatterResourceFetchData(BaseModel):
    model_config = ConfigDict(extra="allow")

    resource: Optional[dict[str, Any]] = None
    cache_hit: Optional[bool] = None
    cache: Optional[dict[str, Any]] = None
    content: Optional[Any] = None


class MatterSuggestionBulkData(MatterMutationData):
    action: Optional[str] = None
    applied: list[int] = Field(default_factory=list)
    skipped: list[dict[str, Any]] = Field(default_factory=list)
    counts: Optional[dict[str, int]] = None


class MatterStakeholdersListData(BaseModel):
    items: list[dict[str, Any]]


class MatterRelationsListData(BaseModel):
    items: list[dict[str, Any]]


class MatterRunDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: int
    matter_id: int
    agent_profile_id: Optional[str]
    trigger_kind: MatterRunTrigger
    lifecycle_state: Literal[
        "queued", "running", "ok", "noop", "warn", "fail", "canceled"
    ]
    status: Optional[MatterRunStatus]
    model: Optional[str]
    usage: Optional[dict[str, Any]]
    cost_usd: Optional[float]
    error: Optional[dict[str, Any]]
    queued_at: int
    started_at: Optional[int]
    completed_at: Optional[int]
    cancel_requested_at: Optional[int]
    canceled_at: Optional[int]
    update_id: Optional[int]
    duration_ms: Optional[int]


class MatterRunsListData(BaseModel):
    model_config = ConfigDict(extra="allow")

    items: list[MatterRunDto]
    next_cursor: Optional[int] = None


class MatterRunSingleData(BaseModel):
    model_config = ConfigDict(extra="allow")

    run: MatterRunDto
    lifecycle_state: Optional[str] = None


class MatterRunStartData(BaseModel):
    model_config = ConfigDict(extra="allow")

    run: MatterRunDto
    coalesced: bool


MatterAttentionReasonCode = Literal[
    "health_down_at_risk",
    "health_down_off_track",
    "deadline_near",
    "deadline_today",
    "wait_overdue",
    "action_overdue",
    "needs_review",
    "run_failed_manual",
    "run_failed_scheduled",
]


class MatterAttentionReasonDto(BaseModel):
    """信号原因：前端按 ``matters.attention.reason.<code>`` 组句。

    params：``days``（deadline_near / wait_overdue / action_overdue）、``title`` 与
    ``item_id``（wait_overdue / action_overdue，title 是用户自己写的行动项标题）、
    ``attempts``（run_failed_scheduled）。
    """

    code: MatterAttentionReasonCode
    params: dict[str, Any] = Field(default_factory=dict)


class MatterAttentionSignalDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: Optional[int] = None
    matter_id: Optional[int] = None
    kind: str
    state: str
    severity: Optional[str] = None
    why: Optional[str] = None
    # 老信号（字段上线前打开、之后没再被 reconcile 刷新的）为 None，前端回落 why。
    reason: Optional[MatterAttentionReasonDto] = None
    recurrence_no: Optional[int] = None
    first_opened_at: Optional[int] = None
    last_observed_at: Optional[int] = None
    snoozed_until: Optional[int] = None
    resolved_at: Optional[int] = None
    dismissed_at: Optional[int] = None
    cleared_at: Optional[int] = None
    last_notified_at: Optional[int] = None
    payload: Optional[dict[str, Any]] = None
    matter: Optional[dict[str, Any]] = None


class MatterAttentionListData(BaseModel):
    model_config = ConfigDict(extra="allow")

    items: list[MatterAttentionSignalDto]


class MatterRunStepWriteData(BaseModel):
    """步骤写入的结果：重复写入、超过每轮上限时 `applied=false` 且不带 `seq`。"""

    applied: bool
    seq: Optional[int] = None


class MatterRunPlanWriteData(BaseModel):
    """计划写入的结果：计划已被接受 50 次时 `applied=false` 且不带 `seq`、`plan_rev`。"""

    applied: bool
    seq: Optional[int] = None
    plan_rev: Optional[int] = None


class MatterRunStepDto(BaseModel):
    call_id: str
    tool_name: str
    #: 来自模型生成的工具参数，**不可信纯文本**。
    caption: Optional[str] = None
    state: Literal["running", "done", "failed", "stopped"]
    started_at_ms: int
    duration_ms: Optional[int] = None
    #: 归到的计划步骤（`p{id}`），没有归步时为空。
    step_id: Optional[str] = None
    parent_call_id: Optional[str] = None
    live: Optional[Literal["browser", "computer"]] = None


class MatterRunPlanStepDto(BaseModel):
    """计划步骤的显示块（阶段 3 契约 5.5 的读取映射）。"""

    step_id: str
    #: 模型文字，**不可信纯文本**。
    title: str
    status: Literal["pending", "running", "needs-me", "stopped", "done"]
    #: 模型写的受阻原因，只对读作 stopped 的步骤下发；**不可信纯文本**。
    note: Optional[str] = None


class MatterRunStepsSnapshotDto(BaseModel):
    """一个派发当前这一轮的步骤快照。"""

    run_id: str
    job_id: int
    dispatch_id: int
    item_id: int
    dispatch_state: Literal[
        "queued", "running", "awaiting_input", "proposed", "done", "failed", "canceled"
    ]
    outcome: Literal[
        "queued", "running", "completed", "awaiting_input", "failed", "stopped"
    ]
    error_code: Optional[str] = None
    started_at_ms: Optional[int] = None
    ended_at_ms: Optional[int] = None
    seq: int
    steps: list[MatterRunStepDto]
    # 阶段 3 的字段。接口总是返回它们；`plan_steps`、`resumable`、`spent_usd` 不为空，
    # 给缺省值只是让生成的类型里它们可选，前端已有的快照夹具不用一起改。
    #: 计划目标，模型文字，**不可信纯文本**。
    plan_goal: Optional[str] = None
    plan_steps: list[MatterRunPlanStepDto] = Field(default_factory=list)
    end_class: Optional[
        Literal["failed", "stopped", "truncated", "unknown", "never_started"]
    ] = None
    resumable: bool = False
    budget_usd: Optional[float] = None
    spent_usd: float = 0.0
    waiting_on: Optional[Literal["same_matter"]] = None


class MatterRunStepsData(BaseModel):
    items: list[MatterRunStepsSnapshotDto]
