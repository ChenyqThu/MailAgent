// Shared contracts for the Node Teams Bridge (`teams-bridge`) and Electron main/preload/renderer IPC.
// Leaf module with zero Electron runtime imports so main, preload, renderer, and bridge can import types/constants cleanly.

export const DEFAULT_TEAMS_BRIDGE_PORT = 18790
export const TEAMS_BRIDGE_HOST = '127.0.0.1'
export const TEAMS_DEFAULT_AUTH_MAX_AGE_DAYS = 30

/** Electron isolated Chromium session partition for Teams auth (Scheme A). NEVER shares `persist:mailagent-browser`. */
export const TEAMS_AUTH_PARTITION = 'persist:teams-auth'

export const TEAMS_DATA_DIR_NAME = 'teams'
export const TEAMS_MASTER_KEY_FILENAME = 'master.key.enc'
export const TEAMS_SESSION_STATE_FILENAME = 'session-state.enc'
export const TEAMS_DEV_TOKEN_FILENAME = 'bridge.dev.token'
export const TEAMS_CONFIG_FILENAME = 'bridge-config.json'

export type TeamsAuthScheme = 'electron-partition' | 'playwright-core'

export type TeamsAuthState = 'AUTH_REQUIRED' | 'OK' | 'REAUTH_REQUIRED'

export type TeamsCircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN'

export type BridgeErrorCode =
  | 'AUTH_REQUIRED'
  | 'AUTH_EXPIRED'
  | 'REAUTH_REQUIRED'
  | 'FORBIDDEN'
  | 'THROTTLED'
  | 'CIRCUIT_OPEN'
  | 'SYNC_PAUSED'
  | 'NOT_FOUND'
  | 'INVALID_INPUT'
  | 'HOST_NOT_ALLOWED'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'UPSTREAM_ERROR'
  | 'BROWSER_ERROR'
  | 'KEY_UNAVAILABLE'

export interface BridgeErrorPayload {
  code: BridgeErrorCode
  message: string
  retryable: boolean
  retryAfterMs?: number
}

export interface TeamsAccountSummary {
  tenantId: string | null
  userMri: string | null
  email: string | null
  displayName: string | null
  region: string | null
  teamsBaseUrl: string | null
}

export interface TeamsBridgeCapabilities {
  messaging: boolean
  calendar: boolean
  substrate: boolean
  graph: boolean
}

export interface TeamsBridgeHealth {
  status: 'ok'
  authState: TeamsAuthState
  syncPaused: boolean
  sessionGeneration?: number
  circuitState: TeamsCircuitState
  circuitResetAtMs: number | null
  account: TeamsAccountSummary | null
  lastRefreshAtMs: number | null
  nextProactiveRefreshAtMs: number | null
  interactiveAuthAtMs?: number | null
  authExpiresAtMs?: number | null
  authDaysLeft?: number | null
  scheme: TeamsAuthScheme
  queueDepth: {
    p0: number
    p1: number
    p2: number
  }
}

export interface TeamsAuthStatusResponse {
  hasSession: boolean
  authState: TeamsAuthState
  capabilities: TeamsBridgeCapabilities
  legacyDirExists: boolean
  account: TeamsAccountSummary | null
  lastRefreshAtMs: number | null
  refreshTokenIssuedAtMs: number | null
  nextProactiveRefreshAtMs: number | null
  interactiveAuthAtMs?: number | null
  authExpiresAtMs?: number | null
  authDaysLeft?: number | null
  expiresAtMs: {
    skypeToken: number | null
    substrateToken: number | null
    skypeSpacesToken: number | null
    graphToken: number | null
  }
}

export interface TeamsCleanupLegacyResult {
  removed: boolean
  path: string
}

export interface TeamsIpcStatus {
  enabled: boolean
  running: boolean
  connected: boolean
  hasSession: boolean
  authState: TeamsAuthState
  syncPaused: boolean
  circuitState: TeamsCircuitState
  circuitResetAtMs: number | null
  account: TeamsAccountSummary | null
  capabilities: TeamsBridgeCapabilities
  lastRefreshAtMs: number | null
  nextProactiveRefreshAtMs: number | null
  interactiveAuthAtMs?: number | null
  authExpiresAtMs?: number | null
  authDaysLeft?: number | null
  scheme: TeamsAuthScheme
  legacyDirExists: boolean
  bridgePort: number
  error?: { code: BridgeErrorCode | string; message: string } | null
}

export type TeamsIpcActionResult<T = TeamsIpcStatus> =
  | { ok: true; data: T }
  | {
      ok: false
      error: {
        code: BridgeErrorCode | string
        message: string
        retryable?: boolean
      }
    }

export interface TeamsPreloadApi {
  status(): Promise<TeamsIpcStatus>
  login(): Promise<TeamsIpcActionResult<TeamsIpcStatus>>
  logout(): Promise<TeamsIpcActionResult<TeamsIpcStatus>>
  pause(): Promise<TeamsIpcActionResult<TeamsIpcStatus>>
  resume(): Promise<TeamsIpcActionResult<TeamsIpcStatus>>
  cleanupLegacy(): Promise<TeamsIpcActionResult<TeamsCleanupLegacyResult>>
  setEnabled(enabled: boolean): Promise<TeamsIpcActionResult<TeamsIpcStatus>>
  onStatusChanged(handler: (status: TeamsIpcStatus) => void): () => void
}

export interface SerializedCookie {
  name: string
  value: string
  domain: string
  path: string
  expires: number
  httpOnly: boolean
  secure: boolean
  sameSite?: 'Strict' | 'Lax' | 'None'
}

export interface TeamsStorageOrigin {
  origin: string
  localStorage: Array<{ name: string; value: string }>
}

export interface TeamsAuthBrowserResult {
  cookies: SerializedCookie[]
  origins: TeamsStorageOrigin[]
  userAgent: string
}

export interface TeamsSessionState {
  cookies: SerializedCookie[]
  origins: TeamsStorageOrigin[]
  userAgent?: string
  refreshTokenIssuedAtMs?: number
  interactiveAuthAtMs?: number
  lastCoreRefreshAtMs?: number
  lastGraphRefreshAtMs?: number
  browserProfile?: string
}

export interface TeamsAuthBrowser {
  readonly scheme: TeamsAuthScheme
  interactiveLogin(opts: { timeoutMs: number }): Promise<TeamsAuthBrowserResult>
  silentRefresh(opts: {
    currentState: TeamsSessionState | null
    timeoutMs: number
  }): Promise<TeamsAuthBrowserResult>
  clearProfile(): Promise<void>
}

/** Messages sent from Electron main -> Teams Bridge utilityProcess over MessagePort / postMessage. */
export type MainToBridgeMessage =
  | {
      type: 'init-secrets'
      masterKeyHex: string
      localApiToken: string
      userAgent?: string
    }
  | {
      type: 'apply-browser-session'
      requestId: string
      result: TeamsAuthBrowserResult
    }
  | {
      type: 'browser-auth-result'
      requestId: string
      ok: true
      result: TeamsAuthBrowserResult
    }
  | {
      type: 'browser-auth-result'
      requestId: string
      ok: false
      code: BridgeErrorCode
      message: string
    }
  | {
      type: 'browser-clear-result'
      requestId: string
      ok: boolean
      code?: BridgeErrorCode
      message?: string
    }
  | {
      type: 'shutdown'
    }

/** Messages sent from Teams Bridge utilityProcess -> Electron main over parentPort. */
export type BridgeToMainMessage =
  | {
      type: 'ready'
      port: number
    }
  | {
      type: 'request-silent-refresh'
      requestId: string
      currentState: TeamsSessionState | null
      timeoutMs: number
    }
  | {
      type: 'request-interactive-login'
      requestId: string
      timeoutMs: number
    }
  | {
      type: 'request-clear-browser-profile'
      requestId: string
    }
  | {
      type: 'auth-state-changed'
      authState: TeamsAuthState
      reason?: string
    }
