import { EventEmitter } from 'events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (event: unknown, arg?: unknown) => Promise<unknown>>()
const callCliMock = vi.fn()
const stopServiceByNameMock = vi.fn(async (_name?: unknown) => undefined)
const restartServiceMock = vi.fn(async (_name?: unknown) => undefined)
const getCliApiKeyMock = vi.fn<() => Promise<string | null>>(async () => null)

let mockUserDataDir = '/tmp/unused'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => mockUserDataDir },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: {
    removeHandler: (channel: string) => handlers.delete(channel),
    handle: (channel: string, listener: (event: unknown, arg?: unknown) => Promise<unknown>) => {
      handlers.set(channel, listener)
    }
  }
}))

vi.mock('../../src/electron/main/cli_runner', () => ({
  callCli: (...args: unknown[]) => callCliMock(...args)
}))

vi.mock('../../src/electron/main/backend_lifecycle', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/electron/main/backend_lifecycle')>()
  return {
    ...actual,
    getBackendLifecycle: () => ({
      stopServiceByName: (...args: unknown[]) => stopServiceByNameMock(...args),
      restartService: (...args: unknown[]) => restartServiceMock(...args)
    })
  }
})

vi.mock('../../src/electron/main/keychain', () => ({
  getCliApiKey: () => getCliApiKeyMock()
}))

import { DAVMAIL_MANAGED_IPC } from '../../src/shared/davmailManagedContract'
import {
  _resetDavMailManagerForTests,
  DAVMAIL_VERSION,
  DavMailManager
} from '../../src/electron/main/davmail_manager'
import {
  _resetDavmailManagedHandlerStateForTests,
  registerDavmailManagedHandlers
} from '../../src/electron/main/handlers/davmail_managed'
import { refreshEnvPath } from '../../src/electron/main/lib/env-path'

function makeChild() {
  const ee = new EventEmitter() as EventEmitter & {
    pid: number
    killed: boolean
    exitCode: number | null
    signalCode: NodeJS.Signals | null
    stdout: EventEmitter & { resume: ReturnType<typeof vi.fn> }
    stderr: EventEmitter & { resume: ReturnType<typeof vi.fn> }
    kill: ReturnType<typeof vi.fn>
  }
  ee.pid = 77777
  ee.killed = false
  ee.exitCode = null
  ee.signalCode = null
  ee.stdout = Object.assign(new EventEmitter(), { resume: vi.fn() })
  ee.stderr = Object.assign(new EventEmitter(), { resume: vi.fn() })
  ee.kill = vi.fn((sig?: NodeJS.Signals) => {
    ee.killed = true
    ee.exitCode = 0
    ee.signalCode = sig ?? 'SIGTERM'
    queueMicrotask(() => ee.emit('exit', 0, ee.signalCode))
    return true
  })
  return ee
}

describe('davmailManaged IPC handlers', () => {
  let rootDir: string
  let envPath: string
  let mgr: DavMailManager

  beforeEach(() => {
    handlers.clear()
    callCliMock.mockReset()
    stopServiceByNameMock.mockReset().mockResolvedValue(undefined)
    restartServiceMock.mockReset().mockResolvedValue(undefined)
    getCliApiKeyMock.mockReset().mockResolvedValue(null)
    _resetDavmailManagedHandlerStateForTests()

    rootDir = mkdtempSync(join(tmpdir(), 'mailagent-davmail-ipc-'))
    mockUserDataDir = rootDir
    envPath = join(rootDir, '.env')
    writeFileSync(envPath, 'USER_EMAIL=alice@corp.com\n', 'utf8')
    process.env.MAILAGENT_ENV_FILE = envPath
    process.env.MAILAGENT_DATA_ROOT = rootDir
    delete process.env.MAILAGENT_CLI_API_KEY
    refreshEnvPath()

    const managedRoot = join(rootDir, 'davmail-managed')
    const binDir = join(managedRoot, 'bin', DAVMAIL_VERSION)
    mkdirSync(join(binDir, 'lib'), { recursive: true })
    writeFileSync(join(binDir, 'davmail.jar'), 'jar')

    mgr = new DavMailManager({
      resolveRoot: () => managedRoot,
      detectJavaOverride: () => ({ found: true, path: '/usr/bin/java', version: '21', major: 21 }),
      probePortFree: async () => true,
      tcpProbe: async () => true,
      spawnFn: (() => makeChild()) as unknown as typeof import('child_process').spawn
    })
    _resetDavMailManagerForTests(mgr)
    registerDavmailManagedHandlers()
  })

  afterEach(async () => {
    await mgr.stop()
    _resetDavMailManagerForTests(null)
    _resetDavmailManagedHandlerStateForTests()
    delete process.env.MAILAGENT_ENV_FILE
    delete process.env.MAILAGENT_DATA_ROOT
    delete process.env.MAILAGENT_CLI_API_KEY
    delete process.env.MAILAGENT_BACKEND
    delete process.env.DAVMAIL_MANAGED
    delete process.env.DAVMAIL_HOST
    delete process.env.DAVMAIL_IMAP_PORT
    delete process.env.DAVMAIL_SMTP_PORT
    delete process.env.DAVMAIL_CALDAV_PORT
    delete process.env.DAVMAIL_POC_MODE
    delete process.env.DAVMAIL_POC_CIPHER_KEY
    delete process.env.USER_EMAIL
    refreshEnvPath()
    await new Promise((resolve) => setTimeout(resolve, 25))
    rmSync(rootDir, { recursive: true, force: true })
  })

  async function invoke(ch: string, arg?: unknown): Promise<Record<string, unknown>> {
    const fn = handlers.get(ch)
    if (!fn) throw new Error(`Missing handler: ${ch}`)
    return (await fn({}, arg)) as Record<string, unknown>
  }

  it('enforces session binding, expiry, account mismatch, config drift, replay, and concurrency (P2-4)', async () => {
    await mgr.setup({ userEmail: 'bob@corp.com', authPreset: 'official_oidc', commitToEnv: true })

    callCliMock.mockResolvedValueOnce({
      session_id: 'sess-1',
      authorize_url: 'https://login.microsoftonline.com/common/oauth2/authorize',
      expires_at: Math.floor(Date.now() / 1000) + 600
    })

    const startRes = await invoke(DAVMAIL_MANAGED_IPC.authStart, { userEmail: 'bob@corp.com' })
    expect(startRes.ok).toBe(true)

    // Unknown session rejected
    const missingSess = await invoke(DAVMAIL_MANAGED_IPC.authComplete, {
      sessionId: 'unknown',
      callback: 'https://example.invalid/?code=1',
      userEmail: 'bob@corp.com'
    })
    expect(missingSess.ok).toBe(false)
    expect(missingSess.code).toBe('E_SESSION_EXPIRED')

    // Email mismatch rejected
    const wrongAcct = await invoke(DAVMAIL_MANAGED_IPC.authComplete, {
      sessionId: 'sess-1',
      callback: 'https://example.invalid/?code=1',
      userEmail: 'alice@corp.com'
    })
    expect(wrongAcct.ok).toBe(false)
    expect(wrongAcct.code).toBe('E_ACCOUNT_MISMATCH')

    // Reconfiguring preset invalidates previously started session
    await mgr.setup({ userEmail: 'bob@corp.com', authPreset: 'outlook_sim', commitToEnv: true })
    const drifted = await invoke(DAVMAIL_MANAGED_IPC.authComplete, {
      sessionId: 'sess-1',
      callback: 'https://example.invalid/?code=1',
      userEmail: 'bob@corp.com'
    })
    expect(drifted.ok).toBe(false)
    expect(drifted.code).toBe('E_CONFIG_CHANGED')

    // Fresh session + concurrency guard + single-use replay rejection
    callCliMock.mockResolvedValueOnce({
      session_id: 'sess-2',
      authorize_url: 'https://login.microsoftonline.com/common/oauth2/authorize',
      expires_at: Math.floor(Date.now() / 1000) + 600
    })
    await invoke(DAVMAIL_MANAGED_IPC.authStart, { userEmail: 'bob@corp.com' })

    let releaseCli!: (v: unknown) => void
    callCliMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseCli = resolve
        })
    )
    const p1 = invoke(DAVMAIL_MANAGED_IPC.authComplete, {
      sessionId: 'sess-2',
      callback: 'urn:ietf:wg:oauth:2.0:oob?code=valid',
      userEmail: 'bob@corp.com'
    })
    const pBusy = await invoke(DAVMAIL_MANAGED_IPC.authComplete, {
      sessionId: 'sess-2',
      callback: 'urn:ietf:wg:oauth:2.0:oob?code=valid',
      userEmail: 'bob@corp.com'
    })
    expect(pBusy.ok).toBe(false)
    expect(pBusy.code).toBe('E_BUSY')

    writeFileSync(mgr.tokenFilePath('bob@corp.com'), 'tok', 'utf8')
    releaseCli({ ok: true, stage: 'done', code: 'OK', message: 'ok' })
    const okRes = await p1
    expect(okRes.ok).toBe(true)

    const replay = await invoke(DAVMAIL_MANAGED_IPC.authComplete, {
      sessionId: 'sess-2',
      callback: 'urn:ietf:wg:oauth:2.0:oob?code=valid',
      userEmail: 'bob@corp.com'
    })
    expect(replay.ok).toBe(false)
    expect(replay.code).toBe('E_SESSION_EXPIRED')
  })

  it('passes needsAuth + conditional MAILAGENT_MANAGED_ONBOARDING_AUTH and stops backend before committing pendingActivation (P2-5, P1-1)', async () => {
    const setupRes = await invoke(DAVMAIL_MANAGED_IPC.setup, {
      userEmail: 'bob@corp.com',
      authPreset: 'official_oidc',
      commitToEnv: true
    })
    expect(setupRes.ok).toBe(true)
    expect(setupRes.pendingAuth).toBe(true)
    expect(readFileSync(envPath, 'utf8')).toBe('USER_EMAIL=alice@corp.com\n')

    callCliMock.mockResolvedValueOnce({
      session_id: 'sess-onb',
      authorize_url: 'https://login.microsoftonline.com/common/oauth2/authorize',
      expires_at: Math.floor(Date.now() / 1000) + 600
    })
    await invoke(DAVMAIL_MANAGED_IPC.authStart, { userEmail: 'bob@corp.com' })

    const order: string[] = []
    stopServiceByNameMock.mockImplementation(async (name: unknown) => {
      order.push(`stop:${String(name)}`)
      // .env 必须在停服务之后才提交
      expect(readFileSync(envPath, 'utf8')).toBe('USER_EMAIL=alice@corp.com\n')
    })
    restartServiceMock.mockImplementation(async (name: unknown) => {
      order.push(`restart:${String(name)}`)
      // 重启服务时 .env 必须已经提交为新账号
      expect(readFileSync(envPath, 'utf8')).toContain('USER_EMAIL=bob@corp.com')
    })

    callCliMock.mockImplementationOnce(async (_args: unknown, opts: { env?: Record<string, string>; needsAuth?: boolean; write?: boolean }) => {
      expect(opts.needsAuth).toBe(true)
      expect(opts.write).toBe(true)
      expect(opts.env?.MAILAGENT_MANAGED_ONBOARDING_AUTH).toBe('1')
      writeFileSync(mgr.tokenFilePath('bob@corp.com'), 'tok', 'utf8')
      order.push('cli:complete')
      return { ok: true, stage: 'done', code: 'OK', message: 'ok' }
    })

    const complete1 = await invoke(DAVMAIL_MANAGED_IPC.authComplete, {
      sessionId: 'sess-onb',
      callback: 'https://login.microsoftonline.com/common/oauth2/nativeclient?code=abc',
      userEmail: 'bob@corp.com'
    })
    expect(complete1.ok).toBe(true)
    expect(complete1.restartRequired).toBe(true)
    expect(order).toEqual([
      'cli:complete',
      'stop:serve',
      'stop:serve-api',
      'restart:serve',
      'restart:serve-api'
    ])
    expect(readFileSync(envPath, 'utf8')).toContain('USER_EMAIL=bob@corp.com')

    // 若已配置 MAILAGENT_CLI_API_KEY，不再注 onboarding 绕过标记
    process.env.MAILAGENT_CLI_API_KEY = 'secret-cli-key'
    callCliMock.mockResolvedValueOnce({
      session_id: 'sess-keyed',
      authorize_url: 'https://login.microsoftonline.com/common/oauth2/authorize',
      expires_at: Math.floor(Date.now() / 1000) + 600
    })
    await invoke(DAVMAIL_MANAGED_IPC.authStart, { userEmail: 'bob@corp.com' })
    callCliMock.mockImplementationOnce(async (_args: unknown, opts: { env?: Record<string, string>; needsAuth?: boolean }) => {
      expect(opts.needsAuth).toBe(true)
      expect(opts.env?.MAILAGENT_MANAGED_ONBOARDING_AUTH).toBeUndefined()
      return { ok: true, stage: 'done', code: 'OK', message: 'ok' }
    })

    const complete2 = await invoke(DAVMAIL_MANAGED_IPC.authComplete, {
      sessionId: 'sess-keyed',
      callback: 'https://login.microsoftonline.com/common/oauth2/nativeclient?code=def',
      userEmail: 'bob@corp.com'
    })
    expect(complete2.ok).toBe(true)
    expect(complete2.restartRequired).toBe(false)
    expect(complete2.servicesRestarted).toBe(false)
  })

  it('失败时 message 是给人看的话，技术原因只放 detail', async () => {
    const cliError = Object.assign(new Error('mailagent exit=1 code=E_CONFIG hint=stage=config'), {
      errorCode: 'E_CONFIG'
    })
    callCliMock.mockRejectedValueOnce(cliError)
    expect(await invoke(DAVMAIL_MANAGED_IPC.authStart, { userEmail: 'bob@corp.com' })).toEqual({
      ok: false,
      code: 'E_AUTH_START',
      message: '出了点问题，请重试。',
      detail: `E_CONFIG: ${cliError.message}`
    })

    await mgr.setup({ userEmail: 'bob@corp.com', authPreset: 'official_oidc', commitToEnv: true })
    const complete = async (sessionId: string): Promise<Record<string, unknown>> => {
      callCliMock.mockResolvedValueOnce({
        session_id: sessionId,
        authorize_url: 'https://login.microsoftonline.com/common/oauth2/authorize',
        expires_at: Math.floor(Date.now() / 1000) + 600
      })
      await invoke(DAVMAIL_MANAGED_IPC.authStart, { userEmail: 'bob@corp.com' })
      return invoke(DAVMAIL_MANAGED_IPC.authComplete, {
        sessionId,
        callback: 'https://example.invalid/?code=1',
        userEmail: 'bob@corp.com'
      })
    }

    callCliMock.mockReset()
    const failing = complete('sess-a')
    callCliMock.mockRejectedValueOnce(cliError)
    expect(await failing).toMatchObject({
      ok: false,
      stage: 'verify',
      message: '没能完成认证，请再试一次。仍然不行时，请重新获取链接。',
      detail: `E_CONFIG: ${cliError.message}`
    })

    vi.spyOn(mgr, 'recordAuthVerifiedAndCommit').mockReturnValueOnce({
      ok: false,
      error: { code: 'E_WRITE', message: '没能保存 DavMail 的设置，请重试。', detail: 'EACCES: .env' }
    })
    const unsaved = complete('sess-b')
    callCliMock.mockResolvedValueOnce({ ok: true, stage: 'done', code: 'OK', message: 'ok' })
    expect(await unsaved).toEqual({
      ok: false,
      stage: 'write',
      code: 'E_WRITE',
      message: '没能保存 DavMail 的设置，请重试。',
      detail: 'EACCES: .env'
    })

    await mgr.stop()
    vi.spyOn(mgr, 'startAndWaitReady').mockResolvedValueOnce(false)
    const stopped = await complete('sess-c')
    expect(stopped.message).toBe('DavMail 没能启动，暂时无法完成认证。请先启动 DavMail，再重试。')
    expect(stopped.detail).toContain('IMAP/SMTP 端口未就绪')
  })
})
