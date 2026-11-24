"""Pydantic response models for `/api/mcp-service/*` endpoints."""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field


class McpServiceStatusData(BaseModel):
    local_url: str
    streamable_http_url: str
    sse_url: str
    public_url: str
    active_key_count: int


class McpApiKeyDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: str
    label: str
    key_prefix: str
    scopes: list[str]
    preset: Optional[str] = None
    base: Optional[str] = None
    extra: list[str]
    custom: bool
    created_at: int
    last_used_at: Optional[int] = None
    expires_at: Optional[int] = None
    revoked_at: Optional[int] = None
    active: bool
    disabled_tools: list[str] = Field(default_factory=list)
    write_rpm_limit: Optional[int] = None


class McpKeysListData(BaseModel):
    keys: list[McpApiKeyDto]


class McpKeyDetailData(BaseModel):
    key: McpApiKeyDto


class McpKeyWithPlaintextData(BaseModel):
    key: McpApiKeyDto
    plaintext: str


class McpScopeBaseOption(BaseModel):
    id: str
    scopes: list[str]


class McpScopeExtraOption(BaseModel):
    scope: str
    risk: Literal["low", "high"]


class McpWriteScopeOptionDto(BaseModel):
    scope: str
    risk: Literal["low", "high"]
    kind: Literal["write", "run"]


class McpAvailableToolOptionDto(BaseModel):
    name: str
    tool: str
    title: Optional[str] = None
    auth_scopes: list[str]


class McpScopeOptionsData(BaseModel):
    bases: list[McpScopeBaseOption]
    extras: list[McpScopeExtraOption]
    read_scopes: list[str]
    write_scopes: list[McpWriteScopeOptionDto]
    available_tools: list[McpAvailableToolOptionDto]
    ttl_presets_days: list[Optional[int]]
    client_targets: list[str]


class McpExposedToolDto(BaseModel):
    name: str
    title: Optional[str] = None
    description: str
    annotations: dict[str, Any]
    auth_scopes: list[str]
    presets: list[str]


class McpToolsListData(BaseModel):
    tools: list[McpExposedToolDto]


class McpAuditEntryDto(BaseModel):
    id: int
    created_at: int
    key_id: Optional[str] = None
    key_label: Optional[str] = None
    route: str
    skill: Optional[str] = None
    tool: Optional[str] = None
    status: str
    error_code: Optional[str] = None
    duration_ms: Optional[int] = None


class McpAuditListData(BaseModel):
    entries: list[McpAuditEntryDto]


class McpProbeData(BaseModel):
    result: Literal["reachable", "access_blocked", "unreachable"]
    detail: str


class McpWriteClientConfigData(BaseModel):
    model_config = ConfigDict(extra="allow")

    target: str
    mode: str
    server_name: str
    path: str
    exists: bool
    dry_run: bool
    wrote: bool
    backup_path: Optional[str] = None
    snippet: dict[str, Any]
    preview: str


__all__ = [
    "McpApiKeyDto",
    "McpAuditEntryDto",
    "McpAuditListData",
    "McpAvailableToolOptionDto",
    "McpExposedToolDto",
    "McpKeyDetailData",
    "McpKeyWithPlaintextData",
    "McpKeysListData",
    "McpProbeData",
    "McpScopeBaseOption",
    "McpScopeExtraOption",
    "McpScopeOptionsData",
    "McpServiceStatusData",
    "McpToolsListData",
    "McpWriteClientConfigData",
    "McpWriteScopeOptionDto",
]
