import type { BridgeError } from '../types/errors'
import { ok, type Result } from '../types/result'
import { CHATSVC_API, getSkypeAuthHeaders } from '../utils/api-config'
import { requireMessageAuthWithConfig } from '../utils/auth-guards'
import { httpRequest } from '../utils/http'
import { normalizeMri } from '../utils/parsers-identifiers'

export async function getConsumptionHorizon(conversationId: string): Promise<
  Result<
    {
      conversationId: string
      version?: number
      lastReadMessageId?: string
      lastReadTimestamp?: number
      consumptionHorizons: Array<{ id: string; consumptionHorizon: string }>
    },
    BridgeError
  >
> {
  const authResult = requireMessageAuthWithConfig()
  if (!authResult.ok) return authResult
  const { auth, region, baseUrl } = authResult.value
  const url = CHATSVC_API.consumptionHorizons(region, conversationId, baseUrl)

  const buildHeaders = (): Record<string, string> => {
    const fresh = requireMessageAuthWithConfig()
    if (!fresh.ok) return getSkypeAuthHeaders('', '', baseUrl)
    return getSkypeAuthHeaders(fresh.value.auth.skypeToken, fresh.value.auth.authToken, baseUrl)
  }

  const response = await httpRequest<{
    version?: number
    consumptionhorizons?: Array<{ id: string; consumptionhorizon: string }>
  }>(url, {
    method: 'GET',
    priority: 'P1_DELTA',
    headers: buildHeaders(),
    rebuildHeaders: buildHeaders
  })
  if (!response.ok) return response

  const data = response.value.data
  const horizons = data?.consumptionhorizons ?? []
  const selfMri = normalizeMri(auth.userMri)
  let lastReadMessageId: string | undefined
  let lastReadTimestamp: number | undefined

  for (const h of horizons) {
    const hMri = normalizeMri(h.id)
    if (hMri === selfMri || hMri.includes(selfMri)) {
      const parts = h.consumptionhorizon.split(';')
      if (parts.length >= 3) {
        lastReadMessageId = parts[2]
        lastReadTimestamp = Number.parseInt(parts[0], 10)
      }
      break
    }
  }

  return ok({
    conversationId,
    version: data?.version,
    lastReadMessageId,
    lastReadTimestamp,
    consumptionHorizons: horizons.map((h) => ({
      id: normalizeMri(h.id),
      consumptionHorizon: h.consumptionhorizon
    }))
  })
}

/**
 * Explicitly updates server read horizon (Owner Decision D3 — never called automatically on read).
 * Zero auto-retry on PUT.
 */
export async function markAsRead(
  conversationId: string,
  messageId: string
): Promise<Result<{ conversationId: string; markedUpTo: string }, BridgeError>> {
  const authResult = requireMessageAuthWithConfig()
  if (!authResult.ok) return authResult
  const { auth, region, baseUrl } = authResult.value

  const url = CHATSVC_API.updateConsumptionHorizon(region, conversationId, baseUrl)
  const consumptionHorizon = `${messageId};${messageId};${messageId}`

  const response = await httpRequest(url, {
    method: 'PUT',
    priority: 'P0_INTERACTIVE',
    headers: getSkypeAuthHeaders(auth.skypeToken, auth.authToken, baseUrl),
    body: JSON.stringify({ consumptionhorizon: consumptionHorizon })
  })
  if (!response.ok) return response
  return ok({ conversationId, markedUpTo: messageId })
}
