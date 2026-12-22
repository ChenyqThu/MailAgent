"""Pydantic response models for `/api/today*` endpoints."""

from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from src.api.schemas.calendar import AgendaEntry
from src.api.schemas.teams import TeamsAttentionItemDto


class TodayReplyLink(BaseModel):
    """Target link inside a Today reply item."""

    kind: Literal["mail"] = "mail"
    internalId: int


class TodayReplyItem(BaseModel):
    """One thread-grouped or single reply item returned by `GET /api/today`."""

    model_config = ConfigDict(extra="allow")

    id: str
    threadId: Optional[str] = None
    oldestAtIso: Optional[str] = None
    pendingCount: Optional[int] = None
    internalIds: Optional[list[int]] = None
    messages: Optional[list[TodayReplyItem]] = None
    source: Literal["mail"] = "mail"
    title: str
    # ai_action 原值（REPLY_ACTIONS 之一），前端用 actionTypeLabel 显示；与 waitedMs 一起组成原因。
    action: str
    meta: str
    atIso: str
    waitedMs: int
    actionable: bool
    link: TodayReplyLink


TodayReplyItem.model_rebuild()


class TodayData(BaseModel):
    """Data payload of `GET /api/today`."""

    reply: list[TodayReplyItem]
    nextHardPoint: Optional[AgendaEntry]
    teamsAttention: list[TeamsAttentionItemDto] = Field(default_factory=list)


class TodayOperationData(BaseModel):
    """Data payload of `/api/today/reply/{dismiss,undo}`."""

    operationId: str


class TodayFailureDismissData(BaseModel):
    """Data payload of `POST /api/today/failure/dismiss`."""

    dismissed: bool


__all__ = [
    "TodayReplyLink",
    "TodayReplyItem",
    "TodayData",
    "TodayOperationData",
    "TodayFailureDismissData",
]
