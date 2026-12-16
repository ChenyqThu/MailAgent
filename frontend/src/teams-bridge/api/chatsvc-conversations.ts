import { DEFAULT_THREAD_LIMIT } from '../constants'
import type { ChatsvcConversationsResponse } from '../types/api-responses'
import type { BridgeError } from '../types/errors'
import { ok, type Result } from '../types/result'
import type { PriorityLane, RawConversationSummary } from '../types/teams'
import { CHATSVC_API, getSkypeAuthHeaders } from '../utils/api-config'
import { requireMessageAuthWithConfig } from '../utils/auth-guards'
import { httpRequest } from '../utils/http'
import { cursorFromBackwardLink } from './chatsvc-messaging'

export async function getConversationsRaw(options: {
  limit?: number
  page?: string
  priority?: PriorityLane
} = {}): Promise<
  Result<
    {
      conversations: RawConversationSummary[]
      _metadata: { backwardLink?: string; syncState?: string; [key: string]: unknown }
      nextPage?: string
    },
    BridgeError
  >
> {
  const authResult = requireMessageAuthWithConfig()
  if (!authResult.ok) return authResult
  const { region, baseUrl } = authResult.value
  const limit = Math.min(200, Math.max(1, options.limit ?? DEFAULT_THREAD_LIMIT))

  const url = new URL(CHATSVC_API.conversations(region, baseUrl))
  url.searchParams.set('pageSize', String(limit))
  if (options.page) {
    for (const [key, value] of new URLSearchParams(options.page)) {
      if (key !== 'pageSize' && key !== 'view') {
        url.searchParams.set(key, value)
      }
    }
  }

  const buildHeaders = (): Record<string, string> => {
    const fresh = requireMessageAuthWithConfig()
    if (!fresh.ok) return getSkypeAuthHeaders('', '', baseUrl)
    return getSkypeAuthHeaders(fresh.value.auth.skypeToken, fresh.value.auth.authToken, baseUrl)
  }

  const response = await httpRequest<ChatsvcConversationsResponse>(url.toString(), {
    method: 'GET',
    priority: options.priority ?? 'P1_DELTA',
    headers: buildHeaders(),
    rebuildHeaders: buildHeaders
  })
  if (!response.ok) return response

  const raw = Array.isArray(response.value.data?.conversations)
    ? response.value.data.conversations
    : []
  const metadata = response.value.data?._metadata ?? {}
  const nextPage = cursorFromBackwardLink(metadata.backwardLink)

  return ok({
    conversations: raw.slice(0, limit),
    _metadata: metadata,
    nextPage
  })
}
