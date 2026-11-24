import { EventEmitter } from 'events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => '/tmp/unused' }
}))

import {
  buildDavmailProperties,
  DAVMAIL_MANAGED_MARKER,
  DAVMAIL_NATIVE_REDIRECT_URI,
  DAVMAIL_OFFICIAL_CLIENT_ID,
  DAVMAIL_OOB_REDIRECT_URI,
  DAVMAIL_OUTLOOK_CLIENT_ID,
  DAVMAIL_VERSION,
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

  it('normalizes backslashes via toJavaPropertiesPath', () => {
    expect(toJavaPropertiesPath('C:\\a\\b\\c')).toBe('C:/a/b/c')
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

  it('ensureCipherKey persists 0600 secret file and reuses it across calls', () => {
    const mgr = new DavMailManager({ resolveRoot: () => join(rootDir, 'davmail-managed') })
    const k1 = mgr.ensureCipherKey()
    const k2 = mgr.ensureCipherKey()
    expect(k1.length).toBeGreaterThanOrEqual(24)
    expect(k1).toBe(k2)
    expect(statSync(mgr.cipherKeyPath()).mode & 0o777).toBe(0o600)
  })

  it('setup writes properties, spawns Java cleanly, falls back busy ports, and commits .env', async () => {
    const managedRoot = join(rootDir, 'davmail-managed')
    const binDir = join(managedRoot, 'bin', DAVMAIL_VERSION)
    mkdirSync(join(binDir, 'lib'), { recursive: true })
    writeFileSync(join(binDir, 'davmail.jar'), 'jar')

    const spawnCalls: Array<{ exe: string; args: string[] }> = []
    const makeChild = () => {
      const ee = new EventEmitter() as EventEmitter & {
        pid: number
        killed: boolean
        exitCode: number | null
        stdout: EventEmitter & { resume: ReturnType<typeof vi.fn> }
        stderr: EventEmitter & { resume: ReturnType<typeof vi.fn> }
        kill: ReturnType<typeof vi.fn>
      }
      ee.pid = 99999
      ee.killed = false
      ee.exitCode = null
      ee.stdout = Object.assign(new EventEmitter(), { resume: vi.fn() })
      ee.stderr = Object.assign(new EventEmitter(), { resume: vi.fn() })
      ee.kill = vi.fn(() => {
        ee.killed = true
        ee.exitCode = 0
        queueMicrotask(() => ee.emit('exit', 0, 'SIGTERM'))
        return true
      })
      return ee
    }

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
        return makeChild()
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

    expect(res.status.running).toBe(true)
    expect(res.status.ports.imapPort).toBe(11143)
    expect(res.status.ports.smtpPort).toBe(11025)
    expect(res.status.ports.caldavPort).toBe(11081)
    expect(spawnCalls).toHaveLength(1)
    expect(spawnCalls[0].exe).toBe('/usr/bin/java')
    expect(spawnCalls[0].args).toContain(DAVMAIL_MANAGED_MARKER)
    expect(progressStages).toEqual(['checking_java', 'writing_config', 'starting', 'ready'])

    const propsText = readFileSync(mgr.propertiesPath(), 'utf8')
    expect(propsText).toContain('davmail.imapPort=11143')
    expect(propsText).toContain('davmail.enableOidc=true')
    expect(propsText).toContain('davmail.graph.deltaSync=false')

    const envText = readFileSync(envPath, 'utf8')
    expect(envText).toContain('MAILAGENT_BACKEND=davmail')
    expect(envText).toContain('DAVMAIL_MANAGED=true')
    expect(envText).toContain('DAVMAIL_IMAP_PORT=11143')
    expect(envText).toContain('DAVMAIL_POC_MODE=false')
    expect(envText).toContain(`DAVMAIL_POC_CIPHER_KEY=${mgr.ensureCipherKey()}`)

    await mgr.stop()
    expect(mgr.isRunning()).toBe(false)
    // Allow async log WriteStream open/end handles to flush before temp dir cleanup.
    await new Promise((resolve) => setTimeout(resolve, 25))
  })
})
