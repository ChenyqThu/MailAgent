import { describe, expect, test } from 'vitest'

import type { TypedEnvelopeRegistry } from '@shared/types/openapi.gen'
import type {
  AdminHealthData,
  DavMailHealthData,
  SystemAlertItem,
  SystemAlertsData
} from '@shared/api/types/admin'
import type { AgendaEntry, CalendarEventDetail } from '@shared/api/types/calendar'
import type { EmailBody } from '@shared/api/types/core'
import type {
  DavMailReauthResult,
  DavMailReauthStart
} from '@shared/api/types/davmail'
import type { MailboxSummary } from '@shared/api/types/email'
import type { JobEnqueueResult, JobRecord } from '@shared/api/types/jobs'
import type { LlmStatsData, LlmUpstreamModelsData } from '@shared/api/types/llm'
import type { TodayData, TodayReplyItem } from '@shared/api/types/today'

/**
 * Strip pydantic `extra="allow"` / JSON Schema `additionalProperties` string index
 * (`[k: string]: unknown`) without stripping concrete dictionary value types
 * like `{ [k: string]: number }` (`by_status`).
 */
type StripExtraIndex<T> = {
  [K in keyof T as string extends K
    ? unknown extends T[K]
      ? never
      : K
    : number extends K
      ? unknown extends T[K]
        ? never
        : K
      : K]: T[K]
}

type AssertCompatible<SchemaShape, HandWritten extends StripExtraIndex<SchemaShape>> = {
  schema?: SchemaShape
  hand?: HandWritten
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

type _ParityChecks = [
  AssertCompatible<GenDavMailReauthStart, DavMailReauthStart>,
  AssertCompatible<GenDavMailReauthResult, DavMailReauthResult>,
  AssertCompatible<GenJobEnqueueResult, JobEnqueueResult>,
  AssertCompatible<GenJobRecord, JobRecord>,
  AssertCompatible<
    Omit<StripExtraIndex<GenTodayData>, 'reply' | 'nextHardPoint'> & {
      reply: Array<StripExtraIndex<GenTodayData['reply'][number]>>
      nextHardPoint?: StripExtraIndex<NonNullable<GenTodayData['nextHardPoint']>> | null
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
  AssertCompatible<GenDavMailHealthData, DavMailHealthData>,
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
  AssertCompatible<GenAgendaEntry, AgendaEntry>
]

const _PARITY_PROOF: _ParityChecks = [{}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}]

describe('OpenAPI generated types parity with shared wire types', () => {
  test('all 14 typed envelope parity assertions compile cleanly', () => {
    expect(_PARITY_PROOF).toHaveLength(14)
  })
})
