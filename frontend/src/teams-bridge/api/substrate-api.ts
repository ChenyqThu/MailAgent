/**
 * Substrate v2 Search API client — explicit user/agent server-search fallback only (`POST /internal/v1/search/messages`).
 */
import { randomUUID } from 'node:crypto'

import { MAX_PAGE_SIZE } from '../constants'
import { createError, type BridgeError } from '../types/errors'
import { err, ok, type Result } from '../types/result'
import { SUBSTRATE_API, getBearerHeaders } from '../utils/api-config'
import { handleSubstrateError, requireSubstrateTokenAsync } from '../utils/auth-guards'
import { httpRequest } from '../utils/http'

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
