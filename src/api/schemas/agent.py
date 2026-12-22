"""Pydantic response models for `/api/agent/*` and `/api/agent-runs/*` routes."""

from __future__ import annotations

from typing import Any, Optional, Union

from pydantic import BaseModel, ConfigDict, Field


class AgentProfileDocData(BaseModel):
    model_config = ConfigDict(extra="allow")

    docName: str
    content: str
    contentHash: Optional[str] = None
    updatedBy: Optional[str] = None
    updatedAt: Optional[float] = None
    editable: bool
    defaultContent: Optional[str] = None
    budgetChars: Optional[int] = None
    layers: Optional[list[dict[str, Any]]] = None


class AgentProfileDocsListData(BaseModel):
    docs: list[AgentProfileDocData]


class AgentProfileHistoryEntryData(BaseModel):
    id: int
    docName: str
    oldHash: Optional[str] = None
    newHash: str
    changedBy: str
    sessionId: Optional[int] = None
    messageId: Optional[int] = None
    createdAt: float
    content: Optional[str] = None


class AgentProfileHistoryListData(BaseModel):
    history: list[AgentProfileHistoryEntryData]


class AgentAssistantIdentityData(BaseModel):
    name: Optional[str] = None
    avatar: Optional[dict[str, Any]] = None


class AgentModeData(BaseModel):
    mode: str


class AgentLabsFlagsData(BaseModel):
    groupAgents: str


class AgentToolPrefItemDto(BaseModel):
    toolName: str
    group: str
    defaultTier: str
    tier: Optional[str] = None
    effectiveTier: str
    configurable: bool
    dangerAuto: bool


class AgentToolPrefsData(BaseModel):
    tools: list[AgentToolPrefItemDto]
    sendWhitelist: list[str]
    acceptEditsPreset: list[str]
    updated: Optional[int] = None
    removed: Optional[int] = None


class AgentSendWhitelistData(BaseModel):
    sendWhitelist: list[str]


class AgentPolicyRuleDto(BaseModel):
    id: int
    capability: str
    matcher: dict[str, Any]
    contextMode: str
    agentId: Optional[str] = None
    enabled: bool
    note: Optional[str] = None
    createdAt: str
    lastUsedAt: Optional[str] = None
    useCount: int
    dangerous: bool


class AgentPolicyRulesListData(BaseModel):
    rules: list[AgentPolicyRuleDto]


class AgentPolicyRuleDeleteData(BaseModel):
    id: int
    removed: bool


class AgentSkillEntrypointsItem(BaseModel):
    name: str
    dir: str
    files: list[str]


class AgentSkillEntrypointsListData(BaseModel):
    skills: list[AgentSkillEntrypointsItem]


class AgentSkillUpdatesData(BaseModel):
    model_config = ConfigDict(extra="allow")

    checkedAt: int
    updatesAvailableCount: int
    skills: list[dict[str, Any]]


class AgentSkillsListData(BaseModel):
    skills: list[dict[str, Any]]


class AgentSkillTrustDto(BaseModel):
    id: str
    skillName: str
    packageHash: str
    entrypoint: str
    policy: dict[str, Any]
    trustedAt: float
    revokedAt: Optional[float] = None
    state: str


class AgentSkillTrustListData(BaseModel):
    skillName: str
    currentPackageHash: Optional[str] = None
    trusts: list[AgentSkillTrustDto]


class AgentSkillTrustRevokeData(BaseModel):
    id: str
    revoked: bool


class AgentSkillEnabledData(BaseModel):
    name: str
    enabled: bool


class AgentSkillInstallData(BaseModel):
    name: str
    sourceType: str


class AgentSkillConfirmData(BaseModel):
    name: str
    sourceType: str
    packageHash: str


class AgentSkillUninstallData(BaseModel):
    name: str
    removed: bool
    removedDir: Optional[bool] = None
    removedSecrets: Optional[int] = None


class AgentSkillFetchManifestDto(BaseModel):
    model_config = ConfigDict(extra="allow")

    name: Optional[str] = None
    type: Optional[str] = None
    version: Optional[str] = None
    title: Optional[str] = None
    description: Optional[str] = None
    entryHint: Optional[str] = None
    manifestVersion: Optional[Union[int, str]] = None


class AgentSkillChangedFilesDto(BaseModel):
    added: list[str]
    modified: list[str]
    removed: list[str]


class AgentSkillFetchPreviewData(BaseModel):
    model_config = ConfigDict(extra="allow")

    quarantineId: str
    sourceType: Optional[str] = None
    sourceUri: Optional[str] = None
    packageHash: str
    files: dict[str, str]
    manifest: AgentSkillFetchManifestDto
    secretNames: list[str]
    skillMdExcerpt: str
    isUpgrade: Optional[bool] = None
    previousVersion: Optional[str] = None
    previousPackageHash: Optional[str] = None
    changedFiles: Optional[AgentSkillChangedFilesDto] = None


class AgentSkillSecretMetaItem(BaseModel):
    name: str
    updatedAt: str


class AgentSkillSecretsListData(BaseModel):
    secrets: list[AgentSkillSecretMetaItem]


class AgentSkillSecretSetData(BaseModel):
    name: str
    secretName: str
    updatedAt: Optional[str] = None


class AgentSkillSecretDeleteData(BaseModel):
    name: str
    secretName: str
    removed: bool


class AgentSkillDocData(BaseModel):
    name: str
    content: str
    truncated: bool
    installDir: Optional[str] = None
    source: str


class AgentSkillResourceData(BaseModel):
    model_config = ConfigDict(extra="allow")


class AgentSkillConfigData(BaseModel):
    name: str
    config: dict[str, Any]


class AgentPluginImportData(BaseModel):
    model_config = ConfigDict(extra="allow")


class AgentSkillDraftData(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: str
    name: str
    status: str
    manifest: Optional[dict[str, Any]] = None
    validation: Optional[dict[str, Any]] = None
    sourceSessionId: Optional[int] = None
    createdAt: float
    updatedAt: float
    files: Optional[list[dict[str, Any]]] = None
    replacesInstalled: Optional[bool] = None
    currentPackageHash: Optional[str] = None


class AgentSkillDraftsListData(BaseModel):
    drafts: list[AgentSkillDraftData]


class AgentSkillDraftFileContentData(BaseModel):
    path: str
    content: str


class AgentSkillDraftFileWriteData(BaseModel):
    model_config = ConfigDict(extra="allow")


class AgentSkillDraftFileDeleteData(BaseModel):
    path: str
    removed: bool


class AgentSkillDraftValidateData(BaseModel):
    draftId: str
    validation: dict[str, Any]


class AgentSkillDraftPublishData(BaseModel):
    model_config = ConfigDict(extra="allow")


class AgentRunSpecData(BaseModel):
    model_config = ConfigDict(extra="allow")

    jobId: int
    agentId: str
    agentTitle: str
    trigger: dict[str, Any]
    prompt: dict[str, Any]
    model: Optional[str] = None
    toolPolicy: dict[str, Any]
    budget: dict[str, Any]
    sessionTitle: str
    sessionId: Optional[int] = None
    invocation: Optional[dict[str, Any]] = None
    fallbackModels: Optional[list[str]] = None


class AgentRunApprovalStateData(BaseModel):
    jobId: int
    approvalState: str
    idempotent: bool


class AgentRunLogCreateData(BaseModel):
    runLogId: Optional[int] = None


class AgentRunLogStepsData(BaseModel):
    steps: list[dict[str, Any]]


class AgentRunCallEnqueueData(BaseModel):
    jobId: int
    wasCreated: bool
    sessionId: int


class AgentRunHistoryItemData(BaseModel):
    model_config = ConfigDict(extra="allow")

    jobId: int
    agentId: str
    state: str
    outcome: Optional[str] = None
    summary: Optional[str] = None
    approvalState: Optional[str] = None
    sessionId: Optional[int] = None
    createdAt: Union[float, int, str, None] = None
    finishedAt: Union[float, int, str, None] = None
    error: Optional[str] = None
    # issue #78 — failed 行的人话原因（result_json.errorMessage）；error 仍是错误码。
    errorMessage: Optional[str] = None
    steps: Optional[Union[int, list[Any]]] = None
    tokens: Optional[dict[str, Any]] = None
    durationSeconds: Optional[float] = None
    triggerKind: Optional[str] = None
    triggerFiredAtIso: Optional[str] = None
    dismissedAt: Optional[float] = None
    agentTitle: Optional[str] = None
    finalAnswer: Optional[str] = None
    finalAnswerTruncated: Optional[bool] = None
    autoWhitelistedWrites: Optional[int] = None
    autoWhitelistedBreakdown: Optional[dict[str, Any]] = None


class AgentRunCancelData(BaseModel):
    cancelled: bool
    state: Optional[str] = None


class AgentToolOptionDto(BaseModel):
    name: str
    class_: str = Field(alias="class")

    model_config = ConfigDict(populate_by_name=True)


class AgentToolOptionsData(BaseModel):
    tools: list[AgentToolOptionDto]
    defaults: list[str]


class AgentRunPendingCountData(BaseModel):
    total: int
    byAgent: dict[str, int]


__all__ = [
    "AgentAssistantIdentityData",
    "AgentLabsFlagsData",
    "AgentModeData",
    "AgentPluginImportData",
    "AgentPolicyRuleDeleteData",
    "AgentPolicyRuleDto",
    "AgentPolicyRulesListData",
    "AgentProfileDocData",
    "AgentProfileDocsListData",
    "AgentProfileHistoryEntryData",
    "AgentProfileHistoryListData",
    "AgentRunApprovalStateData",
    "AgentRunCallEnqueueData",
    "AgentRunCancelData",
    "AgentRunHistoryItemData",
    "AgentRunLogCreateData",
    "AgentRunLogStepsData",
    "AgentRunPendingCountData",
    "AgentRunSpecData",
    "AgentSendWhitelistData",
    "AgentSkillChangedFilesDto",
    "AgentSkillConfigData",
    "AgentSkillConfirmData",
    "AgentSkillDocData",
    "AgentSkillDraftData",
    "AgentSkillDraftFileContentData",
    "AgentSkillDraftFileDeleteData",
    "AgentSkillDraftFileWriteData",
    "AgentSkillDraftPublishData",
    "AgentSkillDraftValidateData",
    "AgentSkillDraftsListData",
    "AgentSkillEnabledData",
    "AgentSkillEntrypointsItem",
    "AgentSkillEntrypointsListData",
    "AgentSkillFetchManifestDto",
    "AgentSkillFetchPreviewData",
    "AgentSkillInstallData",
    "AgentSkillResourceData",
    "AgentSkillSecretDeleteData",
    "AgentSkillSecretMetaItem",
    "AgentSkillSecretSetData",
    "AgentSkillSecretsListData",
    "AgentSkillTrustDto",
    "AgentSkillTrustListData",
    "AgentSkillTrustRevokeData",
    "AgentSkillUninstallData",
    "AgentSkillUpdatesData",
    "AgentSkillsListData",
    "AgentToolOptionDto",
    "AgentToolOptionsData",
    "AgentToolPrefItemDto",
    "AgentToolPrefsData",
]
