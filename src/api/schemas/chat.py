"""Pydantic response models for `/api/chat/*` routes."""

from __future__ import annotations

from typing import Any, Optional, Union

from pydantic import BaseModel, ConfigDict, Field


class ChatRunSummaryData(BaseModel):
    model_config = ConfigDict(extra="allow")

    state: str
    outcome: Optional[str] = None
    approvalState: Optional[str] = None
    finishedAt: Optional[float] = None
    error: Optional[str] = None


class ChatLastMessagePreviewData(BaseModel):
    content: Optional[str] = None
    role: Optional[str] = None
    speaker_agent_id: Optional[str] = None
    via: Optional[str] = None
    created_at: Optional[int] = None


class ChatSessionData(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: int
    email_id: Optional[int] = None
    anchor_type: str
    anchor_id: Optional[int] = None
    backend_kind: str
    backend_model: Optional[str] = None
    backend_agent_page_id: Optional[str] = None
    title: Optional[str] = None
    archived: Union[bool, int] = False
    created_at: int
    updated_at: int
    origin: Optional[str] = None
    agent_id: Optional[str] = None
    agent_job_id: Optional[str] = None
    matter_public_id: Optional[str] = None
    matter_title: Optional[str] = None
    run: Optional[ChatRunSummaryData] = None


class ChatSessionListItemData(ChatSessionData):
    model_config = ConfigDict(extra="allow")

    first_user_message: Optional[str] = None
    message_count: int = 0
    has_unread_threads: Optional[bool] = None
    last_message: Optional[ChatLastMessagePreviewData] = None
    email_subject: Optional[str] = None
    email_sender: Optional[str] = None


class ChatSessionSnippetData(BaseModel):
    message_id: int
    role: str
    snippet: str
    created_at: int


class ChatSessionSearchHitData(BaseModel):
    model_config = ConfigDict(extra="allow")

    session: ChatSessionListItemData
    snippets: list[ChatSessionSnippetData]
    run: Optional[ChatRunSummaryData] = None


class ChatMessageData(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: int
    session_id: int
    role: str
    content: str
    status: str
    created_at: int
    updated_at: int


class ChatToolCallData(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: int
    message_id: int
    tool_use_id: str
    tool_name: str
    input_json: str
    status: str
    confirmation_tier: str
    created_at: int
    updated_at: int


class ChatUpdatedData(BaseModel):
    updated: bool


class ChatDeletedFlagData(BaseModel):
    deleted: bool


class ChatDeletedCountData(BaseModel):
    deleted: int


class ChatConfigData(BaseModel):
    model_config = ConfigDict(extra="allow")

    maxIter: int
    maxCostUsd: float
    kosL1HotBlockEnabled: bool
    defaultModel: str
    kosConsumerEnabled: bool
    kosConfigured: bool
    kosTimeDecayEnabled: bool
    memorySummary: Optional[str] = None
    memorySummaryMeta: Optional[dict[str, Any]] = None
    enabledModels: Any
    agentProfileHash: Optional[str] = None
    installedSkillsHash: Optional[str] = None
    standingContext: Optional[Any] = None
    standingContextActive: Any
    skillOverrides: Any
    skillOverridesAvailable: bool
    advertisedSkills: Optional[list[str]] = None
    trustedSkillFragments: Optional[str] = None
    skillCatalog: Optional[list[dict[str, Any]]] = None
    userMdCompileEnabled: bool
    standingDocsEditorEnabled: bool
    notionOauthEnabled: bool
    execPolicyEnabled: bool
    skillInstallEnabled: bool
    skillCreatorEnabled: bool
    agentPluginsEnabled: bool
    customAgentsEnabled: bool
    customAgentCallEnabled: bool
    chatCompactEnabled: bool
    chatAutoCompactEnabled: bool
    chatQueuedInputEnabled: bool
    sessionToolsEnabled: bool
    configToolsEnabled: bool
    webToolsEnabled: bool
    sessionProvenanceEnabled: bool
    mattersEnabled: bool
    matterAgentEnabled: bool
    contactsEnabled: bool
    contactProfileEnabled: bool
    contactAgentEnabled: bool
    triggerV2Enabled: bool
    calendarTriggerEnabled: bool
    providerRegistryEnabled: bool
    connectorToolsEnabled: bool


class ChatGroupConfigStateData(BaseModel):
    model_config = ConfigDict(extra="allow")

    modes: dict[str, str]
    config: dict[str, Any]
    members: list[str]
    judgeScopeStale: bool


class ChatGroupTurnItemData(BaseModel):
    model_config = ConfigDict(extra="allow")

    id: int
    runId: Optional[str] = None
    chainId: Optional[Union[str, int]] = None
    seq: Optional[int] = None
    agentId: str
    triggerKind: str
    outcome: str
    messageId: Optional[int] = None
    model: Optional[str] = None
    tokensInput: Optional[int] = None
    tokensOutput: Optional[int] = None
    costUsd: Optional[float] = None
    error: Optional[str] = None
    startedAt: Optional[int] = None
    finishedAt: Optional[int] = None


class ChatGroupTurnsData(BaseModel):
    turns: list[ChatGroupTurnItemData]
    hasMore: bool


class ChatGroupMetricsWindowCaps(BaseModel):
    turns: Optional[int] = None
    tokens: Optional[int] = None
    costUsd: Optional[float] = None


class ChatGroupMetricsWindow(BaseModel):
    turns: int
    tokens: int
    costUsd: Optional[float] = None
    caps: ChatGroupMetricsWindowCaps


class ChatGroupMetricsData(BaseModel):
    model_config = ConfigDict(extra="allow")

    silentRunRate: Optional[float] = None
    turnsPerHumanMessage: Optional[float] = None
    last1h: ChatGroupMetricsWindow
    last24h: ChatGroupMetricsWindow
    lastStopReason: Optional[str] = None
    sessionTurns: int
    sessionTokens: int
    sessionCostUsd: Optional[float] = None


class ChatGroupThreadCreateData(BaseModel):
    sessionId: int
    rootMessageId: int
    title: str


class ChatGroupThreadLastMessageData(BaseModel):
    role: str
    content: str
    speakerAgentId: Optional[str] = None
    createdAt: int


class ChatGroupThreadSummaryData(BaseModel):
    sessionId: int
    rootMessageId: int
    title: str
    replyCount: int
    lastMessage: Optional[ChatGroupThreadLastMessageData] = None
    updatedAt: int
    unread: bool


class ChatKosDoctorCheckData(BaseModel):
    model_config = ConfigDict(extra="allow")

    status: str
    #: 步骤：credentials / reachable / token / call。界面按它显示步骤名。
    id: Optional[str] = None
    check: str
    detail: str
    #: 失败时的错误码（KOSError.code，非 KOSError 为 E_UNEXPECTED）。
    code: Optional[str] = None
    #: credentials 失败时缺的环境变量名。
    missing: Optional[list[str]] = None
    #: credentials 通过但对话用不上时的说明，目前只有 consumer_disabled。
    notice: Optional[str] = None


class ChatSaveToKosData(BaseModel):
    model_config = ConfigDict(extra="allow")

    slug: str
    status: str
    contentBytes: int


class ChatMemoryCaptureData(BaseModel):
    changed: bool
    captured: list[Any] = Field(default_factory=list)
    count: int = 0


class ChatMemorySearchData(BaseModel):
    memories: list[Any] = Field(default_factory=list)
    count: int = 0


class ChatUserMdCompileData(BaseModel):
    before: str
    after: str
    changed: bool
    itemCount: int
    beforeHash: str


__all__ = [
    "ChatConfigData",
    "ChatDeletedCountData",
    "ChatDeletedFlagData",
    "ChatGroupConfigStateData",
    "ChatGroupMetricsData",
    "ChatGroupMetricsWindow",
    "ChatGroupMetricsWindowCaps",
    "ChatGroupThreadCreateData",
    "ChatGroupThreadLastMessageData",
    "ChatGroupThreadSummaryData",
    "ChatGroupTurnItemData",
    "ChatGroupTurnsData",
    "ChatKosDoctorCheckData",
    "ChatLastMessagePreviewData",
    "ChatMemoryCaptureData",
    "ChatMemorySearchData",
    "ChatMessageData",
    "ChatRunSummaryData",
    "ChatSaveToKosData",
    "ChatSessionData",
    "ChatSessionListItemData",
    "ChatSessionSearchHitData",
    "ChatSessionSnippetData",
    "ChatToolCallData",
    "ChatUpdatedData",
    "ChatUserMdCompileData",
]
