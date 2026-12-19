/**
 * Rewritten Outbound HTTP Scheduler, Rate Limiter, Circuit Breaker & Credential Host Allowlist
 * (P0 #3 & P0 #4, M0 S1/S3/S4/S5).
 *
 * Invariants:
 * 1. Fixed HTTPS credential host allowlist (no IP literals, no userinfo, redirect: 'manual').
 * 2. ZERO automatic retry on POST/PUT/PATCH/DELETE (M0 S3 proved chatsvc does not dedup clientmessageid).
 * 3. Strict Retry-After enforcement + exponential backoff with jitter capped at 15m on GET.
 * 4. 3 priority lanes: P0_INTERACTIVE > P1_DELTA > P2_BACKFILL.
 * 5. Global token bucket: 0.5 req/s (30 req/min), burst 5, maxConcurrent=2 (1 reserved for P0),
 *    P2 backfill secondary limiter 0.2 req/s (1 req / 5s) yielding to P0/P1.
 * 6. Circuit breaker: 3 consecutive 429/503 responses -> OPEN for 15 minutes; HALF_OPEN allows 1 P1 probe.
 * 7. 403 -> FORBIDDEN (zero auth action); 401 -> at most 1 serialized refresh + 1 retry on GET only.
 */
import { isIP } from 'node:net'

import type { TeamsCircuitState } from '@shared/teamsBridgeContract'

import {
  ALLOWED_CREDENTIAL_EXACT_HOSTS,
  ALLOWED_CREDENTIAL_HOST_SUFFIXES,
  CIRCUIT_BREAKER_OPEN_MS,
  CIRCUIT_BREAKER_THRESHOLD,
  MAX_BACKOFF_CAP_MS,
  SCHEDULER_BURST_CAPACITY,
  SCHEDULER_MAX_CONCURRENT,
  SCHEDULER_P2_BURST_CAPACITY,
  SCHEDULER_P2_REFILL_RATE_PER_SEC,
  SCHEDULER_REFILL_RATE_PER_SEC
} from '../constants'
import { classifyHttpError, createError, extractRetryAfter, type BridgeError } from '../types/errors'
import { err, ok, type Result } from '../types/result'
import type { PriorityLane } from '../types/teams'
import { redactSecrets } from './logger'

export const DEFAULT_MAX_ERROR_BODY_CHARS = 512
export const DEFAULT_MAX_BUFFER_BYTES = 25 * 1024 * 1024

export async function readBoundedErrorText(
  response: Response,
  maxChars: number = DEFAULT_MAX_ERROR_BODY_CHARS
): Promise<string> {
  let raw = ''
  if (!response.body) {
    raw = await response.text().catch(() => '')
  } else {
    const reader = response.body.getReader()
    const maxBytes = Math.max(maxChars * 4, 2048)
    const chunks: Buffer[] = []
    let total = 0
    try {
      while (total < maxBytes) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        const remaining = maxBytes - total
        const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value
        chunks.push(Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength))
        total += slice.byteLength
        if (value.byteLength >= remaining) {
          await reader.cancel('error body cap reached').catch(() => undefined)
          break
        }
      }
      if (total >= maxBytes) {
        await reader.cancel('error body cap reached').catch(() => undefined)
      }
    } catch {
      await reader.cancel().catch(() => undefined)
    }
    raw = Buffer.concat(chunks, total).toString('utf8')
  }

  const sanitized = redactSecrets(raw).trim()
  if (sanitized.length <= maxChars) return sanitized
  return `${sanitized.slice(0, Math.max(0, maxChars - 3))}...`
}

export async function readResponseBufferWithLimit(
  response: Response,
  maxBytes: number,
  controller?: AbortController
): Promise<Result<Buffer, BridgeError>> {
  const clHeader = response.headers.get('content-length')
  if (clHeader !== null) {
    const cl = Number(clHeader.trim())
    if (Number.isFinite(cl) && cl > maxBytes) {
      await response.body?.cancel('maxBytes exceeded').catch(() => undefined)
      controller?.abort()
      return err(
        createError(
          'INVALID_INPUT',
          `Response size (${cl} bytes) exceeds maxBytes cap (${maxBytes} bytes)`,
          { retryable: false }
        )
      )
    }
  }

  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer())
    if (buf.byteLength > maxBytes) {
      return err(
        createError(
          'INVALID_INPUT',
          `Response size (${buf.byteLength} bytes) exceeds maxBytes cap (${maxBytes} bytes)`,
          { retryable: false }
        )
      )
    }
    return ok(buf)
  }

  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let totalBytes = 0

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value || value.byteLength === 0) continue
    totalBytes += value.byteLength
    if (totalBytes > maxBytes) {
      await reader.cancel('maxBytes exceeded').catch(() => undefined)
      controller?.abort()
      return err(
        createError(
          'INVALID_INPUT',
          `Streamed response exceeds maxBytes cap (${maxBytes} bytes)`,
          { retryable: false }
        )
      )
    }
    chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength))
  }

  return ok(Buffer.concat(chunks, totalBytes))
}

export interface HttpResponse<T = unknown> {
  status: number
  headers: Headers
  data: T
}

export interface HttpRequestOptions extends Omit<RequestInit, 'method' | 'redirect' | 'priority'> {
  method?: string
  priority?: PriorityLane
  timeoutMs?: number
  /** Only applies to GET; non-GET methods strictly force maxGetRetries=0. */
  maxGetRetries?: number
  /** Disable credential host allowlist ONLY for non-credentialed public URLs if explicitly set. */
  allowNonCredentialHost?: boolean
  /** Return raw ArrayBuffer/Buffer response instead of JSON/text parsing. */
  responseType?: 'auto' | 'buffer'
  /** Maximum response bytes allowed when responseType is 'buffer' (defaults to 25 MB). */
  maxResponseBytes?: number
  /** Optional header rebuilder invoked after a 401 refresh before the single GET retry. */
  rebuildHeaders?: () => HeadersInit | Promise<HeadersInit>
  /** Optional pre-dispatch guard checked inside the scheduler right before issuing fetch. */
  beforeDispatch?: () => Result<void, BridgeError>
}

export interface RawFetchOptions extends Omit<RequestInit, 'method' | 'redirect' | 'priority'> {
  method?: string
  priority?: PriorityLane
  timeoutMs?: number
  allowNonCredentialHost?: boolean
  /** When true, 3xx responses are returned as ok(Response) for manual redirect handling. */
  allowRedirectStatus?: boolean
  rebuildHeaders?: () => HeadersInit | Promise<HeadersInit>
  beforeDispatch?: () => Result<void, BridgeError>
}

export interface SchedulerConfig {
  refillRatePerSec?: number
  burstCapacity?: number
  maxConcurrent?: number
  p2RefillRatePerSec?: number
  p2BurstCapacity?: number
  circuitBreakerThreshold?: number
  circuitBreakerOpenMs?: number
  retryBaseDelayMs?: number
  hostMinSpacingMs?: Record<string, number>
  fetchFn?: typeof fetch
  nowFn?: () => number
  sleepFn?: (ms: number) => Promise<void>
  onUnauthorizedRefresh?: () => Promise<Result<void, BridgeError>>
}

interface QueuedTask<T> {
  lane: PriorityLane
  host: string
  isMutating: boolean
  run: () => Promise<Result<T, BridgeError>>
  resolve: (value: Result<T, BridgeError>) => void
}

const DEFAULT_HOST_SPACING_MS: Record<string, number> = {
  chatsvc: 0,
  csa: 0,
  mt: 0,
  substrate: 0,
  asm: 0,
  graph: 0
}

function classifyHostFamily(host: string): string {
  const lower = host.toLowerCase()
  if (lower.includes('substrate.office.com')) return 'substrate'
  if (lower.includes('graph.microsoft.com')) return 'graph'
  if (lower.includes('.asm.skype.com') || lower.includes('.asyncgw.teams.microsoft.com')) return 'asm'
  if (lower.includes('chatsvcagg')) return 'csa'
  return 'chatsvc'
}

/**
 * Validates that a URL receiving Teams credentials is strictly HTTPS,
 * contains no userinfo or IP literal, and matches the frozen M0 allowlist (P0 #4).
 */
export function assertAllowedCredentialHost(rawUrl: string): Result<URL, BridgeError> {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return err(createError('HOST_NOT_ALLOWED', `Invalid URL rejected by credential allowlist`))
  }

  if (parsed.protocol !== 'https:') {
    return err(
      createError(
        'HOST_NOT_ALLOWED',
        `Non-HTTPS scheme "${parsed.protocol}" rejected by credential host allowlist`
      )
    )
  }

  if (parsed.username !== '' || parsed.password !== '') {
    return err(
      createError('HOST_NOT_ALLOWED', 'URL userinfo (user:pass@host) rejected by credential host allowlist')
    )
  }

  const rawHost = parsed.hostname.toLowerCase()
  const bareHost = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost
  if (!bareHost || isIP(bareHost) !== 0) {
    return err(
      createError('HOST_NOT_ALLOWED', `IP literal host "${bareHost}" rejected by credential host allowlist`)
    )
  }

  if (ALLOWED_CREDENTIAL_EXACT_HOSTS.has(bareHost)) {
    return ok(parsed)
  }

  const suffixMatch = ALLOWED_CREDENTIAL_HOST_SUFFIXES.some(
    (suffix) => bareHost.endsWith(suffix) && bareHost.length > suffix.length
  )
  if (suffixMatch) {
    return ok(parsed)
  }

  return err(
    createError('HOST_NOT_ALLOWED', `Host "${bareHost}" is not in the fixed credential allowlist`)
  )
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class OutboundScheduler {
  private readonly refillRatePerMs: number
  private readonly burstCapacity: number
  private readonly maxConcurrent: number
  private readonly p2RefillRatePerMs: number
  private readonly p2BurstCapacity: number
  private readonly circuitThreshold: number
  private readonly circuitOpenMs: number
  private readonly retryBaseDelayMs: number
  private readonly hostMinSpacingMs: Record<string, number>
  private readonly fetchFn: typeof fetch
  private readonly nowFn: () => number
  private readonly sleepFn: (ms: number) => Promise<void>
  private onUnauthorizedRefresh?: () => Promise<Result<void, BridgeError>>

  private tokens: number
  private lastRefillMs: number
  private p2Tokens: number
  private lastP2RefillMs: number

  private activeP0 = 0
  private activeBg = 0 // P1 + P2 combined; capped at (maxConcurrent - 1) so 1 slot is strictly reserved for P0
  private halfOpenProbeInFlight = false

  private queues: Record<PriorityLane, Array<QueuedTask<unknown>>> = {
    P0_INTERACTIVE: [],
    P1_DELTA: [],
    P2_BACKFILL: []
  }

  private syncPaused = false
  private rateLimitedUntilMs: number | null = null
  private consecutiveThrottles = 0
  private circuitState: TeamsCircuitState = 'CLOSED'
  private circuitResetAtMs: number | null = null
  private lastHostRequestAtMs = new Map<string, number>()
  private pumpTimer: NodeJS.Timeout | null = null
  private pumping = false

  constructor(config: SchedulerConfig = {}) {
    this.refillRatePerMs = (config.refillRatePerSec ?? SCHEDULER_REFILL_RATE_PER_SEC) / 1000
    this.burstCapacity = config.burstCapacity ?? SCHEDULER_BURST_CAPACITY
    this.maxConcurrent = Math.max(2, config.maxConcurrent ?? SCHEDULER_MAX_CONCURRENT)
    this.p2RefillRatePerMs = (config.p2RefillRatePerSec ?? SCHEDULER_P2_REFILL_RATE_PER_SEC) / 1000
    this.p2BurstCapacity = config.p2BurstCapacity ?? SCHEDULER_P2_BURST_CAPACITY
    this.circuitThreshold = config.circuitBreakerThreshold ?? CIRCUIT_BREAKER_THRESHOLD
    this.circuitOpenMs = config.circuitBreakerOpenMs ?? CIRCUIT_BREAKER_OPEN_MS
    this.retryBaseDelayMs = config.retryBaseDelayMs ?? 500
    this.hostMinSpacingMs = { ...DEFAULT_HOST_SPACING_MS, ...(config.hostMinSpacingMs ?? {}) }
    this.fetchFn = config.fetchFn ?? fetch
    this.nowFn = config.nowFn ?? Date.now
    this.sleepFn = config.sleepFn ?? defaultSleep
    this.onUnauthorizedRefresh = config.onUnauthorizedRefresh

    const now = this.nowFn()
    this.tokens = this.burstCapacity
    this.lastRefillMs = now
    this.p2Tokens = this.p2BurstCapacity
    this.lastP2RefillMs = now
  }

  setUnauthorizedRefreshHandler(
    handler: (() => Promise<Result<void, BridgeError>>) | undefined
  ): void {
    this.onUnauthorizedRefresh = handler
  }

  isSyncPaused(): boolean {
    return this.syncPaused
  }

  setSyncPaused(paused: boolean): void {
    this.syncPaused = paused
    if (paused) {
      this.rejectQueuedLanes(['P1_DELTA', 'P2_BACKFILL'], 'SYNC_PAUSED', 'Teams sync is paused')
      this.rejectMutatingP0WhenPaused()
    } else {
      this.schedulePump(0)
    }
  }

  getStatus(): {
    syncPaused: boolean
    circuitState: TeamsCircuitState
    circuitResetAtMs: number | null
    rateLimitedUntilMs: number | null
    queueDepth: { p0: number; p1: number; p2: number }
    active: { p0: number; bg: number }
  } {
    this.refreshCircuitState()
    return {
      syncPaused: this.syncPaused,
      circuitState: this.circuitState,
      circuitResetAtMs: this.circuitResetAtMs,
      rateLimitedUntilMs: this.rateLimitedUntilMs,
      queueDepth: {
        p0: this.queues.P0_INTERACTIVE.length,
        p1: this.queues.P1_DELTA.length,
        p2: this.queues.P2_BACKFILL.length
      },
      active: {
        p0: this.activeP0,
        bg: this.activeBg
      }
    }
  }

  private rejectQueuedLanes(
    lanes: PriorityLane[],
    code: 'SYNC_PAUSED' | 'CIRCUIT_OPEN',
    message: string,
    retryAfterMs?: number
  ): void {
    for (const lane of lanes) {
      const drained = this.queues[lane].splice(0, this.queues[lane].length)
      for (const task of drained) {
        task.resolve(err(createError(code, message, { retryAfterMs })))
      }
    }
  }

  private rejectMutatingP0WhenPaused(): void {
    const p0Queue = this.queues.P0_INTERACTIVE
    if (p0Queue.length === 0) return
    const kept: Array<QueuedTask<unknown>> = []
    for (const task of p0Queue) {
      if (task.isMutating) {
        task.resolve(err(createError('SYNC_PAUSED', 'Teams sync is paused', { retryable: false })))
      } else {
        kept.push(task)
      }
    }
    this.queues.P0_INTERACTIVE = kept
  }

  private refreshCircuitState(): void {
    const now = this.nowFn()
    if (this.circuitState === 'OPEN' && this.circuitResetAtMs !== null && now >= this.circuitResetAtMs) {
      this.circuitState = 'HALF_OPEN'
      this.circuitResetAtMs = null
      this.halfOpenProbeInFlight = false
    }
    if (this.rateLimitedUntilMs !== null && now >= this.rateLimitedUntilMs) {
      this.rateLimitedUntilMs = null
    }
  }

  private refillBuckets(): void {
    const now = this.nowFn()
    const elapsed = Math.max(0, now - this.lastRefillMs)
    if (elapsed > 0) {
      this.tokens = Math.min(this.burstCapacity, this.tokens + elapsed * this.refillRatePerMs)
      this.lastRefillMs = now
    }
    const p2Elapsed = Math.max(0, now - this.lastP2RefillMs)
    if (p2Elapsed > 0) {
      this.p2Tokens = Math.min(
        this.p2BurstCapacity,
        this.p2Tokens + p2Elapsed * this.p2RefillRatePerMs
      )
      this.lastP2RefillMs = now
    }
  }

  private recordSuccess(lane: PriorityLane): void {
    this.consecutiveThrottles = 0
    if (this.circuitState === 'HALF_OPEN' && lane === 'P1_DELTA') {
      this.circuitState = 'CLOSED'
      this.circuitResetAtMs = null
      this.halfOpenProbeInFlight = false
    } else if (this.circuitState === 'HALF_OPEN') {
      this.circuitState = 'CLOSED'
      this.circuitResetAtMs = null
      this.halfOpenProbeInFlight = false
    }
  }

  private recordThrottle(retryAfterMs?: number): number {
    this.consecutiveThrottles += 1
    const now = this.nowFn()
    const effectiveWaitMs = Math.min(
      MAX_BACKOFF_CAP_MS,
      retryAfterMs ?? this.computeBackoffMs(this.consecutiveThrottles)
    )
    this.rateLimitedUntilMs = Math.max(this.rateLimitedUntilMs ?? 0, now + effectiveWaitMs)

    if (this.circuitState === 'HALF_OPEN' || this.consecutiveThrottles >= this.circuitThreshold) {
      const openDuration = Math.max(this.circuitOpenMs, effectiveWaitMs)
      this.circuitState = 'OPEN'
      this.circuitResetAtMs = now + openDuration
      this.halfOpenProbeInFlight = false
      this.rejectQueuedLanes(
        ['P1_DELTA', 'P2_BACKFILL'],
        'CIRCUIT_OPEN',
        `Circuit breaker open for ${Math.ceil(openDuration / 1000)}s due to consecutive throttling`,
        openDuration
      )
      return openDuration
    }
    return effectiveWaitMs
  }

  private computeBackoffMs(attempt: number): number {
    const exp = Math.min(2000 * Math.pow(2, Math.max(0, attempt - 1)), MAX_BACKOFF_CAP_MS)
    const jitter = 0.5 + Math.random() * 0.5
    return Math.round(exp * jitter)
  }

  private canStartLane(lane: PriorityLane): { ok: boolean; waitMs: number } {
    this.refreshCircuitState()
    this.refillBuckets()
    const now = this.nowFn()

    if (this.rateLimitedUntilMs !== null && now < this.rateLimitedUntilMs) {
      return { ok: false, waitMs: this.rateLimitedUntilMs - now }
    }

    if (this.circuitState === 'OPEN') {
      return { ok: false, waitMs: Math.max(100, (this.circuitResetAtMs ?? now) - now) }
    }

    if (this.circuitState === 'HALF_OPEN') {
      if (lane === 'P1_DELTA' && !this.halfOpenProbeInFlight && this.activeP0 + this.activeBg === 0) {
        return { ok: true, waitMs: 0 }
      }
      if (lane === 'P0_INTERACTIVE' && this.activeP0 === 0 && !this.halfOpenProbeInFlight) {
        return { ok: true, waitMs: 0 }
      }
      return { ok: false, waitMs: 250 }
    }

    const totalActive = this.activeP0 + this.activeBg
    if (totalActive >= this.maxConcurrent) {
      return { ok: false, waitMs: 50 }
    }

    if (lane === 'P0_INTERACTIVE') {
      if (this.tokens >= 1) return { ok: true, waitMs: 0 }
      return { ok: false, waitMs: Math.ceil((1 - this.tokens) / this.refillRatePerMs) }
    }

    // Background lanes (P1 + P2) share at most maxConcurrent - 1 slots (1 strictly reserved for P0)
    if (this.activeBg >= this.maxConcurrent - 1) {
      return { ok: false, waitMs: 50 }
    }

    if (lane === 'P2_BACKFILL') {
      // Yield whenever P0 or P1 has queued work
      if (this.queues.P0_INTERACTIVE.length > 0 || this.queues.P1_DELTA.length > 0) {
        return { ok: false, waitMs: 50 }
      }
      if (this.p2Tokens < 1) {
        return { ok: false, waitMs: Math.ceil((1 - this.p2Tokens) / this.p2RefillRatePerMs) }
      }
    }

    const bgRequiredTokens = 1 + Math.min(2, Math.max(0, this.burstCapacity - 1))
    if (this.tokens < bgRequiredTokens) {
      return {
        ok: false,
        waitMs: Math.ceil((bgRequiredTokens - this.tokens) / this.refillRatePerMs)
      }
    }

    return { ok: true, waitMs: 0 }
  }

  private schedulePump(delayMs: number): void {
    if (this.pumpTimer) {
      clearTimeout(this.pumpTimer)
      this.pumpTimer = null
    }
    this.pumpTimer = setTimeout(() => {
      this.pumpTimer = null
      this.pump()
    }, Math.max(0, delayMs))
    if (typeof this.pumpTimer.unref === 'function') this.pumpTimer.unref()
  }

  private pump(): void {
    if (this.pumping) return
    this.pumping = true
    try {
      const lanes: PriorityLane[] = ['P0_INTERACTIVE', 'P1_DELTA', 'P2_BACKFILL']
      let minWaitMs = Number.POSITIVE_INFINITY

      while (true) {
        let dispatched = false
        for (const lane of lanes) {
          const queue = this.queues[lane]
          if (queue.length === 0) continue

          if (this.syncPaused) {
            if (lane !== 'P0_INTERACTIVE') {
              this.rejectQueuedLanes([lane], 'SYNC_PAUSED', 'Teams sync is paused')
              continue
            }
            this.rejectMutatingP0WhenPaused()
            if (this.queues.P0_INTERACTIVE.length === 0) continue
          }

          this.refreshCircuitState()
          if (this.circuitState === 'OPEN' && lane !== 'P0_INTERACTIVE') {
            const waitMs = Math.max(0, (this.circuitResetAtMs ?? this.nowFn()) - this.nowFn())
            this.rejectQueuedLanes(
              [lane],
              'CIRCUIT_OPEN',
              'Circuit breaker is open',
              waitMs
            )
            continue
          }

          const check = this.canStartLane(lane)
          if (!check.ok) {
            minWaitMs = Math.min(minWaitMs, check.waitMs)
            continue
          }

          const nextTask = queue[0]
          const hostFamily = classifyHostFamily(nextTask.host)
          const minSpacing = this.hostMinSpacingMs[hostFamily] ?? 0
          const now = this.nowFn()
          const lastAt = this.lastHostRequestAtMs.get(hostFamily) ?? 0
          if (minSpacing > 0 && now - lastAt < minSpacing) {
            minWaitMs = Math.min(minWaitMs, minSpacing - (now - lastAt))
            continue
          }

          queue.shift()
          this.tokens = Math.max(0, this.tokens - 1)
          if (lane === 'P2_BACKFILL') {
            this.p2Tokens = Math.max(0, this.p2Tokens - 1)
          }
          this.lastHostRequestAtMs.set(hostFamily, now)

          if (lane === 'P0_INTERACTIVE') this.activeP0 += 1
          else this.activeBg += 1
          if (this.circuitState === 'HALF_OPEN' && lane === 'P1_DELTA') {
            this.halfOpenProbeInFlight = true
          }

          dispatched = true
          void nextTask
            .run()
            .then(
              (res) => nextTask.resolve(res),
              (errVal) =>
                nextTask.resolve(
                  err(
                    createError(
                      'UPSTREAM_ERROR',
                      errVal instanceof Error ? errVal.message : String(errVal)
                    )
                  )
                )
            )
            .finally(() => {
              if (lane === 'P0_INTERACTIVE') this.activeP0 = Math.max(0, this.activeP0 - 1)
              else this.activeBg = Math.max(0, this.activeBg - 1)
              if (this.circuitState === 'HALF_OPEN' && lane === 'P1_DELTA') {
                this.halfOpenProbeInFlight = false
              }
              this.pump()
            })
          break
        }

        if (!dispatched) break
      }

      if (
        Number.isFinite(minWaitMs) &&
        (this.queues.P0_INTERACTIVE.length > 0 ||
          this.queues.P1_DELTA.length > 0 ||
          this.queues.P2_BACKFILL.length > 0)
      ) {
        this.schedulePump(minWaitMs)
      }
    } finally {
      this.pumping = false
    }
  }

  private enqueue<T>(
    lane: PriorityLane,
    host: string,
    run: () => Promise<Result<T, BridgeError>>,
    isMutating = false
  ): Promise<Result<T, BridgeError>> {
    this.refreshCircuitState()

    if (this.syncPaused && (lane !== 'P0_INTERACTIVE' || isMutating)) {
      return Promise.resolve(err(createError('SYNC_PAUSED', 'Teams sync is paused', { retryable: false })))
    }

    if (this.circuitState === 'OPEN') {
      const now = this.nowFn()
      const waitMs = Math.max(0, (this.circuitResetAtMs ?? now) - now)
      if (lane !== 'P0_INTERACTIVE') {
        return Promise.resolve(
          err(
            createError(
              'CIRCUIT_OPEN',
              `Circuit breaker is OPEN; retry after ${Math.ceil(waitMs / 1000)}s`,
              { retryable: true, retryAfterMs: waitMs }
            )
          )
        )
      }
      return Promise.resolve(
        err(
          createError('THROTTLED', `Teams API throttled (circuit open); retry after ${Math.ceil(waitMs / 1000)}s`, {
            retryable: true,
            retryAfterMs: waitMs
          })
        )
      )
    }

    if (this.rateLimitedUntilMs !== null && this.nowFn() < this.rateLimitedUntilMs) {
      const waitMs = Math.max(0, this.rateLimitedUntilMs - this.nowFn())
      return Promise.resolve(
        err(
          createError('THROTTLED', `Rate limited; retry after ${Math.ceil(waitMs / 1000)}s`, {
            retryable: true,
            retryAfterMs: waitMs
          })
        )
      )
    }

    return new Promise<Result<T, BridgeError>>((resolve) => {
      this.queues[lane].push({
        lane,
        host,
        isMutating,
        run: run as () => Promise<Result<unknown, BridgeError>>,
        resolve: resolve as (v: Result<unknown, BridgeError>) => void
      })
      this.pump()
    })
  }

  async request<T = unknown>(
    rawUrl: string,
    options: HttpRequestOptions = {}
  ): Promise<Result<HttpResponse<T>, BridgeError>> {
    const method = (options.method ?? 'GET').toUpperCase()
    const lane: PriorityLane = options.priority ?? 'P1_DELTA'
    const timeoutMs = options.timeoutMs ?? 30_000
    const isIdempotentGet = method === 'GET' || method === 'HEAD'
    // Non-idempotent writes (POST/PUT/PATCH/DELETE): ZERO automatic retry (M0 S3)
    const maxRetries = isIdempotentGet ? Math.min(2, Math.max(0, options.maxGetRetries ?? 2)) : 0

    let parsedUrl: URL
    if (options.allowNonCredentialHost) {
      try {
        parsedUrl = new URL(rawUrl)
      } catch {
        return err(createError('INVALID_INPUT', 'Invalid request URL', { retryable: false }))
      }
    } else {
      const allowed = assertAllowedCredentialHost(rawUrl)
      if (!allowed.ok) return allowed
      parsedUrl = allowed.value
    }

    const {
      priority: _p,
      timeoutMs: _t,
      maxGetRetries: _m,
      allowNonCredentialHost: _a,
      responseType = 'auto',
      maxResponseBytes,
      rebuildHeaders,
      beforeDispatch,
      method: _method,
      ...baseFetchInit
    } = options

    return this.enqueue<HttpResponse<T>>(lane, parsedUrl.hostname, async () => {
      let headers: HeadersInit | undefined = baseFetchInit.headers
      let didAuthRefresh = false

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        if (this.syncPaused && !isIdempotentGet) {
          return err(createError('SYNC_PAUSED', 'Teams sync is paused', { retryable: false }))
        }
        if (beforeDispatch) {
          const guardRes = beforeDispatch()
          if (!guardRes.ok) return guardRes
        }
        const single = await this.fetchOnce<T>(
          parsedUrl.toString(),
          { ...baseFetchInit, method, headers },
          timeoutMs,
          responseType,
          maxResponseBytes
        )

        if (single.ok) {
          this.recordSuccess(lane)
          return single
        }

        const error = single.error

        // P0 #2: 403 -> FORBIDDEN (zero auth action, never retry)
        if (error.code === 'FORBIDDEN' || error.code === 'HOST_NOT_ALLOWED') {
          return single
        }

        // P0 #3: 429 / 503 -> THROTTLED + Retry-After + circuit breaker
        if (error.code === 'THROTTLED') {
          const waitMs = this.recordThrottle(error.retryAfterMs)
          return err(
            createError('THROTTLED', error.message, {
              retryable: true,
              retryAfterMs: waitMs
            })
          )
        }

        // P0 #2 & #3: 401 -> NEVER retry on non-GET; on GET serialize at most 1 refresh + 1 retry
        if (error.code === 'AUTH_EXPIRED') {
          if (!isIdempotentGet) {
            return single
          }
          if (!didAuthRefresh && this.onUnauthorizedRefresh) {
            didAuthRefresh = true
            const refreshed = await this.onUnauthorizedRefresh()
            if (!refreshed.ok) {
              return refreshed
            }
            if (rebuildHeaders) {
              headers = await rebuildHeaders()
            }
            // Perform at most 1 GET retry with refreshed credentials without consuming transient retry budget
            const retryAfterAuth = await this.fetchOnce<T>(
              parsedUrl.toString(),
              { ...baseFetchInit, method, headers },
              timeoutMs,
              responseType,
              maxResponseBytes
            )
            if (retryAfterAuth.ok) {
              this.recordSuccess(lane)
            } else if (retryAfterAuth.error.code === 'THROTTLED') {
              const waitMs = this.recordThrottle(retryAfterAuth.error.retryAfterMs)
              return err(
                createError('THROTTLED', retryAfterAuth.error.message, {
                  retryable: true,
                  retryAfterMs: waitMs
                })
              )
            }
            return retryAfterAuth
          }
          return single
        }

        // Non-idempotent writes or non-retryable 4xx: stop immediately
        if (!isIdempotentGet || !error.retryable || attempt >= maxRetries) {
          return single
        }

        const backoff = Math.min(
          this.retryBaseDelayMs * Math.pow(2, attempt) * (0.5 + Math.random() * 0.5),
          MAX_BACKOFF_CAP_MS
        )
        await this.sleepFn(backoff)
      }

      return err(createError('UPSTREAM_ERROR', 'Request failed after retries'))
    }, !isIdempotentGet)
  }

  private async fetchOnce<T>(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    responseType: 'auto' | 'buffer',
    maxResponseBytes: number = DEFAULT_MAX_BUFFER_BYTES
  ): Promise<Result<HttpResponse<T>, BridgeError>> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)

    try {
      const response = await this.fetchFn(url, {
        ...init,
        redirect: 'manual',
        signal: controller.signal
      })

      // Never follow 3xx redirects automatically with credentials (P0 #4)
      if (response.status >= 300 && response.status < 400) {
        const location = redactSecrets(response.headers.get('location') ?? '(none)').slice(0, 512)
        await response.body?.cancel().catch(() => undefined)
        return err(
          createError(
            'HOST_NOT_ALLOWED',
            `Blocked automatic ${response.status} redirect to ${location} (credential safety)`,
            { retryable: false }
          )
        )
      }

      if (!response.ok) {
        const retryAfterMs = extractRetryAfter(response.headers, this.nowFn())
        const errorText = await readBoundedErrorText(response, DEFAULT_MAX_ERROR_BODY_CHARS)
        const code = classifyHttpError(response.status, errorText)
        const detail = errorText || redactSecrets(response.statusText).slice(0, DEFAULT_MAX_ERROR_BODY_CHARS)
        return err(
          createError(code, `HTTP ${response.status}: ${detail}`, {
            retryAfterMs
          })
        )
      }

      if (responseType === 'buffer') {
        const bufRes = await readResponseBufferWithLimit(response, maxResponseBytes, controller)
        if (!bufRes.ok) return bufRes
        return ok({
          status: response.status,
          headers: response.headers,
          data: bufRes.value as unknown as T
        })
      }

      const contentType = response.headers.get('content-type') || ''
      let data: unknown
      if (contentType.includes('application/json')) {
        const text = await response.text()
        data = text ? JSON.parse(text) : {}
      } else {
        data = await response.text()
      }

      return ok({
        status: response.status,
        headers: response.headers,
        data: data as T
      })
    } catch (error) {
      if (error instanceof Error) {
        if (error.name === 'AbortError' || error.name === 'TimeoutError') {
          return err(
            createError('TIMEOUT', `Request timed out after ${timeoutMs}ms`, { retryable: true })
          )
        }
        if (
          error.message.includes('ECONNRESET') ||
          error.message.includes('ETIMEDOUT') ||
          error.message.includes('ENOTFOUND') ||
          error.message.includes('EAI_AGAIN') ||
          error.message.includes('fetch failed')
        ) {
          return err(createError('NETWORK_ERROR', error.message, { retryable: true }))
        }
      }
      return err(
        createError(
          'UPSTREAM_ERROR',
          error instanceof Error ? error.message : String(error),
          { retryable: false }
        )
      )
    } finally {
      clearTimeout(timer)
    }
  }

  getFetchFn(): typeof fetch {
    return this.fetchFn
  }

  /**
   * Execute a scheduled request returning the raw `Response` (optionally preserving 3xx redirects)
   * so callers such as Graph file download can follow pre-authenticated CDN redirects without credentials.
   */
  async fetchRaw(
    rawUrl: string,
    options: RawFetchOptions = {}
  ): Promise<Result<Response, BridgeError>> {
    const method = (options.method ?? 'GET').toUpperCase()
    const lane: PriorityLane = options.priority ?? 'P1_DELTA'
    const timeoutMs = options.timeoutMs ?? 30_000
    const isIdempotentGet = method === 'GET' || method === 'HEAD'
    const allowRedirectStatus = options.allowRedirectStatus === true

    let parsedUrl: URL
    if (options.allowNonCredentialHost) {
      try {
        parsedUrl = new URL(rawUrl)
      } catch {
        return err(createError('INVALID_INPUT', 'Invalid request URL', { retryable: false }))
      }
    } else {
      const allowed = assertAllowedCredentialHost(rawUrl)
      if (!allowed.ok) return allowed
      parsedUrl = allowed.value
    }

    const {
      priority: _p,
      timeoutMs: _t,
      allowNonCredentialHost: _a,
      allowRedirectStatus: _r,
      rebuildHeaders,
      beforeDispatch,
      method: _method,
      ...baseFetchInit
    } = options

    return this.enqueue<Response>(lane, parsedUrl.hostname, async () => {
      if (this.syncPaused && !isIdempotentGet) {
        return err(createError('SYNC_PAUSED', 'Teams sync is paused', { retryable: false }))
      }
      if (beforeDispatch) {
        const guardRes = beforeDispatch()
        if (!guardRes.ok) return guardRes
      }
      let headers: HeadersInit | undefined = baseFetchInit.headers
      let didAuthRefresh = false

      const runOnce = async (hdrs: HeadersInit | undefined): Promise<Result<Response, BridgeError>> => {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          const response = await this.fetchFn(parsedUrl.toString(), {
            ...baseFetchInit,
            method,
            headers: hdrs,
            redirect: 'manual',
            signal: controller.signal
          })
          clearTimeout(timer)

          if (response.status >= 300 && response.status < 400) {
            clearTimeout(timer)
            if (allowRedirectStatus) {
              return ok(response)
            }
            const location = redactSecrets(response.headers.get('location') ?? '(none)').slice(0, 512)
            await response.body?.cancel().catch(() => undefined)
            return err(
              createError(
                'HOST_NOT_ALLOWED',
                `Blocked automatic ${response.status} redirect to ${location} (credential safety)`,
                { retryable: false }
              )
            )
          }

          if (!response.ok) {
            const retryAfterMs = extractRetryAfter(response.headers, this.nowFn())
            const errorText = await readBoundedErrorText(response, DEFAULT_MAX_ERROR_BODY_CHARS)
            clearTimeout(timer)
            const code = classifyHttpError(response.status, errorText)
            const detail = errorText || redactSecrets(response.statusText).slice(0, DEFAULT_MAX_ERROR_BODY_CHARS)
            return err(
              createError(code, `HTTP ${response.status}: ${detail}`, {
                retryAfterMs
              })
            )
          }

          clearTimeout(timer)
          return ok(response)
        } catch (error) {
          clearTimeout(timer)
          if (error instanceof Error) {
            if (error.name === 'AbortError' || error.name === 'TimeoutError') {
              return err(
                createError('TIMEOUT', `Request timed out after ${timeoutMs}ms`, { retryable: true })
              )
            }
            if (
              error.message.includes('ECONNRESET') ||
              error.message.includes('ETIMEDOUT') ||
              error.message.includes('ENOTFOUND') ||
              error.message.includes('EAI_AGAIN') ||
              error.message.includes('fetch failed')
            ) {
              return err(createError('NETWORK_ERROR', error.message, { retryable: true }))
            }
          }
          return err(
            createError(
              'UPSTREAM_ERROR',
              error instanceof Error ? error.message : String(error),
              { retryable: false }
            )
          )
        }
      }

      const single = await runOnce(headers)
      if (single.ok) {
        this.recordSuccess(lane)
        return single
      }

      const error = single.error
      if (error.code === 'FORBIDDEN' || error.code === 'HOST_NOT_ALLOWED') {
        return single
      }
      if (error.code === 'THROTTLED') {
        const waitMs = this.recordThrottle(error.retryAfterMs)
        return err(
          createError('THROTTLED', error.message, {
            retryable: true,
            retryAfterMs: waitMs
          })
        )
      }
      if (error.code === 'AUTH_EXPIRED' && (method === 'GET' || method === 'HEAD')) {
        if (!didAuthRefresh && this.onUnauthorizedRefresh) {
          didAuthRefresh = true
          const refreshed = await this.onUnauthorizedRefresh()
          if (!refreshed.ok) return refreshed
          if (rebuildHeaders) {
            headers = await rebuildHeaders()
          }
          const retried = await runOnce(headers)
          if (retried.ok) {
            this.recordSuccess(lane)
          } else if (retried.error.code === 'THROTTLED') {
            const waitMs = this.recordThrottle(retried.error.retryAfterMs)
            return err(
              createError('THROTTLED', retried.error.message, {
                retryable: true,
                retryAfterMs: waitMs
              })
            )
          }
          return retried
        }
      }
      return single
    })
  }
}

let defaultScheduler = new OutboundScheduler()

export function getScheduler(): OutboundScheduler {
  return defaultScheduler
}

export function setSchedulerForTests(scheduler: OutboundScheduler): void {
  defaultScheduler = scheduler
}

export function resetSchedulerForTests(config?: SchedulerConfig): OutboundScheduler {
  defaultScheduler = new OutboundScheduler(config)
  return defaultScheduler
}

export function httpRequest<T = unknown>(
  url: string,
  options: HttpRequestOptions = {}
): Promise<Result<HttpResponse<T>, BridgeError>> {
  return defaultScheduler.request<T>(url, options)
}
