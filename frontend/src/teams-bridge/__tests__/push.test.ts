import type * as http from 'node:http'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TeamsSessionState } from '@shared/teamsBridgeContract'

import { clearMasterKey, setMasterKeyHex } from '../auth/crypto'
import {
  _resetSessionStoreForTests,
  saveSessionState,
  sessionStatePath,
  setTeamsDataDir
} from '../auth/session-store'
import {
  _resetTokenRefreshForTests,
  logoutSession,
  refreshCoreTokens,
  setAuthStateListener,
  setSilentBrowserRefreshHandler,
  syncAuthStateFromSession
} from '../auth/token-refresh'
import { PUSH_ROTATE_MS, PUSH_SILENCE_LIMIT_MS, PUSH_TOKEN_REJECTED_RETRY_MS } from '../constants'
import {
  getPushStatus,
  reconcilePushChannel,
  retryPushChannel,
  startPushChannel,
  stopPushChannel
} from '../push/push-channel'
import { isNewMessage } from '../push/trouter-client'
import { setBridgeLocalToken, startBridgeServer } from '../server'
import { createError } from '../types/errors'
import { err, ok, type Result } from '../types/result'
import { getScheduler, resetSchedulerForTests } from '../utils/http'

class FakeSocket extends EventTarget {
  static readonly OPEN = 1
  static all: FakeSocket[] = []
  static get last(): FakeSocket {
    return FakeSocket.all[FakeSocket.all.length - 1]
  }

  readyState = 1
  sent: string[] = []

  constructor(readonly url: string) {
    super()
    FakeSocket.all.push(this)
  }

  send(text: string): void {
    this.sent.push(text)
  }

  close(): void {
    this.readyState = 3
  }

  receive(data: string): void {
    this.dispatchEvent(Object.assign(new Event('message'), { data }))
  }

  drop(): void {
    this.dispatchEvent(new Event('error'))
    this.dispatchEvent(Object.assign(new Event('close'), { code: 1006 }))
  }
}

const SESSION: TeamsSessionState = {
  cookies: [],
  origins: [
    {
      origin: 'https://teams.microsoft.com',
      localStorage: [
        {
          name: 'rt',
          value: JSON.stringify({
            credentialType: 'RefreshToken',
            secret: 'stored-refresh-token',
            clientId: 'client-1'
          })
        },
        {
          name: 'at',
          value: JSON.stringify({ credentialType: 'AccessToken', realm: 'tenant-1', secret: 'x' })
        }
      ]
    }
  ],
  refreshTokenIssuedAtMs: Date.now(),
  lastCoreRefreshAtMs: Date.now()
}

const CONNECTED = `5:1::${JSON.stringify({
  name: 'trouter.connected',
  args: [{ surl: 'https://callback.example/v4/f/abc/', ttl: 570000 }]
})}`

function messageRequest(
  messagetype: string,
  opts: { resourceType?: string; path?: string } = {}
): { id: number; url: string; headers: Record<string, string>; body: string } {
  return {
    id: 7,
    url: `/v4/f/abc/${opts.path ?? 'messaging'}`,
    headers: { 'MS-CV': 'cv1' },
    body: JSON.stringify({
      resourceType: opts.resourceType ?? 'NewMessage',
      resource: { messagetype, content: 'secret text' }
    })
  }
}

describe('teams-bridge push channel', () => {
  let tempDir: string
  let calls: Array<{ method: string; url: string; body: string }>
  let tokenResponse: () => Response | Promise<Response>
  let registerStatus: number
  let unregisterResponse: () => Response | Promise<Response>

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
    tempDir = mkdtempSync(join(tmpdir(), 'teams-bridge-push-'))
    _resetSessionStoreForTests()
    _resetTokenRefreshForTests()
    resetSchedulerForTests()
    setMasterKeyHex('d4'.repeat(32))
    setTeamsDataDir(tempDir)

    FakeSocket.all = []
    calls = []
    registerStatus = 202
    unregisterResponse = () => new Response(null, { status: 202 })
    tokenResponse = () =>
      new Response(JSON.stringify({ access_token: 'push-token', expires_in: 5000, scope: 's' }))
    vi.stubGlobal('WebSocket', FakeSocket)
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({ method: String(init.method), url: String(url), body: String(init.body ?? '') })
      if (String(url).includes('/oauth2/v2.0/token')) return tokenResponse()
      if (init.method === 'DELETE') return unregisterResponse()
      return new Response(null, { status: registerStatus })
    })

    await saveSessionState(structuredClone(SESSION))
    syncAuthStateFromSession()
    setAuthStateListener(() => void reconcilePushChannel())
  })

  afterEach(async () => {
    await stopPushChannel()
    vi.unstubAllGlobals()
    vi.useRealTimers()
    clearMasterKey()
    _resetTokenRefreshForTests()
    _resetSessionStoreForTests()
    rmSync(tempDir, { recursive: true, force: true })
  })

  const registrarCalls = (method: string): typeof calls =>
    calls.filter((c) => c.method === method && c.url.includes('/registrar/'))

  async function openSocket(count = 1): Promise<FakeSocket> {
    await vi.waitFor(() => expect(FakeSocket.all).toHaveLength(count))
    return FakeSocket.last
  }

  async function connect(): Promise<FakeSocket> {
    await startPushChannel()
    const socket = await openSocket()
    socket.receive('1::')
    socket.receive(CONNECTED)
    await vi.waitFor(() => expect(getPushStatus().connected).toBe(true))
    return socket
  }

  it('signs in, registers for chat only, reports inactive, and asks for a catch-up sync', async () => {
    const before = getPushStatus().seq
    const sessionFileBefore = statSync(sessionStatePath()).mtimeMs
    const socket = await connect()

    expect(new URL(socket.url).host).toBe('go.trouter.teams.microsoft.com')
    expect(socket.url).not.toContain('push-token')
    expect(socket.sent[0]).toContain('user.authenticate')
    expect(socket.sent[0]).toContain('Bearer push-token')
    expect(socket.sent.some((s) => s.includes('user.activity') && s.includes('"inactive"'))).toBe(true)

    const registrations = registrarCalls('POST')
    expect(registrations).toHaveLength(1)
    expect(registrations[0].body).toContain('"appId":"TeamsCDLWebWorker"')
    expect(getPushStatus().seq).toBe(before + 1)

    // The stored refresh token must not be rotated by this extra token request.
    const tokenBody = new URLSearchParams(calls[0].body)
    expect(tokenBody.get('scope')).toBe('https://ic3.teams.office.com/.default')
    expect(tokenBody.get('refresh_token')).toBe('stored-refresh-token')
    expect(statSync(sessionStatePath()).mtimeMs).toBe(sessionFileBefore)
  })

  it('answers every request but only signals for new messages', async () => {
    const socket = await connect()
    const { seq } = getPushStatus()

    socket.receive(`3:::${JSON.stringify(messageRequest('Control/Typing'))}`)
    expect(getPushStatus().seq).toBe(seq)
    expect(socket.sent.at(-1)).toContain('"status":200')
    expect(socket.sent.at(-1)).toContain('"MS-CV":"cv1.0"')

    socket.receive(`3:::${JSON.stringify(messageRequest('RichText/Html'))}`)
    expect(getPushStatus().seq).toBe(seq + 1)

    socket.receive(`5:3+::${JSON.stringify({ name: 'trouter.message_loss', args: [{}] })}`)
    expect(getPushStatus().seq).toBe(seq + 2)
    expect(socket.sent.some((s) => s.includes('trouter.processed_message_loss'))).toBe(true)
  })

  it('classifies chat events, including compressed ones, and tolerates malformed input', () => {
    expect(isNewMessage(messageRequest('Text'))).toBe(true)
    expect(isNewMessage(messageRequest('ThreadActivity/AddMember'))).toBe(true)
    expect(isNewMessage(messageRequest('ThreadActivity/MemberConsumptionHorizonUpdate'))).toBe(false)
    expect(isNewMessage(messageRequest('Control/ClearTyping'))).toBe(false)
    expect(isNewMessage(messageRequest('Text', { resourceType: 'MessageUpdate' }))).toBe(false)
    expect(isNewMessage(messageRequest('Text', { path: 'calling' }))).toBe(false)

    const plain = messageRequest('Text')
    const zipped = gzipSync(plain.body).toString('base64')
    expect(
      isNewMessage({
        ...plain,
        headers: { 'x-microsoft-skype-content-encoding': 'gzip' },
        body: zipped
      })
    ).toBe(true)
    expect(isNewMessage({ ...plain, body: JSON.stringify({ cp: zipped }) })).toBe(true)

    expect(isNewMessage({ ...plain, body: 'not json' })).toBe(false)
    expect(isNewMessage({ ...plain, body: JSON.stringify({ cp: 'AAAA' }) })).toBe(false)
    expect(
      isNewMessage({ ...plain, body: JSON.stringify({ resourceType: 'NewMessage', resource: null }) })
    ).toBe(true)
  })

  it('reconnects once after a drop with the same endpoint and signals again', async () => {
    const first = await connect()
    const { seq } = getPushStatus()
    first.drop()
    expect(getPushStatus()).toEqual({ connected: false, seq })

    await vi.advanceTimersByTimeAsync(10_000)
    const second = await openSocket(2)
    const endpoint = (s: FakeSocket): string | null => new URL(s.url).searchParams.get('epid')
    expect(endpoint(second)).toBe(endpoint(first))
    second.receive(CONNECTED)
    await vi.waitFor(() => expect(getPushStatus()).toEqual({ connected: true, seq: seq + 1 }))
  })

  it('detects a silently dead connection and renews a long-lived one', async () => {
    const first = await connect()
    await vi.advanceTimersByTimeAsync(PUSH_SILENCE_LIMIT_MS + 40_000)
    expect(first.sent.some((s) => s.includes('"ping"'))).toBe(true)
    const second = await openSocket(2)
    second.receive(CONNECTED)
    await vi.waitFor(() => expect(getPushStatus().connected).toBe(true))

    for (let elapsed = 0; elapsed < PUSH_ROTATE_MS + 60_000; elapsed += 30_000) {
      if (FakeSocket.all.length > 2) break
      second.receive('6:::1')
      await vi.advanceTimersByTimeAsync(30_000)
    }
    await openSocket(3)
    expect(calls.filter((c) => c.url.includes('/oauth2/'))).toHaveLength(3)
  })

  it('backs off when registration fails and retries a rejected token only every 15 minutes', async () => {
    registerStatus = 403
    await startPushChannel()
    ;(await openSocket()).receive(CONNECTED)
    await vi.waitFor(() => expect(FakeSocket.all[0].readyState).toBe(3))
    expect(getPushStatus().connected).toBe(false)

    tokenResponse = () =>
      new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'AADSTS70008' }), {
        status: 400
      })
    const tokenCalls = (): number => calls.filter((c) => c.url.includes('/oauth2/')).length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(tokenCalls()).toBe(2)
    await vi.advanceTimersByTimeAsync(PUSH_TOKEN_REJECTED_RETRY_MS - 120_000)
    expect(tokenCalls()).toBe(2)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(tokenCalls()).toBe(3)
    expect(FakeSocket.all).toHaveLength(1)
  })

  it('closes and unregisters on pause, reopens on resume, and serves its status locally', async () => {
    const first = await connect()
    const token = 'test-local-api-token-hex-1234567890'
    setBridgeLocalToken(token)
    vi.unstubAllGlobals()
    const realFetch = globalThis.fetch
    const fakeFetch = async (url: string, init: RequestInit): Promise<Response> => {
      if (String(url).startsWith('http://127.0.0.1')) return realFetch(url, init)
      calls.push({ method: String(init.method), url: String(url), body: '' })
      return String(url).includes('/oauth2/') ? tokenResponse() : new Response(null, { status: 202 })
    }
    vi.stubGlobal('fetch', fakeFetch)
    vi.stubGlobal('WebSocket', FakeSocket)

    const { server, port } = await startBridgeServer({ port: 0 })
    try {
      const call = async (method: string, path: string): Promise<{ data: unknown }> => {
        const res = await fetch(`http://127.0.0.1:${port}/internal/v1${path}`, {
          method,
          headers: { 'X-MailAgent-Local-Token': token }
        })
        return (await res.json()) as { data: unknown }
      }
      expect((await call('GET', '/push/status')).data).toEqual(getPushStatus())

      await call('POST', '/sync/pause')
      await vi.waitFor(() => expect(first.readyState).toBe(3))
      expect(registrarCalls('DELETE')).toHaveLength(1)
      expect(getPushStatus().connected).toBe(false)

      await call('POST', '/sync/resume')
      await openSocket(2)
    } finally {
      await closeServer(server)
    }
  })

  it('does not hold up the token refresh that polling depends on', async () => {
    tokenResponse = () => new Promise<Response>(() => undefined)
    await startPushChannel()
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    void refreshCoreTokens()
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    expect(new URLSearchParams(calls[1].body).get('scope')).toContain('substrate.office.com')
  })

  it('sends no token request once paused, even if one was already waiting', async () => {
    let finishRefresh: (result: Result<never, ReturnType<typeof createError>>) => void = () => undefined
    setSilentBrowserRefreshHandler(() => new Promise((resolve) => (finishRefresh = resolve)))
    const refresh = refreshCoreTokens({ forceBrowser: true })
    await startPushChannel()
    getScheduler().setSyncPaused(true)
    await reconcilePushChannel()
    finishRefresh(err(createError('BROWSER_ERROR', 'closed')))
    await refresh
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls).toHaveLength(0)
  })

  it('drops the socket at once on pause, and shutdown waits for a pending unregister', async () => {
    const socket = await connect()
    let finishUnregister: (response: Response) => void = () => undefined
    unregisterResponse = () => new Promise((resolve) => (finishUnregister = resolve))
    getScheduler().setSyncPaused(true)
    void reconcilePushChannel()
    expect(socket.readyState).toBe(3)

    let stopped = false
    const stopping = stopPushChannel().then(() => (stopped = true))
    await vi.advanceTimersByTimeAsync(500)
    expect(stopped).toBe(false)
    finishUnregister(new Response(null, { status: 202 }))
    await stopping
  })

  it('retries a rejected token as soon as the session is renewed', async () => {
    const accepted = tokenResponse
    tokenResponse = () => new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400 })
    await startPushChannel()
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    await vi.advanceTimersByTimeAsync(1_000)
    tokenResponse = accepted
    retryPushChannel()
    await vi.advanceTimersByTimeAsync(100)
    const socket = await openSocket()
    socket.receive(CONNECTED)
    await vi.waitFor(() => expect(getPushStatus().connected).toBe(true))

    retryPushChannel()
    await vi.advanceTimersByTimeAsync(100)
    expect(FakeSocket.all).toHaveLength(1)
  })

  describe('when the sign-in token has reached its 24 h limit', () => {
    const accepted = (): Response =>
      new Response(JSON.stringify({ access_token: 'push-token', expires_in: 5000, scope: 's' }))
    const expired = (): Response =>
      new Response(
        JSON.stringify({
          error: 'invalid_grant',
          error_description: 'AADSTS700084: The refresh token was issued to a single page app (SPA)'
        }),
        { status: 400 }
      )
    const jwt = (payload: object): string =>
      ['{"alg":"none"}', JSON.stringify(payload)].map((p) => Buffer.from(p).toString('base64url')).join('.') + '.s'
    const renewedSession = (): TeamsSessionState => {
      const state = structuredClone(SESSION)
      state.origins[0].localStorage.push({
        name: 'substrate',
        value: JSON.stringify({
          credentialType: 'AccessToken',
          realm: 'tenant-1',
          target: 'https://substrate.office.com/SubstrateSearch-Internal.ReadWrite',
          secret: jwt({ oid: 'o', tid: 'tenant-1', exp: Math.floor(Date.now() / 1000) + 3600 })
        })
      })
      return state
    }

    it('renews the session at once and connects', async () => {
      tokenResponse = expired
      const renew = vi.fn(async () => {
        tokenResponse = accepted
        const { cookies, origins } = renewedSession()
        return ok({ cookies, origins, userAgent: 'ua' })
      })
      setSilentBrowserRefreshHandler(renew)
      await connect()
      expect(renew).toHaveBeenCalledTimes(1)
    })

    it('tries one renewal per retry when the renewed token is still expired', async () => {
      tokenResponse = expired
      const renew = vi.fn(async () => {
        const { cookies, origins } = renewedSession()
        return ok({ cookies, origins, userAgent: 'ua' })
      })
      setSilentBrowserRefreshHandler(renew)
      await startPushChannel()
      await vi.waitFor(() => expect(renew).toHaveBeenCalledTimes(1))
      await vi.advanceTimersByTimeAsync(PUSH_TOKEN_REJECTED_RETRY_MS - 60_000)
      expect(renew).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(120_000)
      // Each attempt is refused, renews, and is refused again.
      await vi.waitFor(() => expect(calls).toHaveLength(4))
      expect(renew).toHaveBeenCalledTimes(2)
      expect(FakeSocket.all).toHaveLength(0)
    })

    it('keeps retrying when the renewed session cannot be saved', async () => {
      tokenResponse = expired
      const renew = vi.fn(async () => {
        rmSync(tempDir, { recursive: true, force: true })
        writeFileSync(tempDir, '')
        const { cookies, origins } = renewedSession()
        return ok({ cookies, origins, userAgent: 'ua' })
      })
      setSilentBrowserRefreshHandler(renew)
      await startPushChannel()
      await vi.waitFor(async () => {
        await vi.advanceTimersByTimeAsync(120_000)
        expect(renew).toHaveBeenCalledTimes(2)
      })
    })

    it('does not open the sign-in browser for any other rejection', async () => {
      tokenResponse = () =>
        new Response(
          JSON.stringify({ error: 'invalid_grant', error_description: 'AADSTS53003: blocked' }),
          { status: 400 }
        )
      const renew = vi.fn(async () => err(createError('BROWSER_ERROR', 'unused')))
      setSilentBrowserRefreshHandler(renew)
      await startPushChannel()
      await vi.waitFor(() => expect(calls).toHaveLength(1))
      await vi.advanceTimersByTimeAsync(PUSH_TOKEN_REJECTED_RETRY_MS + 60_000)
      expect(calls).toHaveLength(2)
      expect(renew).not.toHaveBeenCalled()
    })
  })

  it('closes on sign-out and does not reconnect', async () => {
    const socket = await connect()
    await logoutSession()
    await vi.waitFor(() => expect(socket.readyState).toBe(3))
    expect(registrarCalls('DELETE')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(PUSH_ROTATE_MS)
    expect(FakeSocket.all).toHaveLength(1)
  })

  it('stays closed while signed out', async () => {
    await logoutSession()
    await startPushChannel()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(calls).toHaveLength(0)
    expect(FakeSocket.all).toHaveLength(0)
  })
})

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()))
}
