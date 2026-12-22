"""Pydantic response models for `GET /api/decisions`（决策读模型，契约第 4 节）。

所有字段恒出现，空值写 null；时间一律毫秒整数。返回体里没有 approvalId、toolCallId、
令牌、工具参数和参数预览（契约 S2）。
"""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel

from src.api.schemas.envelope import ListCoverageFields

DecisionKind = Literal["review", "reminder", "answer", "approve", "start", "close", "send"]
DecisionBucket = Literal["waiting", "expired"]
DecisionSource = Literal[
    "proposal",
    "attention",
    "dispatch",
    "agent_run",
    "chat_session",
    "suggestion",
    "closure",
    "item_draft",
]
DecisionAnswerableReason = Literal[
    "approval_expired",
    "approval_gone",
    "gateway_unreachable",
    "probe_failed",
    "approval_mismatch",
    "session_missing",
    "probe_skipped",
]


class DecisionMatterRefDto(BaseModel):
    public_id: str
    title: str
    priority: Literal["p0", "p1", "p2", "p3"]
    #: 收集箱是 ``inbox``，界面据此显示本地化的名字，不显示 ``title``。
    builtin: Optional[Literal["inbox"]]


class DecisionAttentionReasonDto(BaseModel):
    code: str
    params: dict[str, Any]


class DecisionReviewDto(BaseModel):
    update_id: int
    summary: Optional[str]
    change_count: int
    confidence: Optional[float]
    created_by_kind: Literal["user", "agent", "system"]
    agent_run_id: Optional[int]


class DecisionReminderDto(BaseModel):
    signal_id: int
    attention_kind: Literal[
        "wait_overdue",
        "action_overdue",
        "deadline_near",
        "health_down",
        "needs_review",
        "run_failed",
        "context_gap",
    ]
    reason: Optional[DecisionAttentionReasonDto]
    recurrence_no: int
    last_observed_at_ms: int


class DecisionAnswerDto(BaseModel):
    dispatch_id: int
    item_id: int
    item_title: str
    item_kind: str
    question: Optional[str]
    options: list[str]
    attempt_count: int
    executor_id: str


class DecisionApproveDto(BaseModel):
    approval_source: Literal["agent_run", "chat_session"]
    session_id: Optional[int]
    tool_name: Optional[str]
    destructive: Optional[bool]
    paused_at_ms: int
    job_id: Optional[int]
    agent_id: Optional[str]
    agent_title: Optional[str]
    run_state: Optional[Literal["paused_pending", "paused_expired"]]
    trigger_kind: Optional[str]
    trigger_fired_at_iso: Optional[str]
    session_title: Optional[str]
    session_origin: Optional[Literal["interactive", "im", "team", "group"]]


class DecisionSourceResourceDto(BaseModel):
    provider: str
    kind: str
    external_key: str


class DecisionOrganizeItemDto(BaseModel):
    item_id: int
    item_title: str


class DecisionStartDto(BaseModel):
    """助手建议（阶段 2 契约 9.3）。``title``、``why``、``next_step``、``new_matter_title``
    来自模型或用户粘贴的原文，前端只按纯文本显示（契约 S7）。

    `suggestion_kind='organize'` 是把收集箱里同一主题的任务归成一个事项：``new_matter_title``
    是主题名，``organize_items`` 是此刻会移过去的任务；别的种类 ``organize_items`` 为空。"""

    suggestion_id: int
    suggestion_kind: Literal["task", "matter", "organize"]
    title: str
    why: Optional[str]
    next_step: Optional[str]
    new_matter_title: Optional[str]
    found_by: Literal["triage", "quick_add"]
    urgency: Literal["now", "today", "later"]
    proposed_owner: Literal["me", "agent"]
    source_kind: Literal["email", "teams", "quick_add", "calendar"]
    source_resource: Optional[DecisionSourceResourceDto]
    intake_count: int
    later_until_ms: Optional[int]
    created_at_ms: int
    organize_items: list[DecisionOrganizeItemDto]


class DecisionCloseItemDto(BaseModel):
    """``item_title`` 是行动项标题，前端只按纯文本显示。``seen_at_ms`` 是结果被采纳的时刻。"""

    item_id: int
    item_title: str
    dispatch_id: int
    seen_at_ms: int


class DecisionCloseDto(BaseModel):
    """确认关闭（阶段 6 契约 3.3）：同一件事项里可以关闭的行动项，1 到 10 条，按
    ``seen_at_ms``、``item_id`` 升序。"""

    items: list[DecisionCloseItemDto]


class DecisionSendAttachmentDto(BaseModel):
    attachment_id: int
    filename: str
    size_bytes: Optional[int]


class DecisionSendDto(BaseModel):
    """助手写好、等用户按发送的回信。``body`` 来自模型，``source_sender``、``source_excerpt``、
    ``conversation_name`` 来自原消息，前端都只按纯文本显示。

    ``to``、``cc``、``subject``、``attachments`` 只有邮件有；Teams 发回 ``conversation_name``
    那个会话。
    ``error_code`` 有值是上一次没发成。"""

    draft_id: int
    item_id: int
    item_title: str
    channel: Literal["email", "teams"]
    to: list[str]
    cc: list[str]
    subject: Optional[str]
    conversation_name: Optional[str]
    body: str
    attachments: list[DecisionSendAttachmentDto]
    #: ``email:{internal_id}`` 或 ``msg:{会话}/{消息}``，同资源表的 ``external_key``。
    source_ref: str
    source_sender: Optional[str]
    source_excerpt: Optional[str]
    error_code: Optional[str]
    error_message: Optional[str]


class DecisionBasisDto(BaseModel):
    matter_version: Optional[int]
    anchored_matter_version: Optional[int]
    source_updated_at_ms: Optional[int]
    attempt: Optional[int]


class DecisionAnswerViaDto(BaseModel):
    route: Literal[
        "matter_update_review",
        "matter_attention_triage",
        "matter_dispatch_answer",
        "approval_session",
        "matter_suggestion",
        "matter_item_closure",
        "matter_item_draft",
    ]
    matter_public_id: Optional[str]
    update_id: Optional[int]
    signal_id: Optional[int]
    dispatch_id: Optional[int]
    session_id: Optional[int]
    expected_version: Optional[int]
    suggestion_id: Optional[int]
    draft_id: Optional[int]


class DecisionSourceRefDto(BaseModel):
    table: Literal[
        "matter_update",
        "matter_attention",
        "matter_item_dispatch",
        "async_jobs",
        "ai_chat_sessions",
        "matter_suggestion",
        "matter_item_draft",
    ]
    row_id: int


class DecisionItemDto(BaseModel):
    id: str
    kind: DecisionKind
    bucket: DecisionBucket
    urgency: Literal["critical", "warn", "info"]
    waiting_since_ms: int
    answerable: Literal["yes", "no", "unknown"]
    answerable_reason: Optional[DecisionAnswerableReason]
    matter: Optional[DecisionMatterRefDto]
    basis: DecisionBasisDto
    answer_via: DecisionAnswerViaDto
    source_ref: DecisionSourceRefDto
    review: Optional[DecisionReviewDto]
    reminder: Optional[DecisionReminderDto]
    answer: Optional[DecisionAnswerDto]
    approve: Optional[DecisionApproveDto]
    start: Optional[DecisionStartDto]
    close: Optional[DecisionCloseDto]
    send: Optional[DecisionSendDto]


class DecisionSourceStatusDto(BaseModel):
    source: DecisionSource
    status: Literal["ok", "failed", "disabled"]
    error_code: Optional[Literal["E_SOURCE_READ_FAILED"]]
    truncated: bool


class DecisionListData(ListCoverageFields):
    items: list[DecisionItemDto]
    next_cursor: None
    total: int
    sources: list[DecisionSourceStatusDto]
    gateway: Literal["reachable", "unreachable", "not_probed"]
    generated_at_ms: int


__all__ = [
    "DecisionAnswerDto",
    "DecisionAnswerViaDto",
    "DecisionApproveDto",
    "DecisionAttentionReasonDto",
    "DecisionBasisDto",
    "DecisionCloseDto",
    "DecisionCloseItemDto",
    "DecisionItemDto",
    "DecisionListData",
    "DecisionMatterRefDto",
    "DecisionOrganizeItemDto",
    "DecisionReminderDto",
    "DecisionReviewDto",
    "DecisionSendDto",
    "DecisionSourceRefDto",
    "DecisionSourceResourceDto",
    "DecisionSourceStatusDto",
    "DecisionStartDto",
]
