import type { BridgeErrorCode } from '@shared/teamsBridgeContract'

export type { BridgeErrorCode }

export interface BridgeError {
  code: BridgeErrorCode
  message: string
  retryable: boolean
  retryAfterMs?: number
}

export function createError(
  code: BridgeErrorCode,
  message: string,
  options: { retryable?: boolean; retryAfterMs?: number } = {}
): BridgeError {
  return {
    code,
    message,
    retryable: options.retryable ?? isRetryableByDefault(code),
    ...(options.retryAfterMs !== undefined ? { retryAfterMs: options.retryAfterMs } : {})
  }
}

export function isRetryableByDefault(code: BridgeErrorCode): boolean {
  switch (code) {
    case 'THROTTLED':
    case 'CIRCUIT_OPEN':
    case 'TIMEOUT':
    case 'NETWORK_ERROR':
    case 'UPSTREAM_ERROR':
      return true
    default:
      return false
  }
}

/**
 * Classifies an HTTP status code into a BridgeErrorCode (P0 #2).
 * - 403 -> FORBIDDEN (never triggers auth refresh or re-login)
 * - 401 -> AUTH_EXPIRED
 * - 429 / 503 -> THROTTLED
 */
export function classifyHttpError(status: number, message?: string): BridgeErrorCode {
  switch (status) {
    case 401:
      return 'AUTH_EXPIRED'
    case 403:
      return 'FORBIDDEN'
    case 404:
      return 'NOT_FOUND'
    case 429:
    case 503:
      return 'THROTTLED'
    case 400:
    case 422:
      return 'INVALID_INPUT'
    case 504:
      return 'TIMEOUT'
    default:
      if (status >= 500) return 'UPSTREAM_ERROR'
      if (message?.toLowerCase().includes('timeout')) return 'TIMEOUT'
      if (message?.includes('ECONNRESET') || message?.includes('ETIMEDOUT') || message?.includes('ENOTFOUND')) {
        return 'NETWORK_ERROR'
      }
      return 'UPSTREAM_ERROR'
  }
}

export function httpStatusForErrorCode(code: BridgeErrorCode): number {
  switch (code) {
    case 'AUTH_REQUIRED':
    case 'AUTH_EXPIRED':
    case 'REAUTH_REQUIRED':
      return 401
    case 'FORBIDDEN':
    case 'HOST_NOT_ALLOWED':
      return 403
    case 'NOT_FOUND':
      return 404
    case 'INVALID_INPUT':
      return 400
    case 'THROTTLED':
      return 429
    case 'CIRCUIT_OPEN':
    case 'SYNC_PAUSED':
      return 503
    case 'TIMEOUT':
      return 504
    case 'NETWORK_ERROR':
    case 'UPSTREAM_ERROR':
      return 502
    case 'BROWSER_ERROR':
    case 'KEY_UNAVAILABLE':
    default:
      return 500
  }
}

export function extractRetryAfter(headers: Headers, nowMs: number = Date.now()): number | undefined {
  const raw = headers.get('Retry-After') ?? headers.get('retry-after')
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number.parseInt(trimmed, 10)
    return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined
  }
  const dateMs = Date.parse(trimmed)
  if (!Number.isFinite(dateMs)) return undefined
  return Math.max(0, dateMs - nowMs)
}
