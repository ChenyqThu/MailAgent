"""Pydantic response models for `/api/reports*`, `/api/report-agents*`, `/api/project-progress/runs`."""

from __future__ import annotations

from typing import Any, Optional

from pydantic import BaseModel, ConfigDict, Field


class ReportListItemData(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: str
    agent_id: str
    cadence: str
    report_date: str
    window_start: Optional[str] = None
    window_end: Optional[str] = None
    status: str
    counts: dict[str, Any] = Field(default_factory=dict)
    headline: Optional[str] = None
    model: Optional[str] = None
    input_tokens: Optional[int] = None
    output_tokens: Optional[int] = None
    cost_usd: Optional[float] = None
    error: Optional[str] = None
    created_at: Optional[float] = None
    generated_at: Optional[float] = None


class ReportDetailData(ReportListItemData):
    model_config = ConfigDict(extra="allow")

    doc: Optional[dict[str, Any]] = None


class ReportDeleteData(BaseModel):
    deleted: str


class ReportAgentConfigData(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: Optional[str] = None
    type: Optional[str] = None
    enabled: Optional[bool] = None
    title: str = ""
    description: Optional[str] = None
    schedule: Optional[dict[str, Any]] = None
    prompt: str = ""
    prompt_is_default: Optional[bool] = None
    model: str = ""
    tools_json: list[Any] = Field(default_factory=list)


class AgentPluginImportExportData(BaseModel):
    model_config = ConfigDict(extra="allow")


class CustomAgentRunEnqueueData(BaseModel):
    jobId: int
    agentId: str
    wasCreated: bool
    skipped: bool


class ReportRunNowData(BaseModel):
    report_id: str
    status: str
    headline: str
    cadence: Optional[str] = None
    report_date: Optional[str] = None
    error: Optional[str] = None


class ProjectProgressRunItemData(BaseModel):
    internalId: int
    subject: Optional[str] = None
    weekTag: Optional[str] = None
    filename: Optional[str] = None
    status: str
    error: Optional[str] = None
    startedAt: Optional[float] = None
    completedAt: Optional[float] = None
    projectsTotal: Optional[int] = None
    projectsCreated: Optional[int] = None
    projectsUpdated: Optional[int] = None
    projectsFailed: Optional[int] = None


__all__ = [
    "AgentPluginImportExportData",
    "CustomAgentRunEnqueueData",
    "ProjectProgressRunItemData",
    "ReportAgentConfigData",
    "ReportDeleteData",
    "ReportDetailData",
    "ReportListItemData",
    "ReportRunNowData",
]
