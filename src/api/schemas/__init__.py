"""Pydantic response models for the FastAPI remote-access backend.

Each `data` model mirrors the matching docs/cli-schema/*.schema.json shape (and
the frontend shared/api/types.ts aliases) so routers re-emit CLI/repo payloads
under the app.py response envelope (success_envelope / error_envelope) without
re-designing contracts. Field naming + nullability are load-bearing — the web
build's cli.gen.ts codegen and its ajv conformance tests derive from the same
JSON Schemas.

Pydantic-only (no fastapi import here) so this package imports even before
fastapi is installed; routers add the FastAPI wiring.

Convention:
  - read-endpoint `data` models = the CLI/frontend read shape (snake_case for
    CLI-derived; camelCase ONLY for the hand-written frontend AI/translation
    types).
  - loose CLI-backed write payloads use `extra="allow"` so a backend schema bump
    that adds a field doesn't break the API before this layer is updated.
"""

from __future__ import annotations

# NOTE: the response envelope is owned by src/api/app.py (success_envelope /
# error_envelope / APIError). schemas/envelope.py is now a docstring-only contract
# note — its old pydantic ApiResponse/ApiMeta/ApiError/PartialFailure* models were
# dead code (no router/test imported them) and were removed in the Sprint 1B cleanup.
from src.api.schemas.envelope import SuccessEnvelope
from src.api.schemas.email import (
    AIPriority,
    ArchivePlan,
    ArchiveResult,
    BodyFormat,
    ComposeAttachmentStageResult,
    ComposeMode,
    ContactSuggestResult,
    ContactSuggestion,
    DeleteDraftResult,
    DraftPlanResult,
    DraftResult,
    EmailAIFieldsItem,
    EmailBody,
    EmailBodySummary,
    EmailGetAttachmentItem,
    EmailListItem,
    EmailRecord,
    EnrichedEmailItem,
    FlagOutboxEntry,
    FlagPayload,
    FlagPlan,
    FlagResult,
    Lang,
    MailboxSummaryItem,
    MoveResult,
    PinResult,
    PinnedIds,
    ReplySuggestionResult,
    ResyncPlan,
    ResyncResult,
    SearchHit,
    SearchResult,
    SendResult,
    SetAIFieldsResult,
    SyncStatus,
)
from src.api.schemas.attachment import (
    AttachmentConvertData,
    AttachmentItem,
    AttachmentSearchData,
    AttachmentSearchHit,
    AttachmentTextResponse,
    ThreadAttachmentItem,
    ThreadAttachmentsData,
)
from src.api.schemas.admin import (
    AdminHealthData,
    AdminStatsData,
    CleanupDeadLetterResult,
    DavMailHealthData,
    DavMailLevel,
    DeadLetterDeleteResult,
    DeadLetterItem,
    DeadLetterRetryResult,
    SyncStoreSection,
    SystemAlertItem,
    SystemAlertsData,
)
from src.api.schemas.llm import (
    LlmCost,
    LlmModelsData,
    LlmRunData,
    LlmSelfTestData,
    LlmStatsData,
)
from src.api.schemas.calendar import (
    AgendaEntry,
    CalendarEventDetail,
    CalendarEventGetData,
    CalendarEventsListData,
    CalendarEventSource,
    CalendarFilters,
    CalendarOccurrence,
    CalendarRsvpData,
    CalendarSyncStateItem,
    CalendarSyncStatusData,
    CalendarSyncTriggerData,
    CalendarWindow,
    CalendarWriteResultData,
    EmailCalendarLink,
    EventSourceEmail,
)
from src.api.schemas.davmail import (
    DavMailReauthCompleteData,
    DavMailReauthStage,
    DavMailReauthStartData,
)
from src.api.schemas.jobs import (
    JobDetailData,
    JobEnqueueData,
    JobStatus,
)
from src.api.schemas.kos import (
    KosDailyBucket,
    KosHealthSnapshot,
    KosStatsData,
)
from src.api.schemas.today import (
    TodayData,
    TodayOperationData,
    TodayReplyItem,
    TodayReplyLink,
)
from src.api.schemas.ai import (
    DeleteCachedResult,
    TargetLang,
    TranslateBatchResult,
    TranslationCache,
    TranslationSaveRequest,
    TranslationSaveResponse,
    TranslationSegment,
    TranslationSource,
)
from src.api.schemas.platform import (
    ApprovalPreviewData,
    ExecFileReadData,
    ExecFileWriteData,
    ExecRunData,
    ImApprovalsData,
    ImCredentialData,
    ImPairData,
    ImStatusData,
    MatterDispatchReportData,
    MatterProposalData,
    PolicyDecisionData,
    RemoteImageGrantData,
    RemoteImageGrantItem,
    SkillManifest,
    WebFetchData,
    WebSearchData,
    WebSearchResultItem,
)
from src.api.schemas.settings import (
    EnvSnapshotData,
    NotionAgentConfigData,
    NotionAgentListItemData,
    PersistentSettingsData,
    PromptContentData,
    PromptInfoData,
    SecretsStatusData,
)
from src.api.schemas.reports import (
    AgentPluginImportExportData,
    CustomAgentRunEnqueueData,
    ProjectProgressRunItemData,
    ReportAgentConfigData,
    ReportDeleteData,
    ReportDetailData,
    ReportListItemData,
    ReportRunNowData,
)
from src.api.schemas.mcp_service import (
    McpApiKeyDto,
    McpAuditEntryDto,
    McpAuditListData,
    McpAvailableToolOptionDto,
    McpExposedToolDto,
    McpKeyDetailData,
    McpKeyWithPlaintextData,
    McpKeysListData,
    McpProbeData,
    McpScopeBaseOption,
    McpScopeExtraOption,
    McpScopeOptionsData,
    McpServiceStatusData,
    McpToolsListData,
    McpWriteClientConfigData,
    McpWriteScopeOptionDto,
)
from src.api.schemas.llm_providers import (
    LlmClearedCountData,
    LlmDeletedItemData,
    LlmModelDto,
    LlmPrivacyConfigStateData,
    LlmPrivacyHitsData,
    LlmProviderDto,
    LlmProviderModelsBatchData,
    LlmProviderModelsData,
    LlmProviderProbeData,
    LlmProviderSnapshotData,
    LlmProviderUsageData,
    LlmProviderUsageSummaryData,
    LlmProvidersListData,
)
from src.api.schemas.chat import (
    ChatConfigData,
    ChatDeletedCountData,
    ChatDeletedFlagData,
    ChatGroupConfigStateData,
    ChatGroupMetricsData,
    ChatGroupMetricsWindow,
    ChatGroupMetricsWindowCaps,
    ChatGroupThreadCreateData,
    ChatGroupThreadLastMessageData,
    ChatGroupThreadSummaryData,
    ChatGroupTurnItemData,
    ChatGroupTurnsData,
    ChatKosDoctorCheckData,
    ChatLastMessagePreviewData,
    ChatMemoryCaptureData,
    ChatMemorySearchData,
    ChatMessageData,
    ChatRunSummaryData,
    ChatSaveToKosData,
    ChatSessionData,
    ChatSessionListItemData,
    ChatSessionSearchHitData,
    ChatSessionSnippetData,
    ChatToolCallData,
    ChatUpdatedData,
    ChatUserMdCompileData,
)
from src.api.schemas.connector import (
    ComposioKeyClearData,
    ComposioKeyStatusData,
    ConnectorBrowserBridgeData,
    ConnectorBrowserCookieDomainItem,
    ConnectorBrowserCookieImportData,
    ConnectorBrowserCookiesClearData,
    ConnectorBrowserDomainsData,
    ConnectorBrowserLaunchData,
    ConnectorBrowserLiveStatusData,
    ConnectorBrowserProfilesData,
    ConnectorBrowserStopData,
    ConnectorBulkToolModeData,
    ConnectorCatalogData,
    ConnectorCatalogEntryDto,
    ConnectorCredentialViewDto,
    ConnectorCustomDeleteData,
    ConnectorDisconnectData,
    ConnectorEnabledData,
    ConnectorFlowViewDto,
    ConnectorInstallMutationData,
    ConnectorInstallStatusData,
    ConnectorOAuthStartData,
    ConnectorPermissionOpenData,
    ConnectorPreprocessData,
    ConnectorPurgeOrphansData,
    ConnectorRuntimeOptionsData,
    ConnectorSelfHostedPresetDto,
    ConnectorsListData,
    ConnectorStatusData,
    ConnectorSummaryDto,
    ConnectorSyncData,
    ConnectorSystemPermissionsData,
    ConnectorToolInvokeData,
    ConnectorToolItemDto,
    ConnectorToolModeData,
    ConnectorToolsListData,
    ConnectorUpdateData,
    ConnectorUpdatesData,
)

__all__ = [
    # envelope
    "SuccessEnvelope",
    # email
    "SyncStatus", "AIPriority", "Lang", "BodyFormat", "ComposeMode",
    "EmailListItem", "EnrichedEmailItem", "MailboxSummaryItem", "EmailAIFieldsItem",
    "EmailBodySummary", "EmailGetAttachmentItem", "EmailRecord",
    "EmailBody", "SearchHit", "SearchResult",
    "ContactSuggestion", "ContactSuggestResult",
    "ResyncPlan", "ResyncResult",
    "FlagPayload", "FlagOutboxEntry", "FlagResult", "FlagPlan",
    "ArchivePlan", "ArchiveResult", "MoveResult",
    "ComposeAttachmentStageResult", "DraftPlanResult", "DraftResult",
    "DeleteDraftResult", "SendResult",
    "PinnedIds", "PinResult", "ReplySuggestionResult", "SetAIFieldsResult",
    # attachment
    "AttachmentSearchHit", "AttachmentSearchData",
    "AttachmentItem", "ThreadAttachmentItem", "ThreadAttachmentsData",
    "AttachmentTextResponse", "AttachmentConvertData",
    # admin
    "AdminHealthData", "SyncStoreSection", "AdminStatsData",
    "DeadLetterItem", "DeadLetterRetryResult", "DeadLetterDeleteResult",
    "CleanupDeadLetterResult",
    "DavMailLevel", "DavMailHealthData",
    "SystemAlertItem", "SystemAlertsData",
    # llm
    "LlmModelsData", "LlmRunData", "LlmCost", "LlmStatsData", "LlmSelfTestData",
    # calendar
    "CalendarEventSource",
    "CalendarOccurrence", "CalendarWindow", "CalendarFilters",
    "CalendarEventsListData",
    "CalendarEventDetail", "CalendarEventGetData",
    "EmailCalendarLink", "EventSourceEmail",
    "CalendarSyncStateItem", "CalendarSyncStatusData",
    "AgendaEntry", "CalendarSyncTriggerData",
    "CalendarWriteResultData", "CalendarRsvpData",
    # davmail / jobs / kos / today
    "DavMailReauthStartData", "DavMailReauthStage", "DavMailReauthCompleteData",
    "JobStatus", "JobEnqueueData", "JobDetailData",
    "KosHealthSnapshot", "KosDailyBucket", "KosStatsData",
    "TodayReplyLink", "TodayReplyItem", "TodayData", "TodayOperationData",
    # ai / translation
    "TargetLang", "TranslationSource", "TranslationSegment", "TranslationCache",
    "TranslationSaveRequest", "TranslationSaveResponse",
    "TranslateBatchResult", "DeleteCachedResult",
    # platform
    "ApprovalPreviewData", "ExecFileReadData", "ExecFileWriteData", "ExecRunData",
    "ImApprovalsData", "ImCredentialData", "ImPairData", "ImStatusData",
    "MatterDispatchReportData", "MatterProposalData", "PolicyDecisionData",
    "RemoteImageGrantData", "RemoteImageGrantItem", "SkillManifest",
    "WebFetchData", "WebSearchData", "WebSearchResultItem",
    # settings
    "EnvSnapshotData", "NotionAgentConfigData", "NotionAgentListItemData",
    "PersistentSettingsData", "PromptContentData", "PromptInfoData", "SecretsStatusData",
    # reports
    "AgentPluginImportExportData", "CustomAgentRunEnqueueData", "ProjectProgressRunItemData",
    "ReportAgentConfigData", "ReportDeleteData", "ReportDetailData",
    "ReportListItemData", "ReportRunNowData",
    # mcp-service
    "McpApiKeyDto", "McpAuditEntryDto", "McpAuditListData", "McpAvailableToolOptionDto",
    "McpExposedToolDto", "McpKeyDetailData", "McpKeyWithPlaintextData", "McpKeysListData",
    "McpProbeData", "McpScopeBaseOption", "McpScopeExtraOption", "McpScopeOptionsData",
    "McpServiceStatusData", "McpToolsListData", "McpWriteClientConfigData",
    "McpWriteScopeOptionDto",
    # llm-providers
    "LlmClearedCountData", "LlmDeletedItemData", "LlmModelDto",
    "LlmPrivacyConfigStateData", "LlmPrivacyHitsData", "LlmProviderDto",
    "LlmProviderModelsBatchData", "LlmProviderModelsData", "LlmProviderProbeData",
    "LlmProviderSnapshotData", "LlmProviderUsageData", "LlmProviderUsageSummaryData",
    "LlmProvidersListData",
    # chat
    "ChatConfigData", "ChatDeletedCountData", "ChatDeletedFlagData",
    "ChatGroupConfigStateData", "ChatGroupMetricsData", "ChatGroupMetricsWindow",
    "ChatGroupMetricsWindowCaps", "ChatGroupThreadCreateData",
    "ChatGroupThreadLastMessageData", "ChatGroupThreadSummaryData",
    "ChatGroupTurnItemData", "ChatGroupTurnsData", "ChatKosDoctorCheckData",
    "ChatLastMessagePreviewData", "ChatMemoryCaptureData", "ChatMemorySearchData",
    "ChatMessageData", "ChatRunSummaryData", "ChatSaveToKosData", "ChatSessionData",
    "ChatSessionListItemData", "ChatSessionSearchHitData", "ChatSessionSnippetData",
    "ChatToolCallData", "ChatUpdatedData", "ChatUserMdCompileData",
    # connector
    "ComposioKeyClearData", "ComposioKeyStatusData", "ConnectorBrowserBridgeData",
    "ConnectorBrowserCookieDomainItem", "ConnectorBrowserCookieImportData",
    "ConnectorBrowserCookiesClearData", "ConnectorBrowserDomainsData",
    "ConnectorBrowserLaunchData", "ConnectorBrowserLiveStatusData",
    "ConnectorBrowserProfilesData", "ConnectorBrowserStopData", "ConnectorBulkToolModeData",
    "ConnectorCatalogData", "ConnectorCatalogEntryDto", "ConnectorCredentialViewDto",
    "ConnectorCustomDeleteData", "ConnectorDisconnectData", "ConnectorEnabledData",
    "ConnectorFlowViewDto", "ConnectorInstallMutationData", "ConnectorInstallStatusData",
    "ConnectorOAuthStartData", "ConnectorPermissionOpenData", "ConnectorPreprocessData",
    "ConnectorPurgeOrphansData", "ConnectorRuntimeOptionsData", "ConnectorSelfHostedPresetDto",
    "ConnectorStatusData", "ConnectorSummaryDto", "ConnectorSyncData",
    "ConnectorSystemPermissionsData", "ConnectorToolInvokeData", "ConnectorToolItemDto",
    "ConnectorToolModeData", "ConnectorToolsListData", "ConnectorUpdateData",
    "ConnectorUpdatesData", "ConnectorsListData",
]
