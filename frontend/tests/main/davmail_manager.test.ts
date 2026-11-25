import { EventEmitter } from 'events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Writable } from 'stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp/unused' }
}))

import { computeOAuthConfigFingerprint } from '../../src/shared/davmailManagedContract'
import {
  buildDavmailProperties,
  DAVMAIL_MANAGED_MARKER,
  DAVMAIL_NATIVE_REDIRECT_URI,
  DAVMAIL_OFFICIAL_CLIENT_ID,
  DAVMAIL_OOB_REDIRECT_URI,
  DAVMAIL_OUTLOOK_CLIENT_ID,
  DAVMAIL_VERSION,
  DAVMAIL_ZIP_URL,
  DAVMAIL_ZIP_URLS,
  DavMailManager,
  parseDavmailPropertiesSummary,
  parseJavaMajorVersion,
  toJavaPropertiesPath
} from '../../src/electron/main/davmail_manager'
import { refreshEnvPath } from '../../src/electron/main/lib/env-path'

describe('parseJavaMajorVersion', () => {
  it('parses modern and legacy Java version strings cleanly', () => {
    expect(parseJavaMajorVersion('openjdk version "26.0.1" 2026-04-21')).toEqual({
      version: '26.0.1',
      major: 26
    })
    expect(parseJavaMajorVersion('openjdk version "21.0.5" 2024-10-15')).toEqual({
      version: '21.0.5',
      major: 21
    })
    expect(parseJavaMajorVersion('java version "17.0.12"')).toEqual({
      version: '17.0.12',
      major: 17
    })
    expect(parseJavaMajorVersion('java version "1.8.0_392"')).toEqual({
      version: '1.8.0_392',
      major: 8
    })
    expect(parseJavaMajorVersion('No Java runtime present')).toBeNull()
  })
})

describe('buildDavmailProperties & parseDavmailPropertiesSummary', () => {
  it('writes ASCII-only official_oidc properties with forward slashes and deltaSync=false', () => {
    const text = buildDavmailProperties({
      authPreset: 'official_oidc',
      imapPort: 1143,
      smtpPort: 1025,
      caldavPort: 1081,
      tokenFilePath: 'C:\\Users\\Alice\\MailAgent\\davmail-managed\\token\\token.dat',
      logFilePath: 'C:\\Users\\Alice\\MailAgent\\davmail-managed\\logs\\davmail.log'
    })

    // Strictly ASCII
    expect(/^[\x00-\x7f]*$/.test(text)).toBe(true)
    expect(text).toContain('davmail.mode=O365Graph')
    expect(text).toContain('davmail.authentication=O365Manual')
    expect(text).toContain('davmail.graph.deltaSync=false')
    expect(text).toContain('davmail.enableOidc=true')
    expect(text).toContain(`davmail.oauth.clientId=${DAVMAIL_OFFICIAL_CLIENT_ID}`)
    expect(text).toContain('davmail.oauth.tenantId=common')
    expect(text).toContain(`davmail.oauth.redirectUri=${DAVMAIL_NATIVE_REDIRECT_URI}`)
    expect(text).toContain(
      'davmail.oauth.tokenFilePath=C:/Users/Alice/MailAgent/davmail-managed/token/token.dat'
    )
    expect(text).not.toContain('C:\\Users\\')

    // No inline '#' comments on non-comment lines
    for (const line of text.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      expect(trimmed).not.toContain('#')
    }

    const summary = parseDavmailPropertiesSummary(text, true)
    expect(summary).toEqual({
      authPreset: 'official_oidc',
      clientId: DAVMAIL_OFFICIAL_CLIENT_ID,
      tenantId: 'common',
      redirectUri: DAVMAIL_NATIVE_REDIRECT_URI,
      scope: undefined,
      imapPort: 1143,
      smtpPort: 1025,
      caldavPort: 1081,
      hasToken: true
    })
  })

  it('writes custom OIDC overrides and round-trips outlook_sim preset', () => {
    const customOidc = buildDavmailProperties({
      authPreset: 'official_oidc',
      clientId: 'my-client-id',
      tenantId: 'my-tenant-id',
      redirectUri: 'https://example.com/callback',
      scope: 'openid profile offline_access Mail.ReadWrite',
      imapPort: 11143,
      smtpPort: 11025,
      caldavPort: 11081,
      tokenFilePath: '/tmp/token.dat',
      logFilePath: '/tmp/davmail.log',
      folderSizeLimit: 1000
    })
    expect(parseDavmailPropertiesSummary(customOidc, false)).toEqual({
      authPreset: 'official_oidc',
      clientId: 'my-client-id',
      tenantId: 'my-tenant-id',
      redirectUri: 'https://example.com/callback',
      scope: 'openid profile offline_access Mail.ReadWrite',
      imapPort: 11143,
      smtpPort: 11025,
      caldavPort: 11081,
      hasToken: false
    })
    expect(customOidc).toContain('davmail.folderSizeLimit=1000')

    const outlook = buildDavmailProperties({
      authPreset: 'outlook_sim',
      imapPort: 1143,
      smtpPort: 1025,
      caldavPort: 1081,
      tokenFilePath: '/tmp/token.dat',
      logFilePath: '/tmp/davmail.log'
    })
    expect(outlook).toContain('davmail.enableOidc=false')
    expect(outlook).toContain(`davmail.oauth.clientId=${DAVMAIL_OUTLOOK_CLIENT_ID}`)
    expect(outlook).toContain(`davmail.oauth.redirectUri=${DAVMAIL_OOB_REDIRECT_URI}`)
    expect(parseDavmailPropertiesSummary(outlook, false).authPreset).toBe('outlook_sim')
  })

  it('normalizes backslashes and escapes non-ASCII / control chars via toJavaPropertiesPath', () => {
    expect(toJavaPropertiesPath('C:\\a\\b\\c')).toBe('C:/a/b/c')
    expect(toJavaPropertiesPath('C:\\Users\\张三 😀\\token.dat')).toBe(
      'C:/Users/\\u5f20\\u4e09 \\ud83d\\ude00/token.dat'
    )
    const props = buildDavmailProperties({
      authPreset: 'official_oidc',
      tenantId: '租户A',
      scope: 'openid Mail.Read 😀',
      imapPort: 1143,
      smtpPort: 1025,
      caldavPort: 1081,
      tokenFilePath: 'C:\\Users\\张三\\token.dat',
      logFilePath: 'C:\\Users\\张三\\davmail.log'
    })
    expect(/^[\x00-\x7f]*$/.test(props)).toBe(true)
    const roundTrip = parseDavmailPropertiesSummary(props, false)
    expect(roundTrip.tenantId).toBe('租户A')
    expect(roundTrip.scope).toBe('openid Mail.Read 😀')
  })
})

describe('DavMailManager lifecycle & setup', () => {
  let rootDir: string
  let envPath: string

  beforeEach(() => {
    rootDir = mkdtempSync(join(tmpdir(), 'mailagent-davmail-mgr-'))
    envPath = join(rootDir, '.env')
    writeFileSync(envPath, 'USER_EMAIL=user@example.com\n', 'utf8')
    process.env.MAILAGENT_ENV_FILE = envPath
    process.env.MAILAGENT_DATA_ROOT = rootDir
    refreshEnvPath()
  })

  afterEach(() => {
    delete process.env.MAILAGENT_ENV_FILE
    delete process.env.MAILAGENT_DATA_ROOT
    delete process.env.SYNC_STORE_DB_PATH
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
    rmSync(rootDir, { recursive: true, force: true })
  })

  function seedInstalledBin(managedRoot: string): void {
    const binDir = join(managedRoot, 'bin', DAVMAIL_VERSION)
    mkdirSync(join(binDir, 'lib'), { recursive: true })
    writeFileSync(join(binDir, 'davmail.jar'), 'jar')
  }

  function makeMockChild(opts: { ignoreSigterm?: boolean } = {}) {
    const ee = new EventEmitter() as EventEmitter & {
      pid: number
      killed: boolean
      exitCode: number | null
      signalCode: NodeJS.Signals | null
      stdout: EventEmitter & { resume: ReturnType<typeof vi.fn> }
      stderr: EventEmitter & { resume: ReturnType<typeof vi.fn> }
      kill: ReturnType<typeof vi.fn>
    }
    ee.pid = 99999
    ee.killed = false
    ee.exitCode = null
    ee.signalCode = null
    ee.stdout = Object.assign(new EventEmitter(), { resume: vi.fn() })
    ee.stderr = Object.assign(new EventEmitter(), { resume: vi.fn() })
    ee.kill = vi.fn((sig?: NodeJS.Signals) => {
      ee.killed = true
      if (opts.ignoreSigterm && sig === 'SIGTERM') {
        return true
      }
      ee.exitCode = 0
      ee.signalCode = sig ?? 'SIGTERM'
      queueMicrotask(() => ee.emit('exit', 0, ee.signalCode))
      return true
    })
    return ee
  }

  it('ensureCipherKey persists 0600 secret file and reuses it across calls', () => {
    const mgr = new DavMailManager({ resolveRoot: () => join(rootDir, 'davmail-managed') })
    const k1 = mgr.ensureCipherKey()
    const k2 = mgr.ensureCipherKey()
    expect(k1.length).toBeGreaterThanOrEqual(24)
    expect(k1).toBe(k2)
    expect(statSync(mgr.cipherKeyPath()).mode & 0o777).toBe(0o600)
  })

  it('setup defers .env commit via pendingAuth until OAuth verifies account+config, then reuses verified setup', async () => {
    const managedRoot = join(rootDir, 'davmail-managed')
    seedInstalledBin(managedRoot)

    const spawnCalls: Array<{ exe: string; args: string[] }> = []
    const mgr = new DavMailManager({
      resolveRoot: () => managedRoot,
      detectJavaOverride: () => ({
        found: true,
        path: '/usr/bin/java',
        version: '21.0.5',
        major: 21,
        source: 'system'
      }),
      // Simulate default ports 1143/1025/1081 busy (e.g. external bridge), fallbacks free.
      probePortFree: async (port) => port > 10000,
      tcpProbe: async () => true,
      spawnFn: ((exe: string, args: string[]) => {
        spawnCalls.push({ exe, args })
        return makeMockChild()
      }) as unknown as typeof import('child_process').spawn
    })

    const progressStages: string[] = []
    const res = await mgr.setup(
      {
        userEmail: 'user@example.com',
        authPreset: 'official_oidc',
        commitToEnv: true
      },
      (ev) => progressStages.push(ev.stage)
    )

    expect(res.ok).toBe(true)
    if (!res.ok) return

    expect(res.pendingAuth).toBe(true)
    expect(res.restartRequired).toBe(false)
    expect(res.status.running).toBe(true)
    expect(res.status.ports.imapPort).toBe(11143)
    expect(res.status.ports.smtpPort).toBe(11025)
    expect(res.status.ports.caldavPort).toBe(11081)
    expect(res.status.verifiedAccount).toBeNull()
    expect(res.status.pendingActivation).toBe(true)
    expect(spawnCalls).toHaveLength(1)
    expect(spawnCalls[0].exe).toBe('/usr/bin/java')
    expect(spawnCalls[0].args).toContain(DAVMAIL_MANAGED_MARKER)
    expect(progressStages).toEqual(['checking_java', 'writing_config', 'starting', 'ready'])

    const propsText = readFileSync(mgr.propertiesPath(), 'utf8')
    expect(propsText).toContain('davmail.imapPort=11143')
    expect(propsText).toContain('davmail.enableOidc=true')
    expect(propsText).toContain('davmail.graph.deltaSync=false')
    // .env 尚未提交
    expect(readFileSync(envPath, 'utf8')).toBe('USER_EMAIL=user@example.com\n')

    // 模拟 authComplete 写入按账号隔离的 token.dat 并提交待激活配置
    const tokenPath = mgr.tokenFilePath('user@example.com')
    expect(tokenPath).not.toBe(mgr.tokenFilePath('other@example.com'))
    writeFileSync(tokenPath, 'encrypted-token', 'utf8')
    const fp = computeOAuthConfigFingerprint({ authPreset: 'official_oidc' })
    expect(mgr.hasPendingActivationFor('USER@EXAMPLE.COM', fp)).toBe(true)

    const commitRes = mgr.recordAuthVerifiedAndCommit('user@example.com', fp)
    expect(commitRes).toEqual({ ok: true, committed: true, restartRequired: true })

    const envText = readFileSync(envPath, 'utf8')
    expect(envText).toContain('MAILAGENT_BACKEND=davmail')
    expect(envText).toContain('DAVMAIL_MANAGED=true')
    expect(envText).toContain('DAVMAIL_IMAP_PORT=11143')
    expect(envText).toContain('DAVMAIL_POC_MODE=false')
    expect(envText).toContain(`DAVMAIL_POC_CIPHER_KEY=${mgr.ensureCipherKey()}`)

    // 已认证的同一账号+配置再次 setup 可直接就绪
    const res2 = await mgr.setup({
      userEmail: 'USER@EXAMPLE.COM',
      authPreset: 'official_oidc',
      commitToEnv: true
    })
    expect(res2.ok).toBe(true)
    if (!res2.ok) return
    expect(res2.pendingAuth).toBe(false)
    expect(res2.status.verifiedAccount).toBe('user@example.com')

    await mgr.stop()
    expect(mgr.isRunning()).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 25))
  })

  it('invalidates verified state and defers .env switch when USER_EMAIL changes before OAuth completes', async () => {
    const managedRoot = join(rootDir, 'davmail-managed')
    seedInstalledBin(managedRoot)

    const mgr = new DavMailManager({
      resolveRoot: () => managedRoot,
      detectJavaOverride: () => ({ found: true, path: '/usr/bin/java', version: '21', major: 21 }),
      probePortFree: async () => true,
      tcpProbe: async () => true,
      spawnFn: (() => makeMockChild()) as unknown as typeof import('child_process').spawn
    })

    // 先为旧用户写入 verified 状态
    const fp = computeOAuthConfigFingerprint({ authPreset: 'official_oidc' })
    const oldToken = mgr.tokenFilePath('user@example.com')
    mkdirSync(join(oldToken, '..'), { recursive: true })
    writeFileSync(oldToken, 'old-token', 'utf8')
    mgr.recordAuthVerifiedAndCommit('user@example.com', fp)

    // 切换成新账号 bob@example.com → 清空已认证标记，未认证前不改 .env
    const setupBob = await mgr.setup({
      userEmail: 'bob@example.com',
      authPreset: 'official_oidc',
      commitToEnv: true
    })
    expect(setupBob.ok).toBe(true)
    if (!setupBob.ok) return
    expect(setupBob.pendingAuth).toBe(true)
    expect(setupBob.status.verifiedAccount).toBeNull()
    expect(readFileSync(envPath, 'utf8')).toBe('USER_EMAIL=user@example.com\n')

    // 完成 bob 认证并提交 → .env 才更新为 bob@example.com
    const bobToken = mgr.tokenFilePath('bob@example.com')
    writeFileSync(bobToken, 'bob-token', 'utf8')
    const committed = mgr.recordAuthVerifiedAndCommit('bob@example.com', fp)
    expect(committed).toEqual({ ok: true, committed: true, restartRequired: true })
    expect(readFileSync(envPath, 'utf8')).toContain('USER_EMAIL=bob@example.com')

    await mgr.stop()
    await new Promise((resolve) => setTimeout(resolve, 25))
  })

  it('downloadPortableJre creates missing resolveRoot recursively before staging (P1-2)', async () => {
    const managedRoot = join(rootDir, 'fresh-nonexistent-root', 'davmail-managed')
    const mgr = new DavMailManager({
      resolveRoot: () => managedRoot,
      fetchFn: vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => [
            { binary: { package: { link: 'https://example.invalid/jre.tar.gz', checksum: 'abc', name: 'jre.tar.gz' } } }
          ]
        })
        .mockResolvedValueOnce({
          ok: false,
          status: 503,
          body: null
        }) as unknown as typeof fetch
    })

    await expect(mgr.downloadPortableJre()).rejects.toThrow(/HTTP 503/)
    expect(statSync(managedRoot).isDirectory()).toBe(true)
  })

  it('rejects early WriteStream errors cleanly without hanging (Sugg-3)', async () => {
    const managedRoot = join(rootDir, 'stream-err-root', 'davmail-managed')
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('hello-world'))
        controller.close()
      }
    })
    const mgr = new DavMailManager({
      resolveRoot: () => managedRoot,
      fetchFn: vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => [
            { binary: { package: { link: 'https://example.invalid/jre.tar.gz', checksum: 'abc', name: 'jre.tar.gz' } } }
          ]
        })
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-length': '11' }),
          body
        }) as unknown as typeof fetch,
      createWriteStreamFn: (() => {
        const ws = new Writable({
          write(_chunk, _enc, cb) {
            cb(new Error('ENOSPC: disk full'))
          }
        })
        return ws as unknown as ReturnType<typeof import('fs').createWriteStream>
      }) as unknown as typeof import('fs').createWriteStream
    })

    await expect(mgr.downloadPortableJre()).rejects.toThrow(/ENOSPC/)
  })

  it('stop() deduplicates concurrent calls and waits for actual exit even when child.killed is true (P2-8)', async () => {
    const managedRoot = join(rootDir, 'stop-race-root')
    seedInstalledBin(managedRoot)

    let emitSlowExit!: () => void
    const child = makeMockChild()
    child.kill = vi.fn(() => {
      child.killed = true
      return true
    })
    const mgr = new DavMailManager({
      resolveRoot: () => managedRoot,
      detectJavaOverride: () => ({ found: true, path: '/usr/bin/java', version: '21', major: 21 }),
      spawnFn: (() => child) as unknown as typeof import('child_process').spawn
    })
    mkdirSync(join(managedRoot, 'config'), { recursive: true })
    writeFileSync(mgr.propertiesPath(), 'davmail.imapPort=1143\n', 'utf8')
    emitSlowExit = () => {
      child.exitCode = 0
      child.signalCode = 'SIGTERM'
      child.emit('exit', 0, 'SIGTERM')
    }

    expect(mgr.start()).toBe(true)
    const settled: string[] = []
    const p1 = mgr.stop().then(() => settled.push('p1'))
    const p2 = mgr.stop().then(() => settled.push('p2'))

    await new Promise((r) => setTimeout(r, 20))
    expect(settled).toEqual([])
    expect(child.kill).toHaveBeenCalledTimes(1)

    emitSlowExit()
    await Promise.all([p1, p2])
    expect(settled).toHaveLength(2)
    expect(mgr.isRunning()).toBe(false)
    await new Promise((resolve) => setTimeout(resolve, 25))
  })

  it('uses official SourceForge release mirrors and falls back across mirrors with explicit User-Agent', async () => {
    expect(DAVMAIL_ZIP_URL).toContain('downloads.sourceforge.net/project/davmail/davmail/7.1.0/')
    expect(DAVMAIL_ZIP_URLS).toEqual([
      DAVMAIL_ZIP_URL,
      'https://sourceforge.net/projects/davmail/files/davmail/7.1.0/davmail-7.1.0-4498.zip/download'
    ])
    expect(DAVMAIL_ZIP_URLS.every((u) => !u.includes('github.com'))).toBe(true)

    const managedRoot = join(rootDir, 'sf-fallback-root')
    const encoder = new TextEncoder()
    const fakeStream = () =>
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode('not-the-real-zip'))
          controller.close()
        }
      })

    // Case 1: primary returns 503, secondary returns HTML interstitial -> tries both with User-Agent
    const calls1: Array<{ url: string; init?: RequestInit }> = []
    const mgr1 = new DavMailManager({
      resolveRoot: () => managedRoot,
      fetchFn: (async (url: string | URL | Request, init?: RequestInit) => {
        calls1.push({ url: String(url), init })
        if (calls1.length === 1) {
          return { ok: false, status: 503, body: null } as unknown as Response
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'text/html; charset=utf-8' }),
          body: fakeStream()
        } as unknown as Response
      }) as typeof fetch
    })

    await expect(mgr1.ensureDavmailBinary()).rejects.toThrow(/HTML/)
    expect(calls1.map((c) => c.url)).toEqual(DAVMAIL_ZIP_URLS)
    for (const call of calls1) {
      expect(call.init?.redirect).toBe('follow')
      expect((call.init?.headers as Record<string, string>)?.['User-Agent']).toBe(
        'MailAgent-DavMail-Installer/1.0'
      )
    }

    // Case 2: primary returns HTML, secondary returns binary stream -> verifies SHA-256 on mirror 2
    const calls2: string[] = []
    const mgr2 = new DavMailManager({
      resolveRoot: () => managedRoot,
      fetchFn: (async (url: string | URL | Request) => {
        calls2.push(String(url))
        if (calls2.length === 1) {
          return {
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'text/html' }),
            body: fakeStream()
          } as unknown as Response
        }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/octet-stream', 'content-length': '16' }),
          body: fakeStream()
        } as unknown as Response
      }) as typeof fetch
    })

    await expect(mgr2.ensureDavmailBinary()).rejects.toThrow(/SHA-256/)
    expect(calls2).toEqual(DAVMAIL_ZIP_URLS)
  })
})
