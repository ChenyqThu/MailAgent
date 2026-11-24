import { describe, expect, test } from 'vitest'

import type { TypedEnvelopeRegistry } from '@shared/types/openapi.gen'
import type {
  AdminHealthData,
  DavMailHealthData,
  SystemAlertItem,
  SystemAlertsData
} from '@shared/api/types/admin'
import type { AgendaEntry, CalendarEventDetail } from '@shared/api/types/calendar'
import type {
  AgentProfileDoc,
  ChatSession,
  ExecPolicyRule,
  SkillConfirmResult,
  SkillUninstallResult
} from '@shared/api/types/chat'
import type {
  ComposioKeyStatus,
  ConnectorCatalogView,
  ConnectorStatusView,
  ConnectorSummary
} from '@shared/api/types/connector'
import type { EmailBody } from '@shared/api/types/core'
import type {
  DavMailReauthResult,
  DavMailReauthStart
} from '@shared/api/types/davmail'
import type { MailboxSummary } from '@shared/api/types/email'
import type { JobEnqueueResult, JobRecord } from '@shared/api/types/jobs'
import type {
  LibraryFileText,
  LibraryFolderPage,
  LibraryHistoryEntry,
  LibraryHistorySnapshot,
  LibraryRescanResult,
  LibraryTreeResponse
} from '@shared/api/types/library'
import type { LlmStatsData, LlmUpstreamModelsData } from '@shared/api/types/llm'
import type {
  MatterAttentionListResponse,
  MatterListResponse,
  MatterNotifyLevelResponse,
  MatterRunStartResult,
  MatterTagListResponse,
  MatterTagMutationResult,
  MatterTimelineResponse
} from '@shared/api/types/matter'
import type {
  McpApiKey,
  McpKeyWithPlaintext,
  McpServiceStatus
} from '@shared/api/types/mcpService'
import type { ReportDetail, ReportListItem } from '@shared/api/types/report'
import type {
  EnvSnapshot,
  NotionAgentConfig,
  PromptContent,
  SecretsStatus
} from '@shared/api/types/settings'
import type { TodayData, TodayReplyItem } from '@shared/api/types/today'
import type {
  LlmProviderModelsData,
  LlmProviderSummary
} from '@shared/hooks/useLlmProviders'

/**
 * Recursively strip pydantic `extra="allow"` / JSON Schema `additionalProperties`
 * string index (`[k: string]: unknown`) without stripping concrete dictionary
 * value types like `{ [k: string]: number }` (`by_status`).
 */
type StripExtraIndex<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends ReadonlyArray<infer U>
    ? Array<StripExtraIndex<U>>
    : T extends object
      ? {
          [K in keyof T as string extends K
            ? unknown extends T[K]
              ? never
              : K
            : number extends K
              ? unknown extends T[K]
                ? never
                : K
              : K]: StripExtraIndex<T[K]>
        }
      : T

type AssertCompatible<SchemaShape, HandWritten extends StripExtraIndex<SchemaShape>> = {
  schema?: SchemaShape
  hand?: HandWritten
}

type AssertWireToConsumer<ConsumerShape, WireShape extends ConsumerShape> = {
  consumer?: ConsumerShape
  wire?: WireShape
}

type GenDavMailReauthStart = TypedEnvelopeRegistry['SuccessEnvelope_DavMailReauthStartData_']['data']
type GenDavMailReauthResult = TypedEnvelopeRegistry['SuccessEnvelope_DavMailReauthCompleteData_']['data']
type GenJobEnqueueResult = TypedEnvelopeRegistry['SuccessEnvelope_JobEnqueueData_']['data']
type GenJobRecord = TypedEnvelopeRegistry['SuccessEnvelope_JobDetailData_']['data']
type GenTodayData = TypedEnvelopeRegistry['SuccessEnvelope_TodayData_']['data']
type GenAdminHealthData = TypedEnvelopeRegistry['SuccessEnvelope_AdminHealthData_']['data']
type GenDavMailHealthData = TypedEnvelopeRegistry['SuccessEnvelope_DavMailHealthData_']['data']
type GenSystemAlertsData = TypedEnvelopeRegistry['SuccessEnvelope_SystemAlertsData_']['data']
type GenLlmStatsData = TypedEnvelopeRegistry['SuccessEnvelope_LlmStatsData_']['data']
type GenLlmModelsData = TypedEnvelopeRegistry['SuccessEnvelope_LlmModelsData_']['data']
type GenEmailBody = TypedEnvelopeRegistry['SuccessEnvelope_EmailBody_']['data']
type GenMailboxSummary =
  TypedEnvelopeRegistry['SuccessEnvelope_list_MailboxSummaryItem__']['data'][number]
type GenCalendarEventDetail =
  TypedEnvelopeRegistry['SuccessEnvelope_CalendarEventDetail_']['data']
type GenAgendaEntry = TypedEnvelopeRegistry['SuccessEnvelope_list_AgendaEntry__']['data'][number]

// Wave M2: settings / mcp_service / llm_providers / reports
type GenSecretsStatus = TypedEnvelopeRegistry['SuccessEnvelope_SecretsStatusData_']['data']
type GenEnvSnapshot = TypedEnvelopeRegistry['SuccessEnvelope_EnvSnapshotData_']['data']
type GenNotionAgentConfig = TypedEnvelopeRegistry['SuccessEnvelope_NotionAgentConfigData_']['data']
type GenPromptContent = TypedEnvelopeRegistry['SuccessEnvelope_PromptContentData_']['data']
type GenMcpServiceStatus = TypedEnvelopeRegistry['SuccessEnvelope_McpServiceStatusData_']['data']
type GenMcpApiKey = TypedEnvelopeRegistry['SuccessEnvelope_McpKeyDetailData_']['data']['key']
type GenMcpKeyWithPlaintext =
  TypedEnvelopeRegistry['SuccessEnvelope_McpKeyWithPlaintextData_']['data']
type GenLlmProviderSummary =
  TypedEnvelopeRegistry['SuccessEnvelope_LlmProvidersListData_']['data']['providers'][number]
type GenLlmProviderModelsData =
  TypedEnvelopeRegistry['SuccessEnvelope_LlmProviderModelsData_']['data']
type GenReportListItem =
  TypedEnvelopeRegistry['SuccessEnvelope_list_ReportListItemData__']['data'][number]
type GenReportDetailData = TypedEnvelopeRegistry['SuccessEnvelope_ReportDetailData_']['data']

// Wave M3: chat / connector
type GenChatSession = TypedEnvelopeRegistry['SuccessEnvelope_ChatSessionData_']['data']
type GenConnectorComposioKey = TypedEnvelopeRegistry['SuccessEnvelope_ComposioKeyStatusData_']['data']
type GenConnectorCatalogData = TypedEnvelopeRegistry['SuccessEnvelope_ConnectorCatalogData_']['data']
type GenConnectorStatusData = TypedEnvelopeRegistry['SuccessEnvelope_ConnectorStatusData_']['data']
type GenConnectorSummaryDto = TypedEnvelopeRegistry['SuccessEnvelope_ConnectorSummaryDto_']['data']

// Wave M4: agent / library
type GenAgentProfileDoc = TypedEnvelopeRegistry['SuccessEnvelope_AgentProfileDocData_']['data']
type GenAgentPolicyRule = TypedEnvelopeRegistry['SuccessEnvelope_AgentPolicyRuleDto_']['data']
type GenAgentSkillConfirm = TypedEnvelopeRegistry['SuccessEnvelope_AgentSkillConfirmData_']['data']
type GenAgentSkillUninstall =
  TypedEnvelopeRegistry['SuccessEnvelope_AgentSkillUninstallData_']['data']
type GenLibraryTreeData = TypedEnvelopeRegistry['SuccessEnvelope_LibraryTreeData_']['data']
type GenLibraryFolderData = TypedEnvelopeRegistry['SuccessEnvelope_LibraryFolderData_']['data']
type GenLibraryFileText = TypedEnvelopeRegistry['SuccessEnvelope_LibraryFileTextData_']['data']
type GenLibraryHistoryEntry =
  TypedEnvelopeRegistry['SuccessEnvelope_list_LibraryFileHistoryEntryDto__']['data'][number]
type GenLibraryHistorySnapshot =
  TypedEnvelopeRegistry['SuccessEnvelope_LibraryFileHistorySnapshotData_']['data']
type GenLibraryRescan = TypedEnvelopeRegistry['SuccessEnvelope_LibraryRescanData_']['data']

// Wave M5: matters
type GenMatterNotifyLevel = TypedEnvelopeRegistry['SuccessEnvelope_MatterNotifyLevelData_']['data']
type GenMatterTagsList = TypedEnvelopeRegistry['SuccessEnvelope_MatterTagsListData_']['data']
type GenMatterTagMutation = TypedEnvelopeRegistry['SuccessEnvelope_MatterTagMutationData_']['data']
type GenMatterMutation = TypedEnvelopeRegistry['SuccessEnvelope_MatterMutationData_']['data']
type GenMatterListData = TypedEnvelopeRegistry['SuccessEnvelope_MatterListData_']['data']
type GenMatterTimeline = TypedEnvelopeRegistry['SuccessEnvelope_MatterTimelineData_']['data']
type GenMatterRunStart = TypedEnvelopeRegistry['SuccessEnvelope_MatterRunStartData_']['data']
type GenMatterAttentionList =
  TypedEnvelopeRegistry['SuccessEnvelope_MatterAttentionListData_']['data']

type _ParityChecks = [
  AssertCompatible<GenDavMailReauthStart, DavMailReauthStart>,
  AssertCompatible<GenDavMailReauthResult, DavMailReauthResult>,
  AssertCompatible<GenJobEnqueueResult, JobEnqueueResult>,
  AssertCompatible<GenJobRecord, JobRecord>,
  AssertCompatible<
    Omit<StripExtraIndex<GenTodayData>, 'reply' | 'nextHardPoint'> & {
      reply: Array<StripExtraIndex<GenTodayData['reply'][number]>>
      nextHardPoint: StripExtraIndex<NonNullable<GenTodayData['nextHardPoint']>> | null
    },
    Omit<TodayData, 'reply' | 'nextHardPoint'> & {
      reply: Array<
        Omit<TodayReplyItem, 'link' | 'messages'> & {
          link: TodayReplyItem['link']
          messages?: Array<StripExtraIndex<GenTodayData['reply'][number]>>
        }
      >
      nextHardPoint: AgendaEntry | null
    }
  >,
  AssertCompatible<GenAdminHealthData, AdminHealthData>,
  AssertCompatible<GenDavMailHealthData, Required<DavMailHealthData>>,
  AssertCompatible<
    Omit<StripExtraIndex<GenSystemAlertsData>, 'alerts'> & {
      alerts: Array<StripExtraIndex<GenSystemAlertsData['alerts'][number]>>
    },
    Omit<SystemAlertsData, 'alerts'> & { alerts: SystemAlertItem[] }
  >,
  AssertCompatible<
    Omit<StripExtraIndex<GenLlmStatsData>, 'cost'> & {
      cost: StripExtraIndex<GenLlmStatsData['cost']>
    },
    LlmStatsData
  >,
  AssertCompatible<GenLlmModelsData, LlmUpstreamModelsData>,
  AssertCompatible<GenEmailBody, EmailBody>,
  AssertCompatible<GenMailboxSummary, MailboxSummary>,
  AssertCompatible<GenCalendarEventDetail, CalendarEventDetail>,
  AssertCompatible<GenAgendaEntry, AgendaEntry>,
  // Wave M2
  AssertCompatible<GenSecretsStatus, SecretsStatus>,
  AssertCompatible<
    GenEnvSnapshot,
    Omit<EnvSnapshot, 'managedKeys'> & { managedKeys: string[] }
  >,
  AssertCompatible<GenNotionAgentConfig, NotionAgentConfig>,
  AssertCompatible<GenPromptContent, PromptContent>,
  AssertCompatible<
    GenMcpServiceStatus,
    Omit<McpServiceStatus, 'streamable_http_url' | 'sse_url' | 'public_url'> & {
      streamable_http_url: string
      sse_url: string
      public_url: string
    }
  >,
  AssertCompatible<StripExtraIndex<GenMcpApiKey>, McpApiKey>,
  AssertCompatible<
    Omit<GenMcpKeyWithPlaintext, 'key'> & { key: StripExtraIndex<GenMcpKeyWithPlaintext['key']> },
    McpKeyWithPlaintext
  >,
  AssertCompatible<
    GenLlmProviderSummary,
    Required<
      Pick<
        LlmProviderSummary,
        | 'keyCount'
        | 'extraKeyLast4s'
        | 'privacyMaskEnabled'
        | 'enabledModelCount'
        | 'totalModelCount'
      >
    > &
      LlmProviderSummary
  >,
  AssertCompatible<GenLlmProviderModelsData, LlmProviderModelsData>,
  AssertCompatible<
    Omit<GenReportListItem, 'counts'>,
    Omit<ReportListItem, 'counts'>
  >,
  AssertCompatible<
    Omit<GenReportDetailData, 'counts' | 'doc'>,
    Omit<ReportDetail, 'counts' | 'doc'>
  >,
  // Wave M3
  AssertCompatible<GenChatSession, ChatSession>,
  AssertCompatible<GenConnectorComposioKey, ComposioKeyStatus>,
  AssertCompatible<
    GenConnectorCatalogData,
    Omit<ConnectorCatalogView, 'entries' | 'self_hosted_presets'> & {
      entries: Array<
        ConnectorCatalogView['entries'][number] &
          Required<
            Pick<
              ConnectorCatalogView['entries'][number],
              | 'runtime_installed'
              | 'supported_modes'
              | 'requires_permissions'
              | 'platform_supported'
            >
          >
      >
      self_hosted_presets: NonNullable<ConnectorCatalogView['self_hosted_presets']>
    }
  >,
  AssertCompatible<
    GenConnectorStatusData,
    Omit<ConnectorStatusView, 'credential'> & {
      credential: NonNullable<ConnectorStatusView['credential']>
    }
  >,
  AssertCompatible<
    GenConnectorSummaryDto,
    Omit<ConnectorSummary, 'credential'> & {
      credential: NonNullable<ConnectorSummary['credential']>
    } & Required<
        Pick<
          ConnectorSummary,
          | 'is_custom'
          | 'custom_header_names'
          | 'stdio_env_keys'
          | 'runtime_installed'
          | 'supported_modes'
          | 'requires_permissions'
          | 'platform_supported'
        >
      >
  >,
  // Wave M4
  AssertCompatible<Omit<GenAgentProfileDoc, 'layers'>, Omit<AgentProfileDoc, 'layers'>>,
  AssertCompatible<GenAgentPolicyRule, ExecPolicyRule>,
  AssertCompatible<GenAgentSkillConfirm, SkillConfirmResult>,
  AssertCompatible<GenAgentSkillUninstall, SkillUninstallResult>,
  AssertCompatible<GenLibraryTreeData, LibraryTreeResponse>,
  AssertCompatible<GenLibraryFolderData, LibraryFolderPage>,
  AssertCompatible<GenLibraryFileText, LibraryFileText>,
  AssertCompatible<GenLibraryRescan, LibraryRescanResult>,
  // Wave M5
  AssertCompatible<GenMatterNotifyLevel, MatterNotifyLevelResponse>,
  AssertCompatible<GenMatterTagsList, MatterTagListResponse>,
  AssertCompatible<GenMatterTagMutation, MatterTagMutationResult>,
  AssertCompatible<
    Omit<StripExtraIndex<GenMatterListData>, 'items'> & {
      items: Array<Omit<StripExtraIndex<GenMatterListData>['items'][number], 'goal_checks' | 'attention_signals' | 'items'>>
    },
    Omit<MatterListResponse, 'total' | 'items'> & {
      items: Array<Omit<MatterListResponse['items'][number], 'goal_checks' | 'attention_signals' | 'items'>>
    }
  >,
  AssertCompatible<
    Omit<GenMatterTimeline, 'items'>,
    Omit<MatterTimelineResponse, 'items'>
  >,
  AssertCompatible<GenMatterRunStart, MatterRunStartResult>,
  AssertCompatible<
    Omit<StripExtraIndex<GenMatterAttentionList>, 'items'> & {
      items: Array<Omit<StripExtraIndex<GenMatterAttentionList>['items'][number], 'matter'>>
    },
    Omit<MatterAttentionListResponse, 'items'> & {
      items: Array<Omit<MatterAttentionListResponse['items'][number], 'matter'>>
    }
  >,
  // Bidirectional Wire -> Consumer assignability checks (P2-10 & P2-11)
  AssertCompatible<GenLibraryHistoryEntry, LibraryHistoryEntry>,
  AssertCompatible<GenLibraryHistorySnapshot, LibraryHistorySnapshot>,
  AssertWireToConsumer<LibraryHistoryEntry, StripExtraIndex<GenLibraryHistoryEntry>>,
  AssertWireToConsumer<LibraryHistorySnapshot, StripExtraIndex<GenLibraryHistorySnapshot>>,
  AssertWireToConsumer<DavMailReauthStart, StripExtraIndex<GenDavMailReauthStart>>,
  AssertWireToConsumer<DavMailReauthResult, StripExtraIndex<GenDavMailReauthResult>>,
  AssertWireToConsumer<JobEnqueueResult, StripExtraIndex<GenJobEnqueueResult>>,
  AssertWireToConsumer<AdminHealthData, StripExtraIndex<GenAdminHealthData>>,
  AssertWireToConsumer<DavMailHealthData, StripExtraIndex<GenDavMailHealthData>>,
  AssertWireToConsumer<MailboxSummary, StripExtraIndex<GenMailboxSummary>>,
  AssertWireToConsumer<CalendarEventDetail, StripExtraIndex<GenCalendarEventDetail>>,
  AssertWireToConsumer<AgendaEntry, StripExtraIndex<GenAgendaEntry>>,
  AssertWireToConsumer<SecretsStatus, StripExtraIndex<GenSecretsStatus>>,
  AssertWireToConsumer<McpServiceStatus, StripExtraIndex<GenMcpServiceStatus>>,
  AssertWireToConsumer<LlmProviderModelsData, StripExtraIndex<GenLlmProviderModelsData>>,
  AssertWireToConsumer<
    Omit<ReportListItem, 'counts'>,
    Omit<StripExtraIndex<GenReportListItem>, 'counts'>
  >,
  AssertWireToConsumer<LibraryRescanResult, StripExtraIndex<GenLibraryRescan>>,
  AssertWireToConsumer<MatterNotifyLevelResponse, StripExtraIndex<GenMatterNotifyLevel>>,
  AssertWireToConsumer<MatterTagMutationResult, StripExtraIndex<GenMatterTagMutation>>,
  AssertWireToConsumer<MatterRunStartResult, StripExtraIndex<GenMatterRunStart>>,
  AssertWireToConsumer<number[] | null | undefined, GenMatterMutation['reordered']>,
  AssertWireToConsumer<
    Omit<TodayData, 'reply' | 'nextHardPoint'> & {
      reply: Array<StripExtraIndex<GenTodayData['reply'][number]>>
      nextHardPoint: AgendaEntry | null
    },
    Omit<StripExtraIndex<GenTodayData>, 'reply' | 'nextHardPoint'> & {
      reply: Array<StripExtraIndex<GenTodayData['reply'][number]>>
      nextHardPoint: StripExtraIndex<NonNullable<GenTodayData['nextHardPoint']>> | null
    }
  >
]

const _PARITY_PROOF: _ParityChecks = [
  {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {},
  {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {},
  {}, {}, {}, {}, {},
  {}, {}, {}, {}, {}, {}, {}, {},
  {}, {}, {}, {}, {}, {}, {},
  {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}
]

describe('OpenAPI generated types parity with shared wire types', () => {
  test('all 67 typed envelope parity assertions compile cleanly', () => {
    expect(_PARITY_PROOF).toHaveLength(67)
  })
})
