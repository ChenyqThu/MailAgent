import type { BridgeError } from '../types/errors'
import { ok, type Result } from '../types/result'
import type { PriorityLane } from '../types/teams'
import { CSA_API, getCsaHeaders } from '../utils/api-config'
import { getApiConfig, requireCsaAuth } from '../utils/auth-guards'
import { httpRequest } from '../utils/http'

export async function getMyTeamsAndChannels(
  priority: PriorityLane = 'P1_DELTA'
): Promise<Result<Record<string, unknown>, BridgeError>> {
  const authResult = requireCsaAuth()
  if (!authResult.ok) return authResult
  const { auth, csaToken } = authResult.value
  const { csaRegion, baseUrl } = getApiConfig()
  const url = CSA_API.teamsList(csaRegion, baseUrl)

  const buildHeaders = (): Record<string, string> => {
    const fresh = requireCsaAuth()
    if (!fresh.ok) return getCsaHeaders('', '', baseUrl)
    return getCsaHeaders(fresh.value.auth.skypeToken, fresh.value.csaToken, baseUrl)
  }

  const response = await httpRequest<Record<string, unknown>>(url, {
    method: 'GET',
    priority,
    headers: getCsaHeaders(auth.skypeToken, csaToken, baseUrl),
    rebuildHeaders: buildHeaders
  })
  if (!response.ok) return response
  return ok(response.value.data)
}

export async function getFavoritesRaw(
  priority: PriorityLane = 'P1_DELTA'
): Promise<Result<Record<string, unknown>, BridgeError>> {
  const authResult = requireCsaAuth()
  if (!authResult.ok) return authResult
  const { auth, csaToken } = authResult.value
  const { csaRegion, baseUrl } = getApiConfig()
  const url = CSA_API.conversationFolders(csaRegion, baseUrl)

  const buildHeaders = (): Record<string, string> => {
    const fresh = requireCsaAuth()
    if (!fresh.ok) return getCsaHeaders('', '', baseUrl)
    return getCsaHeaders(fresh.value.auth.skypeToken, fresh.value.csaToken, baseUrl)
  }

  const response = await httpRequest<Record<string, unknown>>(url, {
    method: 'GET',
    priority,
    headers: getCsaHeaders(auth.skypeToken, csaToken, baseUrl),
    rebuildHeaders: buildHeaders
  })
  if (!response.ok) return response
  return ok(response.value.data)
}
