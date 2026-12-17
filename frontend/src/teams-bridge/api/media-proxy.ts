/**
 * Authenticated media/AMS proxy helper (`GET /internal/v1/media/fetch`).
 * Validates target URL against assertAllowedCredentialHost (P0 #4) and streams bytes.
 */
import { createError, type BridgeError } from '../types/errors'
import { err, ok, type Result } from '../types/result'
import { requireGraphTokenAsync, requireMessageAuth } from '../utils/auth-guards'
import { assertAllowedCredentialHost, httpRequest } from '../utils/http'
import { getBridgeUserAgent } from '../utils/api-config'

export type MediaAuthMode = 'skypetoken' | 'bearer_teams' | 'bearer_graph'

export const MEDIA_PROXY_MAX_BYTES = 25 * 1024 * 1024

const SKYPETOKEN_MEDIA_HOST_SUFFIXES = [
  '.asyncgw.teams.microsoft.com',
  '.asm.skype.com'
] as const

const BEARER_TEAMS_EXACT_HOSTS = new Set<string>([
  'teams.microsoft.com',
  'teams.cloud.microsoft',
  'teams.chat.microsoft.com',
  'teams.live.com',
  'teams.microsoft.us',
  'dod.teams.microsoft.us',
  'chatsvcagg.teams.microsoft.com',
  'presence.teams.microsoft.com',
  'api.spaces.skype.com',
  'substrate.office.com',
  'ic3.teams.office.com'
])

const BEARER_TEAMS_HOST_SUFFIXES = ['.ng.msg.teams.microsoft.com'] as const

function assertMediaHostForAuthMode(
  parsed: URL,
  authMode: MediaAuthMode
): Result<void, BridgeError> {
  const rawHost = parsed.hostname.toLowerCase()
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost

  if (authMode === 'skypetoken') {
    const okHost = SKYPETOKEN_MEDIA_HOST_SUFFIXES.some(
      (suffix) => host.endsWith(suffix) && host.length > suffix.length
    )
    if (!okHost) {
      return err(
        createError(
          'HOST_NOT_ALLOWED',
          `Host "${host}" is not allowed for authMode=skypetoken`
        )
      )
    }
    return ok(undefined)
  }

  if (authMode === 'bearer_graph') {
    if (host !== 'graph.microsoft.com') {
      return err(
        createError(
          'HOST_NOT_ALLOWED',
          `Host "${host}" is not allowed for authMode=bearer_graph`
        )
      )
    }
    return ok(undefined)
  }

  if (authMode === 'bearer_teams') {
    const okHost =
      BEARER_TEAMS_EXACT_HOSTS.has(host) ||
      BEARER_TEAMS_HOST_SUFFIXES.some(
        (suffix) => host.endsWith(suffix) && host.length > suffix.length
      )
    if (!okHost) {
      return err(
        createError(
          'HOST_NOT_ALLOWED',
          `Host "${host}" is not allowed for authMode=bearer_teams`
        )
      )
    }
    return ok(undefined)
  }

  return err(createError('INVALID_INPUT', `Unsupported authMode: ${String(authMode)}`))
}

export async function fetchMediaBytes(
  rawUrl: string,
  authMode: MediaAuthMode
): Promise<Result<{ body: Buffer; contentType: string; status: number }, BridgeError>> {
  const allowed = assertAllowedCredentialHost(rawUrl)
  if (!allowed.ok) return allowed
  const modeAllowed = assertMediaHostForAuthMode(allowed.value, authMode)
  if (!modeAllowed.ok) return modeAllowed

  const buildHeaders = async (): Promise<Result<Record<string, string>, BridgeError>> => {
    const base: Record<string, string> = { 'User-Agent': getBridgeUserAgent() }
    if (authMode === 'skypetoken') {
      const auth = requireMessageAuth()
      if (!auth.ok) return auth
      return ok({
        ...base,
        Authorization: `skype_token ${auth.value.skypeToken}`,
        Cookie: `skypetoken_asm=${auth.value.skypeToken}`
      })
    }
    if (authMode === 'bearer_teams') {
      const auth = requireMessageAuth()
      if (!auth.ok) return auth
      return ok({
        ...base,
        Authorization: `Bearer ${auth.value.authToken}`
      })
    }
    if (authMode === 'bearer_graph') {
      const graphToken = await requireGraphTokenAsync()
      if (!graphToken.ok) return graphToken
      return ok({
        ...base,
        Authorization: `Bearer ${graphToken.value}`
      })
    }
    return err(createError('INVALID_INPUT', `Unsupported authMode: ${String(authMode)}`))
  }

  const hdrs = await buildHeaders()
  if (!hdrs.ok) return hdrs

  const response = await httpRequest<Buffer>(rawUrl, {
    method: 'GET',
    priority: 'P0_INTERACTIVE',
    responseType: 'buffer',
    maxResponseBytes: MEDIA_PROXY_MAX_BYTES,
    headers: hdrs.value,
    rebuildHeaders: async () => {
      const fresh = await buildHeaders()
      return fresh.ok ? fresh.value : {}
    }
  })
  if (!response.ok) return response

  return ok({
    body: response.value.data,
    contentType: response.value.headers.get('content-type') || 'application/octet-stream',
    status: response.value.status
  })
}
