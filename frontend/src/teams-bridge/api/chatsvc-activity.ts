/**
 * Activity feed (`48:notifications`) raw passthrough (P0 #5, #6, M0 S2).
 * Returns raw messages verbatim with `properties.activity` preserved
 * (`sourceThreadId`, `sourceMessageId`, `sourceReplyChainId`, `activityType`)
 * and `fromNormalized` annotated.
 */
import { DEFAULT_ACTIVITY_LIMIT } from '../constants'
import type { ChatsvcMessagesResponse } from '../types/api-responses'
import type { BridgeError } from '../types/errors'
import { ok, type Result } from '../types/result'
import type { PriorityLane, RawChatsvcMessage } from '../types/teams'
import { CHATSVC_API, getSkypeAuthHeaders } from '../utils/api-config'
import { requireMessageAuthWithConfig } from '../utils/auth-guards'
import { httpRequest } from '../utils/http'
import { annotateRawMessage, rewriteSyncStateUrl } from './chatsvc-messaging'

export async function getActivityFeedRaw(options: {
  limit?: number
  syncState?: string
  priority?: PriorityLane
} = {}): Promise<
  Result<
    {
      messages: RawChatsvcMessage[]
      _metadata: { syncState?: string; backwardLink?: string }
    },
    BridgeError
  >
> {
  const authResult = requireMessageAuthWithConfig()
  if (!authResult.ok) return authResult
  const { region, baseUrl } = authResult.value
  const limit = Math.min(200, Math.max(1, options.limit ?? DEFAULT_ACTIVITY_LIMIT))

  const baseEndpoint = CHATSVC_API.activityFeed(region, baseUrl)
  const params = new URLSearchParams()
  params.set('pageSize', String(limit))
  if (options.syncState) {
    if (options.syncState.includes('://') || options.syncState.includes('syncState=')) {
      try {
        const parsed = new URL(options.syncState, baseUrl)
        const token = parsed.searchParams.get('syncState')
        if (token) params.set('syncState', token)
      } catch {
        params.set('syncState', options.syncState)
      }
    } else {
      params.set('syncState', options.syncState)
    }
  }
  const url = `${baseEndpoint}?view=msnp24Equivalent|supportsMessageProperties&${params.toString()}`

  const buildHeaders = (): Record<string, string> => {
    const fresh = requireMessageAuthWithConfig()
    if (!fresh.ok) return getSkypeAuthHeaders('', '', baseUrl)
    return getSkypeAuthHeaders(fresh.value.auth.skypeToken, fresh.value.auth.authToken, baseUrl)
  }

  const response = await httpRequest<ChatsvcMessagesResponse>(url, {
    method: 'GET',
    priority: options.priority ?? 'P1_DELTA',
    headers: buildHeaders(),
    rebuildHeaders: buildHeaders
  })
  if (!response.ok) return response

  const rawMessages = Array.isArray(response.value.data?.messages)
    ? response.value.data.messages.map((m) => annotateRawMessage(m))
    : []
  const meta = response.value.data?._metadata ?? {}

  return ok({
    messages: rawMessages,
    _metadata: {
      backwardLink: typeof meta.backwardLink === 'string' ? meta.backwardLink : undefined,
      syncState: rewriteSyncStateUrl(
        typeof meta.syncState === 'string' ? meta.syncState : undefined,
        baseUrl
      )
    }
  })
}
