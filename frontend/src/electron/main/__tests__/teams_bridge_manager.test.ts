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
import { ElectronPartitionAuthBrowser } from '../teams_auth_browser'
import { TeamsBridgeManager, type UtilityProcessLike } from '../teams_bridge_manager'

class FakeUtilityProcess extends EventEmitter implements UtilityProcessLike {
  pid = 42424
  stdout = new PassThrough()
  stderr = new PassThrough()
  postedMessages: MainToBridgeMessage[] = []
  killed = false

  postMessage(message: MainToBridgeMessage): void {
    this.postedMessages.push(message)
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
    vi.restoreAllMocks()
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
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              status: 'ok',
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
})
