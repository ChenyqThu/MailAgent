/**
 * Substrate v2 Search & People API client (`POST /internal/v1/search/messages`, `/internal/v1/people/search`).
 */
import { randomUUID } from 'node:crypto'

import { MAX_PAGE_SIZE, MRI_ORGID_PREFIX } from '../constants'
import { createError, type BridgeError } from '../types/errors'
import { err, ok, type Result } from '../types/result'
import type { PriorityLane } from '../types/teams'
import { SUBSTRATE_API, getBearerHeaders } from '../utils/api-config'
import { handleSubstrateError, requireSubstrateTokenAsync } from '../utils/auth-guards'
import { httpRequest } from '../utils/http'
import { extractObjectId } from '../utils/parsers-identifiers'

export interface SubstratePersonResult {
  id: string
  mri: string
  displayName: string
  email?: string
  givenName?: string
  surname?: string
  jobTitle?: string
  department?: string
  companyName?: string
}

function parsePersonSuggestion(item: Record<string, unknown>): SubstratePersonResult | null {
  const rawId = typeof item.Id === 'string' ? item.Id.trim() : ''
  const rawMri = typeof item.MRI === 'string' ? item.MRI.trim() : ''
  const idPart = rawId.includes('@') ? rawId.split('@')[0] : rawId
  const objectId = extractObjectId(idPart) ?? extractObjectId(rawMri)
  if (!objectId) return null

  const normalizedMri =
    rawMri && rawMri.includes('orgid:') && rawMri.includes('-')
      ? rawMri.toLowerCase()
      : `${MRI_ORGID_PREFIX}${objectId}`
  const displayName = typeof item.DisplayName === 'string' ? item.DisplayName.trim() : ''
  const emails = Array.isArray(item.EmailAddresses)
    ? item.EmailAddresses.filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
    : []
  return {
    id: objectId,
    mri: normalizedMri,
    displayName,
    ...(emails[0] ? { email: emails[0].trim() } : {}),
    ...(typeof item.GivenName === 'string' && item.GivenName ? { givenName: item.GivenName } : {}),
    ...(typeof item.Surname === 'string' && item.Surname ? { surname: item.Surname } : {}),
    ...(typeof item.JobTitle === 'string' && item.JobTitle ? { jobTitle: item.JobTitle } : {}),
    ...(typeof item.Department === 'string' && item.Department
      ? { department: item.Department }
      : {}),
    ...(typeof item.CompanyName === 'string' && item.CompanyName
      ? { companyName: item.CompanyName }
      : {})
  }
}

export function parsePeopleResults(groups: unknown): SubstratePersonResult[] {
  if (!Array.isArray(groups)) return []
  const results: SubstratePersonResult[] = []
  const seen = new Set<string>()
  for (const group of groups) {
    if (!group || typeof group !== 'object') continue
    const suggestions = (group as { Suggestions?: unknown }).Suggestions
    if (!Array.isArray(suggestions)) continue
    for (const suggestion of suggestions) {
      if (!suggestion || typeof suggestion !== 'object') continue
      const parsed = parsePersonSuggestion(suggestion as Record<string, unknown>)
      if (parsed && !seen.has(parsed.mri)) {
        seen.add(parsed.mri)
        results.push(parsed)
      }
    }
  }
  return results
}

export async function searchPeople(
  query: string,
  options: { limit?: number; priority?: PriorityLane } = {}
): Promise<Result<{ results: SubstratePersonResult[]; returned: number }, BridgeError>> {
  const trimmed = (query ?? '').trim()
  if (!trimmed) {
    return ok({ results: [], returned: 0 })
  }
  const tokenRes = await requireSubstrateTokenAsync()
  if (!tokenRes.ok) return tokenRes

  const limit = Math.min(30, Math.max(1, options.limit ?? 15))
  const body = {
    EntityRequests: [
      {
        Query: {
          QueryString: trimmed,
          DisplayQueryString: trimmed
        },
        EntityType: 'People',
        Size: limit,
        Fields: [
          'Id',
          'MRI',
          'DisplayName',
          'EmailAddresses',
          'GivenName',
          'Surname',
          'JobTitle',
          'Department',
          'CompanyName'
        ]
      }
    ],
    cvid: randomUUID(),
    logicalId: randomUUID()
  }

  const response = await httpRequest<{ Groups?: unknown }>(SUBSTRATE_API.peopleSearch, {
    method: 'POST',
    priority: options.priority ?? 'P0_INTERACTIVE',
    headers: getBearerHeaders(tokenRes.value),
    body: JSON.stringify(body)
  })
  if (!response.ok) return handleSubstrateError(response)
  const results = parsePeopleResults(response.value.data?.Groups)
  return ok({ results, returned: results.length })
}

export async function searchMessages(
  query: string,
  options: { from?: number; size?: number } = {}
): Promise<Result<Record<string, unknown>, BridgeError>> {
  if (!query || !query.trim()) {
    return err(createError('INVALID_INPUT', 'query is required'))
  }
  const tokenRes = await requireSubstrateTokenAsync()
  if (!tokenRes.ok) return tokenRes

  const from = Math.max(0, options.from ?? 0)
  const size = Math.min(MAX_PAGE_SIZE, Math.max(1, options.size ?? 25))
  const body = {
    entityRequests: [
      {
        entityType: 'Message',
        contentSources: ['Teams'],
        propertySet: 'Optimized',
        fields: [
          'Extension_SkypeSpaces_ConversationPost_Extension_FromSkypeInternalId_String',
          'Extension_SkypeSpaces_ConversationPost_Extension_ThreadType_String',
          'Extension_SkypeSpaces_ConversationPost_Extension_SkypeGroupId_String'
        ],
        query: {
          queryString: `${query} AND NOT (isClientSoftDeleted:TRUE)`,
          displayQueryString: query
        },
        from,
        size,
        topResultsCount: 5
      }
    ],
    QueryAlterationOptions: {
      EnableAlteration: true,
      EnableSuggestion: true,
      SupportedRecourseDisplayTypes: ['Suggestion']
    },
    cvid: randomUUID(),
    logicalId: randomUUID(),
    scenario: {
      Dimensions: [
        { DimensionName: 'QueryType', DimensionValue: 'Messages' },
        { DimensionName: 'FormFactor', DimensionValue: 'general.web.reactSearch' }
      ],
      Name: 'powerbar'
    },
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone
  }

  const response = await httpRequest<Record<string, unknown>>(SUBSTRATE_API.search, {
    method: 'POST',
    priority: 'P0_INTERACTIVE',
    headers: getBearerHeaders(tokenRes.value),
    body: JSON.stringify(body)
  })
  if (!response.ok) return handleSubstrateError(response)
  return ok(response.value.data)
}
