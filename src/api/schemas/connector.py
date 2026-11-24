"""Pydantic response models for `/api/connector/*` routes."""

from __future__ import annotations

from typing import Any, Optional, Union

from pydantic import BaseModel, ConfigDict, Field


class ConnectorFlowViewDto(BaseModel):
    status: str
    authorize_url: Optional[str] = None
    started_at: Optional[float] = None
    error: Optional[str] = None
    tool_count: Optional[int] = None
    link_seq: int = 0
    pending_toolkit: Optional[str] = None


class ConnectorCredentialViewDto(BaseModel):
    has_tokens: bool
    has_client_info: bool
    expires_at: Optional[float] = None
    scope: Optional[str] = None
    updated_at: Optional[float] = None


class ConnectorSummaryDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    connector_id: str
    display_name: str
    server_url: str
    transport: str
    status: str
    enabled: bool
    preprocess_enabled: bool
    scopes: Optional[Any] = None
    last_error: Optional[str] = None
    last_synced_at: Optional[int] = None
    source: str
    superseded_by_catalog: bool
    is_custom: bool
    custom_header_names: list[str]
    stdio_command: Optional[Any] = None
    stdio_env_keys: list[str]
    runtime_installed: bool
    runtime_version: Optional[str] = None
    runtime_mode: Optional[str] = None
    supported_modes: list[str]
    requires_permissions: list[str]
    platform_supported: bool
    runtime_config: Optional[dict[str, Any]] = None
    credential: ConnectorCredentialViewDto
    flow: Optional[ConnectorFlowViewDto] = None


class ConnectorsListData(BaseModel):
    connectors: list[ConnectorSummaryDto]


class ConnectorCustomDeleteData(BaseModel):
    connector_id: str
    deleted: bool


class ComposioKeyStatusData(BaseModel):
    configured: bool
    updated_at: Optional[float] = None


class ComposioKeyClearData(ComposioKeyStatusData):
    deleted: bool


class ConnectorCatalogEntryDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    connector_id: str
    display_name: str
    track: str
    server_url: Optional[str] = None
    description_key: Optional[str] = None
    category: str
    logo_text: str
    logo_color: str
    toolkits: list[str]
    tool_count: Optional[int] = None
    configured: bool
    superseded: bool
    runtime_installed: bool
    runtime_version: Optional[str] = None
    runtime_mode: Optional[str] = None
    supported_modes: list[str]
    requires_permissions: list[str]
    platform_supported: bool


class ConnectorSelfHostedPresetDto(BaseModel):
    connector_id: str
    display_name: str
    description_key: Optional[str] = None
    category: str
    logo_text: str
    logo_color: str
    transport: str
    default_server_url: str
    url_placeholder: Optional[str] = None
    auth_header: Optional[str] = None
    auth_prefix: Optional[str] = None
    configured: bool


class ConnectorCatalogData(BaseModel):
    composio: ComposioKeyStatusData
    entries: list[ConnectorCatalogEntryDto]
    self_hosted_presets: list[ConnectorSelfHostedPresetDto]


class ConnectorUpdatesData(BaseModel):
    model_config = ConfigDict(extra="allow")

    checkedAt: int
    updatesAvailableCount: int
    connectors: list[dict[str, Any]]


class ConnectorInstallStatusData(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool
    connector_id: str
    installed: bool
    version: Optional[str] = None
    mode: Optional[str] = None
    supported_modes: list[str]
    runtime_config: dict[str, Any]
    requires_permissions: list[str]
    platform_supported: bool
    executable: Optional[str] = None
    error: Optional[str] = None


class ConnectorInstallMutationData(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool
    connector_id: str
    installed: bool
    version: Optional[str] = None
    mode: Optional[str] = None
    supported_modes: list[str]
    runtime_config: dict[str, Any]
    requires_permissions: list[str]
    platform_supported: bool
    executable: Optional[str] = None
    error: Optional[str] = None
    status: dict[str, Any]
    connector: Optional[ConnectorSummaryDto] = None


class ConnectorRuntimeOptionsData(BaseModel):
    ok: bool
    connector_id: str
    mode: Optional[str] = None
    browser_mode: Optional[str] = None
    runtime_config: dict[str, Any]
    connector: ConnectorSummaryDto


class ConnectorOAuthStartData(BaseModel):
    connector_id: str
    authorize_url: Optional[str] = None
    status: str
    callback_timeout_seconds: int


class ConnectorStatusData(BaseModel):
    connector_id: str
    display_name: str
    status: str
    enabled: bool
    preprocess_enabled: bool
    scopes: Optional[Any] = None
    last_error: Optional[str] = None
    last_synced_at: Optional[int] = None
    source: str
    credential: ConnectorCredentialViewDto
    flow: Optional[ConnectorFlowViewDto] = None


class ConnectorSyncData(BaseModel):
    connector_id: str
    total: int
    inserted: int
    updated: int
    orphaned: int


class ConnectorUpdateData(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool
    connector_id: str
    previousVersion: Optional[str] = None
    currentVersion: Optional[str] = None
    installed: Optional[bool] = None
    version: Optional[str] = None
    mode: Optional[str] = None
    supported_modes: Optional[list[str]] = None
    runtime_config: Optional[dict[str, Any]] = None
    requires_permissions: Optional[list[str]] = None
    platform_supported: Optional[bool] = None
    executable: Optional[str] = None
    error: Optional[str] = None
    status: Optional[dict[str, Any]] = None
    connector: Optional[ConnectorSummaryDto] = None
    total: Optional[int] = None
    inserted: Optional[int] = None
    updated: Optional[int] = None
    orphaned: Optional[int] = None


class ConnectorToolItemDto(BaseModel):
    name: str
    description: Optional[str] = None
    input_schema_json: Optional[str] = None
    output_schema_json: Optional[str] = None
    crud_type: str
    destructive: bool
    mode_override: Optional[str] = None
    effective_mode: str
    orphan: bool
    first_seen_at: Optional[int] = None
    last_seen_at: Optional[int] = None


class ConnectorToolsListData(BaseModel):
    connector_id: str
    source: str
    tools: list[ConnectorToolItemDto]


class ConnectorEnabledData(BaseModel):
    connector_id: str
    enabled: bool


class ConnectorToolModeData(BaseModel):
    connector_id: str
    tool_name: str
    mode_override: Optional[str] = None
    effective_mode: str


class ConnectorBulkToolModeData(BaseModel):
    connector_id: str
    mode: Optional[str] = None
    crud_type: Optional[str] = None
    updated: int


class ConnectorPurgeOrphansData(BaseModel):
    connector_id: str
    purged: int


class ConnectorPreprocessData(BaseModel):
    connector_id: str
    preprocess_enabled: bool


class ConnectorToolInvokeData(BaseModel):
    model_config = ConfigDict(extra="allow")

    connector_id: str
    tool_name: str
    content: Any = None
    images: list[Any] = Field(default_factory=list)
    is_error: bool = False
    truncated: bool = False
    elapsed_ms: Optional[Union[int, float]] = None


class ConnectorDisconnectData(BaseModel):
    connector_id: str
    deleted_credentials: int
    purged: bool


class ConnectorSystemPermissionsData(BaseModel):
    platform: str
    accessibility: str
    screen_recording: str


class ConnectorPermissionOpenData(BaseModel):
    ok: bool
    kind: str
    opened: bool


class ConnectorBrowserProfilesData(BaseModel):
    profiles: list[dict[str, Any]]


class ConnectorBrowserCookieDomainItem(BaseModel):
    model_config = ConfigDict(extra="allow")

    domain: str
    count: int
    sensitive: Optional[bool] = None


class ConnectorBrowserDomainsData(BaseModel):
    model_config = ConfigDict(extra="allow")

    profile_id: Optional[str] = None
    domains: list[ConnectorBrowserCookieDomainItem]
    total_cookies: int


class ConnectorBrowserCookiesClearData(BaseModel):
    model_config = ConfigDict(extra="allow")

    cleared: int
    domain: Optional[str] = None


class ConnectorBrowserCookieImportData(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool
    profile_id: str
    matched: int
    imported: int
    skipped: int
    runtime_config: Optional[dict[str, Any]] = None
    connector: Optional[ConnectorSummaryDto] = None


class ConnectorBrowserLaunchData(BaseModel):
    model_config = ConfigDict(extra="allow")

    ok: bool = True


class ConnectorBrowserBridgeData(BaseModel):
    active: bool


class ConnectorBrowserLiveStatusData(BaseModel):
    installed: bool
    mode: str
    headless: bool
    running: bool
    engine: str
    cdp_url: Optional[str] = None
    active_viewers: int
    tabs: list[dict[str, Any]] = Field(default_factory=list)


class ConnectorBrowserStopData(BaseModel):
    stopped: bool


__all__ = [
    "ComposioKeyClearData",
    "ComposioKeyStatusData",
    "ConnectorBrowserBridgeData",
    "ConnectorBrowserCookieDomainItem",
    "ConnectorBrowserCookieImportData",
    "ConnectorBrowserCookiesClearData",
    "ConnectorBrowserDomainsData",
    "ConnectorBrowserLaunchData",
    "ConnectorBrowserLiveStatusData",
    "ConnectorBrowserProfilesData",
    "ConnectorBrowserStopData",
    "ConnectorBulkToolModeData",
    "ConnectorCatalogData",
    "ConnectorCatalogEntryDto",
    "ConnectorCredentialViewDto",
    "ConnectorCustomDeleteData",
    "ConnectorDisconnectData",
    "ConnectorEnabledData",
    "ConnectorFlowViewDto",
    "ConnectorInstallMutationData",
    "ConnectorInstallStatusData",
    "ConnectorOAuthStartData",
    "ConnectorPermissionOpenData",
    "ConnectorPreprocessData",
    "ConnectorPurgeOrphansData",
    "ConnectorRuntimeOptionsData",
    "ConnectorSelfHostedPresetDto",
    "ConnectorStatusData",
    "ConnectorSummaryDto",
    "ConnectorSyncData",
    "ConnectorSystemPermissionsData",
    "ConnectorToolInvokeData",
    "ConnectorToolItemDto",
    "ConnectorToolModeData",
    "ConnectorToolsListData",
    "ConnectorUpdateData",
    "ConnectorUpdatesData",
    "ConnectorsListData",
]
