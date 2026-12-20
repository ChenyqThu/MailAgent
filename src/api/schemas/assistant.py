"""Pydantic models for `/api/assistant`（阶段 2 契约 9.4）。

时刻一律毫秒、后缀 ``_ms``，空值写 null。建议的 ``title``、``why``、``next_step``、
``new_matter_title`` 来自模型或用户粘贴的原文，前端只按纯文本显示（契约 S7）。
"""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel

from src.api.schemas.matters import MatterDto, MutationEnvelope, StrictModel


class SuggestionStartRequest(StrictModel):
    owner: Literal["me", "agent"]
    mutation: MutationEnvelope


class SuggestionDto(BaseModel):
    id: int
    kind: Literal["task", "matter"]
    state: Literal["pending", "later", "started", "declined", "expired"]
    found_by: Literal["triage", "quick_add"]
    matter_public_id: Optional[str]
    title: str
    why: Optional[str]
    next_step: Optional[str]
    new_matter_title: Optional[str]
    urgency: Literal["now", "today", "later"]
    proposed_owner: Literal["me", "agent"]
    source_kind: Literal["email", "teams", "quick_add"]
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


__all__ = [
    "ProactiveSettingsDto",
    "SuggestionDto",
    "SuggestionMutationData",
    "SuggestionStartRequest",
]
