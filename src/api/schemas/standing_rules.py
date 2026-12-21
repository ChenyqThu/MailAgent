"""常设规则接口的请求和响应模型（阶段 4 契约 5.3、12.1）。

给界面的接口一律蛇形；给 Gateway 的 ``evaluate`` 用驼峰，同 ``/api/agent/policy/evaluate``。
建规则的请求不收任何名字、说明一类的自由文本字段（``extra="forbid"``）；档位、收件人格式、
范围引用这些业务校验在服务层做，回 400。
"""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StrictStr

from src.api.schemas.envelope import ListCoverageFields


class StandingRuleDto(BaseModel):
    id: int
    action_class: str
    level: str
    scope_kind: str
    scope_matter_id: Optional[int]
    scope_matter_public_id: Optional[str]
    scope_agent_id: Optional[str]
    recipients: Optional[list[str]]
    created_via: str
    hit_count: int
    last_hit_at: Optional[int]
    created_at: int
    revoked_at: Optional[int]


class StandingRuleListData(BaseModel):
    items: list[StandingRuleDto]
    revoked: list[StandingRuleDto]


class StandingRuleCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action_class: StrictStr
    level: StrictStr
    scope_kind: StrictStr
    scope_matter_id: Optional[StrictInt] = None
    scope_agent_id: Optional[StrictStr] = None
    recipients: Optional[list[StrictStr]] = None
    created_via: StrictStr
    created_ref: Optional[StrictStr] = None


class StandingRuleRevokeData(BaseModel):
    rule: StandingRuleDto
    cancelled_schedule_ids: list[str]


class StandingRulePreviewRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tool_name: Optional[StrictStr] = None
    action_class: Optional[StrictStr] = None
    recipients: Optional[list[StrictStr]] = Field(default=None, max_length=100)
    session_id: Optional[StrictInt] = None
    agent_id: Optional[StrictStr] = None


class StandingRuleScopeOption(BaseModel):
    scope_kind: str
    scope_matter_id: Optional[int]
    scope_matter_public_id: Optional[str]
    scope_agent_id: Optional[str]


class StandingRulePreviewData(BaseModel):
    action_class: str
    levels: list[str]
    scopes: list[StandingRuleScopeOption]
    suggested_recipients: list[str]
    floors: list[str]


class StandingRuleHitDto(BaseModel):
    id: int
    basis: str
    rule_id: Optional[int]
    grant_id: Optional[int]
    outcome: str
    floor_code: Optional[str]
    action_class: str
    tool_name: str
    context_mode: str
    session_id: Optional[int]
    agent_id: Optional[str]
    job_id: Optional[int]
    tool_call_id: str
    recipients: Optional[list[str]]
    consumed_at: Optional[int]
    schedule_id: Optional[str]
    created_at: int
    #: 关联队列行的状态（pending / sending / sent / failed / cancelled）；没有关联时为空。
    send_status: Optional[str]
    cancel_reason: Optional[str]
    send_at: Optional[str]
    #: 只从队列行的 request_json 取；命中记录表里没有主题。
    subject: Optional[str]


class StandingRuleHitListData(ListCoverageFields):
    items: list[StandingRuleHitDto]


class StandingRuleEvaluateFacts(BaseModel):
    turnExternalContent: StrictBool
    memoryPresent: StrictBool
    compacted: StrictBool
    riskyContent: StrictBool


class StandingRuleEvaluateRequest(BaseModel):
    """契约 5.3 冻结的判定请求（驼峰），字段和 Gateway 的 ``DomainStandingRuleEvaluateRequest``
    逐个对应。``facts`` 是 Gateway 报的当轮事实，只在放行之前判硬性清单时读。"""

    toolName: StrictStr = Field(min_length=1, max_length=128)
    contextMode: StrictStr = Field(max_length=64)
    phase: Literal["first", "resume"]
    toolCallId: StrictStr = Field(min_length=1, max_length=128)
    sessionId: Optional[StrictInt] = None
    agentId: Optional[StrictStr] = Field(default=None, min_length=1, max_length=128)
    jobId: Optional[StrictInt] = None
    gatewayBootId: StrictStr = Field(min_length=36, max_length=36)
    fullAccess: StrictBool
    facts: StandingRuleEvaluateFacts
    payload: Optional[dict[str, Any]] = None
    contentHash: Optional[StrictStr] = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    idempotencyKey: Optional[StrictStr] = Field(default=None, min_length=1, max_length=128)


class StandingRuleVerdictData(BaseModel):
    """契约 5.3 冻结的回答（驼峰），七个字段恒出现。``allow`` 时 ``hitId``、``windowSeconds``
    必有；被硬性清单挡住时 ``decision`` 是 ``none``，``floor`` 是代码。"""

    decision: Literal["deny", "ask", "allow", "none"]
    basis: Optional[Literal["rule", "task_grant"]]
    ruleId: Optional[int]
    grantId: Optional[int]
    hitId: Optional[int]
    floor: Optional[str]
    windowSeconds: Optional[int]


class StandingTaskGrantPayload(BaseModel):
    """批准时实际发出的收件人（含界面编辑后的），同判定请求的邮件 ``payload``。"""

    model_config = ConfigDict(extra="forbid")

    to: list[StrictStr] = Field(max_length=100)
    cc: list[StrictStr] = Field(default_factory=list, max_length=100)
    bcc: list[StrictStr] = Field(default_factory=list, max_length=100)


class StandingTaskGrantCreateRequest(BaseModel):
    """Gateway 建「本任务内」授权（契约 9.4 第 2 步，驼峰）。只收结构化字段，不收主题和正文。"""

    model_config = ConfigDict(extra="forbid")

    sessionId: StrictInt
    contextMode: StrictStr = Field(max_length=64)
    sourceToolCallId: StrictStr = Field(min_length=1, max_length=128)
    gatewayBootId: StrictStr = Field(min_length=36, max_length=36)
    payload: StandingTaskGrantPayload
    facts: StandingRuleEvaluateFacts


class StandingTaskGrantCreatedData(BaseModel):
    grantId: int
    actionClass: str
    recipients: list[str]
    expiresAt: int


class StandingTaskGrantDto(BaseModel):
    id: int
    session_id: int
    action_class: str
    recipients: list[str]
    source_tool_call_id: str
    created_at: int
    expires_at: int
    use_count: int
    last_used_at: Optional[int]
    revoked_at: Optional[int]


class StandingTaskGrantListData(BaseModel):
    items: list[StandingTaskGrantDto]


class StandingTaskGrantRevokeData(BaseModel):
    grant: StandingTaskGrantDto
    cancelled_schedule_ids: list[str]
