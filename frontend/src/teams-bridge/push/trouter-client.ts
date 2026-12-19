/**
 * Receive-only client for Trouter, the push channel Teams web uses. Microsoft does not document
 * it; the message flow below was confirmed against a work account (trouter-probe-results.md).
 *
 * It reports "a message arrived" and nothing else: content, sender and conversation never leave
 * this file. It registers for chat only, never for calls, and always reports itself inactive, so
 * it does not make calls ring here or change the user's presence.
 *
 * Requests bypass OutboundScheduler: a throttled push service must not slow down or trip the
 * circuit breaker for the polling that covers for it.
 */
import { randomUUID } from 'node:crypto'
import { gunzipSync } from 'node:zlib'

import {
  PUSH_BASE_BACKOFF_MS,
  PUSH_CONNECT_TIMEOUT_MS,
  PUSH_MAX_BACKOFF_MS,
  PUSH_PING_INTERVAL_MS,
  PUSH_REGISTRATION_TTL_SEC,
  PUSH_ROTATE_MS,
  PUSH_SILENCE_LIMIT_MS,
  PUSH_STABLE_MS,
  PUSH_TOKEN_REJECTED_RETRY_MS
} from '../constants'
import type { BridgeError } from '../types/errors'
import type { Result } from '../types/result'
import { getBridgeUserAgent } from '../utils/api-config'
import { assertAllowedCredentialHost } from '../utils/http'
import * as log from '../utils/logger'

const TROUTER_URL = 'https://go.trouter.teams.microsoft.com/v4/c'
const REGISTRATIONS_URL = 'https://teams.cloud.microsoft/registrar/prod/V2/registrations'
const CLIENT_VERSION = '2026.36.01.1'
const UI_VERSION = '1415/26091712213'
const REGISTER_TIMEOUT_MS = 10_000
// Shorter than the 3 s the Electron main process waits before killing the bridge.
const UNREGISTER_TIMEOUT_MS = 2_000
const MAX_UNZIPPED_BYTES = 16 * 1024 * 1024

interface TrouterRequest {
  id?: unknown
  url?: unknown
  headers?: Record<string, unknown>
  body?: unknown
}

interface TrouterEvent {
  name?: string
  args?: Array<Record<string, unknown>>
}

export interface TrouterClientOptions {
  getToken: () => Promise<Result<string, BridgeError>>
  /** A message arrived, or some may have been missed while offline. */
  onSignal: () => void
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function header(request: TrouterRequest, name: string): string | null {
  const headers = request.headers ?? {}
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name.toLowerCase())
  return key === undefined ? null : String(headers[key])
}

function unzip(base64: string): string {
  return gunzipSync(Buffer.from(base64, 'base64'), {
    maxOutputLength: MAX_UNZIPPED_BYTES
  }).toString('utf8')
}

function decodeBody(request: TrouterRequest): unknown {
  try {
    let text = typeof request.body === 'string' ? request.body : JSON.stringify(request.body ?? null)
    if (header(request, 'X-Microsoft-Skype-Content-Encoding') === 'gzip') text = unzip(text)
    const body = parseJson(text) as { cp?: unknown; gp?: unknown } | null
    if (typeof body?.cp === 'string') return parseJson(unzip(body.cp))
    if (typeof body?.gp === 'string') {
      return parseJson(Buffer.from(body.gp, 'base64').toString('utf8'))
    }
    return body
  } catch {
    return null
  }
}

/**
 * Typing and read receipts outnumber messages several times over, and edits do not move a chat's
 * last message, so a sync would fetch nothing for any of them.
 */
export function isNewMessage(request: TrouterRequest): boolean {
  const path = String(request.url ?? '').split('?')[0]
  if (!path.endsWith('/messaging')) return false
  const body = decodeBody(request) as {
    resourceType?: unknown
    resource?: { messagetype?: unknown } | null
  } | null
  if (body?.resourceType !== 'NewMessage') return false
  const messageType = String(body.resource?.messagetype ?? '')
  return (
    !messageType.startsWith('Control/') &&
    messageType !== 'ThreadActivity/MemberConsumptionHorizonUpdate'
  )
}

export class TrouterClient {
  private readonly endpointId = randomUUID()
  private readonly getToken: TrouterClientOptions['getToken']
  private readonly onSignal: TrouterClientOptions['onSignal']

  private token = ''
  private socket: WebSocket | null = null
  private ready = false
  private stopped = false
  private registrationAttempted = false
  private failures = 0
  private sequence = 0
  private readyAtMs = 0
  private lastFrameAtMs = 0
  private reconnectTimer: NodeJS.Timeout | null = null
  private maintenanceTimer: NodeJS.Timeout | null = null

  constructor(options: TrouterClientOptions) {
    this.getToken = options.getToken
    this.onSignal = options.onSignal
  }

  start(): void {
    this.maintenanceTimer = setInterval(() => this.maintain(), PUSH_PING_INTERVAL_MS)
    void this.connect()
  }

  isConnected(): boolean {
    return this.ready
  }

  /** Closes the channel and removes the endpoint from Microsoft's side (it expires within 1 h). */
  async stop(): Promise<void> {
    this.stopped = true
    if (this.maintenanceTimer) clearInterval(this.maintenanceTimer)
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.socket?.close()
    this.socket = null
    this.ready = false
    if (this.registrationAttempted) {
      const status = await this.callRegistrar(
        'DELETE',
        `${REGISTRATIONS_URL}/${this.endpointId}`,
        UNREGISTER_TIMEOUT_MS
      )
      log.info('push', `Push channel closed (unregister: HTTP ${status})`)
    }
  }

  /** Skips the rest of a backoff wait; does nothing while connected or connecting. */
  retryNow(): void {
    if (this.reconnectTimer) this.reconnectAfter(0)
  }

  private async connect(): Promise<void> {
    const token = await this.getToken()
    if (this.stopped) return
    if (!token.ok) {
      log.warn('push', `No push token [${token.error.code}]: ${token.error.message}`)
      this.failures += 1
      this.reconnectAfter(token.error.retryable ? this.backoffMs() : PUSH_TOKEN_REJECTED_RETRY_MS)
      return
    }
    this.token = token.value

    const query = new URLSearchParams({
      tc: JSON.stringify({ cv: CLIENT_VERSION, ua: 'TeamsCDL', hr: '', v: UI_VERSION }),
      timeout: '40',
      epid: this.endpointId,
      ccid: '',
      cor_id: randomUUID(),
      con_num: `${Date.now()}_0`
    })
    const url = assertAllowedCredentialHost(`${TROUTER_URL}?${query.toString()}`)
    if (!url.ok) {
      log.error('push', url.error.message)
      return
    }
    const socket = new WebSocket(url.value.href.replace(/^https:/, 'wss:'))
    this.socket = socket
    this.lastFrameAtMs = Date.now()
    const timeout = setTimeout(() => {
      if (!this.ready) this.lost(socket, 'connect timeout')
    }, PUSH_CONNECT_TIMEOUT_MS)
    socket.addEventListener('message', (event) => {
      if (this.socket === socket) void this.onFrame(socket, String(event.data))
    })
    socket.addEventListener('error', () => this.lost(socket, 'socket error'))
    socket.addEventListener('close', (event) => {
      clearTimeout(timeout)
      this.lost(socket, `closed ${event.code}`)
    })
  }

  // One failure can raise both error and close; only the first counts.
  private lost(socket: WebSocket, reason: string): void {
    if (this.socket !== socket) return
    const stable = this.ready && Date.now() - this.readyAtMs >= PUSH_STABLE_MS
    this.socket = null
    this.ready = false
    socket.close()
    this.failures = stable ? 0 : this.failures + 1
    const delayMs = this.backoffMs()
    log.info('push', `Push channel disconnected (${reason}); reconnecting in ${delayMs} ms`)
    this.reconnectAfter(delayMs)
  }

  private backoffMs(): number {
    return Math.min(PUSH_MAX_BACKOFF_MS, PUSH_BASE_BACKOFF_MS * 2 ** this.failures)
  }

  private reconnectAfter(delayMs: number): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.connect()
    }, delayMs)
  }

  private send(text: string): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(text)
  }

  private sendEvent(name: string, args: unknown[]): void {
    this.sequence += 1
    this.send(`5:${this.sequence}+::${JSON.stringify({ name, args })}`)
  }

  // Frames are socket.io 0.9 style: "type:id:endpoint:data".
  private async onFrame(socket: WebSocket, text: string): Promise<void> {
    this.lastFrameAtMs = Date.now()
    const frame = /^(\d):([^:]*):[^:]*(?::([\s\S]*))?$/.exec(text)
    if (!frame) return
    const [, type, id, data = ''] = frame
    if (type === '1') {
      const headers = {
        'X-Ms-Test-User': 'False',
        Authorization: `Bearer ${this.token}`,
        'X-MS-Migration': 'True'
      }
      this.send(`5:::${JSON.stringify({ name: 'user.authenticate', args: [{ headers }] })}`)
    } else if (type === '2') {
      this.send('2::')
    } else if (type === '3') {
      this.onRequest(parseJson(data) as TrouterRequest | null)
    } else if (type === '5') {
      if (id) this.send(`6:::${id.replace('+', '')}`)
      const event = parseJson(data) as TrouterEvent | null
      if (event?.name === 'trouter.connected') {
        await this.onAuthenticated(socket, String(event.args?.[0]?.surl ?? ''))
      } else if (event?.name === 'trouter.message_loss') {
        this.sendEvent('trouter.processed_message_loss', event.args ?? [])
        // Also sent on every connect, where becoming ready already signals.
        if (this.ready) this.onSignal()
      }
    }
  }

  // Every request must be answered, whatever it carries, or the service treats us as gone.
  private onRequest(request: TrouterRequest | null): void {
    if (!request) return
    const headers: Record<string, string> = { 'trouter-client': JSON.stringify({ cd: 1 }) }
    const correlation = header(request, 'MS-CV')
    const origin = header(request, 'trouter-request')
    if (correlation) headers['MS-CV'] = `${correlation}.0`
    if (origin) headers['trouter-request'] = origin
    this.send(`3:::${JSON.stringify({ id: request.id, status: 200, headers, body: '' })}`)
    if (isNewMessage(request)) this.onSignal()
  }

  private async onAuthenticated(socket: WebSocket, callbackUrl: string): Promise<void> {
    this.registrationAttempted = true
    const status = await this.callRegistrar('POST', REGISTRATIONS_URL, REGISTER_TIMEOUT_MS, {
      clientDescription: {
        appId: 'TeamsCDLWebWorker',
        aesKey: '',
        languageId: 'en-US',
        platform: 'chrome',
        templateKey: 'TeamsCDLWebWorker_2.6',
        platformUIVersion: UI_VERSION
      },
      registrationId: this.endpointId,
      nodeId: '',
      transports: {
        TROUTER: [{ context: '', path: callbackUrl, ttl: PUSH_REGISTRATION_TTL_SEC }]
      }
    })
    if (this.socket !== socket) return
    if (status < 200 || status >= 300) {
      this.lost(socket, `register HTTP ${status}`)
      return
    }
    this.ready = true
    this.readyAtMs = Date.now()
    this.sendEvent('user.activity', [{ state: 'inactive', cv: randomUUID() }])
    log.info('push', 'Push channel connected')
    this.onSignal()
  }

  /** Returns the HTTP status, or 0 when there was no response. */
  private async callRegistrar(
    method: 'POST' | 'DELETE',
    url: string,
    timeoutMs: number,
    body?: unknown
  ): Promise<number> {
    const allowed = assertAllowedCredentialHost(url)
    if (!allowed.ok) return 0
    try {
      const response = await fetch(url, {
        method,
        redirect: 'manual',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'X-MS-Migration': 'True',
          'Content-Type': 'application/json',
          'User-Agent': getBridgeUserAgent()
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs)
      })
      return response.status
    } catch {
      return 0
    }
  }

  private maintain(): void {
    const socket = this.socket
    if (!socket) return
    const now = Date.now()
    if (now - this.lastFrameAtMs > PUSH_SILENCE_LIMIT_MS) {
      this.lost(socket, 'no data')
    } else if (this.ready && now - this.readyAtMs >= PUSH_ROTATE_MS) {
      // Renews the registration (1 h) and the access token (about 90 min) in one step.
      this.lost(socket, 'rotation')
    } else {
      this.sendEvent('ping', [])
    }
  }
}
