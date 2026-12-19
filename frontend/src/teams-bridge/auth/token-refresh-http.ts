/**
 * Direct HTTP OAuth2 refresh_token & authsvc skypetoken exchange (P0 #1, #2, #4, #7).
 *
 * Calls login.microsoftonline.com and authsvc.teams.microsoft.com directly (validated
 * against assertAllowedCredentialHost with redirect:'manual') to avoid deadlocking
 * inside OutboundScheduler during 401 refresh callbacks.
 */
import type { TeamsSessionState } from '@shared/teamsBridgeContract'

import { GRAPH_AUDIENCES } from '../constants'
import { createError, type BridgeError } from '../types/errors'
import { err, ok, type Result } from '../types/result'
import { getBridgeUserAgent } from '../utils/api-config'
import { assertAllowedCredentialHost } from '../utils/http'
import * as log from '../utils/logger'
import {
  clearTokenCache,
  getSessionGeneration,
  getTeamsOrigin,
  readSessionState,
  saveSessionState
} from './session-store'
import { decodeJwtPayload } from './token-extractor'

const TOKEN_ENDPOINT = 'https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/token'
const AUTHSVC_ENDPOINT = 'https://authsvc.teams.microsoft.com/v1.0/authz'
const GRAPH_RESOURCE = 'MicrosoftGraph'
const REFRESH_TIMEOUT_MS = 10_000
const PUSH_SCOPE = 'https://ic3.teams.office.com/.default'

const REFRESH_SCOPES = [
  {
    resource: 'substrate.office.com',
    scopes: 'https://substrate.office.com/.default offline_access',
    onDemand: undefined as undefined | 'graph'
  },
  {
    resource: 'api.spaces.skype.com',
    scopes: 'https://api.spaces.skype.com/.default offline_access',
    onDemand: undefined as undefined | 'graph'
  },
  {
    resource: 'chatsvcagg.teams.microsoft.com',
    scopes: 'https://chatsvcagg.teams.microsoft.com/.default offline_access',
    onDemand: undefined as undefined | 'graph'
  },
  {
    resource: GRAPH_RESOURCE,
    scopes: 'https://graph.microsoft.com/.default offline_access',
    onDemand: 'graph' as const
  }
]

interface MsalCacheInfo {
  refreshToken: string
  clientId: string
  tenantId: string
  homeAccountId?: string
  environment?: string
  refreshTokenKey: string
}

interface TokenResponseBody {
  access_token: string
  expires_in: number
  ext_expires_in?: number
  refresh_token?: string
  scope: string
  token_type?: string
}

function extractMsalCacheInfo(
  state: TeamsSessionState
): { cacheInfo: MsalCacheInfo; refreshTokenEntry: Record<string, unknown> } | { missing: string } {
  const localStorage = getTeamsOrigin(state)?.localStorage ?? []
  let refreshToken: Record<string, unknown> | null = null
  let refreshTokenKey: string | null = null
  let tenantId: string | null = null

  for (const item of localStorage) {
    try {
      const entry = JSON.parse(item.value) as Record<string, unknown>
      if (
        entry.credentialType === 'RefreshToken' &&
        typeof entry.secret === 'string' &&
        entry.secret &&
        typeof entry.clientId === 'string' &&
        entry.clientId
      ) {
        refreshToken = entry
        refreshTokenKey = item.name
      }
      if (
        entry.credentialType === 'AccessToken' &&
        typeof entry.realm === 'string' &&
        entry.realm &&
        !tenantId
      ) {
        tenantId = entry.realm
      }
    } catch {
      continue
    }
  }

  if (!refreshToken || !refreshTokenKey || !tenantId) {
    return {
      missing: `localStorage items: ${localStorage.length}, refreshToken: ${!!refreshToken}, tenantId: ${!!tenantId}`
    }
  }

  return {
    cacheInfo: {
      refreshToken: String(refreshToken.secret),
      clientId: String(refreshToken.clientId),
      tenantId,
      homeAccountId:
        typeof refreshToken.homeAccountId === 'string' ? refreshToken.homeAccountId : undefined,
      environment:
        typeof refreshToken.environment === 'string' ? refreshToken.environment : undefined,
      refreshTokenKey
    },
    refreshTokenEntry: refreshToken
  }
}

export function isTerminalReauthError(errorCode: string, errorDetail: string): boolean {
  if (errorCode === 'invalid_grant' || errorCode === 'interaction_required') {
    return true
  }
  return /AADSTS(?:50076|50079|53003|70008|700082|65001)\b|invalid_grant|interaction_required/i.test(
    errorDetail
  )
}

/** The refresh token ran out (Teams web tokens last 24 h), as opposed to being refused. */
export function isRefreshTokenExpired(error: BridgeError): boolean {
  return /AADSTS7000(?:82|84)\b/.test(error.message)
}

async function refreshAccessToken(
  tenantId: string,
  clientId: string,
  refreshToken: string,
  scopes: string,
  isOnDemandGraph: boolean
): Promise<Result<TokenResponseBody, BridgeError>> {
  const url = TOKEN_ENDPOINT.replace('{tenantId}', encodeURIComponent(tenantId))
  const allowed = assertAllowedCredentialHost(url)
  if (!allowed.ok) return allowed

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: clientId,
    refresh_token: refreshToken,
    scope: scopes
  })

  try {
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Origin: 'https://teams.microsoft.com',
        'User-Agent': getBridgeUserAgent()
      },
      body: body.toString(),
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS)
    })

    if (response.status >= 300 && response.status < 400) {
      return err(createError('HOST_NOT_ALLOWED', 'Blocked redirect on token refresh endpoint'))
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => '')
      let aadErrorCode = ''
      let errorDetail = `HTTP ${response.status}`
      try {
        const errorJson = JSON.parse(errorText) as {
          error?: string
          error_description?: string
        }
        aadErrorCode = errorJson.error ?? ''
        const rawDetail = errorJson.error_description || `${aadErrorCode}: ${errorText}`
        errorDetail = log.redactSecrets(rawDetail).slice(0, 512)
      } catch {
        errorDetail = `HTTP ${response.status}: ${log.redactSecrets(errorText).slice(0, 200)}`
      }

      if (
        isOnDemandGraph &&
        /AADSTS(?:50105|53003|65001|65004|90094|500011|650057|700016)\b/.test(errorDetail)
      ) {
        return err(
          createError('FORBIDDEN', `Microsoft Graph access refused: ${errorDetail}`, {
            retryable: false
          })
        )
      }

      if (isTerminalReauthError(aadErrorCode, errorDetail)) {
        return err(
          createError('REAUTH_REQUIRED', `Token refresh requires re-authentication: ${errorDetail}`, {
            retryable: false
          })
        )
      }

      const isAuthError = response.status === 400 || response.status === 401
      return err(
        createError(
          isAuthError ? 'AUTH_EXPIRED' : 'UPSTREAM_ERROR',
          `Token refresh failed: ${errorDetail}`,
          { retryable: !isAuthError }
        )
      )
    }

    const data = (await response.json()) as TokenResponseBody
    return ok(data)
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      return err(createError('TIMEOUT', 'Token refresh request timed out', { retryable: true }))
    }
    return err(
      createError(
        'NETWORK_ERROR',
        `Token refresh network error: ${error instanceof Error ? error.message : String(error)}`,
        { retryable: true }
      )
    )
  }
}

/**
 * Access token for the Trouter push channel. It is returned to the caller only: without
 * offline_access there is no refresh token to rotate, so the stored session stays untouched.
 */
export async function fetchPushAccessToken(): Promise<Result<string, BridgeError>> {
  const state = readSessionState()
  if (!state) {
    return err(createError('AUTH_REQUIRED', 'No session state found; sign-in required.'))
  }
  const extracted = extractMsalCacheInfo(state)
  if ('missing' in extracted) {
    return err(
      createError('AUTH_REQUIRED', `No MSAL refresh token found in session state (${extracted.missing}).`)
    )
  }
  const { tenantId, clientId, refreshToken } = extracted.cacheInfo
  const result = await refreshAccessToken(tenantId, clientId, refreshToken, PUSH_SCOPE, false)
  return result.ok ? ok(result.value.access_token) : result
}

async function exchangeSkypeToken(
  skypeSpacesToken: string
): Promise<Result<{ skypeToken: string; expiresIn: number }, BridgeError>> {
  const allowed = assertAllowedCredentialHost(AUTHSVC_ENDPOINT)
  if (!allowed.ok) return allowed

  try {
    const response = await fetch(AUTHSVC_ENDPOINT, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        Authorization: `Bearer ${skypeSpacesToken}`,
        'Content-Type': 'application/json',
        'User-Agent': getBridgeUserAgent()
      },
      body: '{}',
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS)
    })

    if (response.status >= 300 && response.status < 400) {
      return err(createError('HOST_NOT_ALLOWED', 'Blocked redirect on authsvc endpoint'))
    }

    if (!response.ok) {
      const errorText = await response.text().catch(() => '')
      return err(
        createError(
          response.status === 403 ? 'FORBIDDEN' : 'AUTH_EXPIRED',
          `Skype token exchange failed: HTTP ${response.status}: ${log.redactSecrets(errorText).slice(0, 200)}`,
          { retryable: false }
        )
      )
    }

    const data = (await response.json()) as {
      tokens?: { skypeToken?: string; expiresIn?: number }
    }
    const skypeToken = data.tokens?.skypeToken
    const expiresIn = data.tokens?.expiresIn
    if (!skypeToken) {
      return err(
        createError('UPSTREAM_ERROR', 'Skype token exchange returned no token', {
          retryable: false
        })
      )
    }
    return ok({ skypeToken, expiresIn: expiresIn ?? 86400 })
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      return err(createError('TIMEOUT', 'Skype token exchange timed out', { retryable: true }))
    }
    return err(
      createError(
        'NETWORK_ERROR',
        `Skype token exchange error: ${error instanceof Error ? error.message : String(error)}`,
        { retryable: true }
      )
    )
  }
}

function findAccessToken(
  localStorage: Array<{ name: string; value: string }>,
  resource: string
): { key: string; entry: Record<string, unknown> } | null {
  const isGraph = resource === GRAPH_RESOURCE
  for (const item of localStorage) {
    try {
      const entry = JSON.parse(item.value) as Record<string, unknown>
      if (entry.credentialType !== 'AccessToken') continue
      if (isGraph) {
        const aud = String(decodeJwtPayload(String(entry.secret ?? ''))?.aud ?? '')
        if (!(GRAPH_AUDIENCES as readonly string[]).includes(aud)) continue
      } else if (typeof entry.target !== 'string' || !entry.target.includes(resource)) {
        continue
      }
      return { key: item.name, entry }
    } catch {
      continue
    }
  }
  return null
}

function upsertLocalStorage(
  localStorage: Array<{ name: string; value: string }>,
  key: string,
  value: string
): void {
  const existing = localStorage.find((item) => item.name === key)
  if (existing) existing.value = value
  else localStorage.push({ name: key, value })
}

function upsertCookie(
  state: TeamsSessionState,
  cookie: TeamsSessionState['cookies'][number]
): void {
  const idx = state.cookies.findIndex((c) => c.name === cookie.name && c.domain === cookie.domain)
  if (idx >= 0) state.cookies[idx] = cookie
  else state.cookies.push(cookie)
}

function updateAccessTokenInCache(
  localStorage: Array<{ name: string; value: string }>,
  resource: string,
  tokenResponse: TokenResponseBody,
  cacheInfo: MsalCacheInfo
): void {
  const target = tokenResponse.scope
  const existing = findAccessToken(localStorage, resource)
  const now = Math.floor(Date.now() / 1000)
  const entry = {
    ...(existing?.entry ?? {
      credentialType: 'AccessToken',
      homeAccountId: cacheInfo.homeAccountId,
      environment: cacheInfo.environment,
      clientId: cacheInfo.clientId,
      realm: cacheInfo.tenantId,
      tokenType: tokenResponse.token_type || 'Bearer'
    }),
    target: target || String(existing?.entry.target ?? ''),
    secret: tokenResponse.access_token,
    expiresOn: String(now + tokenResponse.expires_in),
    extendedExpiresOn: String(now + (tokenResponse.ext_expires_in ?? tokenResponse.expires_in)),
    cachedAt: String(now)
  }
  const key =
    existing?.key ??
    `${cacheInfo.homeAccountId}-${cacheInfo.environment}-accesstoken-${cacheInfo.clientId}-${cacheInfo.tenantId}-${target.toLowerCase()}`
  upsertLocalStorage(localStorage, key, JSON.stringify(entry))
}

function updateSkypeCookies(
  state: TeamsSessionState,
  skypeToken: string,
  skypeExpiresIn: number,
  skypeSpacesToken: string,
  spacesExpiresIn: number
): void {
  const nowSec = Date.now() / 1000
  for (const domain of ['.asyncgw.teams.microsoft.com', '.asm.skype.com']) {
    upsertCookie(state, {
      name: 'skypetoken_asm',
      value: skypeToken,
      domain,
      path: '/',
      expires: nowSec + skypeExpiresIn,
      httpOnly: true,
      secure: true,
      sameSite: 'None'
    })
  }
  upsertCookie(state, {
    name: 'authtoken',
    value: `Bearer%3D${encodeURIComponent(skypeSpacesToken)}`,
    domain: 'teams.microsoft.com',
    path: '/',
    expires: nowSec + spacesExpiresIn,
    httpOnly: false,
    secure: true,
    sameSite: 'None'
  })
}

export async function refreshTokensViaHttp(
  resource: 'core' | 'graph' = 'core'
): Promise<Result<void, BridgeError>> {
  const startGen = getSessionGeneration()
  const rawState = readSessionState()
  if (!rawState) {
    return err(createError('AUTH_REQUIRED', 'No session state found; sign-in required.'))
  }
  const state = structuredClone(rawState)

  const extracted = extractMsalCacheInfo(state)
  if ('missing' in extracted) {
    return err(
      createError('AUTH_REQUIRED', `No MSAL refresh token found in session state (${extracted.missing}).`)
    )
  }

  const { cacheInfo, refreshTokenEntry } = extracted
  const origin = getTeamsOrigin(state)
  if (!origin) {
    return err(createError('AUTH_REQUIRED', 'No Teams origin found in session state.'))
  }
  const localStorage = origin.localStorage

  let tokensRefreshed = 0
  let skypeSpaces: TokenResponseBody | null = null
  const scopeErrors: string[] = []
  let currentRefreshToken = cacheInfo.refreshToken

  const scopes = REFRESH_SCOPES.filter((scope) =>
    resource === 'core' ? !scope.onDemand : scope.onDemand === resource
  )

  for (const scope of scopes) {
    if (getSessionGeneration() !== startGen) {
      return err(createError('AUTH_REQUIRED', 'Session cleared during token refresh', { retryable: false }))
    }
    const result = await refreshAccessToken(
      cacheInfo.tenantId,
      cacheInfo.clientId,
      currentRefreshToken,
      scope.scopes,
      scope.onDemand === 'graph'
    )
    if (getSessionGeneration() !== startGen) {
      return err(createError('AUTH_REQUIRED', 'Session cleared during token refresh', { retryable: false }))
    }
    if (!result.ok) {
      if (resource !== 'core') return result
      if (result.error.code === 'REAUTH_REQUIRED' || result.error.code === 'AUTH_EXPIRED') {
        return result
      }
      log.warn('token-refresh-http', `Failed to refresh ${scope.resource}: ${result.error.message}`)
      scopeErrors.push(`${scope.resource}: ${result.error.message}`)
      continue
    }
    updateAccessTokenInCache(localStorage, scope.resource, result.value, cacheInfo)
    tokensRefreshed++
    if (result.value.refresh_token) {
      currentRefreshToken = result.value.refresh_token
    }
    if (scope.resource === 'api.spaces.skype.com') {
      skypeSpaces = result.value
    }
  }

  if (tokensRefreshed === 0) {
    return err(
      createError(
        'UPSTREAM_ERROR',
        `HTTP token refresh failed: ${scopeErrors.length} of ${scopes.length} scopes failed. ${scopeErrors.join('; ')}`,
        { retryable: true }
      )
    )
  }

  if (currentRefreshToken !== cacheInfo.refreshToken) {
    upsertLocalStorage(
      localStorage,
      cacheInfo.refreshTokenKey,
      JSON.stringify({
        ...refreshTokenEntry,
        secret: currentRefreshToken,
        lastUpdatedAt: String(Date.now())
      })
    )
  }

  let skypeTokenRefreshed = false
  if (skypeSpaces) {
    if (getSessionGeneration() !== startGen) {
      return err(createError('AUTH_REQUIRED', 'Session cleared during token refresh', { retryable: false }))
    }
    const skypeResult = await exchangeSkypeToken(skypeSpaces.access_token)
    if (getSessionGeneration() !== startGen) {
      return err(createError('AUTH_REQUIRED', 'Session cleared during token refresh', { retryable: false }))
    }
    if (skypeResult.ok) {
      updateSkypeCookies(
        state,
        skypeResult.value.skypeToken,
        skypeResult.value.expiresIn,
        skypeSpaces.access_token,
        skypeSpaces.expires_in
      )
      skypeTokenRefreshed = true
    } else {
      log.warn('token-refresh-http', `Skype token exchange failed: ${skypeResult.error.message}`)
    }
  }

  const now = Date.now()
  if (resource === 'core') {
    state.lastCoreRefreshAtMs = now
    if (!state.refreshTokenIssuedAtMs) {
      state.refreshTokenIssuedAtMs = now
    }
  } else {
    state.lastGraphRefreshAtMs = now
  }

  if (getSessionGeneration() !== startGen) {
    return err(createError('AUTH_REQUIRED', 'Session cleared during token refresh', { retryable: false }))
  }
  const saved = await saveSessionState(state, startGen)
  if (!saved || getSessionGeneration() !== startGen) {
    return err(createError('AUTH_REQUIRED', 'Session cleared during token refresh', { retryable: false }))
  }
  if (resource === 'core') clearTokenCache()

  log.info(
    'token-refresh-http',
    `Refreshed ${tokensRefreshed}/${scopes.length} ${resource} tokens` +
      (skypeTokenRefreshed ? ', skype token refreshed' : '')
  )
  return ok(undefined)
}
