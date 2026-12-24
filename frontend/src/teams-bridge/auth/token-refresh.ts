/**
 * Token refresh orchestrator + 20-hour proactive refresh timer (P0 #7).
 *
 * - Serializes all HTTP and browser-based refreshes.
 * - Graph `invalid_grant` / `REAUTH_REQUIRED`: runs 1 serialized core refresh first,
 *   then retries Graph exchange once before reporting failure.
 * - Proactive timer (15m tick): triggers HTTP refresh when core age >= 20h, and
 *   invokes silent browser refresh when refreshTokenIssuedAtMs >= 20h or HTTP refresh
 *   fails with invalid_grant / interaction_required. The same tick repairs a session that
 *   lacks the message cookies, and reports REAUTH_REQUIRED when it cannot.
 */
import {
  TEAMS_DEFAULT_AUTH_MAX_AGE_DAYS,
  type TeamsAuthBrowserResult,
  type TeamsAuthState,
  type TeamsSessionState
} from '@shared/teamsBridgeContract'

import { PROACTIVE_REFRESH_AGE_MS, PROACTIVE_TIMER_INTERVAL_MS, SILENT_REFRESH_TIMEOUT_MS } from '../constants'
import { createError, type BridgeError } from '../types/errors'
import { err, ok, type Result } from '../types/result'
import { setBridgeUserAgent } from '../utils/api-config'
import * as log from '../utils/logger'
import { decryptStorageState } from './msal-cache-crypto'
import {
  clearSessionState,
  clearTokenCache,
  getSessionGeneration,
  incrementSessionGeneration,
  readSessionState,
  saveSessionState
} from './session-store'
import {
  extractGraphToken,
  extractMessageAuth,
  extractSubstrateToken,
  getValidGraphToken
} from './token-extractor'
import { fetchPushAccessToken, isRefreshTokenExpired, refreshTokensViaHttp } from './token-refresh-http'

export type SilentBrowserRefreshFn = (
  currentState: TeamsSessionState | null,
  timeoutMs: number
) => Promise<Result<TeamsAuthBrowserResult, BridgeError>>

export type AuthStateListener = (state: TeamsAuthState, reason?: string) => void

let refreshQueue: Promise<unknown> = Promise.resolve()
let inFlightCoreRefresh: Promise<Result<void, BridgeError>> | undefined
let currentAuthState: TeamsAuthState = 'AUTH_REQUIRED'
let silentBrowserRefreshFn: SilentBrowserRefreshFn | null = null
let onAuthStateChange: AuthStateListener | null = null
let onSessionUpdated: (() => void) | null = null
let proactiveTimer: NodeJS.Timeout | null = null

export function setSilentBrowserRefreshHandler(fn: SilentBrowserRefreshFn | null): void {
  silentBrowserRefreshFn = fn
}

export function setAuthStateListener(listener: AuthStateListener | null): void {
  onAuthStateChange = listener
}

export function setSessionUpdatedHook(hook: (() => void) | null): void {
  onSessionUpdated = hook
}

export function getAuthState(): TeamsAuthState {
  if (!readSessionState()) {
    return currentAuthState === 'REAUTH_REQUIRED' ? 'REAUTH_REQUIRED' : 'AUTH_REQUIRED'
  }
  return currentAuthState
}

export function setAuthState(next: TeamsAuthState, reason?: string): void {
  if (currentAuthState !== next) {
    currentAuthState = next
    if (next === 'REAUTH_REQUIRED') log.warn('token-refresh', `Sign-in required: ${reason ?? ''}`)
    onAuthStateChange?.(next, reason)
  } else {
    currentAuthState = next
  }
}

export function syncAuthStateFromSession(): TeamsAuthState {
  const session = readSessionState()
  if (!session) {
    setAuthState('AUTH_REQUIRED')
  } else if (currentAuthState === 'AUTH_REQUIRED') {
    setAuthState('OK')
  }
  return currentAuthState
}

function serializeRefresh<T>(fn: () => Promise<T>): Promise<T> {
  const pending = refreshQueue.then(fn, fn)
  refreshQueue = pending.then(
    () => undefined,
    () => undefined
  )
  return pending
}

export async function applyBrowserSessionResult(
  browserResult: TeamsAuthBrowserResult,
  opts: { interactive?: boolean; expectedGeneration?: number } = {}
): Promise<Result<TeamsSessionState, BridgeError>> {
  if (opts.expectedGeneration !== undefined && getSessionGeneration() !== opts.expectedGeneration) {
    return err(createError('AUTH_REQUIRED', 'Session cleared during refresh', { retryable: false }))
  }
  const now = Date.now()
  const existing = readSessionState()
  if (browserResult.userAgent) {
    setBridgeUserAgent(browserResult.userAgent)
  }
  const interactiveAuthAtMs =
    opts.interactive === true
      ? now
      : (existing?.interactiveAuthAtMs ?? existing?.refreshTokenIssuedAtMs ?? now)
  const nextState: TeamsSessionState = {
    cookies: browserResult.cookies,
    origins: browserResult.origins,
    userAgent: browserResult.userAgent,
    refreshTokenIssuedAtMs: now,
    interactiveAuthAtMs,
    lastCoreRefreshAtMs: now
  }
  decryptStorageState(nextState)
  if (!extractSubstrateToken(nextState)) {
    return err(
      createError('BROWSER_ERROR', 'Browser sign-in did not yield a valid Substrate token.')
    )
  }
  const saved = await saveSessionState(nextState, opts.expectedGeneration)
  if (!saved || (opts.expectedGeneration !== undefined && getSessionGeneration() !== opts.expectedGeneration)) {
    return err(createError('AUTH_REQUIRED', 'Session cleared during refresh', { retryable: false }))
  }
  clearTokenCache()
  // The Teams page sets its message cookies after its tokens, so a capture can miss them.
  if (!extractMessageAuth()) {
    const completed = await refreshTokensViaHttp('core')
    if (
      opts.expectedGeneration !== undefined &&
      getSessionGeneration() !== opts.expectedGeneration
    ) {
      return err(
        createError('AUTH_REQUIRED', 'Session cleared during refresh', { retryable: false })
      )
    }
    if (!completed.ok) {
      log.warn(
        'token-refresh',
        `Browser session has no message cookies and HTTP refresh failed: ${completed.error.message}`
      )
    }
  }
  onSessionUpdated?.()
  setAuthState('OK')
  return ok(readSessionState() ?? nextState)
}

async function runSilentBrowserRefresh(startGen: number): Promise<Result<void, BridgeError>> {
  if (getSessionGeneration() !== startGen) {
    return err(createError('AUTH_REQUIRED', 'Session cleared during silent refresh', { retryable: false }))
  }
  if (!silentBrowserRefreshFn) {
    return err(
      createError(
        'REAUTH_REQUIRED',
        'Browser silent refresh handler is unavailable; interactive re-login required.',
        { retryable: false }
      )
    )
  }
  const current = readSessionState()
  const res = await silentBrowserRefreshFn(current, SILENT_REFRESH_TIMEOUT_MS)
  if (getSessionGeneration() !== startGen) {
    return err(createError('AUTH_REQUIRED', 'Session cleared during silent refresh', { retryable: false }))
  }
  if (!res.ok) {
    if (res.error.code === 'REAUTH_REQUIRED' || res.error.code === 'AUTH_EXPIRED') {
      setAuthState('REAUTH_REQUIRED', res.error.message)
      return err(createError('REAUTH_REQUIRED', res.error.message, { retryable: false }))
    }
    return res
  }
  const applied = await applyBrowserSessionResult(res.value, {
    interactive: false,
    expectedGeneration: startGen
  })
  if (!applied.ok) return applied
  return ok(undefined)
}

async function refreshCoreTokensInternal(opts: { forceBrowser?: boolean } = {}): Promise<Result<void, BridgeError>> {
  const startGen = getSessionGeneration()
  const session = readSessionState()
  if (!session) {
    setAuthState('AUTH_REQUIRED')
    return err(createError('AUTH_REQUIRED', 'No session state available; sign-in required.'))
  }

  const refreshTokenAgeMs = session.refreshTokenIssuedAtMs
    ? Date.now() - session.refreshTokenIssuedAtMs
    : 0
  const shouldPreferBrowser =
    opts.forceBrowser === true || refreshTokenAgeMs >= PROACTIVE_REFRESH_AGE_MS

  if (!shouldPreferBrowser) {
    const httpResult = await refreshTokensViaHttp('core')
    if (getSessionGeneration() !== startGen) {
      return err(createError('AUTH_REQUIRED', 'Session cleared during core refresh', { retryable: false }))
    }
    if (httpResult.ok && extractSubstrateToken()) {
      onSessionUpdated?.()
      setAuthState('OK')
      return ok(undefined)
    }
    const reason = httpResult.ok ? 'missing substrate token after HTTP refresh' : httpResult.error.message
    log.warn('token-refresh', `HTTP refresh failed, attempting silent browser refresh: ${reason}`)
  }

  if (getSessionGeneration() !== startGen) {
    return err(createError('AUTH_REQUIRED', 'Session cleared during core refresh', { retryable: false }))
  }
  const browserResult = await runSilentBrowserRefresh(startGen)
  if (browserResult.ok) {
    return ok(undefined)
  }
  return browserResult
}

/**
 * Serializes and coalesces core credential refresh (HTTP first, then silent browser fallback).
 */
export function refreshCoreTokens(opts: { forceBrowser?: boolean } = {}): Promise<Result<void, BridgeError>> {
  if (!inFlightCoreRefresh) {
    inFlightCoreRefresh = serializeRefresh(() => refreshCoreTokensInternal(opts)).finally(() => {
      inFlightCoreRefresh = undefined
    })
  }
  return inFlightCoreRefresh
}

/**
 * Acquires/refreshes Microsoft Graph token on demand (P0 #7).
 * If Graph HTTP exchange returns invalid_grant / REAUTH_REQUIRED / AUTH_EXPIRED,
 * executes 1 serialized core refresh first, then retries Graph HTTP exchange once.
 */
export function refreshGraphToken(): Promise<Result<string, BridgeError>> {
  return serializeRefresh(async () => {
    const startGen = getSessionGeneration()
    const first = await refreshTokensViaHttp('graph')
    if (getSessionGeneration() !== startGen) {
      return err(createError('AUTH_REQUIRED', 'Session cleared during Graph refresh', { retryable: false }))
    }
    if (first.ok) {
      const token = getValidGraphToken()
      return token
        ? ok(token)
        : err(createError('UPSTREAM_ERROR', 'Graph token exchange returned no valid token'))
    }

    if (first.error.code === 'FORBIDDEN') {
      return first
    }

    if (first.error.code === 'REAUTH_REQUIRED' || first.error.code === 'AUTH_EXPIRED') {
      log.warn('token-refresh', 'Graph refresh hit invalid_grant/auth_expired; running 1 core refresh first')
      const coreRes = await refreshCoreTokensInternal()
      if (!coreRes.ok) {
        return coreRes
      }
      if (getSessionGeneration() !== startGen) {
        return err(createError('AUTH_REQUIRED', 'Session cleared during Graph refresh', { retryable: false }))
      }
      const retry = await refreshTokensViaHttp('graph')
      if (getSessionGeneration() !== startGen) {
        return err(createError('AUTH_REQUIRED', 'Session cleared during Graph refresh', { retryable: false }))
      }
      if (!retry.ok) {
        return retry
      }
      const token = getValidGraphToken()
      return token
        ? ok(token)
        : err(createError('UPSTREAM_ERROR', 'Graph token exchange returned no valid token after core refresh'))
    }

    return first
  })
}

/**
 * Waits for queued refreshes so it uses the latest stored refresh token, but does not join the
 * queue: a slow push token request must not delay the refresh that polling depends on.
 */
export async function acquirePushToken(
  isPaused: () => boolean
): Promise<Result<string, BridgeError>> {
  const fetchUnlessPaused = (): Promise<Result<string, BridgeError>> =>
    isPaused()
      ? Promise.resolve(err(createError('SYNC_PAUSED', 'Teams sync is paused')))
      : fetchPushAccessToken()

  await refreshQueue
  const first = await fetchUnlessPaused()
  if (first.ok || !isRefreshTokenExpired(first.error)) return first

  // Polling renews the session only once its access tokens run out, up to 90 min later.
  log.info('token-refresh', 'Sign-in token expired; renewing the session for the push channel')
  const renewed = await refreshCoreTokens({ forceBrowser: true }).catch((error: unknown) =>
    err(createError('BROWSER_ERROR', `Session renewal failed: ${String(error)}`))
  )
  return renewed.ok ? fetchUnlessPaused() : renewed
}

/**
 * Increments sessionGeneration FIRST, clears coalesced refresh state, and wipes session state.
 * Propagates disk unlink failures cleanly.
 */
export async function logoutSession(): Promise<void> {
  incrementSessionGeneration()
  inFlightCoreRefresh = undefined
  setAuthState('AUTH_REQUIRED')
  await clearSessionState()
}

/**
 * Single proactive refresh tick (runs every 15m when enabled, unpaused, and authenticated).
 */
export async function runProactiveRefreshTick(deps: {
  isPaused: () => boolean
  nowFn?: () => number
  refreshAgeMs?: number
}): Promise<{ ran: boolean; reason: string }> {
  if (deps.isPaused()) {
    return { ran: false, reason: 'sync_paused' }
  }
  const authState = getAuthState()
  if (authState === 'AUTH_REQUIRED' || authState === 'REAUTH_REQUIRED') {
    return { ran: false, reason: `auth_state_${authState}` }
  }
  const session = readSessionState()
  if (!session) {
    return { ran: false, reason: 'no_session' }
  }

  const now = (deps.nowFn ?? Date.now)()
  const threshold = deps.refreshAgeMs ?? PROACTIVE_REFRESH_AGE_MS
  const coreAge = session.lastCoreRefreshAtMs ? now - session.lastCoreRefreshAtMs : threshold
  const rtAge = session.refreshTokenIssuedAtMs ? now - session.refreshTokenIssuedAtMs : 0

  if (coreAge < threshold && rtAge < threshold && extractMessageAuth(session)) {
    return { ran: false, reason: 'fresh' }
  }

  const hadGraph = Boolean(extractGraphToken(session) || session.lastGraphRefreshAtMs)
  const coreRes = await refreshCoreTokens({ forceBrowser: rtAge >= threshold })
  if (!coreRes.ok) {
    return { ran: true, reason: `core_failed:${coreRes.error.code}` }
  }
  // Every sync call needs these cookies, and none of them can trigger a refresh without them.
  if (!extractMessageAuth()) {
    setAuthState('REAUTH_REQUIRED', 'Teams message credentials could not be restored')
    return { ran: true, reason: 'messaging_unavailable' }
  }

  if (hadGraph) {
    await refreshGraphToken().catch(() => undefined)
  }
  return { ran: true, reason: 'refreshed' }
}

export function startProactiveRefreshTimer(deps: {
  isPaused: () => boolean
  intervalMs?: number
}): void {
  stopProactiveRefreshTimer()
  const interval = deps.intervalMs ?? PROACTIVE_TIMER_INTERVAL_MS
  proactiveTimer = setInterval(() => {
    void runProactiveRefreshTick({ isPaused: deps.isPaused }).catch((errVal) => {
      log.warn(
        'token-refresh',
        `Proactive refresh tick error: ${errVal instanceof Error ? errVal.message : String(errVal)}`
      )
    })
  }, interval)
  if (typeof proactiveTimer.unref === 'function') {
    proactiveTimer.unref()
  }
}

export function stopProactiveRefreshTimer(): void {
  if (proactiveTimer) {
    clearInterval(proactiveTimer)
    proactiveTimer = null
  }
}

export function getNextProactiveRefreshAtMs(state?: TeamsSessionState | null): number | null {
  const session = state ?? readSessionState()
  if (!session) return null
  const base = Math.min(
    session.lastCoreRefreshAtMs ?? Number.MAX_SAFE_INTEGER,
    session.refreshTokenIssuedAtMs ?? Number.MAX_SAFE_INTEGER
  )
  if (!Number.isFinite(base) || base === Number.MAX_SAFE_INTEGER) return null
  return base + PROACTIVE_REFRESH_AGE_MS
}

export function computeInteractiveAuthExpiry(
  state?: TeamsSessionState | null,
  nowMs: number = Date.now(),
  maxAgeDays: number = TEAMS_DEFAULT_AUTH_MAX_AGE_DAYS
): {
  interactiveAuthAtMs: number | null
  authExpiresAtMs: number | null
  authDaysLeft: number | null
} {
  const session = state === undefined ? readSessionState() : state
  if (!session) {
    return { interactiveAuthAtMs: null, authExpiresAtMs: null, authDaysLeft: null }
  }
  const interactiveAuthAtMs = session.interactiveAuthAtMs ?? session.refreshTokenIssuedAtMs ?? null
  if (interactiveAuthAtMs === null || !Number.isFinite(interactiveAuthAtMs)) {
    return { interactiveAuthAtMs: null, authExpiresAtMs: null, authDaysLeft: null }
  }
  const msPerDay = 86_400_000
  const authExpiresAtMs = interactiveAuthAtMs + maxAgeDays * msPerDay
  const authDaysLeft = Math.round(((authExpiresAtMs - nowMs) / msPerDay) * 100) / 100
  return { interactiveAuthAtMs, authExpiresAtMs, authDaysLeft }
}

export function _resetTokenRefreshForTests(): void {
  stopProactiveRefreshTimer()
  refreshQueue = Promise.resolve()
  inFlightCoreRefresh = undefined
  currentAuthState = 'AUTH_REQUIRED'
  silentBrowserRefreshFn = null
  onAuthStateChange = null
  onSessionUpdated = null
}
