import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { ipcHandlers } = vi.hoisted(() => ({
  ipcHandlers: new Map<string, (...args: unknown[]) => Promise<unknown>>()
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => '/tmp/unused-userdata'
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) => Buffer.from(`wrapped:${plain}`, 'utf8'),
    decryptString: (buf: Buffer) => buf.toString('utf8').replace(/^wrapped:/, '')
  },
  utilityProcess: {
    fork: vi.fn()
  },
  BrowserWindow: {
    getAllWindows: () => []
  },
  session: {
    fromPartition: vi.fn(() => ({
      getUserAgent: () => 'Mozilla/5.0 Electron/39.0 MailAgent/4.1 Chrome/142.0',
      setUserAgent: vi.fn(),
      cookies: { get: vi.fn(async () => []), flushStore: vi.fn(async () => undefined) },
      clearStorageData: vi.fn(async () => undefined),
      clearCache: vi.fn(async () => undefined)
    }))
  },
  ipcMain: {
    handle: (ch: string, fn: (...args: unknown[]) => Promise<unknown>) => {
      ipcHandlers.set(ch, fn)
    }
  }
}))

import { EMBEDDED_BROWSER_PARTITION } from '@shared/embeddedBrowserContract'
import { TEAMS_IPC } from '@shared/lib/ipcChannels'
import { TEAMS_AUTH_PARTITION, type MainToBridgeMessage } from '@shared/teamsBridgeContract'

import { registerTeamsHandlers } from '../handlers/teams'
import {
  _resetLocalApiTokenForTests,
  getLocalApiToken,
  getTeamsBridgeToken
} from '../local_token'
import { ElectronPartitionAuthBrowser } from '../teams_auth_browser'
import {
  defaultStaleBridgeSweep,
  TeamsBridgeManager,
  type UtilityProcessLike
} from '../teams_bridge_manager'

class FakeUtilityProcess extends EventEmitter implements UtilityProcessLike {
  pid = 42424
  stdout = new PassThrough()
  stderr = new PassThrough()
  postedMessages: MainToBridgeMessage[] = []
  killed = false
  autoEmitListening = true
  overrideListeningNonce?: string
  listeningPort = 18799

  postMessage(message: MainToBridgeMessage): void {
    this.postedMessages.push(message)
    if (message.type === 'init-secrets' && this.autoEmitListening) {
      const nonce =
        this.overrideListeningNonce ??
        (message as { startupNonce?: string }).startupNonce ??
        ''
      queueMicrotask(() => {
        this.emit('message', {
          type: 'bridge-listening',
          startupNonce: nonce,
          port: this.listeningPort
        })
      })
    }
    if (message.type === 'shutdown') {
      queueMicrotask(() => this.emit('exit', 0))
    }
  }

  kill(): boolean {
    this.killed = true
    this.emit('exit', 1)
    return true
  }
}

describe('TeamsBridgeManager, AuthBrowser & IPC handlers', () => {
  let tempRoot: string
  let dataDir: string

  beforeEach(() => {
    ipcHandlers.clear()
    tempRoot = mkdtempSync(join(tmpdir(), 'teams-mgr-'))
    dataDir = join(tempRoot, 'teams')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    _resetLocalApiTokenForTests()
    rmSync(tempRoot, { recursive: true, force: true })
  })

  it('enforces opt-in gate: disabled by default and never spawns utilityProcess', async () => {
    const forkSpy = vi.fn()
    const mgr = new TeamsBridgeManager({
      resolveDataDir: () => dataDir,
      resolveLogRoot: () => tempRoot,
      resolvePort: () => 18799,
      forkProcess: forkSpy,
      staleSweep: () => undefined
    })

    expect(mgr.isEnabled()).toBe(false)
    const started = await mgr.startAndWaitReady(200)
    expect(started).toBe(false)
    expect(forkSpy).not.toHaveBeenCalled()

    const status = await mgr.getStatus()
    expect(status.enabled).toBe(false)
    expect(status.running).toBe(false)
    expect(status.connected).toBe(false)
  })

  it('fails closed when safeStorage encryption is unavailable', async () => {
    const forkSpy = vi.fn()
    const mgr = new TeamsBridgeManager({
      resolveDataDir: () => dataDir,
      resolveLogRoot: () => tempRoot,
      resolvePort: () => 18799,
      forkProcess: forkSpy,
      safeStorage: {
        isEncryptionAvailable: () => false,
        encryptString: () => Buffer.alloc(0),
        decryptString: () => ''
      },
      staleSweep: () => undefined
    })

    const res = await mgr.setEnabled(true)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.code).toBe('KEY_UNAVAILABLE')
    expect(forkSpy).not.toHaveBeenCalled()
  })

  it('wraps 32-byte master key with safeStorage (0600), sends secrets only via postMessage, drains redacted logs, and stops cleanly', async () => {
    const fakeChild = new FakeUtilityProcess()
    let spawnedEnv: NodeJS.ProcessEnv = {}
    let spawnedArgs: string[] = []
    let healthCall = 0

    const fetchSpy = vi.fn(async (url: RequestInfo | URL) => {
      const s = String(url)
      if (s.endsWith('/internal/v1/health')) {
        healthCall++
        const initMsg = fakeChild.postedMessages.find((m) => m.type === 'init-secrets') as
          | { startupNonce?: string }
          | undefined
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              status: 'ok',
              instanceNonce: initMsg?.startupNonce,
              authState: 'AUTH_REQUIRED',
              syncPaused: false,
              circuitState: 'CLOSED',
              circuitResetAtMs: null,
              account: null,
              lastRefreshAtMs: null,
              nextProactiveRefreshAtMs: null,
              scheme: 'electron-partition',
              queueDepth: { p0: 0, p1: 0, p2: 0 }
            }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      if (s.endsWith('/internal/v1/auth/status')) {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              hasSession: false,
              authState: 'AUTH_REQUIRED',
              capabilities: { messaging: false, calendar: false, substrate: false, graph: false },
              legacyDirExists: false,
              account: null,
              lastRefreshAtMs: null,
              refreshTokenIssuedAtMs: null,
              nextProactiveRefreshAtMs: null,
              expiresAtMs: {
                skypeToken: null,
                substrateToken: null,
                skypeSpacesToken: null,
                graphToken: null
              }
            }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response('{}', { status: 404 })
    })

    const mgr = new TeamsBridgeManager({
      resolveDataDir: () => dataDir,
      resolveLogRoot: () => tempRoot,
      resolvePort: () => 18799,
      getLocalToken: () => 'local-tok-abc',
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (plain) => Buffer.from(`wrapped:${plain}`, 'utf8'),
        decryptString: (buf) => buf.toString('utf8').replace(/^wrapped:/, '')
      },
      forkProcess: (_entry, args, opts) => {
        spawnedArgs = args
        spawnedEnv = opts.env
        return fakeChild
      },
      fetchFn: fetchSpy as unknown as typeof fetch,
      staleSweep: () => undefined
    })

    const enableRes = await mgr.setEnabled(true)
    expect(enableRes.ok).toBe(true)
    expect(healthCall).toBeGreaterThanOrEqual(1)

    // Key wrapped on disk with 0600
    const keyPath = mgr.masterKeyPath()
    expect(existsSync(keyPath)).toBe(true)
    expect(statSync(keyPath).mode & 0o777).toBe(0o600)

    // Master key & local token NEVER appear in CLI argv or env
    expect(spawnedArgs).toEqual([])
    expect(spawnedEnv.TEAMS_MASTER_KEY).toBeUndefined()
    expect(spawnedEnv.MAILAGENT_LOCAL_API_TOKEN).toBeUndefined()
    expect(spawnedEnv.TEAMS_DATA_DIR).toBe(dataDir)
    expect(spawnedEnv.TEAMS_UPLOAD_ROOTS).toBe(join(tempRoot, 'data', 'compose_staging'))

    // Secrets sent strictly via postMessage
    const initMsg = fakeChild.postedMessages.find((m) => m.type === 'init-secrets')
    expect(initMsg).toBeDefined()
    if (initMsg && initMsg.type === 'init-secrets') {
      expect(initMsg.masterKeyHex).toMatch(/^[0-9a-f]{64}$/)
      expect(initMsg.localApiToken).toBe('local-tok-abc')
    }

    // Secret redaction on log drain
    fakeChild.stdout.write('Authorization: Bearer eyJaaaaaaaaaa.bbbbbbbbbb.cccccccccc\n')
    await new Promise((r) => setTimeout(r, 30))
    await mgr.stop()

    const logContent = readFileSync(mgr.logFilePath(), 'utf8')
    expect(logContent).toContain('[REDACTED')
    expect(logContent).not.toContain('eyJaaaaaaaaaa')

    // Intentional stop does not leave child running
    expect(mgr.isRunning()).toBe(false)
    expect(fakeChild.postedMessages.some((m) => m.type === 'shutdown')).toBe(true)
  })

  it('registers all required Electron IPC channels cleanly and keeps persist:teams-auth isolated', async () => {
    expect(TEAMS_AUTH_PARTITION).toBe('persist:teams-auth')
    expect(TEAMS_AUTH_PARTITION).not.toBe(EMBEDDED_BROWSER_PARTITION)

    const authBrowser = new ElectronPartitionAuthBrowser()
    expect(authBrowser.getSanitizedUserAgent()).toBe('Mozilla/5.0 Chrome/142.0')

    const mgr = new TeamsBridgeManager({
      resolveDataDir: () => dataDir,
      resolveLogRoot: () => tempRoot,
      resolvePort: () => 18799,
      staleSweep: () => undefined
    })

    const unsub = registerTeamsHandlers(mgr)
    expect(ipcHandlers.has(TEAMS_IPC.status)).toBe(true)
    expect(ipcHandlers.has(TEAMS_IPC.login)).toBe(true)
    expect(ipcHandlers.has(TEAMS_IPC.logout)).toBe(true)
    expect(ipcHandlers.has(TEAMS_IPC.pause)).toBe(true)
    expect(ipcHandlers.has(TEAMS_IPC.resume)).toBe(true)
    expect(ipcHandlers.has(TEAMS_IPC.cleanupLegacy)).toBe(true)
    expect(ipcHandlers.has(TEAMS_IPC.setEnabled)).toBe(true)

    const status = (await ipcHandlers.get(TEAMS_IPC.status)!()) as { enabled: boolean }
    expect(status.enabled).toBe(false)

    const pauseRes = (await ipcHandlers.get(TEAMS_IPC.pause)!()) as {
      ok: boolean
      data: { syncPaused: boolean }
    }
    expect(pauseRes.ok).toBe(true)
    expect(pauseRes.data.syncPaused).toBe(true)

    const resumeRes = (await ipcHandlers.get(TEAMS_IPC.resume)!()) as {
      ok: boolean
      data: { syncPaused: boolean }
    }
    expect(resumeRes.ok).toBe(true)
    expect(resumeRes.data.syncPaused).toBe(false)

    unsub()
  })

  it('uses dedicated getTeamsBridgeToken distinct from getLocalApiToken by default (P0-01)', async () => {
    const ownerToken = getLocalApiToken()
    const bridgeToken = getTeamsBridgeToken()
    expect(bridgeToken).toMatch(/^[0-9a-f]{64}$/)
    expect(bridgeToken).not.toBe(ownerToken)

    const fakeChild = new FakeUtilityProcess()
    const fetchSpy = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const hdrs = new Headers(init?.headers)
      expect(hdrs.get('x-mailagent-local-token')).toBe(bridgeToken)
      expect(hdrs.get('x-mailagent-local-token')).not.toBe(ownerToken)
      const initMsg = fakeChild.postedMessages.find((m) => m.type === 'init-secrets') as
        | { startupNonce?: string }
        | undefined
      if (String(url).endsWith('/internal/v1/health')) {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              status: 'ok',
              instanceNonce: initMsg?.startupNonce,
              authState: 'AUTH_REQUIRED',
              syncPaused: false,
              circuitState: 'CLOSED',
              circuitResetAtMs: null,
              account: null,
              lastRefreshAtMs: null,
              nextProactiveRefreshAtMs: null,
              scheme: 'electron-partition',
              queueDepth: { p0: 0, p1: 0, p2: 0 }
            }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response(
        JSON.stringify({
          ok: true,
          data: {
            hasSession: false,
            authState: 'AUTH_REQUIRED',
            capabilities: { messaging: false, calendar: false, substrate: false, graph: false },
            legacyDirExists: false,
            account: null,
            lastRefreshAtMs: null,
            refreshTokenIssuedAtMs: null,
            nextProactiveRefreshAtMs: null,
            expiresAtMs: {
              skypeToken: null,
              substrateToken: null,
              skypeSpacesToken: null,
              graphToken: null
            }
          }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    })

    const mgr = new TeamsBridgeManager({
      resolveDataDir: () => dataDir,
      resolveLogRoot: () => tempRoot,
      resolvePort: () => 18799,
      forkProcess: () => fakeChild,
      fetchFn: fetchSpy as unknown as typeof fetch,
      staleSweep: () => undefined
    })

    const res = await mgr.setEnabled(true)
    expect(res.ok).toBe(true)
    const initMsg = fakeChild.postedMessages.find((m) => m.type === 'init-secrets') as
      | { localApiToken?: string; startupNonce?: string }
      | undefined
    expect(initMsg?.localApiToken).toBe(bridgeToken)
    expect(initMsg?.startupNonce).toMatch(/^[0-9a-f]{32}$/)
    await mgr.stop()
  })

  it('fails closed with PORT_IN_USE before fork or probeHealth when port has a live listener (P0-01)', async () => {
    const net = await import('node:net')
    const occupiedServer = net.createServer()
    await new Promise<void>((resolve) => {
      occupiedServer.listen(0, '127.0.0.1', () => resolve())
    })
    const addr = occupiedServer.address()
    const busyPort = typeof addr === 'object' && addr ? addr.port : 0

    try {
      await expect(defaultStaleBridgeSweep(busyPort)).rejects.toMatchObject({
        bridgeCode: 'PORT_IN_USE'
      })

      const forkSpy = vi.fn()
      const fetchSpy = vi.fn()
      const mgr = new TeamsBridgeManager({
        resolveDataDir: () => dataDir,
        resolveLogRoot: () => tempRoot,
        resolvePort: () => busyPort,
        forkProcess: forkSpy,
        fetchFn: fetchSpy as unknown as typeof fetch
      })

      const res = await mgr.setEnabled(true)
      expect(res.ok).toBe(false)
      if (!res.ok) expect(res.error.code).toBe('PORT_IN_USE')
      expect(forkSpy).not.toHaveBeenCalled()
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      await new Promise<void>((resolve) => occupiedServer.close(() => resolve()))
    }
  })

  it('awaits matching bridge-listening startupNonce before probeHealth and verifies health.instanceNonce (P0-01)', async () => {
    const fakeChild = new FakeUtilityProcess()
    fakeChild.autoEmitListening = false
    const fetchSpy = vi.fn()

    const mgr = new TeamsBridgeManager({
      resolveDataDir: () => dataDir,
      resolveLogRoot: () => tempRoot,
      resolvePort: () => 18799,
      forkProcess: () => fakeChild,
      fetchFn: fetchSpy as unknown as typeof fetch,
      staleSweep: () => undefined
    })

    // Wrong nonce in bridge-listening -> never calls probeHealth
    await mgr.setEnabled(false)
    const startPromise = (async () => {
      ;(mgr as unknown as { writeConfigPatch: (p: { enabled: boolean }) => void }).writeConfigPatch({
        enabled: true
      })
      return mgr.startAndWaitReady(120)
    })()

    await new Promise((r) => setTimeout(r, 10))
    fakeChild.emit('message', { type: 'bridge-listening', startupNonce: 'wrong-nonce', port: 18799 })
    expect(await startPromise).toBe(false)
    expect(fetchSpy).not.toHaveBeenCalled()
    await mgr.stop()

    // Matching bridge-listening, but mismatched health.instanceNonce -> fails ready
    const fakeChild2 = new FakeUtilityProcess()
    const fetchMismatch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          data: { status: 'ok', instanceNonce: 'imposter-nonce', authState: 'AUTH_REQUIRED' }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )
    const mgr2 = new TeamsBridgeManager({
      resolveDataDir: () => dataDir,
      resolveLogRoot: () => tempRoot,
      resolvePort: () => 18799,
      forkProcess: () => fakeChild2,
      fetchFn: fetchMismatch as unknown as typeof fetch,
      staleSweep: () => undefined
    })
    ;(mgr2 as unknown as { writeConfigPatch: (p: { enabled: boolean }) => void }).writeConfigPatch({
      enabled: true
    })
    const res2 = await mgr2.startAndWaitReady(350)
    expect(res2).toBe(false)
    expect(fetchMismatch).toHaveBeenCalled()
    await mgr2.stop()
  })

  it('tells the user in the notification center when the bridge needs a new sign-in', async () => {
    const publish = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response('{}', { status: 200 }))
    const fakeChild = new FakeUtilityProcess()
    const mgr = new TeamsBridgeManager({
      resolveDataDir: () => dataDir,
      resolveLogRoot: () => tempRoot,
      resolvePort: () => 18799,
      forkProcess: () => fakeChild,
      fetchFn: (async () => {
        const initMsg = fakeChild.postedMessages.find((m) => m.type === 'init-secrets') as
          | { startupNonce?: string }
          | undefined
        return Response.json({
          ok: true,
          data: { status: 'ok', instanceNonce: initMsg?.startupNonce, authState: 'OK' }
        })
      }) as unknown as typeof fetch,
      staleSweep: () => undefined
    })
    await mgr.setEnabled(true)

    fakeChild.emit('message', { type: 'auth-state-changed', authState: 'OK' })
    expect(publish).not.toHaveBeenCalled()

    fakeChild.emit('message', { type: 'auth-state-changed', authState: 'REAUTH_REQUIRED' })
    expect(publish).toHaveBeenCalledTimes(1)
    const [url, init] = publish.mock.calls[0]
    expect(String(url)).toMatch(/\/notifications\/publish$/)
    expect(JSON.parse(String(init?.body))).toMatchObject({
      category: 'action_required',
      title: 'Teams 登录已失效',
      dedupe_key: 'teams:reauth_required',
      payload: { link: { type: 'teams_reauth' } }
    })
    await mgr.stop()
  })

  it('does not reset restartAttempts immediately on probeHealth; resets only after stable run timer (P2-07)', async () => {
    vi.useFakeTimers()
    const fakeChild = new FakeUtilityProcess()
    const fetchSpy = vi.fn(async (url: RequestInfo | URL) => {
      const initMsg = fakeChild.postedMessages.find((m) => m.type === 'init-secrets') as
        | { startupNonce?: string }
        | undefined
      if (String(url).endsWith('/internal/v1/health')) {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              status: 'ok',
              instanceNonce: initMsg?.startupNonce,
              authState: 'AUTH_REQUIRED',
              syncPaused: false,
              circuitState: 'CLOSED',
              circuitResetAtMs: null,
              account: null,
              lastRefreshAtMs: null,
              nextProactiveRefreshAtMs: null,
              scheme: 'electron-partition',
              queueDepth: { p0: 0, p1: 0, p2: 0 }
            }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response('{}', { status: 404 })
    })

    const mgr = new TeamsBridgeManager({
      resolveDataDir: () => dataDir,
      resolveLogRoot: () => tempRoot,
      resolvePort: () => 18799,
      forkProcess: () => fakeChild,
      fetchFn: fetchSpy as unknown as typeof fetch,
      staleSweep: () => undefined,
      crashStableRunMs: 1000
    })

    ;(mgr as unknown as { writeConfigPatch: (p: { enabled: boolean }) => void }).writeConfigPatch({
      enabled: true
    })
    ;(mgr as unknown as { restartAttempts: number }).restartAttempts = 3

    const readyPromise = mgr.startAndWaitReady(2000)
    await vi.advanceTimersByTimeAsync(10)
    expect(await readyPromise).toBe(true)

    // Immediately after readiness, restartAttempts must NOT be reset yet
    expect((mgr as unknown as { restartAttempts: number }).restartAttempts).toBe(3)

    // After continuous uptime >= crashStableRunMs, timer resets restartAttempts
    await vi.advanceTimersByTimeAsync(1050)
    expect((mgr as unknown as { restartAttempts: number }).restartAttempts).toBe(0)
    await mgr.stop()
  })

  it('propagates bridge logout and clearProfile errors without swallowing them (P1-08)', async () => {
    const clearProfile = vi.fn(async () => {
      throw new Error('clearProfile disk error')
    })
    const fakeAuthBrowser = {
      scheme: 'electron-partition' as const,
      interactiveLogin: vi.fn(),
      silentRefresh: vi.fn(),
      clearProfile
    }

    const mgrOffline = new TeamsBridgeManager({
      resolveDataDir: () => dataDir,
      resolveLogRoot: () => tempRoot,
      resolvePort: () => 18799,
      authBrowser: fakeAuthBrowser,
      staleSweep: () => undefined
    })

    const failClear = await mgrOffline.logout()
    expect(failClear.ok).toBe(false)
    if (!failClear.ok) expect(failClear.error.message).toContain('clearProfile disk error')

    // Bridge HTTP logout failure also returns ok: false
    const fakeChild = new FakeUtilityProcess()
    const fetchSpy = vi.fn(async (url: RequestInfo | URL) => {
      const s = String(url)
      const initMsg = fakeChild.postedMessages.find((m) => m.type === 'init-secrets') as
        | { startupNonce?: string }
        | undefined
      if (s.endsWith('/internal/v1/health')) {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              status: 'ok',
              instanceNonce: initMsg?.startupNonce,
              authState: 'OK',
              syncPaused: false,
              circuitState: 'CLOSED',
              circuitResetAtMs: null,
              account: null,
              lastRefreshAtMs: null,
              nextProactiveRefreshAtMs: null,
              scheme: 'electron-partition',
              queueDepth: { p0: 0, p1: 0, p2: 0 }
            }
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      if (s.endsWith('/internal/v1/auth/logout')) {
        return new Response(
          JSON.stringify({ ok: false, error: { code: 'UPSTREAM_ERROR', message: 'unlink failed' } }),
          { status: 500, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response('{}', { status: 404 })
    })

    const clearOk = vi.fn(async () => undefined)
    const mgrOnline = new TeamsBridgeManager({
      resolveDataDir: () => dataDir,
      resolveLogRoot: () => tempRoot,
      resolvePort: () => 18799,
      forkProcess: () => fakeChild,
      fetchFn: fetchSpy as unknown as typeof fetch,
      authBrowser: {
        scheme: 'electron-partition',
        interactiveLogin: vi.fn(),
        silentRefresh: vi.fn(),
        clearProfile: clearOk
      },
      staleSweep: () => undefined
    })

    ;(mgrOnline as unknown as { writeConfigPatch: (p: { enabled: boolean }) => void }).writeConfigPatch({
      enabled: true
    })
    expect(await mgrOnline.startAndWaitReady(1000)).toBe(true)

    const logoutRes = await mgrOnline.logout()
    expect(logoutRes.ok).toBe(false)
    if (!logoutRes.ok) expect(logoutRes.error.message).toContain('unlink failed')
    expect(clearOk).toHaveBeenCalledTimes(1)
    await mgrOnline.stop()
  })

  it('disconnects teams_account and cancels queued teams_outbound in teams_store.db on logout (P1-11)', async () => {
    const Database = (await import('better-sqlite3')).default
    const teamsDbPath = join(tempRoot, 'teams_store.db')
    const seedDb = new Database(teamsDbPath)
    seedDb.exec(`
      CREATE TABLE teams_account (account_id TEXT PRIMARY KEY, auth_state TEXT NOT NULL, updated_at_ms INTEGER NOT NULL);
      CREATE TABLE teams_outbound (outbound_id TEXT PRIMARY KEY, status TEXT NOT NULL, error_code TEXT, error_message TEXT, updated_at_ms INTEGER NOT NULL);
      INSERT INTO teams_account VALUES ('acct-1', 'ok', 1000);
      INSERT INTO teams_outbound VALUES ('out-q-1', 'queued', NULL, NULL, 1000);
      INSERT INTO teams_outbound VALUES ('out-s-1', 'sent', NULL, NULL, 1000);
    `)
    seedDb.close()

    const mgr = new TeamsBridgeManager({
      resolveDataDir: () => dataDir,
      resolveLogRoot: () => tempRoot,
      resolveTeamsDbPath: () => teamsDbPath,
      authBrowser: {
        scheme: 'electron-partition',
        interactiveLogin: vi.fn(),
        silentRefresh: vi.fn(),
        clearProfile: vi.fn(async () => undefined)
      },
      staleSweep: () => undefined
    })

    const out = await mgr.logout()
    expect(out.ok).toBe(true)

    const verifyDb = new Database(teamsDbPath, { readonly: true })
    const acct = verifyDb.prepare('SELECT auth_state FROM teams_account WHERE account_id = ?').get('acct-1') as {
      auth_state: string
    }
    const qRow = verifyDb
      .prepare('SELECT status, error_code FROM teams_outbound WHERE outbound_id = ?')
      .get('out-q-1') as { status: string; error_code: string | null }
    const sRow = verifyDb
      .prepare('SELECT status FROM teams_outbound WHERE outbound_id = ?')
      .get('out-s-1') as { status: string }
    verifyDb.close()

    expect(acct.auth_state).toBe('disconnected')
    expect(qRow.status).toBe('cancelled')
    expect(qRow.error_code).toBe('AUTH_REQUIRED')
    expect(sRow.status).toBe('sent')
  })
})
