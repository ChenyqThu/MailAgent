"""Pydantic response models for `/api/llm/providers*` endpoints."""

from __future__ import annotations

from typing import Any, Optional

from pydantic import BaseModel, ConfigDict


class LlmProviderDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: str
    protocol: str
    displayName: str
    baseUrl: str
    headerNames: list[str]
    enabled: bool
    sortOrder: int
    hasKey: bool
    keyLast4: Optional[str] = None
    keyCount: int
    extraKeyLast4s: list[str]
    customIcon: Optional[str] = None
    privacyMaskEnabled: bool
    enabledModelCount: int
    totalModelCount: int
    isDefault: bool
    createdAt: int
    updatedAt: int


class LlmProvidersListData(BaseModel):
    providers: list[LlmProviderDto]
    version: int


class LlmProviderSnapshotData(BaseModel):
    model_config = ConfigDict(extra="allow")

    version: int
    providers: list[dict[str, Any]]


class LlmModelCapabilitiesDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    tools: Optional[bool] = None
    vision: Optional[bool] = None
    reasoning: Optional[bool] = None


class LlmModelDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: str
    displayName: Optional[str] = None
    groupName: Optional[str] = None
    enabled: bool
    capabilities: Optional[LlmModelCapabilitiesDto] = None
    maxOutput: Optional[int] = None
    contextWindow: Optional[int] = None
    source: str
    fetchedAt: Optional[int] = None


class LlmProviderModelsData(BaseModel):
    provider: str
    models: list[LlmModelDto]
    fetchedNew: int
    error: Optional[str] = None


class LlmProviderModelsBatchData(BaseModel):
    provider: str
    models: list[LlmModelDto]
    affected: int


class LlmProviderUsageSummaryData(BaseModel):
    model_config = ConfigDict(extra="allow")

    totalCalls: int
    totalInputTokens: int
    uncachedInputTokens: int
    outputTokens: int
    cacheReadTokens: int
    cacheWriteTokens: int
    tokenCacheHitRatePct: float
    estimatedCostUsd: float
    cacheSavedUsd: float


class LlmProviderUsageData(BaseModel):
    model_config = ConfigDict(extra="allow")

    range: str
    summary: LlmProviderUsageSummaryData
    series: list[dict[str, Any]]
    bySurface: list[dict[str, Any]]
    byModel: list[dict[str, Any]]
    probeLogs: list[dict[str, Any]]


class LlmClearedCountData(BaseModel):
    cleared: int


class LlmPrivacyConfigStateData(BaseModel):
    config: dict[str, Any]
    hits: dict[str, Any]


class LlmPrivacyHitsData(BaseModel):
    hits: dict[str, Any]


class LlmProviderProbeData(BaseModel):
    ok: bool
    latencyMs: int
    error: Optional[str] = None


class LlmDeletedItemData(BaseModel):
    deleted: str


__all__ = [
    "LlmClearedCountData",
    "LlmDeletedItemData",
    "LlmModelCapabilitiesDto",
    "LlmModelDto",
    "LlmPrivacyConfigStateData",
    "LlmPrivacyHitsData",
    "LlmProviderDto",
    "LlmProviderModelsBatchData",
    "LlmProviderModelsData",
    "LlmProviderProbeData",
    "LlmProviderSnapshotData",
    "LlmProviderUsageData",
    "LlmProviderUsageSummaryData",
    "LlmProvidersListData",
]
