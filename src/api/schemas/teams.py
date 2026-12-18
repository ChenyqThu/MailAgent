"""Pydantic request/response models for `/api/teams/*` endpoints (M1 read-only + settings + seen)."""

from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field

from src.api.schemas.envelope import ListCoverageFields
from src.api.schemas.strict import StrictBool, StrictInt, StrictPositiveSQLiteId
from src.teams.constants import DEFAULT_TEAMS_DIGEST_MODEL

TeamsChatType = Literal["oneOnOne", "group", "meeting", "channel", "notes"]
TeamsConversationFilter = Literal[
    "all",
    "attention",
    "mentions",
    "unread",
    "oneOnOne",
    "group",
    "channel",
    "meeting",
]
TeamsSyncPolicy = Literal["full", "mentions_only", "metadata_only", "ignored"]
TeamsAiPolicy = Literal["enabled", "disabled"]
TeamsMessageLayout = Literal["split", "left"]
TeamsActivityState = Literal["foreground_teams", "foreground_other", "background"]
TeamsMessageKind = Literal["user", "system", "call", "card", "bot"]
TeamsAttachmentKind = Literal["image", "file", "card", "sticker", "recording", "link"]
TeamsMentionType = Literal["person", "everyone", "team", "channel", "tag", "bot"]
TeamsOutboundStatus = Literal[
    "draft",
    "proposed",
    "queued",
    "sending",
    "sent",
    "unknown",
    "failed",
    "cancelled",
    "discarded",
]


class TeamsAccountSummaryDto(BaseModel):
    """Sanitized active Teams account summary (never exposes raw tokens)."""

    accountId: str
    tenantId: str
    userMri: str
    email: Optional[str] = None
    displayName: Optional[str] = None
    region: Optional[str] = None
    teamsBaseUrl: Optional[str] = None
    authState: str
    lastRefreshAtMs: Optional[int] = None


class TeamsQueueDepthDto(BaseModel):
    """Bridge outbound queue depth counters."""

    p0: int = 0
    p1: int = 0
    p2: int = 0


TeamsSyncPhase = Literal[
    "idle",
    "discovering",
    "syncing_messages",
    "backfilling",
    "error",
]


class TeamsSyncProgressDto(BaseModel):
    """Live background Teams sync progress snapshot."""

    phase: TeamsSyncPhase = "idle"
    startedAtMs: Optional[int] = None
    updatedAtMs: Optional[int] = None
    conversationsTotal: int = 0
    conversationsSynced: int = 0
    messagesSynced: int = 0
    currentConversation: Optional[str] = None
    error: Optional[str] = None


class TeamsStatusData(BaseModel):
    """Payload for `GET /api/teams/status`."""

    enabled: bool
    connected: bool
    authState: str
    syncPaused: bool
    circuitState: str = "CLOSED"
    circuitResetAtMs: Optional[int] = None
    autoMarkReadOnView: bool = False
    messageLayout: TeamsMessageLayout = "split"
    retentionDays: Optional[int] = None
    digestEnabled: bool = False
    digestModel: str = DEFAULT_TEAMS_DIGEST_MODEL
    account: Optional[TeamsAccountSummaryDto] = None
    attentionCount: int = 0
    conversationCount: int = 0
    legacyDirExists: bool = False
    lastSyncAtMs: Optional[int] = None
    syncProgress: Optional[TeamsSyncProgressDto] = None
    interactiveAuthAtMs: Optional[int] = None
    authExpiresAtMs: Optional[int] = None
    authDaysLeft: Optional[float] = None
    bridgePort: int
    queueDepth: Optional[TeamsQueueDepthDto] = None


class TeamsActivityBody(BaseModel):
    """Request body for `PUT /api/teams/activity`."""

    model_config = ConfigDict(extra="forbid")

    state: TeamsActivityState


class TeamsActivityData(BaseModel):
    """Payload for `PUT /api/teams/activity`."""

    state: TeamsActivityState
    pollIntervalSec: float


class TeamsSyncNowData(BaseModel):
    """Payload for `POST /api/teams/sync`."""

    triggered: bool
    alreadyRunning: bool = False
    syncProgress: Optional[TeamsSyncProgressDto] = None


class TeamsSettingsBody(BaseModel):
    """Request body for `POST /api/teams/settings`."""

    model_config = ConfigDict(extra="forbid")

    enabled: Optional[StrictBool] = None
    syncPaused: Optional[StrictBool] = None
    autoMarkReadOnView: Optional[StrictBool] = None
    messageLayout: Optional[TeamsMessageLayout] = None
    retentionDays: Optional[StrictInt] = Field(default=None, ge=1, le=3650)
    digestEnabled: Optional[StrictBool] = None
    digestModel: Optional[str] = Field(default=None, min_length=1, max_length=200)
    uiLanguage: Optional[Literal["zh-CN", "en-US"]] = None


class TeamsSettingsData(BaseModel):
    """Payload for `POST /api/teams/settings`."""

    enabled: bool
    syncPaused: bool
    autoMarkReadOnView: bool = False
    messageLayout: TeamsMessageLayout = "split"
    retentionDays: Optional[int] = None
    digestEnabled: bool = False
    digestModel: str = DEFAULT_TEAMS_DIGEST_MODEL
    bridgeSynced: bool = False


class TeamsAvatarMemberDto(BaseModel):
    """Member descriptor for composite group avatars."""

    mri: str
    displayName: Optional[str] = None
    avatarUrl: Optional[str] = None


class TeamsConversationSummaryDto(BaseModel):
    """Conversation row summary returned by `/api/teams/conversations`."""

    accountId: str
    conversationId: str
    chatType: TeamsChatType
    topic: Optional[str] = None
    displayName: str
    tenantId: Optional[str] = None
    teamId: Optional[str] = None
    teamName: Optional[str] = None
    hasExternalMembers: bool = False
    memberCount: int = 0
    rosterKnown: bool = False
    serverReadHorizonId: Optional[int] = None
    localSeenThroughId: Optional[int] = None
    syncPolicyUser: Optional[TeamsSyncPolicy] = None
    syncPolicyEffective: TeamsSyncPolicy = "mentions_only"
    aiPolicy: TeamsAiPolicy = "enabled"
    isMuted: bool = False
    isPinned: bool = False
    isFavorite: bool = False
    isUnread: bool = False
    openAttentionCount: int = 0
    unreadMentionCount: int = 0
    lastMessageId: Optional[int] = None
    lastMessageAtMs: Optional[int] = None
    lastMessagePreview: Optional[str] = None
    lastSyncedAtMs: Optional[int] = None
    accessStatus: str = "ok"
    updatedAtMs: int
    teamsWebUrl: Optional[str] = None
    avatarUrl: Optional[str] = None
    avatarMembers: list[TeamsAvatarMemberDto] = Field(default_factory=list)
    hasDraft: bool = False
    draftPreview: Optional[str] = None


class TeamsConversationListData(ListCoverageFields):
    """Payload for `GET /api/teams/conversations`."""

    items: list[TeamsConversationSummaryDto]


class TeamsConversationMemberDto(BaseModel):
    """Member entry from `teams_conversation_member`."""

    mri: str
    displayName: Optional[str] = None
    email: Optional[str] = None
    role: Optional[str] = None
    isExternal: bool = False
    isBot: bool = False
    resolvedAtMs: int


class TeamsConversationDetailData(TeamsConversationSummaryDto):
    """Payload for `GET /api/teams/conversations/{conversation_id}`."""

    composerDraft: Optional[str] = None
    backfillFloorMs: Optional[int] = None
    isWatched: bool = False
    members: list[TeamsConversationMemberDto] = Field(default_factory=list)


class TeamsConversationPolicyBody(BaseModel):
    """Request body for `POST /api/teams/conversations/{conversation_id}/policy`."""

    model_config = ConfigDict(extra="forbid")

    syncPolicyUser: Optional[TeamsSyncPolicy] = None
    aiPolicy: Optional[TeamsAiPolicy] = None


class TeamsConversationPolicyData(BaseModel):
    """Payload for `POST /api/teams/conversations/{conversation_id}/policy`."""

    conversationId: str
    syncPolicyUser: Optional[TeamsSyncPolicy] = None
    syncPolicyEffective: TeamsSyncPolicy
    aiPolicy: TeamsAiPolicy


class TeamsMessageMentionDto(BaseModel):
    """Mention metadata extracted from a message."""

    ordinal: int
    mentionType: TeamsMentionType
    targetMri: Optional[str] = None
    displayText: str


class TeamsAttachmentDto(BaseModel):
    """Sanitized attachment metadata (never exposes raw AMS URLs or tokens)."""

    id: int
    ordinal: int
    kind: TeamsAttachmentKind
    name: Optional[str] = None
    mime: Optional[str] = None
    sizeBytes: Optional[int] = None
    cacheState: Literal["remote", "cached", "gone"] = "remote"
    mediaUrl: Optional[str] = None
    libraryFileId: Optional[int] = None
    libraryPath: Optional[str] = None


class TeamsAttachmentReadBody(BaseModel):
    """Request body for `POST /api/teams/attachments/{attachment_id}/read`."""

    model_config = ConfigDict(extra="forbid")

    offset: StrictInt = Field(default=0, ge=0)
    maxChars: StrictInt = Field(default=12000, ge=200, le=50000)
    includeImage: StrictBool = False
    localOnly: StrictBool = True


class TeamsAttachmentReadData(BaseModel):
    """Payload for `POST /api/teams/attachments/{attachment_id}/read`."""

    attachmentId: int
    conversationId: str
    messageId: int
    kind: TeamsAttachmentKind
    filename: Optional[str] = None
    mime: Optional[str] = None
    sizeBytes: Optional[int] = None
    libraryFileId: Optional[int] = None
    libraryPath: Optional[str] = None
    alreadyArchived: bool = False
    status: str
    extractor: Optional[str] = None
    text: Optional[str] = None
    offset: int = 0
    returnedChars: int = 0
    totalChars: int = 0
    truncated: bool = False
    nextOffset: Optional[int] = None
    hint: Optional[str] = None
    imageBase64: Optional[str] = None
    imageMime: Optional[str] = None


class TeamsMessageDto(BaseModel):
    """Normalized Teams message item for UI rendering."""

    id: int
    accountId: str
    conversationId: str
    messageId: int
    version: int
    clientMessageId: Optional[str] = None
    threadRootId: Optional[int] = None
    kind: TeamsMessageKind
    messageType: str
    senderMri: Optional[str] = None
    senderName: Optional[str] = None
    isFromMe: bool
    sentAtMs: int
    editedAtMs: Optional[int] = None
    deletedAtMs: Optional[int] = None
    subject: Optional[str] = None
    importance: Optional[str] = None
    contentText: str
    contentHtml: Optional[str] = None
    quotedMessageId: Optional[int] = None
    quotedPreview: Optional[str] = None
    mentionsMe: bool = False
    hasAttachments: bool = False
    mentions: list[TeamsMessageMentionDto] = Field(default_factory=list)
    attachments: list[TeamsAttachmentDto] = Field(default_factory=list)
    reactions: list[dict[str, Any]] = Field(default_factory=list)
    replies: list[TeamsMessageDto] = Field(default_factory=list)
    replyCount: int = 0
    teamsWebUrl: Optional[str] = None


TeamsMessageDto.model_rebuild()


class TeamsMessagesListData(ListCoverageFields):
    """Payload for `GET /api/teams/conversations/{conversation_id}/messages`."""

    conversationId: str
    chatType: TeamsChatType
    items: list[TeamsMessageDto]
    hasOlder: bool = False
    hasNewer: bool = False
    oldestCursor: Optional[int] = None
    newestCursor: Optional[int] = None
    fetchedFromBridge: bool = False
    bridgeStatus: Optional[str] = None


class TeamsMarkSeenBody(BaseModel):
    """Request body for `POST /api/teams/conversations/{conversation_id}/seen`."""

    model_config = ConfigDict(extra="forbid")

    messageId: StrictPositiveSQLiteId
    syncToTeams: Optional[StrictBool] = None


class TeamsMarkSeenData(BaseModel):
    """Payload for `POST /api/teams/conversations/{conversation_id}/seen`."""

    conversationId: str
    localSeenThroughId: int
    serverReadHorizonId: Optional[int] = None
    syncedToTeams: bool = False


class TeamsSearchHitDto(BaseModel):
    """Single Teams search hit (local FTS5 or explicit remote Substrate hit)."""

    conversationId: str
    conversationDisplayName: str = ""
    chatType: Optional[str] = None
    messageId: Optional[int] = None
    threadRootId: Optional[int] = None
    senderMri: Optional[str] = None
    senderName: Optional[str] = None
    sentAtMs: Optional[int] = None
    subject: Optional[str] = None
    contentText: str
    snippet: str = ""
    source: Literal["local", "remote"] = "local"
    aiPolicy: Optional[str] = None
    teamsWebUrl: Optional[str] = None


class TeamsSearchData(ListCoverageFields):
    """Payload for `GET /api/teams/search`."""

    query: str
    items: list[TeamsSearchHitDto]
    totalIndexed: int = 0
    warnings: list[str] = Field(default_factory=list)
    remoteIncluded: bool = False
    remoteStatus: Optional[str] = None


# ---------------------------------------------------------------------------
# M2 Outbound / Draft / Recall Schemas
# ---------------------------------------------------------------------------


class TeamsDraftBody(BaseModel):
    """Request body for `PUT /api/teams/conversations/{conversation_id}/draft`."""

    model_config = ConfigDict(extra="forbid")

    draft: Optional[str] = Field(default=None, max_length=20000)


class TeamsDraftData(BaseModel):
    """Payload for `PUT /api/teams/conversations/{conversation_id}/draft`."""

    conversationId: str
    draft: Optional[str] = None
    updatedAtMs: int


class TeamsOutboundMentionDto(BaseModel):
    """Mention entry attached to an outbound user message."""

    model_config = ConfigDict(extra="forbid")

    mentionType: TeamsMentionType = "person"
    mri: str = Field(..., min_length=1, max_length=256)
    displayName: str = Field(..., min_length=1, max_length=256)


class TeamsSendAttachmentInput(BaseModel):
    """Stage-only attachment reference accepted on manual/user Teams sends (Floor #7)."""

    model_config = ConfigDict(extra="forbid")

    stageId: str = Field(..., min_length=32, max_length=32, pattern=r"^[0-9a-f]{32}$")


class TeamsOutboundAttachmentDto(BaseModel):
    """Serialized staged attachment descriptor stored on `teams_outbound`."""

    stageId: str
    sha256: Optional[str] = None
    filename: Optional[str] = None
    size: Optional[int] = None
    mime: Optional[str] = None


class TeamsSendBody(BaseModel):
    """Request body for `POST /api/teams/conversations/{conversation_id}/send`."""

    model_config = ConfigDict(extra="forbid")

    bodyMarkdown: str = Field(default="", max_length=20000)
    replyRootId: Optional[StrictPositiveSQLiteId] = None
    quotedMessageId: Optional[StrictPositiveSQLiteId] = None
    mentions: list[TeamsOutboundMentionDto] = Field(default_factory=list, max_length=50)
    attachments: list[TeamsSendAttachmentInput] = Field(default_factory=list, max_length=10)
    delaySeconds: Optional[StrictInt] = Field(default=None, ge=0, le=30)
    audienceConfirmed: StrictBool = False
    consumedProposalId: Optional[str] = Field(default=None, min_length=1, max_length=128)


class TeamsOutboundItemDto(BaseModel):
    """Serialized `teams_outbound` row for optimistic UI rendering and mutations."""

    outboundId: str
    clientMessageId: str
    conversationId: str
    replyRootId: Optional[int] = None
    quotedMessageId: Optional[int] = None
    bodyMarkdown: str
    mentions: list[TeamsOutboundMentionDto] = Field(default_factory=list)
    attachments: list[TeamsOutboundAttachmentDto] = Field(default_factory=list)
    origin: Literal["user", "agent"] = "user"
    status: TeamsOutboundStatus
    approvedAtMs: Optional[int] = None
    sendAtMs: Optional[int] = None
    serverMessageId: Optional[int] = None
    errorCode: Optional[str] = None
    errorMessage: Optional[str] = None
    createdAtMs: int
    updatedAtMs: int
    readSources: list[str] = Field(default_factory=list)
    readSourceLabels: list[str] = Field(default_factory=list)
    crossConversationWarning: Optional[bool] = None
    detectedUrls: list[str] = Field(default_factory=list)
    requiresAudienceConfirm: Optional[bool] = None
    rosterKnown: Optional[bool] = None
    memberCount: Optional[int] = None
    hasExternalMembers: Optional[bool] = None


class TeamsOutboundListData(ListCoverageFields):
    """Payload for `GET /api/teams/conversations/{conversation_id}/outbound`."""

    conversationId: str
    items: list[TeamsOutboundItemDto]


class TeamsDeleteMessageData(BaseModel):
    """Payload for `DELETE /api/teams/conversations/{conversation_id}/messages/{message_id}`."""

    conversationId: str
    messageId: int
    deleted: bool = True
    deletedAtMs: int


# ---------------------------------------------------------------------------
# M3 Derived AI Layer, Proposals, Send-Approved (10 Floors) & Watch Schemas
# ---------------------------------------------------------------------------

TeamsAttentionReason = Literal["mention", "direct_question", "ai_request"]
TeamsAttentionState = Literal["open", "answered", "dismissed", "snoozed"]
TeamsMeetingLinkSource = Literal["ics_xprop", "teams_goid", "manual"]
TeamsMeetingAccessStatus = Literal["ok", "external_forbidden", "unknown"]
TeamsTranscriptSource = Literal["working_set_files", "ams_vtt"]


class TeamsDigestItemDto(BaseModel):
    """Serialized `teams_digest` row with parsed topic & citation arrays."""

    id: int
    accountId: str
    conversationId: str
    firstMessageId: int
    lastMessageId: int
    memberMessageIds: list[int] = Field(default_factory=list)
    segmenterVersion: int
    digestKind: Literal["unread", "today"] = "unread"
    status: Literal["open", "closed"]
    aiSummary: Optional[str] = None
    aiTopics: list[dict[str, Any]] = Field(default_factory=list)
    citations: list[dict[str, Any]] = Field(default_factory=list)
    createdAtMs: int
    updatedAtMs: int


class TeamsDigestListData(ListCoverageFields):
    """Payload for `GET /api/teams/conversations/{conversation_id}/digests`."""

    conversationId: str
    items: list[TeamsDigestItemDto]


class TeamsDigestGenerateBody(BaseModel):
    """Request body for `POST /api/teams/conversations/{conversation_id}/digests/generate`."""

    model_config = ConfigDict(extra="forbid")

    unreadAfterId: Optional[int] = Field(default=None, ge=0)
    kind: Literal["unread", "today"] = "unread"
    todayStartMs: Optional[StrictInt] = Field(default=None, ge=0)
    locale: Optional[str] = Field(default=None, max_length=16)
    force: StrictBool = False


class TeamsAttentionItemDto(BaseModel):
    """Serialized `teams_attention` item for `/api/teams/attention` and `/api/today`."""

    id: int
    accountId: str
    conversationId: str
    conversationDisplayName: str = ""
    chatType: Optional[str] = None
    triggerMessageId: int
    triggerThreadRootId: Optional[int] = None
    triggerSenderMri: Optional[str] = None
    triggerSenderName: Optional[str] = None
    triggerPreview: Optional[str] = None
    triggerSentAtMs: Optional[int] = None
    reason: TeamsAttentionReason
    state: TeamsAttentionState
    answeredByMessageId: Optional[int] = None
    snoozedUntilMs: Optional[int] = None
    updatedAtMs: int
    teamsWebUrl: Optional[str] = None


class TeamsAttentionListData(ListCoverageFields):
    """Payload for `GET /api/teams/attention`."""

    items: list[TeamsAttentionItemDto]


class TeamsAttentionSnoozeBody(BaseModel):
    """Request body for `POST /api/teams/attention/{attention_id}/snooze`."""

    model_config = ConfigDict(extra="forbid")

    snoozedUntilMs: Optional[StrictPositiveSQLiteId] = None
    minutes: Optional[StrictInt] = Field(default=None, ge=1, le=43200)


class TeamsProposalMentionInput(BaseModel):
    """Mention input accepted on `POST /api/teams/proposals` and `/send-approved`."""

    model_config = ConfigDict(extra="forbid")

    mentionType: TeamsMentionType = "person"
    mri: str = Field(..., min_length=1, max_length=256)
    displayName: Optional[str] = Field(default="", max_length=256)


class TeamsProposalAttachmentInput(BaseModel):
    """Stage-only attachment input."""

    model_config = ConfigDict(extra="forbid")

    stageId: str = Field(..., min_length=1, max_length=128)
    sha256: Optional[str] = Field(default=None, min_length=64, max_length=64)


class TeamsProposalCreateBody(BaseModel):
    """Request body for `POST /api/teams/proposals` (`teams_reply_propose`)."""

    model_config = ConfigDict(extra="forbid")

    conversationId: str = Field(..., min_length=1, max_length=256)
    replyRootId: Optional[StrictPositiveSQLiteId] = None
    quotedMessageId: Optional[StrictPositiveSQLiteId] = None
    bodyMarkdown: str = Field(..., min_length=1, max_length=20000)
    mentions: list[TeamsProposalMentionInput] = Field(default_factory=list, max_length=50)
    attachments: list[TeamsProposalAttachmentInput] = Field(default_factory=list, max_length=10)
    readSources: list[str] = Field(default_factory=list, max_length=200)
    originRunId: Optional[str] = Field(default=None, max_length=128)


class TeamsProposalApproveBody(BaseModel):
    """Request body for `POST /api/teams/proposals/{outbound_id}/approve`."""

    model_config = ConfigDict(extra="forbid")

    bodyMarkdown: Optional[str] = Field(default=None, max_length=20000)
    delaySeconds: Optional[StrictInt] = Field(default=None, ge=0, le=30)
    audienceConfirmed: StrictBool = False
    consumedProposalId: Optional[str] = Field(default=None, min_length=1, max_length=128)
    crossConversationConfirmed: StrictBool = False


class TeamsProposalApproveData(TeamsOutboundItemDto):
    """Payload for `POST /api/teams/proposals/{outbound_id}/approve` with Floor #4/#6/#8 evaluation."""

    conversationName: str = ""
    chatType: str = ""
    memberCount: int = 0
    hasExternalMembers: bool = False
    rosterKnown: bool = False
    requiresAudienceConfirm: bool = False
    crossConversationWarning: bool = False
    readSources: list[str] = Field(default_factory=list)
    readSourceLabels: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    detectedUrls: list[str] = Field(default_factory=list)
    resolvedMentions: list[TeamsOutboundMentionDto] = Field(default_factory=list)


class TeamsSendApprovedBody(BaseModel):
    """Request body for `POST /api/teams/send-approved` (Gateway `teams_prepare_send`)."""

    model_config = ConfigDict(extra="forbid")

    conversationId: str = Field(..., min_length=1, max_length=256)
    replyRootId: Optional[StrictPositiveSQLiteId] = None
    quotedMessageId: Optional[StrictPositiveSQLiteId] = None
    bodyMarkdown: str = Field(..., min_length=1, max_length=20000)
    mentions: list[TeamsProposalMentionInput] = Field(default_factory=list, max_length=50)
    attachments: list[TeamsProposalAttachmentInput] = Field(default_factory=list, max_length=10)
    readSources: Optional[list[str]] = Field(default=None, max_length=200)
    origin: Literal["agent", "user"] = "agent"
    originRunId: Optional[str] = Field(default=None, max_length=128)
    proposedOutboundId: Optional[str] = Field(default=None, max_length=128)
    contentHash: str = Field(..., min_length=64, max_length=64)
    idempotencyKey: str = Field(..., min_length=1, max_length=128)
    approvalToken: str = Field(..., min_length=64, max_length=128)
    approvalContextHash: Optional[str] = Field(default=None, min_length=64, max_length=64)
    expiresAt: StrictInt
    audienceConfirmed: StrictBool = False
    crossConversationConfirmed: StrictBool = False
    delaySeconds: Optional[StrictInt] = Field(default=None, ge=0, le=30)


class TeamsOutboundRetryBody(BaseModel):
    """Optional request body for `POST /api/teams/outbound/{outbound_id}/retry`."""

    model_config = ConfigDict(extra="forbid")

    audienceConfirmed: StrictBool = False


class TeamsSendApprovedData(TeamsOutboundItemDto):
    """Payload for `POST /api/teams/send-approved` with 10-Floor audit metadata."""

    conversationName: str = ""
    chatType: str = ""
    memberCount: int = 0
    hasExternalMembers: bool = False
    rosterKnown: bool = False
    requiresAudienceConfirm: bool = False
    crossConversationWarning: bool = False
    detectedUrls: list[str] = Field(default_factory=list)
    resolvedMentions: list[TeamsOutboundMentionDto] = Field(default_factory=list)
    audienceConfirmed: bool = False
    scheduled: bool = False
    sent: bool = False
    undoWindowSeconds: int = 0


class TeamsOutboundPreflightBody(BaseModel):
    """Request body for `POST /api/teams/outbound/preflight`."""

    model_config = ConfigDict(extra="forbid")

    conversationId: str = Field(..., min_length=1, max_length=256)
    replyRootId: Optional[StrictPositiveSQLiteId] = None
    quotedMessageId: Optional[StrictPositiveSQLiteId] = None
    bodyMarkdown: str = Field(default="", max_length=20000)
    mentions: list[TeamsProposalMentionInput] = Field(default_factory=list, max_length=50)
    readSources: Optional[list[str]] = Field(default=None, max_length=200)
    proposedOutboundId: Optional[str] = Field(default=None, max_length=128)


class TeamsOutboundPreflightData(BaseModel):
    """Authoritative pre-approval evaluation for `POST /api/teams/outbound/preflight`."""

    accountId: str = ""
    conversationId: str
    conversationName: str = ""
    chatType: str = ""
    memberCount: int = 0
    hasExternalMembers: bool = False
    rosterKnown: bool = False
    requiresAudienceConfirm: bool = False
    crossConversationWarning: bool = False
    readSources: list[str] = Field(default_factory=list)
    readSourceLabels: list[str] = Field(default_factory=list)
    detectedUrls: list[str] = Field(default_factory=list)
    resolvedMentions: list[TeamsOutboundMentionDto] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


class TeamsWatchBody(BaseModel):
    """Request body for `POST /api/teams/conversations/{conversation_id}/watch`."""

    model_config = ConfigDict(extra="forbid")

    watched: StrictBool


class TeamsWatchData(BaseModel):
    """Payload for `POST /api/teams/conversations/{conversation_id}/watch`."""

    conversationId: str
    watched: bool
    syncPolicyEffective: TeamsSyncPolicy


# ---------------------------------------------------------------------------
# M4 Calendar Meeting Links & Structured Transcripts Schemas
# ---------------------------------------------------------------------------


class TeamsMeetingLinkDto(BaseModel):
    """Row from `teams_meeting_link`."""

    icalUid: str
    threadId: str
    rootMessageId: Optional[int] = None
    joinUrl: Optional[str] = None
    linkSource: TeamsMeetingLinkSource
    accessStatus: TeamsMeetingAccessStatus = "ok"
    linkedAtMs: int


class TeamsTranscriptSummaryDto(BaseModel):
    """Transcript metadata + optional `library.db` projection ID."""

    id: int
    accountId: str
    threadId: str
    recordingStartMs: int
    recordingEndMs: Optional[int] = None
    meetingTitle: Optional[str] = None
    source: TeamsTranscriptSource
    driveId: Optional[str] = None
    meetingCallId: Optional[str] = None
    documentLink: Optional[str] = None
    speakers: list[str] = Field(default_factory=list)
    entryCount: int = 0
    ingestedAtMs: int
    libraryFileId: Optional[int] = None


class TeamsTranscriptEntryDto(BaseModel):
    """Single utterance row from `teams_transcript_entry`."""

    ordinal: int
    startOffsetMs: int
    endOffsetMs: int
    speakerName: str = ""
    text: str


class TeamsTranscriptDetailData(TeamsTranscriptSummaryDto):
    """Payload for `GET /api/teams/transcripts/{transcript_id}`."""

    entries: list[TeamsTranscriptEntryDto] = Field(default_factory=list)


class TeamsMeetingByEventData(BaseModel):
    """Payload for `GET /api/teams/meetings/by-event/{ical_uid}`."""

    icalUid: str
    linked: bool = False
    link: Optional[TeamsMeetingLinkDto] = None
    links: list[TeamsMeetingLinkDto] = Field(default_factory=list)
    conversation: Optional[TeamsConversationSummaryDto] = None
    transcripts: list[TeamsTranscriptSummaryDto] = Field(default_factory=list)


class TeamsMeetingLinkCreateBody(BaseModel):
    """Request body for `POST /api/teams/meetings/link`."""

    model_config = ConfigDict(extra="forbid")

    icalUid: str = Field(..., min_length=1, max_length=512)
    threadId: str = Field(..., min_length=1, max_length=512)
    rootMessageId: Optional[StrictPositiveSQLiteId] = None
    joinUrl: Optional[str] = Field(default=None, max_length=2048)


class TeamsMeetingUnlinkBody(BaseModel):
    """Optional request body for `DELETE /api/teams/meetings/link`."""

    model_config = ConfigDict(extra="forbid")

    icalUid: str = Field(..., min_length=1, max_length=512)
    threadId: str = Field(..., min_length=1, max_length=512)


class TeamsMeetingUnlinkData(BaseModel):
    """Payload for `DELETE /api/teams/meetings/link`."""

    icalUid: str
    threadId: str
    unlinked: bool


class TeamsMeetingSyncBody(BaseModel):
    """Optional request body for `POST /api/teams/meetings/sync`."""

    model_config = ConfigDict(extra="forbid")

    startDate: Optional[str] = Field(default=None, max_length=64)
    endDate: Optional[str] = Field(default=None, max_length=64)
    includeCalendarView: StrictBool = True


class TeamsMeetingSyncData(BaseModel):
    """Payload for `POST /api/teams/meetings/sync`."""

    icsScanned: int = 0
    icsLinked: int = 0
    calendarViewFetched: int = 0
    calendarViewMatched: int = 0
    bridgeStatus: Optional[str] = None


class TeamsTranscriptSyncBody(BaseModel):
    """Optional request body for `POST /api/teams/conversations/{conversation_id}/transcripts/sync`."""

    model_config = ConfigDict(extra="forbid")

    meetingDate: Optional[str] = Field(default=None, max_length=64)
    projectLibrary: StrictBool = True
    proposeMatterUpdate: StrictBool = True


class TeamsTranscriptSyncData(BaseModel):
    """Payload for `POST /api/teams/conversations/{conversation_id}/transcripts/sync`."""

    status: str
    threadId: str
    transcript: Optional[TeamsTranscriptSummaryDto] = None
    transcripts: list[TeamsTranscriptSummaryDto] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# M5 Staged Attachments, Channel Follow & Contact Density Schemas
# ---------------------------------------------------------------------------


class TeamsAttachmentStageBody(BaseModel):
    """JSON request body for `POST /api/teams/attachments/stage`."""

    model_config = ConfigDict(extra="forbid")

    filename: str = Field(..., min_length=1, max_length=255)
    contentBase64: str = Field(..., min_length=1)


class TeamsAttachmentStageData(BaseModel):
    """Payload for `POST /api/teams/attachments/stage`."""

    stageId: str
    filename: str
    size: int
    mime: str
    sha256: str


class TeamsAttachmentStageExistingBody(BaseModel):
    """Request body for `POST /api/teams/attachments/stage-existing` (exactly one id)."""

    model_config = ConfigDict(extra="forbid")

    libraryFileId: Optional[StrictPositiveSQLiteId] = None
    emailAttachmentId: Optional[StrictPositiveSQLiteId] = None


class TeamsChannelDto(BaseModel):
    """Serialized Teams channel (`chatType='channel'`) row with follow state."""

    accountId: str
    conversationId: str
    teamId: Optional[str] = None
    teamName: Optional[str] = None
    topic: Optional[str] = None
    displayName: str
    isFavorite: bool = False
    followed: bool = False
    syncPolicyUser: Optional[TeamsSyncPolicy] = None
    syncPolicyEffective: TeamsSyncPolicy = "mentions_only"
    accessStatus: str = "ok"
    lastMessageAtMs: Optional[int] = None
    updatedAtMs: int = 0
    teamsWebUrl: Optional[str] = None


class TeamsChannelListData(ListCoverageFields):
    """Payload for `GET /api/teams/channels`."""

    items: list[TeamsChannelDto]
    syncedRemote: bool = False
    bridgeStatus: Optional[str] = None


class TeamsChannelFollowBody(BaseModel):
    """Request body for `POST /api/teams/channels/{conversation_id}/follow`."""

    model_config = ConfigDict(extra="forbid")

    followed: StrictBool


class TeamsChannelFollowData(BaseModel):
    """Payload for `POST /api/teams/channels/{conversation_id}/follow`."""

    conversationId: str
    followed: bool
    isFavorite: bool
    syncPolicyUser: Optional[TeamsSyncPolicy] = None
    syncPolicyEffective: TeamsSyncPolicy


class TeamsContactDensityItemDto(BaseModel):
    """Per-email Teams interaction density summary."""

    email: str
    mri: str
    displayName: Optional[str] = None
    jobTitle: Optional[str] = None
    department: Optional[str] = None
    companyName: Optional[str] = None
    isExternal: bool = False
    messageCount: int = 0
    lastMessageAtMs: Optional[int] = None
    conversationCount: int = 0


class TeamsContactDensityListData(ListCoverageFields):
    """Payload for `GET /api/teams/contacts/density`."""

    items: list[TeamsContactDensityItemDto]


class TeamsContactSuggestionsSyncBody(BaseModel):
    """Optional request body for `POST /api/teams/contacts/sync-suggestions`."""

    model_config = ConfigDict(extra="forbid")

    email: Optional[str] = Field(default=None, max_length=320)


class TeamsContactSuggestionCreatedDto(BaseModel):
    """Created `contact_suggestion` (`type='identity'`) summary."""

    id: int
    contactId: int
    email: str
    type: str
    field: str
    value: str
    status: str
    evidenceFingerprint: str


class TeamsContactSuggestionsSyncData(BaseModel):
    """Payload for `POST /api/teams/contacts/sync-suggestions`."""

    scannedProfiles: int = 0
    matchedContacts: int = 0
    suggestionsCreated: int = 0
    suggestionsSkipped: int = 0
    suggestions: list[TeamsContactSuggestionCreatedDto] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# M6 Ecosystem Linkage Schemas (Contacts / Library / Meetings / 1:1)
# ---------------------------------------------------------------------------


class TeamsContactActivityConversationDto(BaseModel):
    """Single Teams conversation summary associated with a contact."""

    conversationId: str
    displayName: str
    chatType: TeamsChatType
    messageCount: int = 0
    lastMessageAtMs: Optional[int] = None
    lastMessagePreview: Optional[str] = None
    memberCount: int = 0
    teamsWebUrl: Optional[str] = None


class TeamsContactActivityData(BaseModel):
    """Payload for `GET /api/teams/contacts/{contact_id}/activity`."""

    contactId: int
    emails: list[str] = Field(default_factory=list)
    primaryMri: Optional[str] = None
    totalMessageCount: int = 0
    lastMessageAtMs: Optional[int] = None
    oneOnOneConversationId: Optional[str] = None
    conversations: list[TeamsContactActivityConversationDto] = Field(default_factory=list)


class TeamsSaveToLibraryData(BaseModel):
    """Payload for `POST /api/teams/attachments/{attachment_id}/save-to-library`."""

    fileId: int
    virtualPath: str
    alreadyArchived: bool = False


class TeamsLibraryProvenanceDto(BaseModel):
    """Resolved Teams provenance metadata for a `library.db` `source_ref`."""

    kind: str
    sourceRef: str
    conversationId: Optional[str] = None
    conversationTitle: Optional[str] = None
    chatType: Optional[str] = None
    messageId: Optional[int] = None
    transcriptId: Optional[int] = None
    attachmentId: Optional[int] = None


class TeamsLibraryRefData(BaseModel):
    """Payload for `GET /api/teams/library-ref`."""

    provenance: Optional[TeamsLibraryProvenanceDto] = None


class TeamsMeetingContextEventDto(BaseModel):
    """Calendar event metadata linked to a Teams meeting conversation."""

    eventId: Optional[int] = None
    icalUid: str
    summary: Optional[str] = None
    dtstart: Optional[str] = None
    dtend: Optional[str] = None
    organizer: Optional[str] = None


class TeamsMeetingContextData(BaseModel):
    """Payload for `GET /api/teams/conversations/{conversation_id}/meeting-context`."""

    linkedEvent: Optional[TeamsMeetingContextEventDto] = None
    transcriptsCount: int = 0
    latestTranscriptId: Optional[int] = None


class TeamsEnsureOneOnOneBody(BaseModel):
    """Request body for `POST /api/teams/conversations/ensure-one-on-one`."""

    model_config = ConfigDict(extra="forbid")

    contactId: Optional[StrictPositiveSQLiteId] = None
    mri: Optional[str] = Field(default=None, min_length=1, max_length=256)
    email: Optional[str] = Field(default=None, min_length=1, max_length=320)
    displayName: Optional[str] = Field(default=None, max_length=256)
    conversationId: Optional[str] = Field(default=None, min_length=1, max_length=256)


class TeamsEnsureOneOnOneData(BaseModel):
    """Payload for `POST /api/teams/conversations/ensure-one-on-one`."""

    conversationId: str
    created: bool = False
    conversation: Optional[TeamsConversationSummaryDto] = None


class TeamsConversationMembersData(BaseModel):
    """Payload for `GET` / `POST /api/teams/conversations/{conversation_id}/members`."""

    conversationId: str
    chatType: TeamsChatType
    rosterKnown: bool = False
    memberCount: int = 0
    hasExternalMembers: bool = False
    syncedRemote: bool = False
    items: list[TeamsConversationMemberDto] = Field(default_factory=list)


class TeamsPersonSuggestionDto(BaseModel):
    """Directory person hit returned by `GET /api/teams/people/search`."""

    mri: str
    displayName: str
    email: Optional[str] = None
    jobTitle: Optional[str] = None
    department: Optional[str] = None
    companyName: Optional[str] = None
    isExternal: bool = False
    avatarUrl: Optional[str] = None
    conversationId: Optional[str] = None
    hasExistingChat: bool = False


class TeamsPeopleSearchData(ListCoverageFields):
    """Payload for `GET /api/teams/people/search`."""

    query: str
    remoteIncluded: bool = False
    items: list[TeamsPersonSuggestionDto] = Field(default_factory=list)


class TeamsAddMembersBody(BaseModel):
    """Human-only request body for `POST /api/teams/conversations/{conversation_id}/members`."""

    model_config = ConfigDict(extra="forbid")

    mris: list[str] = Field(..., min_length=1, max_length=20)
    shareHistoryMode: Literal["all", "none", "days"] = "all"
    shareHistoryDays: StrictInt = Field(default=1, ge=1, le=365)


__all__ = [
    "TeamsAccountSummaryDto",
    "TeamsAddMembersBody",
    "TeamsAiPolicy",
    "TeamsAttachmentDto",
    "TeamsAttachmentKind",
    "TeamsAttachmentReadBody",
    "TeamsAttachmentReadData",
    "TeamsAttachmentStageBody",
    "TeamsAttachmentStageData",
    "TeamsAttentionItemDto",
    "TeamsAttentionListData",
    "TeamsAttentionReason",
    "TeamsAttentionSnoozeBody",
    "TeamsAttentionState",
    "TeamsChannelDto",
    "TeamsChannelFollowBody",
    "TeamsChannelFollowData",
    "TeamsChannelListData",
    "TeamsChatType",
    "TeamsContactActivityConversationDto",
    "TeamsContactActivityData",
    "TeamsContactDensityItemDto",
    "TeamsContactDensityListData",
    "TeamsContactSuggestionCreatedDto",
    "TeamsContactSuggestionsSyncBody",
    "TeamsContactSuggestionsSyncData",
    "TeamsConversationDetailData",
    "TeamsConversationFilter",
    "TeamsConversationListData",
    "TeamsConversationMemberDto",
    "TeamsConversationMembersData",
    "TeamsConversationPolicyBody",
    "TeamsConversationPolicyData",
    "TeamsConversationSummaryDto",
    "TeamsDeleteMessageData",
    "TeamsDigestItemDto",
    "TeamsDigestListData",
    "TeamsDraftBody",
    "TeamsDraftData",
    "TeamsEnsureOneOnOneBody",
    "TeamsEnsureOneOnOneData",
    "TeamsLibraryProvenanceDto",
    "TeamsLibraryRefData",
    "TeamsMarkSeenBody",
    "TeamsMarkSeenData",
    "TeamsMeetingAccessStatus",
    "TeamsMeetingByEventData",
    "TeamsMeetingContextData",
    "TeamsMeetingContextEventDto",
    "TeamsMeetingLinkCreateBody",
    "TeamsMeetingLinkDto",
    "TeamsMeetingLinkSource",
    "TeamsMeetingSyncBody",
    "TeamsMeetingSyncData",
    "TeamsMeetingUnlinkBody",
    "TeamsMeetingUnlinkData",
    "TeamsMentionType",
    "TeamsMessageDto",
    "TeamsMessageKind",
    "TeamsMessageMentionDto",
    "TeamsMessagesListData",
    "TeamsOutboundAttachmentDto",
    "TeamsOutboundItemDto",
    "TeamsOutboundListData",
    "TeamsOutboundMentionDto",
    "TeamsOutboundPreflightBody",
    "TeamsOutboundPreflightData",
    "TeamsOutboundRetryBody",
    "TeamsOutboundStatus",
    "TeamsPeopleSearchData",
    "TeamsPersonSuggestionDto",
    "TeamsProposalApproveBody",
    "TeamsProposalApproveData",
    "TeamsProposalAttachmentInput",
    "TeamsProposalCreateBody",
    "TeamsProposalMentionInput",
    "TeamsQueueDepthDto",
    "TeamsSaveToLibraryData",
    "TeamsSearchData",
    "TeamsSearchHitDto",
    "TeamsSendApprovedBody",
    "TeamsSendApprovedData",
    "TeamsSendAttachmentInput",
    "TeamsSendBody",
    "TeamsSettingsBody",
    "TeamsSettingsData",
    "TeamsStatusData",
    "TeamsSyncPolicy",
    "TeamsTranscriptDetailData",
    "TeamsTranscriptEntryDto",
    "TeamsTranscriptSource",
    "TeamsTranscriptSummaryDto",
    "TeamsTranscriptSyncBody",
    "TeamsTranscriptSyncData",
    "TeamsWatchBody",
    "TeamsWatchData",
]
