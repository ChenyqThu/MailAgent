/**
 * Authentication guard utilities & region config cache.
 */
import { GRAPH_UNAVAILABLE_TTL_MS, TOKEN_REFRESH_THRESHOLD_MS } from '../constants'
import {
  clearTokenCache,
  getSessionGeneration,
  readSessionState
} from '../auth/session-store'
import {
  extractCsaToken,
  extractGraphToken,
  extractMessageAuth,
  extractRegionConfig,
  extractSkypeSpacesToken,
  extractSubstrateToken,
  getAccountSummary,
  getUserProfile,
  getValidSubstrateToken
} from '../auth/token-extractor'
import {
  getAuthState,
  refreshCoreTokens,
  refreshGraphToken,
  setSessionUpdatedHook
} from '../auth/token-refresh'
import { retryPushChannel } from '../push/push-channel'
import { createError, type BridgeError } from '../types/errors'
import { err, ok, type Result } from '../types/result'
import type { MessageAuth, RegionConfig } from '../types/teams'
import { DEFAULT_TEAMS_BASE_URL } from './api-config'
import { getScheduler } from './http'

export interface ExpectedOutboundSession {
  expectedUserMri?: string
  expectedTenantId?: string
  expectedSessionGeneration?: number
}

/** Reject outbound dispatch whenever bridge sync is paused or live session identity/generation changed. */
export function assertOutboundSessionMatch(
  expected?: ExpectedOutboundSession
): Result<void, BridgeError> {
  if (getScheduler().isSyncPaused()) {
    return err(createError('SYNC_PAUSED', 'Teams sync is paused', { retryable: false }))
  }
  if (!expected) return ok(undefined)

  if (
    expected.expectedSessionGeneration !== undefined &&
    getSessionGeneration() !== expected.expectedSessionGeneration
  ) {
    return err(
      createError('AUTH_REQUIRED', 'Bridge session generation changed before dispatch', {
        retryable: false
      })
    )
  }

  const acct = getAccountSummary(readSessionState())
  if (
    (expected.expectedUserMri !== undefined || expected.expectedTenantId !== undefined) &&
    !acct
  ) {
    return err(
      createError('AUTH_REQUIRED', 'Bridge authenticated account missing before dispatch', {
        retryable: false
      })
    )
  }
  if (expected.expectedUserMri && acct) {
    const liveMri = (acct.userMri || '').trim().toLowerCase()
    const expMri = expected.expectedUserMri.trim().toLowerCase()
    if (!liveMri || liveMri !== expMri) {
      return err(
        createError('AUTH_REQUIRED', 'Bridge authenticated user changed before dispatch', {
          retryable: false
        })
      )
    }
  }
  if (expected.expectedTenantId && acct) {
    const liveTid = (acct.tenantId || '').trim()
    const expTid = expected.expectedTenantId.trim()
    if (!liveTid || liveTid !== expTid) {
      return err(
        createError('AUTH_REQUIRED', 'Bridge authenticated tenant changed before dispatch', {
          retryable: false
        })
      )
    }
  }
  return ok(undefined)
}

const DEFAULT_REGION = 'amer'
let cachedRegionConfig: RegionConfig | null | undefined = undefined
let cachedTenantId: string | null | undefined = undefined
let graphUnavailable: { until: number; error: BridgeError } | undefined
let graphPending: Promise<Result<string, BridgeError>> | undefined

export function clearRegionCache(): void {
  cachedRegionConfig = undefined
  cachedTenantId = undefined
}

setSessionUpdatedHook(() => {
  clearRegionCache()
  graphUnavailable = undefined
  retryPushChannel()
})

export function getRegionConfig(): RegionConfig | null {
  if (cachedRegionConfig === undefined) {
    cachedRegionConfig = extractRegionConfig()
  }
  return cachedRegionConfig
}

export function getRegion(): string {
  return getRegionConfig()?.region ?? DEFAULT_REGION
}

export function getTeamsBaseUrl(): string {
  return getRegionConfig()?.teamsBaseUrl ?? DEFAULT_TEAMS_BASE_URL
}

export function getCsaRegion(): string {
  return getRegionConfig()?.csaRegion ?? getRegion()
}

export function getApiConfig(): { region: string; csaRegion: string; baseUrl: string } {
  return {
    region: getRegion(),
    csaRegion: getCsaRegion(),
    baseUrl: getTeamsBaseUrl()
  }
}

export function getTenantId(): string | null {
  if (cachedTenantId !== undefined) return cachedTenantId
  const tid = getUserProfile()?.tenantId ?? null
  cachedTenantId = tid
  return tid
}

function checkSessionPresent(): Result<void, BridgeError> {
  const authState = getAuthState()
  if (authState === 'REAUTH_REQUIRED') {
    return err(
      createError('REAUTH_REQUIRED', 'Teams session requires interactive re-authentication.')
    )
  }
  if (!readSessionState()) {
    return err(createError('AUTH_REQUIRED', 'No Teams session; sign-in required.'))
  }
  return ok(undefined)
}

export async function requireSubstrateTokenAsync(): Promise<Result<string, BridgeError>> {
  const present = checkSessionPresent()
  if (!present.ok) return present

  const current = extractSubstrateToken()
  if (!current || current.expiryMs - Date.now() < TOKEN_REFRESH_THRESHOLD_MS) {
    const res = await refreshCoreTokens()
    if (!res.ok && (!current || current.expiryMs <= Date.now())) {
      return res
    }
  }
  const token = getValidSubstrateToken()
  if (!token) {
    return err(createError('AUTH_EXPIRED', 'No valid Substrate token is available.'))
  }
  return ok(token)
}

export async function requireGraphTokenAsync(): Promise<Result<string, BridgeError>> {
  const present = checkSessionPresent()
  if (!present.ok) return present

  const current = extractGraphToken()
  if (current && current.expiryMs - Date.now() >= TOKEN_REFRESH_THRESHOLD_MS) {
    return ok(current.token)
  }
  if (graphUnavailable && Date.now() < graphUnavailable.until) {
    return current ? ok(current.token) : err(graphUnavailable.error)
  }
  if (!graphPending) {
    graphPending = refreshGraphToken()
      .then((result) => {
        if (!result.ok && result.error.code === 'FORBIDDEN') {
          graphUnavailable = { until: Date.now() + GRAPH_UNAVAILABLE_TTL_MS, error: result.error }
        }
        return result
      })
      .finally(() => {
        graphPending = undefined
      })
  }
  const result = await graphPending
  if (!result.ok && current && current.expiryMs > Date.now()) {
    return ok(current.token)
  }
  return result
}

export function requireMessageAuth(): Result<MessageAuth, BridgeError> {
  const present = checkSessionPresent()
  if (!present.ok) return present
  const auth = extractMessageAuth()
  if (!auth) {
    return err(createError('AUTH_REQUIRED', 'Teams messaging credentials are missing or invalid.'))
  }
  return ok(auth)
}

export function requireMessageAuthWithConfig(): Result<
  { auth: MessageAuth; region: string; baseUrl: string },
  BridgeError
> {
  const authResult = requireMessageAuth()
  if (!authResult.ok) return authResult
  const { region, baseUrl } = getApiConfig()
  return ok({ auth: authResult.value, region, baseUrl })
}

export function requireCsaAuth(): Result<{ auth: MessageAuth; csaToken: string }, BridgeError> {
  const present = checkSessionPresent()
  if (!present.ok) return present
  const auth = extractMessageAuth()
  const csaToken = extractCsaToken()
  if (!auth?.skypeToken || !csaToken) {
    return err(
      createError(
        'AUTH_REQUIRED',
        auth
          ? 'The CSA token required for teams/favorites is missing or expired.'
          : 'Teams messaging credentials are missing or invalid.'
      )
    )
  }
  return ok({ auth, csaToken })
}

export function requireSkypeSpacesAuth(): Result<
  { skypeToken: string; spacesToken: string },
  BridgeError
> {
  const present = checkSessionPresent()
  if (!present.ok) return present
  const auth = extractMessageAuth()
  const spacesToken = extractSkypeSpacesToken()
  if (!auth?.skypeToken || !spacesToken) {
    return err(
      createError(
        'AUTH_REQUIRED',
        auth ? 'Skype Spaces token is missing or expired.' : 'Teams messaging credentials missing.'
      )
    )
  }
  return ok({ skypeToken: auth.skypeToken, spacesToken })
}

export function requireSkypeSpacesAuthWithConfig(): Result<
  { skypeToken: string; spacesToken: string; regionConfig: RegionConfig },
  BridgeError
> {
  const authResult = requireSkypeSpacesAuth()
  if (!authResult.ok) return authResult
  const regionConfig = getRegionConfig()
  if (!regionConfig) {
    return err(createError('AUTH_REQUIRED', 'Could not determine Teams region from session.'))
  }
  return ok({ ...authResult.value, regionConfig })
}

export function handleSubstrateError<T>(response: Result<T, BridgeError>): Result<T, BridgeError> {
  if (!response.ok && response.error.code === 'AUTH_EXPIRED') {
    clearTokenCache()
  }
  return response
}
