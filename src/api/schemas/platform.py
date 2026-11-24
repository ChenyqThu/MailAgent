"""Pydantic response models for platform, web, exec, im, skills, approval, and remote-image routes."""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from src.skills.models import SkillManifest


class RemoteImageGrantItem(BaseModel):
    url: str
    exp: int
    sig: str


class RemoteImageGrantData(BaseModel):
    grants: list[RemoteImageGrantItem]


class ApprovalPreviewData(BaseModel):
    toolName: str
    preview: Optional[str] = None


class WebFetchData(BaseModel):
    url: str
    final_url: str
    status: int
    content_type: Optional[str] = None
    title: Optional[str] = None
    text: str
    truncated: bool


class WebSearchResultItem(BaseModel):
    title: str
    url: str
    snippet: str


class WebSearchData(BaseModel):
    query: str
    count: int
    results: list[WebSearchResultItem]


class MatterProposalData(BaseModel):
    model_config = ConfigDict(extra="allow")

    update_id: Optional[int] = None
    dropped: list[Any] = Field(default_factory=list)


class MatterDispatchReportData(BaseModel):
    model_config = ConfigDict(extra="allow")

    dispatch_id: int
    state: str
    update_id: Optional[int] = None
    dropped: list[Any] = Field(default_factory=list)
    accepted: bool


class PolicyDecisionData(BaseModel):
    decision: Literal["auto_allow", "ask"]
    rule_id: Optional[int] = None


class ExecRunData(BaseModel):
    model_config = ConfigDict(extra="allow")

    exit_code: int
    stdout: str
    stderr: str
    truncated: bool
    duration_ms: int
    cwd: str
    floor_hit: bool
    floor_hits: list[Any]
    injected_secret_names: list[str]
    first_run_recorded: list[str]
    policy: PolicyDecisionData


class ExecFileReadData(BaseModel):
    content: str
    truncated: bool
    size: int
    policy: PolicyDecisionData


class ExecFileWriteData(BaseModel):
    bytes_written: int
    created: bool
    policy: PolicyDecisionData


class ImStatusData(BaseModel):
    model_config = ConfigDict(extra="allow")

    enabled: bool
    bot_app_name: str
    bot_open_id: str
    bot_app_id: str
    credential_present: bool
    credential_updated_at: Optional[float] = None
    pair_code_pending: bool
    pair_code_expires_at: float


class ImPairData(BaseModel):
    code: str
    expires_at: float
    expires_in_sec: int
    unbound_from: str


class ImCredentialData(BaseModel):
    model_config = ConfigDict(extra="allow")

    credential_present: bool
    credential_updated_at: Optional[float] = None
    bot_app_id: str
    metadata_app_name: str
    metadata_bot_open_id: str
    app_changed: bool
    unbound_from: str
    restart_required: bool


class ImApprovalsData(BaseModel):
    available: bool
    items: list[dict[str, Any]]


__all__ = [
    "ApprovalPreviewData",
    "ExecFileReadData",
    "ExecFileWriteData",
    "ExecRunData",
    "ImApprovalsData",
    "ImCredentialData",
    "ImPairData",
    "ImStatusData",
    "MatterDispatchReportData",
    "MatterProposalData",
    "PolicyDecisionData",
    "RemoteImageGrantData",
    "RemoteImageGrantItem",
    "SkillManifest",
    "WebFetchData",
    "WebSearchData",
    "WebSearchResultItem",
]
