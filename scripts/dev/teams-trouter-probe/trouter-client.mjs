// Teams Trouter 只接收客户端（探针用，不接入正式代码）。
// 协议参考 EionRobb/purple-teams、danieldaeschle/rusty-teams（工作账号实测）、RandyNorthrup/ost。
import { createHash, randomUUID } from 'node:crypto'
import { gunzipSync } from 'node:zlib'

export const DEFAULT_TROUTER_HOST = 'go.trouter.teams.microsoft.com'
export const REGISTRAR_URL = 'https://teams.cloud.microsoft/registrar/prod/V2/registrations'
export const REGISTRATION_TTL_SEC = 3600
export const DEFAULT_TEMPLATE = 'TeamsCDLWebWorker_2.6'

const UI_VERSION = '1415/26091712213'
const CLIENT_VERSION = '2026.36.01.1'
const PING_MS = 30_000
const SILENCE_LIMIT_MS = 100_000
const CONNECT_TIMEOUT_MS = 20_000
const REREGISTER_MS = 40 * 60_000
const MAX_BACKOFF_MS = 30_000
const MAX_UNZIPPED_BYTES = 16 * 1024 * 1024

// 访问令牌会发给这个主机，只放行微软的 Trouter 域名。
export function isTrouterHost(host) {
  return /^[a-z0-9-]+(\.[a-z0-9-]+)*\.trouter\.teams\.microsoft\.com$/.test(host)
}

export function parseFrame(text) {
  const match = /^(\d):([^:]*):([^:]*)(?::([\s\S]*))?$/.exec(text)
  return match ? { kind: match[1], id: match[2], data: match[4] ?? '' } : null
}

export function shortHash(value) {
  return createHash('sha256').update(value).digest('hex').slice(0, 12)
}

export function conversationKind(id) {
  if (!id) return null
  if (id === '48:notes') return 'notes'
  if (id.startsWith('48:')) return 'virtual'
  if (id.startsWith('19:meeting_')) return 'meeting'
  if (id.endsWith('@unq.gbl.spaces')) return 'oneOnOne'
  if (id.endsWith('@thread.tacv2')) return 'channel'
  if (id.startsWith('19:')) return 'group'
  return 'other'
}

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function header(headers, name) {
  const key = Object.keys(headers ?? {}).find((k) => k.toLowerCase() === name.toLowerCase())
  return key === undefined ? null : String(headers[key])
}

function unzip(base64) {
  return gunzipSync(Buffer.from(base64, 'base64'), { maxOutputLength: MAX_UNZIPPED_BYTES }).toString('utf8')
}

export function decodeBody(request) {
  try {
    let text = typeof request.body === 'string' ? request.body : JSON.stringify(request.body ?? null)
    if (header(request.headers, 'X-Microsoft-Skype-Content-Encoding') === 'gzip') text = unzip(text)
    const body = parseJson(text)
    if (typeof body?.cp === 'string') return parseJson(unzip(body.cp))
    if (typeof body?.gp === 'string') return parseJson(Buffer.from(body.gp, 'base64').toString('utf8'))
    return body
  } catch {
    return null
  }
}

function conversationIdOf(resource) {
  const link = String(resource?.conversationLink || resource?.to || resource?.id || '')
  const raw = /conversations\/([^;/?]+)/.exec(link)?.[1] ?? link.split(';')[0]
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function classify(resourceType, messageType) {
  if (resourceType === 'NewMessage') {
    if (/^Control\/(Clear)?Typing/.test(messageType)) return 'typing'
    if (messageType === 'ThreadActivity/MemberConsumptionHorizonUpdate') return 'read_receipt'
    if (messageType.startsWith('ThreadActivity/')) return 'thread_activity'
    if (messageType.startsWith('Control/')) return 'control'
    return 'new_message'
  }
  if (resourceType === 'MessageUpdate') return 'message_update'
  if (resourceType === 'ConversationUpdate') return 'conversation_update'
  if (resourceType === 'ThreadUpdate') return 'thread_update'
  return 'other'
}

function toMs(value) {
  const ms = Date.parse(value ?? '')
  return Number.isNaN(ms) ? null : ms
}

// 只挑固定字段：正文、发送人、会话原始 ID 都不进结果。
export function summarizeNotification(request, receivedAtMs) {
  const path = String(request.url ?? '').replace(/^\/v4\/f\/[^/]+\/?/, '').replace(/\?.*$/, '')
  const body = decodeBody(request)
  const resource = body?.resource
  const resourceType = String(body?.resourceType ?? '')
  const messageType = String(resource?.messagetype ?? '')
  const eventKind = path === 'messaging' ? classify(resourceType, messageType) : 'other'
  const conversationId = path === 'messaging' && resource ? conversationIdOf(resource) : ''
  const serverMs = eventKind === 'new_message' ? toMs(resource?.originalarrivaltime) : null
  return {
    path: /^[A-Za-z/]{0,64}$/.test(path) ? path : 'unrecognized',
    decoded: body !== null,
    resourceType: /^[A-Za-z]{0,40}$/.test(resourceType) ? resourceType : 'unrecognized',
    messageType: /^[A-Za-z/_]{0,64}$/.test(messageType) ? messageType : 'unrecognized',
    eventKind,
    conversationKind: conversationKind(conversationId),
    conversationHash: conversationId ? shortHash(conversationId) : null,
    messageId: /^\d{1,20}$/.test(String(resource?.id ?? '')) ? String(resource.id) : null,
    serverMs,
    composeMs: eventKind === 'new_message' ? toMs(resource?.composetime) : null,
    rawLatencyMs: serverMs === null ? null : receivedAtMs - serverMs
  }
}

export class TrouterClient {
  constructor({
    token,
    onEvent,
    host = DEFAULT_TROUTER_HOST,
    template = DEFAULT_TEMPLATE,
    activity = 'inactive',
    endpointId = randomUUID(),
    WebSocketImpl = globalThis.WebSocket,
    fetchImpl = globalThis.fetch
  }) {
    if (!isTrouterHost(host)) throw new Error('拒绝连接非 Trouter 主机')
    Object.assign(this, { token, onEvent, host, template, activity, endpointId, WebSocketImpl, fetchImpl })
    this.socket = null
    this.ready = false
    this.stopped = false
    this.registered = false
    this.retry = 0
    this.sequence = 0
    this.surl = ''
    this.registeredAtMs = 0
    this.lastFrameAtMs = 0
    this.connectStartedAtMs = 0
    this.reconnectTimer = null
    this.maintenanceTimer = setInterval(() => this.maintain(), PING_MS)
  }

  emit(event, fields = {}) {
    this.onEvent({ atMs: Date.now(), event, ...fields })
  }

  connect() {
    if (this.stopped || this.socket) return
    this.reconnectTimer = null
    const clientInfo = JSON.stringify({ cv: CLIENT_VERSION, ua: 'TeamsCDL', hr: '', v: UI_VERSION })
    const url =
      `wss://${this.host}/v4/c?tc=${encodeURIComponent(clientInfo)}&timeout=40&epid=${this.endpointId}` +
      `&ccid=&cor_id=${randomUUID()}&con_num=${Date.now()}_0`
    const socket = new this.WebSocketImpl(url)
    this.socket = socket
    this.ready = false
    this.connectStartedAtMs = Date.now()
    this.lastFrameAtMs = this.connectStartedAtMs
    const timeout = setTimeout(() => !this.ready && this.lost(socket, 'connect_timeout'), CONNECT_TIMEOUT_MS)
    socket.addEventListener('open', () => this.emit('socket_open', { ms: Date.now() - this.connectStartedAtMs }))
    socket.addEventListener('message', (message) => {
      if (this.socket === socket) void this.onFrame(socket, String(message.data))
    })
    socket.addEventListener('error', () => this.lost(socket, 'socket_error'))
    socket.addEventListener('close', (close) => {
      clearTimeout(timeout)
      this.lost(socket, 'closed', close.code)
    })
  }

  // 同一条连接可能先报 error 再报 close，只处理一次。
  lost(socket, reason, closeCode = null) {
    if (this.socket !== socket) return
    const wasReady = this.ready
    this.socket = null
    this.ready = false
    socket.close()
    this.emit('disconnected', { reason, closeCode, wasReady })
    if (this.stopped) return
    this.retry += 1
    const delayMs = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** this.retry)
    this.reconnectTimer = setTimeout(() => this.connect(), delayMs)
  }

  send(text) {
    if (this.socket?.readyState === 1) this.socket.send(text)
  }

  sendEvent(name, args) {
    this.sequence += 1
    this.send(`5:${this.sequence}+::${JSON.stringify({ name, args })}`)
  }

  setActivity(activity) {
    this.activity = activity
    if (this.ready) this.sendEvent('user.activity', [{ state: activity, cv: randomUUID() }])
    this.emit('activity', { activity })
  }

  async onFrame(socket, text) {
    const receivedAtMs = Date.now()
    this.lastFrameAtMs = receivedAtMs
    const frame = parseFrame(text)
    if (!frame) return
    if (frame.kind === '1') {
      const headers = {
        'X-Ms-Test-User': 'False',
        Authorization: `Bearer ${this.token}`,
        'X-MS-Migration': 'True'
      }
      this.send(`5:::${JSON.stringify({ name: 'user.authenticate', args: [{ headers }] })}`)
    } else if (frame.kind === '2') {
      this.send('2::')
    } else if (frame.kind === '3') {
      this.onRequest(frame.data, receivedAtMs)
    } else if (frame.kind === '5') {
      const event = parseJson(frame.data)
      if (frame.id) this.send(`6:::${frame.id.replace('+', '')}`)
      if (event?.name === 'trouter.connected') {
        await this.onConnected(socket, event.args?.[0] ?? {})
      } else if (event?.name === 'trouter.message_loss') {
        const dropped = event.args?.[0]?.droppedIndicators ?? []
        this.emit('message_loss', { tags: dropped.map((item) => String(item.tag).slice(0, 40)) })
        this.sendEvent('trouter.processed_message_loss', event.args)
      }
    }
  }

  onRequest(data, receivedAtMs) {
    const request = parseJson(data)
    if (!request) return
    const headers = { 'trouter-client': JSON.stringify({ cd: 1 }) }
    const correlation = header(request.headers, 'MS-CV')
    const origin = header(request.headers, 'trouter-request')
    if (correlation) headers['MS-CV'] = `${correlation}.0`
    if (origin) headers['trouter-request'] = origin
    this.send(`3:::${JSON.stringify({ id: request.id, status: 200, headers, body: '' })}`)
    this.emit('notification', summarizeNotification(request, receivedAtMs))
  }

  async onConnected(socket, info) {
    this.surl = String(info.surl ?? '')
    const registrar = URL.canParse(info.registrarUrl) ? new URL(info.registrarUrl) : null
    this.emit('trouter_connected', {
      ms: Date.now() - this.connectStartedAtMs,
      ttlSec: Number(info.ttl) || null,
      advertisedRegistrar: registrar ? registrar.host + registrar.pathname : null
    })
    if (!(await this.register())) {
      this.lost(socket, 'register_failed')
      return
    }
    if (this.socket !== socket) return
    this.ready = true
    this.retry = 0
    this.emit('ready', { ms: Date.now() - this.connectStartedAtMs })
    this.setActivity(this.activity)
  }

  async registrar(method, url, body) {
    try {
      const response = await this.fetchImpl(url, {
        method,
        redirect: 'manual',
        headers: {
          Authorization: `Bearer ${this.token}`,
          'X-MS-Migration': 'True',
          'Content-Type': 'application/json',
          Accept: 'application/json, text/javascript'
        },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(10_000)
      })
      return response.status
    } catch {
      return 0
    }
  }

  // 只注册聊天接收（TeamsCDLWebWorker）；不注册任何来电接收，避免影响来电响铃。
  async register() {
    const status = await this.registrar('POST', REGISTRAR_URL, {
      clientDescription: {
        appId: 'TeamsCDLWebWorker',
        aesKey: '',
        languageId: 'en-US',
        platform: 'chrome',
        templateKey: this.template,
        platformUIVersion: UI_VERSION
      },
      registrationId: this.endpointId,
      nodeId: '',
      transports: { TROUTER: [{ context: '', path: this.surl, ttl: REGISTRATION_TTL_SEC }] }
    })
    const ok = status >= 200 && status < 300
    // 超时时服务端可能已经登记成功，退出时也要尝试注销。
    if (ok || status === 0) this.registered = true
    if (ok) this.registeredAtMs = Date.now()
    this.emit('register', { status, template: this.template })
    return ok
  }

  maintain() {
    if (!this.socket) return
    if (Date.now() - this.lastFrameAtMs > SILENCE_LIMIT_MS) {
      this.lost(this.socket, 'silent_too_long')
      return
    }
    this.sendEvent('ping', [])
    if (this.ready && Date.now() - this.registeredAtMs > REREGISTER_MS) void this.register()
  }

  // 模拟断线：不注销，断开指定时间后用同一个端点 ID 重连。
  drop(offlineMs) {
    const socket = this.socket
    if (!socket) return
    this.socket = null
    this.ready = false
    socket.close()
    this.emit('drop_test', { offlineMs })
    this.reconnectTimer = setTimeout(() => this.connect(), offlineMs)
  }

  async stop() {
    this.stopped = true
    clearInterval(this.maintenanceTimer)
    clearTimeout(this.reconnectTimer)
    let status = null
    if (this.registered) {
      status = await this.registrar('DELETE', `${REGISTRAR_URL}/${this.endpointId}`)
      this.emit('unregister', { status })
    }
    const socket = this.socket
    this.socket = null
    this.ready = false
    socket?.close()
    return status
  }
}
