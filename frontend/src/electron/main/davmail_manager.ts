// 内置托管 DavMail 7.1.0 运行时管理（下载/校验、Java 探测与便携 JRE 按需下载、
// davmail.properties 生成、cipher key 持久化、子进程监督与端口分配）。
//
// 安全契约：
// - cipher.key 仅存 <root>/config/cipher.key（mode 0600），永不进日志、永不过 IPC 传给 renderer。
// - Java .properties 严格 ASCII、正斜杠路径、无行内 `#` 注释；强制 davmail.graph.deltaSync=false。
// - 下载均走临时文件 + SHA-256 校验后再原子落位。

import { createHash, randomBytes } from 'crypto'
import { spawn, spawnSync, type ChildProcess } from 'child_process'
import { app } from 'electron'
import {
  chmodSync,
  cpSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type WriteStream
} from 'fs'
import { createConnection, createServer } from 'net'
import { delimiter, dirname, join } from 'path'
import { inflateRawSync } from 'zlib'

import {
  DAVMAIL_NATIVE_REDIRECT_URI,
  DAVMAIL_OFFICIAL_CLIENT_ID,
  DAVMAIL_OOB_REDIRECT_URI,
  DAVMAIL_OUTLOOK_CLIENT_ID,
  computeOAuthConfigFingerprint,
  normalizeAccountEmail,
  type DavmailAuthPreset,
  type DavmailJavaInfo,
  type DavmailManagedConfigSummary,
  type DavmailManagedError,
  type DavmailManagedProgressEvent,
  type DavmailManagedSetupInput,
  type DavmailManagedSetupResult,
  type DavmailManagedStatus
} from '@shared/davmailManagedContract'

import { rotateLogChain } from './backend_lifecycle'
import { whichSync } from './bin_resolver'
import { resolveDataRoot } from './db'
import { writePatch } from './handlers/env'

export {
  DAVMAIL_OFFICIAL_CLIENT_ID,
  DAVMAIL_OUTLOOK_CLIENT_ID,
  DAVMAIL_NATIVE_REDIRECT_URI,
  DAVMAIL_OOB_REDIRECT_URI
}

export const MANAGED_DAVMAIL_DIRNAME = 'davmail-managed'
export const DAVMAIL_VERSION = '7.1.0-4498'
export const DAVMAIL_ZIP_URL =
  'https://downloads.sourceforge.net/project/davmail/davmail/7.1.0/davmail-7.1.0-4498.zip'
export const DAVMAIL_ZIP_URLS: readonly string[] = [
  DAVMAIL_ZIP_URL,
  'https://sourceforge.net/projects/davmail/files/davmail/7.1.0/davmail-7.1.0-4498.zip/download'
]
export const DAVMAIL_ZIP_SHA256 =
  'c007d3ac57e00d680c977c1b2d027d70ca7713dd734f69423ccd4bcb11c0cf54'

export const DAVMAIL_MANAGED_MARKER = '-Dmailagent.managed=davmail'

export const DEFAULT_MANAGED_PORTS = {
  imapPort: 1143,
  smtpPort: 1025,
  caldavPort: 1081
} as const

const FALLBACK_MANAGED_PORTS = {
  imapPort: 11143,
  smtpPort: 11025,
  caldavPort: 11081
} as const

const MIN_JAVA_MAJOR = 11
const STOP_GRACE_MS = 3000
const SIGKILL_WAIT_MS = 1500
const CRASH_BACKOFF_MS = [2000, 5000, 10_000, 30_000]
const MAX_CRASH_RESTARTS = 5
const CRASH_STABLE_RUN_MS = 5 * 60_000

const DAVMAIL_TZ_OVERRIDE_FILES = ['stdtimezones.properties', 'timezones.properties'] as const
const DAVMAIL_TZ_OVERRIDE_REV = 'v1'
const ZIP_EOCD_SIG = 0x06054b50
const ZIP_CEN_SIG = 0x02014b50
const ZIP_LOC_SIG = 0x04034b50

/** 将 DavMail 时区映射表中的非标准 `Asia/Beijing` 替换为 Java/IANA 可识别的 `Asia/Shanghai`。 */
export function patchDavmailTimezoneProperties(content: string): string {
  return content.replace(/^([^#!\r\n][^=\r\n]*=)Asia\/Beijing([ \t]*\r?)$/gm, '$1Asia/Shanghai$2')
}

/** 从 ZIP/JAR Buffer 按文件名提取指定条目（支持 STORE=0 与 DEFLATE=8）。 */
export function extractZipEntries(
  zipBuf: Buffer,
  targetNames: ReadonlySet<string>
): Map<string, Buffer> {
  const result = new Map<string, Buffer>()
  if (zipBuf.length < 22 || targetNames.size === 0) return result

  const minOffset = Math.max(0, zipBuf.length - 22 - 65_535)
  let eocdOffset = -1
  for (let offset = zipBuf.length - 22; offset >= minOffset; offset -= 1) {
    if (
      zipBuf.readUInt32LE(offset) === ZIP_EOCD_SIG &&
      zipBuf.readUInt16LE(offset + 20) === zipBuf.length - (offset + 22)
    ) {
      eocdOffset = offset
      break
    }
  }
  if (eocdOffset < 0) return result

  const entryCount = zipBuf.readUInt16LE(eocdOffset + 10)
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16)
  if (cdOffset >= zipBuf.length) return result

  let pos = cdOffset
  for (let i = 0; i < entryCount; i += 1) {
    if (pos + 46 > zipBuf.length || zipBuf.readUInt32LE(pos) !== ZIP_CEN_SIG) break
    const method = zipBuf.readUInt16LE(pos + 10)
    const compSize = zipBuf.readUInt32LE(pos + 20)
    const nameLen = zipBuf.readUInt16LE(pos + 28)
    const extraLen = zipBuf.readUInt16LE(pos + 30)
    const commentLen = zipBuf.readUInt16LE(pos + 32)
    const localOffset = zipBuf.readUInt32LE(pos + 42)
    const nextPos = pos + 46 + nameLen + extraLen + commentLen
    if (nextPos > zipBuf.length) break

    const name = zipBuf.toString('utf8', pos + 46, pos + 46 + nameLen)
    pos = nextPos
    if (!targetNames.has(name)) continue

    if (localOffset + 30 > zipBuf.length || zipBuf.readUInt32LE(localOffset) !== ZIP_LOC_SIG) {
      continue
    }
    const localNameLen = zipBuf.readUInt16LE(localOffset + 26)
    const localExtraLen = zipBuf.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLen + localExtraLen
    if (dataStart + compSize > zipBuf.length) continue

    const comp = zipBuf.subarray(dataStart, dataStart + compSize)
    if (method === 0) {
      result.set(name, Buffer.from(comp))
    } else if (method === 8) {
      result.set(name, inflateRawSync(comp))
    }
    if (result.size === targetNames.size) break
  }

  return result
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function escapeJavaPropertiesChars(val: string): string {
  let out = ''
  for (let i = 0; i < val.length; i += 1) {
    const code = val.charCodeAt(i)
    if (code < 0x20 || code > 0x7e) {
      out += `\\u${code.toString(16).padStart(4, '0')}`
    } else {
      out += val[i]
    }
  }
  return out
}

function unescapeJavaPropertiesValue(val: string): string {
  return val.replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16))
  )
}

/** 规范化路径给 Java `.properties` 用（正斜杠 + 非 ASCII `\uXXXX` 转义）。 */
export function toJavaPropertiesPath(p: string): string {
  const cleaned = p.replace(/[\r\n]/g, '').trim().replace(/\\/g, '/')
  return escapeJavaPropertiesChars(cleaned)
}

/** 解析 `java -version` 输出的主版本号（如 `"21.0.5"` -> 21, `"1.8.0_392"` -> 8）。 */
export function parseJavaMajorVersion(
  output: string
): { version: string; major: number } | null {
  const m = output.match(/version\s+"([^"]+)"/i)
  const raw = m?.[1]?.trim() ?? ''
  if (!raw) return null
  const parts = raw.split(/[._+-]/).filter(Boolean)
  if (parts.length === 0) return null
  const first = Number.parseInt(parts[0], 10)
  if (!Number.isFinite(first) || first <= 0) return null
  if (first === 1 && parts.length >= 2) {
    const second = Number.parseInt(parts[1], 10)
    if (!Number.isFinite(second) || second <= 0) return null
    return { version: raw, major: second }
  }
  return { version: raw, major: first }
}

export interface BuildDavmailPropsOptions {
  authPreset: DavmailAuthPreset
  clientId?: string
  tenantId?: string
  redirectUri?: string
  scope?: string
  imapPort: number
  smtpPort: number
  caldavPort: number
  tokenFilePath: string
  logFilePath: string
  folderSizeLimit?: number
}

function sanitizePropValue(val: string): string {
  return escapeJavaPropertiesChars(val.replace(/[\r\n]/g, '').trim())
}

/** 生成内置托管 DavMail 的 `davmail.properties`（严格 ASCII、正斜杠路径、无行内 `#`）。 */
export function buildDavmailProperties(opts: BuildDavmailPropsOptions): string {
  const folderLimit =
    typeof opts.folderSizeLimit === 'number' && opts.folderSizeLimit > 0
      ? Math.floor(opts.folderSizeLimit)
      : 500
  const lines: string[] = [
    '# Managed by MailAgent (built-in DavMail 7.1.0)',
    '# Strictly ASCII, single-line comments only, no inline # comments.',
    'davmail.mode=O365Graph',
    'davmail.authentication=O365Manual',
    'davmail.graph.deltaSync=false',
    `davmail.oauth.tokenFilePath=${toJavaPropertiesPath(opts.tokenFilePath)}`
  ]

  if (opts.authPreset === 'official_oidc') {
    const clientId = sanitizePropValue(opts.clientId ?? '') || DAVMAIL_OFFICIAL_CLIENT_ID
    const tenantId = sanitizePropValue(opts.tenantId ?? '') || 'common'
    const redirectUri = sanitizePropValue(opts.redirectUri ?? '') || DAVMAIL_NATIVE_REDIRECT_URI
    const scope = sanitizePropValue(opts.scope ?? '')
    lines.push('davmail.enableOidc=true')
    lines.push(`davmail.oauth.clientId=${clientId}`)
    lines.push(`davmail.oauth.tenantId=${tenantId}`)
    lines.push(`davmail.oauth.redirectUri=${redirectUri}`)
    if (scope) {
      lines.push(`davmail.oauth.scope=${scope}`)
    }
  } else {
    lines.push('davmail.enableOidc=false')
    lines.push(`davmail.oauth.clientId=${DAVMAIL_OUTLOOK_CLIENT_ID}`)
    lines.push(`davmail.oauth.redirectUri=${DAVMAIL_OOB_REDIRECT_URI}`)
  }

  lines.push(
    `davmail.imapPort=${opts.imapPort}`,
    `davmail.smtpPort=${opts.smtpPort}`,
    `davmail.caldavPort=${opts.caldavPort}`,
    'davmail.ldapPort=0',
    'davmail.popPort=0',
    'davmail.bindAddress=127.0.0.1',
    'davmail.allowRemote=false',
    'davmail.server=true',
    'davmail.disableUpdateCheck=true',
    'log4j.logger.davmail=WARN',
    'log4j.logger.httpclient.wire=WARN',
    'log4j.logger.org.apache.commons.httpclient=WARN',
    `davmail.logFilePath=${toJavaPropertiesPath(opts.logFilePath)}`,
    'davmail.logFileSize=10MB',
    'davmail.smtpStartTls=false',
    'davmail.imapStartTls=false',
    'davmail.ssl.keystore.file=',
    'davmail.ssl.keystore.pass=',
    'davmail.ssl.keyPass=',
    'davmail.imapAutoExpunge=false',
    'davmail.imapIdleDelay=20',
    `davmail.folderSizeLimit=${folderLimit}`,
    ''
  )
  return lines.join('\n')
}

function parseIntPort(raw: string | undefined, fallback: number): number {
  const n = raw ? Number.parseInt(raw, 10) : NaN
  return Number.isFinite(n) && n > 0 && n <= 65535 ? n : fallback
}

function parseDavmailPropertiesMap(content: string): Record<string, string> {
  const map: Record<string, string> = {}
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('!')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const k = trimmed.slice(0, eq).trim()
    const v = unescapeJavaPropertiesValue(trimmed.slice(eq + 1).trim())
    map[k] = v
  }
  return map
}

/** 从已有 `davmail.properties` 文本抽取展示用摘要。 */
export function parseDavmailPropertiesSummary(
  content: string,
  hasToken: boolean
): DavmailManagedConfigSummary {
  const map = parseDavmailPropertiesMap(content)
  const enableOidc = map['davmail.enableOidc']?.toLowerCase()
  const clientId = map['davmail.oauth.clientId']
  let authPreset: DavmailAuthPreset | undefined
  if (enableOidc === 'true') authPreset = 'official_oidc'
  else if (enableOidc === 'false' || clientId === DAVMAIL_OUTLOOK_CLIENT_ID) {
    authPreset = 'outlook_sim'
  }
  return {
    authPreset,
    clientId: clientId || undefined,
    tenantId: map['davmail.oauth.tenantId'] || undefined,
    redirectUri: map['davmail.oauth.redirectUri'] || undefined,
    scope: map['davmail.oauth.scope'] || undefined,
    imapPort: parseIntPort(map['davmail.imapPort'], DEFAULT_MANAGED_PORTS.imapPort),
    smtpPort: parseIntPort(map['davmail.smtpPort'], DEFAULT_MANAGED_PORTS.smtpPort),
    caldavPort: parseIntPort(map['davmail.caldavPort'], DEFAULT_MANAGED_PORTS.caldavPort),
    hasToken
  }
}

function tcpConnectProbe(host: string, port: number, timeoutMs = 1000): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    let socket: ReturnType<typeof createConnection>
    const done = (ok: boolean): void => {
      if (settled) return
      settled = true
      try {
        socket?.destroy()
      } catch {
        /* ignore */
      }
      resolve(ok)
    }
    try {
      socket = createConnection({ host, port })
    } catch {
      resolve(false)
      return
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

function isLocalPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = createServer()
    srv.unref()
    srv.once('error', () => resolve(false))
    srv.listen({ host: '127.0.0.1', port, exclusive: true }, () => {
      srv.close(() => resolve(true))
    })
  })
}

function allocateEphemeralPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.unref()
    srv.once('error', reject)
    srv.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => {
        if (port > 0) resolve(port)
        else reject(new Error('failed to allocate ephemeral port'))
      })
    })
  })
}

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

function findJavaBinaryRecursive(dir: string, depth = 0): string | null {
  if (depth > 4 || !existsSync(dir)) return null
  const exe = process.platform === 'win32' ? 'java.exe' : 'java'
  const direct = join(dir, 'bin', exe)
  if (existsSync(direct)) return direct
  const macHome = join(dir, 'Contents', 'Home', 'bin', exe)
  if (existsSync(macHome)) return macHome
  try {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue
      const hit = findJavaBinaryRecursive(join(dir, ent.name), depth + 1)
      if (hit) return hit
    }
  } catch {
    /* ignore */
  }
  return null
}

function findDavmailStageRoot(dir: string, depth = 0): string | null {
  if (depth > 2 || !existsSync(dir)) return null
  if (existsSync(join(dir, 'davmail.jar')) && existsSync(join(dir, 'lib'))) {
    return dir
  }
  try {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue
      const hit = findDavmailStageRoot(join(dir, ent.name), depth + 1)
      if (hit) return hit
    }
  } catch {
    /* ignore */
  }
  return null
}

export interface DavmailPendingActivation {
  targetAccount: string
  configFingerprint: string
  envPatch: Record<string, string>
  updatedAt: number
}

export interface DavmailAuthState {
  verifiedAccount: string | null
  verifiedConfigFingerprint: string | null
  verifiedAt: number | null
  pendingActivation: DavmailPendingActivation | null
}

const EMPTY_AUTH_STATE: DavmailAuthState = {
  verifiedAccount: null,
  verifiedConfigFingerprint: null,
  verifiedAt: null,
  pendingActivation: null
}

export interface DavMailManagerDeps {
  resolveRoot?: () => string
  fetchFn?: typeof fetch
  probePortFree?: (port: number) => Promise<boolean>
  tcpProbe?: (host: string, port: number, timeoutMs?: number) => Promise<boolean>
  detectJavaOverride?: () => DavmailJavaInfo
  spawnFn?: typeof spawn
  createWriteStreamFn?: typeof createWriteStream
}

function envWriteError(cause: { code: string; message: string } | undefined): DavmailManagedError {
  return {
    code: cause?.code ?? 'E_ENV_WRITE',
    message: '没能保存 DavMail 的设置，请重试。',
    detail: cause?.message
  }
}

export class DavMailManager {
  private readonly customResolveRoot?: () => string
  private readonly fetchFn: typeof fetch
  private readonly probePortFreeFn: (port: number) => Promise<boolean>
  private readonly tcpProbeFn: (host: string, port: number, timeoutMs?: number) => Promise<boolean>
  private readonly detectJavaOverride?: () => DavmailJavaInfo
  private readonly spawnFn: typeof spawn
  private readonly createWriteStreamFn: typeof createWriteStream

  private child: ChildProcess | null = null
  private logStream: WriteStream | null = null
  private intentionallyStopped = false
  private spawnedAt: number | null = null
  private restartAttempts = 0
  private restartTimer: NodeJS.Timeout | null = null
  private setupInFlight = false
  private stopInFlight: Promise<void> | null = null

  constructor(deps: DavMailManagerDeps = {}) {
    this.customResolveRoot = deps.resolveRoot
    this.fetchFn = deps.fetchFn ?? fetch
    this.probePortFreeFn = deps.probePortFree ?? isLocalPortFree
    this.tcpProbeFn = deps.tcpProbe ?? tcpConnectProbe
    this.detectJavaOverride = deps.detectJavaOverride
    this.spawnFn = deps.spawnFn ?? spawn
    this.createWriteStreamFn = deps.createWriteStreamFn ?? createWriteStream
  }

  resolveRoot(): string {
    return this.customResolveRoot ? this.customResolveRoot() : join(resolveDataRoot(), MANAGED_DAVMAIL_DIRNAME)
  }

  binDir(): string {
    return join(this.resolveRoot(), 'bin', DAVMAIL_VERSION)
  }

  jarPath(): string {
    return join(this.binDir(), 'davmail.jar')
  }

  libDir(): string {
    return join(this.binDir(), 'lib')
  }

  jreDir(): string {
    return join(this.resolveRoot(), 'jre')
  }

  propertiesPath(): string {
    return join(this.resolveRoot(), 'config', 'davmail.properties')
  }

  authStatePath(): string {
    return join(this.resolveRoot(), 'config', 'auth-state.json')
  }

  cipherKeyPath(): string {
    return join(this.resolveRoot(), 'config', 'cipher.key')
  }

  tokenFilePath(userEmail?: string): string {
    const norm = normalizeAccountEmail(userEmail)
    if (norm) {
      const hash = createHash('sha256').update(norm).digest('hex').slice(0, 16)
      return join(this.resolveRoot(), 'token', hash, 'token.dat')
    }
    return join(this.resolveRoot(), 'token', 'token.dat')
  }

  logFilePath(): string {
    return join(this.resolveRoot(), 'logs', 'davmail.log')
  }

  tzOverridesDir(): string {
    return join(this.resolveRoot(), 'overrides', DAVMAIL_VERSION)
  }

  /** 按当前 `davmail.jar` 提取并修补时区资源表到 classpath 覆盖目录，失败则 fail-open 返回 null。 */
  ensureTimezoneOverrides(): string | null {
    try {
      const jar = this.jarPath()
      const st = statSync(jar)
      const stamp = `${st.size}:${st.mtimeMs}:${DAVMAIL_TZ_OVERRIDE_REV}`
      const dir = this.tzOverridesDir()
      const stampPath = join(dir, '.source-stamp')

      if (
        existsSync(stampPath) &&
        readFileSync(stampPath, 'utf8').trim() === stamp &&
        DAVMAIL_TZ_OVERRIDE_FILES.every((file) => existsSync(join(dir, file)))
      ) {
        return dir
      }

      const entries = extractZipEntries(readFileSync(jar), new Set(DAVMAIL_TZ_OVERRIDE_FILES))
      if (DAVMAIL_TZ_OVERRIDE_FILES.some((file) => !entries.has(file))) {
        return null
      }

      mkdirSync(dir, { recursive: true })
      for (const file of DAVMAIL_TZ_OVERRIDE_FILES) {
        const rawText = entries.get(file)!.toString('latin1')
        const patched = patchDavmailTimezoneProperties(rawText)
        const targetPath = join(dir, file)
        const tmpPath = `${targetPath}.tmp`
        writeFileSync(tmpPath, patched, { encoding: 'latin1', mode: 0o644 })
        renameSync(tmpPath, targetPath)
      }

      const stampTmpPath = `${stampPath}.tmp`
      writeFileSync(stampTmpPath, `${stamp}\n`, { encoding: 'utf8', mode: 0o644 })
      renameSync(stampTmpPath, stampPath)
      return dir
    } catch (err) {
      console.warn(
        '[davmail_manager] failed to prepare timezone overrides, falling back to jar defaults',
        err
      )
      return null
    }
  }

  private readAuthState(): DavmailAuthState {
    const statePath = this.authStatePath()
    if (!existsSync(statePath)) return { ...EMPTY_AUTH_STATE }
    try {
      const raw = JSON.parse(readFileSync(statePath, 'utf8')) as Partial<DavmailAuthState>
      const pa = raw.pendingActivation
      const pendingActivation =
        pa &&
        typeof pa === 'object' &&
        typeof pa.targetAccount === 'string' &&
        typeof pa.configFingerprint === 'string' &&
        pa.envPatch &&
        typeof pa.envPatch === 'object'
          ? {
              targetAccount: normalizeAccountEmail(pa.targetAccount),
              configFingerprint: pa.configFingerprint,
              envPatch: Object.fromEntries(
                Object.entries(pa.envPatch).filter(
                  (entry): entry is [string, string] => typeof entry[1] === 'string'
                )
              ),
              updatedAt: typeof pa.updatedAt === 'number' ? pa.updatedAt : Date.now()
            }
          : null
      return {
        verifiedAccount:
          typeof raw.verifiedAccount === 'string' ? normalizeAccountEmail(raw.verifiedAccount) || null : null,
        verifiedConfigFingerprint:
          typeof raw.verifiedConfigFingerprint === 'string' && raw.verifiedConfigFingerprint
            ? raw.verifiedConfigFingerprint
            : null,
        verifiedAt: typeof raw.verifiedAt === 'number' ? raw.verifiedAt : null,
        pendingActivation
      }
    } catch {
      return { ...EMPTY_AUTH_STATE }
    }
  }

  private writeAuthState(state: DavmailAuthState): void {
    const statePath = this.authStatePath()
    mkdirSync(dirname(statePath), { recursive: true })
    const tmpPath = `${statePath}.tmp`
    writeFileSync(tmpPath, `${JSON.stringify(state, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600
    })
    renameSync(tmpPath, statePath)
    try {
      chmodSync(statePath, 0o600)
    } catch {
      /* Windows ignores POSIX chmod */
    }
  }

  isInstalled(): boolean {
    return existsSync(this.jarPath()) && existsSync(this.libDir())
  }

  isRunning(): boolean {
    return Boolean(
      this.child &&
        !this.stopInFlight &&
        !this.child.killed &&
        this.child.exitCode === null &&
        this.child.signalCode == null
    )
  }

  private probeJavaCandidate(binPath: string, source: 'managed' | 'system'): DavmailJavaInfo | null {
    if (!binPath || !existsSync(binPath)) return null
    try {
      const res = spawnSync(binPath, ['-version'], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true
      })
      if (res.status !== 0) return null
      const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`
      const parsed = parseJavaMajorVersion(combined)
      if (!parsed || parsed.major < MIN_JAVA_MAJOR) return null
      return {
        found: true,
        path: binPath,
        version: parsed.version,
        major: parsed.major,
        source
      }
    } catch {
      return null
    }
  }

  detectJava(): DavmailJavaInfo {
    if (this.detectJavaOverride) return this.detectJavaOverride()

    // 1. 内置便携 JRE 优先检查
    const managedBin = findJavaBinaryRecursive(this.jreDir())
    if (managedBin) {
      const info = this.probeJavaCandidate(managedBin, 'managed')
      if (info) return info
    }

    const exe = process.platform === 'win32' ? 'java.exe' : 'java'
    const candidates: string[] = []

    if (process.env.JAVA_HOME) {
      candidates.push(join(process.env.JAVA_HOME, 'bin', exe))
    }

    if (process.platform === 'darwin') {
      try {
        const res = spawnSync('/usr/libexec/java_home', ['-v', `${MIN_JAVA_MAJOR}+`], {
          encoding: 'utf8',
          timeout: 3000
        })
        if (res.status === 0 && res.stdout.trim()) {
          candidates.push(join(res.stdout.trim(), 'bin', 'java'))
        }
      } catch {
        /* ignore */
      }
      for (const base of [
        '/opt/homebrew/opt/openjdk',
        '/opt/homebrew/opt/openjdk@21',
        '/opt/homebrew/opt/openjdk@17',
        '/usr/local/opt/openjdk',
        '/usr/local/opt/openjdk@21',
        '/usr/local/opt/openjdk@17'
      ]) {
        candidates.push(join(base, 'bin', 'java'))
      }
      const jvmRoot = '/Library/Java/JavaVirtualMachines'
      if (existsSync(jvmRoot)) {
        try {
          for (const ent of readdirSync(jvmRoot, { withFileTypes: true })) {
            if (ent.isDirectory()) {
              candidates.push(join(jvmRoot, ent.name, 'Contents', 'Home', 'bin', 'java'))
            }
          }
        } catch {
          /* ignore */
        }
      }
    } else if (process.platform === 'win32') {
      const pf = process.env['ProgramFiles'] || 'C:\\Program Files'
      for (const vendor of ['Eclipse Adoptium', 'Java', 'Microsoft']) {
        const vendorDir = join(pf, vendor)
        if (!existsSync(vendorDir)) continue
        try {
          for (const ent of readdirSync(vendorDir, { withFileTypes: true })) {
            if (ent.isDirectory()) {
              candidates.push(join(vendorDir, ent.name, 'bin', 'java.exe'))
            }
          }
        } catch {
          /* ignore */
        }
      }
    }

    const fromWhich = whichSync('java', { nothrow: true })
    if (fromWhich) candidates.push(fromWhich)

    for (const cand of new Set(candidates)) {
      const info = this.probeJavaCandidate(cand, 'system')
      if (info) return info
    }

    return { found: false }
  }

  /** 读取或生成持久化 cipher key（mode 0600）；永不外泄给 renderer。 */
  ensureCipherKey(): string {
    const keyPath = this.cipherKeyPath()
    if (existsSync(keyPath)) {
      const existing = readFileSync(keyPath, 'utf8').trim()
      if (existing) return existing
    }
    const envPoc = process.env.DAVMAIL_POC_MODE
    const envKey = process.env.DAVMAIL_POC_CIPHER_KEY?.trim()
    const key =
      envKey && envPoc !== 'true' && envPoc !== '1'
        ? envKey
        : randomBytes(24).toString('base64url')
    mkdirSync(dirname(keyPath), { recursive: true })
    writeFileSync(keyPath, `${key}\n`, { encoding: 'utf8', mode: 0o600 })
    try {
      chmodSync(keyPath, 0o600)
    } catch {
      /* Windows ignores POSIX chmod */
    }
    return key
  }

  private async downloadFileWithVerify(
    url: string,
    destPath: string,
    expectedSha256: string,
    stage: 'downloading_jre' | 'downloading_davmail',
    label: string,
    onProgress?: (ev: DavmailManagedProgressEvent) => void
  ): Promise<void> {
    mkdirSync(dirname(destPath), { recursive: true })
    const tmpPath = `${destPath}.tmp`
    rmSync(tmpPath, { force: true })

    const resp = await this.fetchFn(url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'MailAgent-DavMail-Installer/1.0' }
    })
    if (!resp.ok || !resp.body) {
      throw new Error(`${label} 下载失败 (HTTP ${resp.status})`)
    }
    const contentType = resp.headers?.get('content-type')?.toLowerCase() ?? ''
    if (contentType.includes('text/html')) {
      try {
        await resp.body.cancel()
      } catch {
        /* ignore */
      }
      throw new Error(`${label} 下载失败 (镜像返回了 HTML 页面而非压缩包)`)
    }

    const totalBytes = Number.parseInt(resp.headers.get('content-length') ?? '0', 10)
    let received = 0
    const hash = createHash('sha256')
    const out = this.createWriteStreamFn(tmpPath, { mode: 0o600 })
    let streamError: Error | null = null
    const captureStreamError = (err: Error): void => {
      if (!streamError) streamError = err
    }
    out.on('error', captureStreamError)

    try {
      const reader = resp.body.getReader()
      for (;;) {
        if (streamError) throw streamError
        const { done, value } = await reader.read()
        if (done) break
        if (streamError) throw streamError
        if (!value || value.byteLength === 0) continue
        hash.update(value)
        received += value.byteLength
        if (!out.write(value)) {
          await new Promise<void>((resolve, reject) => {
            if (streamError) {
              reject(streamError)
              return
            }
            const cleanup = (): void => {
              out.removeListener('drain', onDrain)
              out.removeListener('error', onErr)
            }
            const onDrain = (): void => {
              cleanup()
              if (streamError) reject(streamError)
              else resolve()
            }
            const onErr = (err: Error): void => {
              cleanup()
              reject(err)
            }
            out.once('drain', onDrain)
            out.once('error', onErr)
          })
        }
        if (totalBytes > 0 && onProgress) {
          const pct = Math.min(99, Math.round((received / totalBytes) * 100))
          onProgress({ stage, message: `${label} (${pct}%)`, percent: pct })
        }
      }
      if (streamError) throw streamError
      await new Promise<void>((resolve, reject) => {
        if (streamError) {
          reject(streamError)
          return
        }
        const onErr = (err: Error): void => reject(err)
        out.once('error', onErr)
        out.end(() => {
          out.removeListener('error', onErr)
          if (streamError) reject(streamError)
          else resolve()
        })
      })
      const actual = hash.digest('hex').toLowerCase()
      if (expectedSha256 && actual !== expectedSha256.toLowerCase()) {
        throw new Error(`${label} SHA-256 校验失败`)
      }
      renameSync(tmpPath, destPath)
    } catch (err) {
      try {
        out.destroy()
      } catch {
        /* ignore */
      }
      rmSync(tmpPath, { force: true })
      throw err
    } finally {
      out.removeListener('error', captureStreamError)
    }
  }

  private extractArchive(archivePath: string, destDir: string): void {
    mkdirSync(destDir, { recursive: true })
    if (archivePath.endsWith('.tar.gz') || archivePath.endsWith('.tgz')) {
      const res = spawnSync('tar', ['-xzf', archivePath, '-C', destDir], {
        encoding: 'utf8',
        timeout: 120_000,
        windowsHide: true
      })
      if (res.status !== 0) {
        throw new Error(`解压 tar.gz 失败: ${(res.stderr || res.stdout || '').trim()}`)
      }
      return
    }
    if (process.platform === 'win32') {
      const res = spawnSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`
        ],
        { encoding: 'utf8', timeout: 120_000, windowsHide: true }
      )
      if (res.status !== 0) {
        throw new Error(`解压 zip 失败: ${(res.stderr || res.stdout || '').trim()}`)
      }
      return
    }
    const res = spawnSync('unzip', ['-oq', archivePath, '-d', destDir], {
      encoding: 'utf8',
      timeout: 120_000
    })
    if (res.status !== 0) {
      throw new Error(`解压 zip 失败: ${(res.stderr || res.stdout || '').trim()}`)
    }
  }

  async downloadPortableJre(onProgress?: (ev: DavmailManagedProgressEvent) => void): Promise<DavmailJavaInfo> {
    const existing = findJavaBinaryRecursive(this.jreDir())
    if (existing) {
      const probed = this.probeJavaCandidate(existing, 'managed')
      if (probed) return probed
    }

    const os = process.platform === 'win32' ? 'windows' : 'mac'
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x64'
    const apiUrl = `https://api.adoptium.net/v3/assets/latest/21/hotspot?architecture=${arch}&image_type=jre&os=${os}&vendor=eclipse`
    onProgress?.({ stage: 'downloading_jre', message: '正在准备下载 Java 运行环境…', percent: 0 })

    const metaResp = await this.fetchFn(apiUrl)
    if (!metaResp.ok) {
      throw new Error(`获取 Java 21 JRE 元数据失败 (HTTP ${metaResp.status})`)
    }
    const assets = (await metaResp.json()) as Array<{
      binary?: { package?: { link?: string; checksum?: string; name?: string } }
    }>
    const pkg = assets?.[0]?.binary?.package
    if (!pkg?.link || !pkg?.checksum) {
      throw new Error('Adoptium API 未返回有效的 JRE 安装包信息')
    }

    mkdirSync(this.resolveRoot(), { recursive: true })
    const tmpRoot = mkdtempSync(join(this.resolveRoot(), '.jre-stage-'))
    const ext = pkg.name?.endsWith('.zip') ? '.zip' : '.tar.gz'
    const archivePath = join(tmpRoot, `jre${ext}`)
    const extractDir = join(tmpRoot, 'extracted')

    try {
      await this.downloadFileWithVerify(
        pkg.link,
        archivePath,
        pkg.checksum,
        'downloading_jre',
        '正在下载 Java 运行环境',
        onProgress
      )
      onProgress?.({ stage: 'downloading_jre', message: '正在解压 Java 运行环境…', percent: 99 })
      this.extractArchive(archivePath, extractDir)

      rmSync(this.jreDir(), { recursive: true, force: true })
      mkdirSync(dirname(this.jreDir()), { recursive: true })
      renameSync(extractDir, this.jreDir())

      const javaBin = findJavaBinaryRecursive(this.jreDir())
      const probed = javaBin ? this.probeJavaCandidate(javaBin, 'managed') : null
      if (!probed) {
        throw new Error('便携 Java 21 解压完成但未找到可用的 java 可执行文件')
      }
      return probed
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  }

  async ensureDavmailBinary(onProgress?: (ev: DavmailManagedProgressEvent) => void): Promise<void> {
    if (this.isInstalled()) return

    mkdirSync(this.resolveRoot(), { recursive: true })
    const tmpRoot = mkdtempSync(join(this.resolveRoot(), '.bin-stage-'))
    const localOverride = process.env.MAILAGENT_DAVMAIL_ZIP?.trim()
    const zipPath = join(tmpRoot, `davmail-${DAVMAIL_VERSION}.zip`)
    const extractDir = join(tmpRoot, 'extracted')

    try {
      if (localOverride) {
        if (!existsSync(localOverride)) {
          throw new Error(`指定的离线安装包不存在: ${localOverride}`)
        }
        const actual = (await computeFileSha256(localOverride)).toLowerCase()
        if (actual !== DAVMAIL_ZIP_SHA256) {
          throw new Error('离线 DavMail 安装包 SHA-256 校验失败')
        }
        cpSync(localOverride, zipPath)
      } else {
        let lastErr: unknown = null
        let downloaded = false
        for (const url of DAVMAIL_ZIP_URLS) {
          try {
            await this.downloadFileWithVerify(
              url,
              zipPath,
              DAVMAIL_ZIP_SHA256,
              'downloading_davmail',
              `正在下载官方 DavMail ${DAVMAIL_VERSION}`,
              onProgress
            )
            downloaded = true
            break
          } catch (err) {
            lastErr = err
          }
        }
        if (!downloaded) {
          throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? '下载失败'))
        }
      }

      onProgress?.({ stage: 'downloading_davmail', message: '正在安装 DavMail…', percent: 99 })
      this.extractArchive(zipPath, extractDir)
      const stageRoot = findDavmailStageRoot(extractDir)
      if (!stageRoot) {
        throw new Error('DavMail 安装包缺少 davmail.jar 或 lib 目录')
      }

      rmSync(this.binDir(), { recursive: true, force: true })
      mkdirSync(dirname(this.binDir()), { recursive: true })
      renameSync(stageRoot, this.binDir())
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true })
    }
  }

  readConfigSummary(): DavmailManagedConfigSummary {
    const propsPath = this.propertiesPath()
    if (!existsSync(propsPath)) {
      return {
        imapPort: DEFAULT_MANAGED_PORTS.imapPort,
        smtpPort: DEFAULT_MANAGED_PORTS.smtpPort,
        caldavPort: DEFAULT_MANAGED_PORTS.caldavPort,
        hasToken: existsSync(this.tokenFilePath())
      }
    }
    try {
      const content = readFileSync(propsPath, 'utf8')
      const map = parseDavmailPropertiesMap(content)
      const tokenPath = map['davmail.oauth.tokenFilePath'] || this.tokenFilePath()
      const tokenExists = existsSync(tokenPath)
      const summary = parseDavmailPropertiesSummary(content, tokenExists)
      return {
        ...summary,
        configFingerprint: computeOAuthConfigFingerprint(summary)
      }
    } catch {
      return {
        imapPort: DEFAULT_MANAGED_PORTS.imapPort,
        smtpPort: DEFAULT_MANAGED_PORTS.smtpPort,
        caldavPort: DEFAULT_MANAGED_PORTS.caldavPort,
        hasToken: existsSync(this.tokenFilePath())
      }
    }
  }

  private async pickSinglePort(
    preferred: number,
    fallback: number,
    reclaimIfManaged: boolean,
    used: Set<number>
  ): Promise<number> {
    const canReusePreferred = reclaimIfManaged && preferred > 0
    if (preferred > 0 && !used.has(preferred)) {
      if (canReusePreferred || (await this.probePortFreeFn(preferred))) {
        used.add(preferred)
        return preferred
      }
    }
    if (!used.has(fallback) && (await this.probePortFreeFn(fallback))) {
      used.add(fallback)
      return fallback
    }
    for (let i = 0; i < 5; i++) {
      const ep = await allocateEphemeralPort()
      if (!used.has(ep)) {
        used.add(ep)
        return ep
      }
    }
    throw new Error('无法分配可用的本地端口')
  }

  async pickFreePorts(preferred?: {
    imapPort?: number
    smtpPort?: number
    caldavPort?: number
  }): Promise<{ imapPort: number; smtpPort: number; caldavPort: number }> {
    const runningSummary = this.isRunning() ? this.readConfigSummary() : null
    const used = new Set<number>()
    const imapPref = preferred?.imapPort ?? DEFAULT_MANAGED_PORTS.imapPort
    const smtpPref = preferred?.smtpPort ?? DEFAULT_MANAGED_PORTS.smtpPort
    const caldavPref = preferred?.caldavPort ?? DEFAULT_MANAGED_PORTS.caldavPort

    const imapPort = await this.pickSinglePort(
      imapPref,
      FALLBACK_MANAGED_PORTS.imapPort,
      runningSummary?.imapPort === imapPref,
      used
    )
    const smtpPort = await this.pickSinglePort(
      smtpPref,
      FALLBACK_MANAGED_PORTS.smtpPort,
      runningSummary?.smtpPort === smtpPref,
      used
    )
    const caldavPort = await this.pickSinglePort(
      caldavPref,
      FALLBACK_MANAGED_PORTS.caldavPort,
      runningSummary?.caldavPort === caldavPref,
      used
    )
    return { imapPort, smtpPort, caldavPort }
  }

  private closeLogStream(): void {
    if (this.logStream) {
      const stream = this.logStream
      this.logStream = null
      try {
        stream.end()
      } catch {
        /* ignore */
      }
    }
  }

  private attachLogDrain(child: ChildProcess): void {
    try {
      const logDir = join(resolveDataRoot(), 'logs')
      mkdirSync(logDir, { recursive: true })
      const procLog = join(logDir, 'davmail-process.log')
      rotateLogChain(procLog)
      const stream = createWriteStream(procLog, { flags: 'w' })
      this.logStream = stream
      stream.on('error', (err) => {
        console.warn('[davmail_manager] log stream error, falling back to discard:', err.message)
        if (this.logStream === stream) this.logStream = null
        if (typeof child.stdout?.resume === 'function') child.stdout.resume()
        if (typeof child.stderr?.resume === 'function') child.stderr.resume()
      })
      child.stdout?.on('data', (chunk: Buffer) => {
        if (this.logStream === stream && !stream.destroyed && stream.writable) {
          stream.write(chunk)
        }
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        if (this.logStream === stream && !stream.destroyed && stream.writable) {
          stream.write(chunk)
        }
      })
    } catch {
      this.logStream = null
      if (typeof child.stdout?.resume === 'function') child.stdout.resume()
      if (typeof child.stderr?.resume === 'function') child.stderr.resume()
    }
  }

  private scheduleCrashRestart(): void {
    if (this.intentionallyStopped) return
    const delayMs =
      this.restartAttempts >= MAX_CRASH_RESTARTS
        ? 60_000
        : CRASH_BACKOFF_MS[Math.min(this.restartAttempts, CRASH_BACKOFF_MS.length - 1)]
    if (this.restartAttempts < MAX_CRASH_RESTARTS) {
      this.restartAttempts += 1
    }
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      if (this.intentionallyStopped || this.isRunning()) return
      void this.startAndWaitReady(10_000).catch((err) => {
        console.error('[davmail_manager] 崩溃后自拉起失败', err)
      })
    }, delayMs)
    if (typeof this.restartTimer.unref === 'function') {
      this.restartTimer.unref()
    }
  }

  start(): boolean {
    if (this.isRunning()) return true
    if (!this.isInstalled() || !existsSync(this.propertiesPath())) {
      return false
    }
    const java = this.detectJava()
    if (!java.found || !java.path) {
      return false
    }

    mkdirSync(join(this.resolveRoot(), 'token'), { recursive: true })
    mkdirSync(join(this.resolveRoot(), 'logs'), { recursive: true })

    this.intentionallyStopped = false
    const tzOverrideDir = this.ensureTimezoneOverrides()
    const classpath = tzOverrideDir
      ? `${tzOverrideDir}${delimiter}${this.jarPath()}${delimiter}${join(this.libDir(), '*')}`
      : `${this.jarPath()}${delimiter}${join(this.libDir(), '*')}`
    const child = this.spawnFn(
      java.path,
      [
        '-Djava.awt.headless=true',
        '-Xmx256m',
        DAVMAIL_MANAGED_MARKER,
        '-cp',
        classpath,
        'davmail.DavGateway',
        this.propertiesPath()
      ],
      {
        cwd: this.resolveRoot(),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      }
    )
    this.child = child
    this.spawnedAt = Date.now()
    this.attachLogDrain(child)

    child.on('exit', (code, signal) => {
      this.child = null
      this.closeLogStream()
      if (!this.intentionallyStopped) {
        console.error(`[davmail_manager] DavMail 意外退出 code=${code} signal=${signal}`)
        if (this.spawnedAt != null && Date.now() - this.spawnedAt >= CRASH_STABLE_RUN_MS) {
          this.restartAttempts = 0
        }
        this.scheduleCrashRestart()
      }
    })
    child.on('error', (err) => {
      console.error('[davmail_manager] DavMail spawn error', err)
    })

    return true
  }

  async waitPortsReady(timeoutMs = 15_000): Promise<boolean> {
    const summary = this.readConfigSummary()
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (!this.isRunning()) return false
      const [imapOk, smtpOk] = await Promise.all([
        this.tcpProbeFn('127.0.0.1', summary.imapPort, 800),
        this.tcpProbeFn('127.0.0.1', summary.smtpPort, 800)
      ])
      if (imapOk && smtpOk) {
        this.restartAttempts = 0
        return true
      }
      await delay(250)
    }
    return false
  }

  async startAndWaitReady(timeoutMs = 15_000): Promise<boolean> {
    if (!this.start()) return false
    return this.waitPortsReady(timeoutMs)
  }

  async ensureRunning(): Promise<boolean> {
    const summary = this.readConfigSummary()
    if (this.isRunning()) {
      const [imapOk, smtpOk] = await Promise.all([
        this.tcpProbeFn('127.0.0.1', summary.imapPort, 800),
        this.tcpProbeFn('127.0.0.1', summary.smtpPort, 800)
      ])
      if (imapOk && smtpOk) return true
      return this.waitPortsReady(10_000)
    }
    return this.startAndWaitReady(15_000)
  }

  async stop(): Promise<void> {
    if (this.stopInFlight) return this.stopInFlight
    const task = (async (): Promise<void> => {
      this.intentionallyStopped = true
      if (this.restartTimer) {
        clearTimeout(this.restartTimer)
        this.restartTimer = null
      }
      const proc = this.child
      if (!proc || proc.exitCode !== null || proc.signalCode != null) {
        this.child = null
        this.closeLogStream()
        return
      }
      const exited = new Promise<void>((resolve) => {
        proc.once('exit', () => resolve())
      })
      if (proc.exitCode === null && proc.signalCode == null) {
        proc.kill('SIGTERM')
      }
      const timedOut = await Promise.race([
        exited.then(() => false),
        delay(STOP_GRACE_MS).then(() => true)
      ])
      if (timedOut && proc.exitCode === null && proc.signalCode == null) {
        proc.kill('SIGKILL')
        await Promise.race([exited, delay(SIGKILL_WAIT_MS)])
      }
      this.child = null
      this.closeLogStream()
    })()
    this.stopInFlight = task
    try {
      await task
    } finally {
      if (this.stopInFlight === task) {
        this.stopInFlight = null
      }
    }
  }

  async restart(): Promise<boolean> {
    await this.stop()
    return this.startAndWaitReady(15_000)
  }

  async getStatus(): Promise<DavmailManagedStatus> {
    const summary = this.readConfigSummary()
    const java = this.detectJava()
    const installed = this.isInstalled()
    const running = this.isRunning()
    const authState = this.readAuthState()
    const verifiedAccount =
      authState.verifiedAccount && existsSync(this.tokenFilePath(authState.verifiedAccount))
        ? authState.verifiedAccount
        : null
    const verifiedConfigFingerprint = verifiedAccount ? authState.verifiedConfigFingerprint : null

    let imapReachable = false
    let smtpReachable = false
    try {
      ;[imapReachable, smtpReachable] = await Promise.all([
        this.tcpProbeFn('127.0.0.1', summary.imapPort, 1000),
        this.tcpProbeFn('127.0.0.1', summary.smtpPort, 1000)
      ])
    } catch {
      imapReachable = false
      smtpReachable = false
    }

    const managedFlag =
      process.env.DAVMAIL_MANAGED === 'true' ||
      process.env.DAVMAIL_MANAGED === '1' ||
      (running && existsSync(this.propertiesPath()))

    return {
      managed: managedFlag,
      running,
      installed,
      version: DAVMAIL_VERSION,
      rootDir: this.resolveRoot(),
      java,
      config: summary,
      ports: {
        host: '127.0.0.1',
        imapPort: summary.imapPort,
        smtpPort: summary.smtpPort,
        caldavPort: summary.caldavPort,
        imapReachable,
        smtpReachable
      },
      externalBridgeUp: !running && imapReachable && smtpReachable,
      verifiedAccount,
      verifiedConfigFingerprint,
      pendingActivation: Boolean(authState.pendingActivation)
    }
  }

  hasPendingActivationFor(userEmail: string, configFingerprint?: string): boolean {
    const normEmail = normalizeAccountEmail(userEmail)
    if (!normEmail) return false
    const pending = this.readAuthState().pendingActivation
    if (!pending) return false
    if (pending.targetAccount && pending.targetAccount !== normEmail) return false
    if (configFingerprint && pending.configFingerprint !== configFingerprint) return false
    return true
  }

  recordAuthVerifiedAndCommit(
    userEmail: string,
    configFingerprint?: string
  ):
    | { ok: true; committed: boolean; restartRequired: boolean }
    | { ok: false; error: DavmailManagedError } {
    const normEmail = normalizeAccountEmail(userEmail)
    const summary = this.readConfigSummary()
    const effectiveFp =
      configFingerprint || summary.configFingerprint || computeOAuthConfigFingerprint(summary)
    const prevState = this.readAuthState()
    const pending = prevState.pendingActivation
    const pendingMatches =
      Boolean(pending) &&
      (!pending!.targetAccount || pending!.targetAccount === normEmail) &&
      pending!.configFingerprint === effectiveFp

    let committed = false
    let restartRequired = false
    if (pendingMatches && pending) {
      const patchToWrite: Record<string, string> = { ...pending.envPatch }
      if (!patchToWrite.USER_EMAIL && userEmail.trim()) {
        patchToWrite.USER_EMAIL = userEmail.trim()
      }
      const res = writePatch(patchToWrite)
      if (!res.ok) {
        return {
          ok: false,
          error: envWriteError(res.error)
        }
      }
      committed = true
      restartRequired = res.restartRequired
    }

    this.writeAuthState({
      verifiedAccount: normEmail || null,
      verifiedConfigFingerprint: effectiveFp,
      verifiedAt: Date.now(),
      pendingActivation: null
    })
    return { ok: true, committed, restartRequired }
  }

  async setup(
    input: DavmailManagedSetupInput,
    onProgress?: (ev: DavmailManagedProgressEvent) => void
  ): Promise<DavmailManagedSetupResult> {
    if (this.setupInFlight) {
      return {
        ok: false,
        error: { code: 'E_BUSY', message: 'DavMail 正在部署中，请稍候完成后再试。' }
      }
    }
    this.setupInFlight = true
    // 抛出的错误带着状态码、校验值之类的技术原因，给用户看的是当前这一步没做成什么。
    let stepFailure = '没能部署 DavMail，请重试。'
    try {
      onProgress?.({ stage: 'checking_java', message: '正在检查这台电脑上的 Java…' })
      let java = this.detectJava()
      if (!java.found) {
        if (input.downloadJreIfMissing === false) {
          const msg =
            '这台电脑上没有 Java 11 或更高版本。请打开自动下载 Java 的开关后重试，或者自己安装 Java。'
          onProgress?.({ stage: 'error', message: msg })
          return { ok: false, error: { code: 'E_JAVA_MISSING', message: msg } }
        }
        stepFailure =
          '没能下载 DavMail 需要的 Java 运行环境。请检查网络和磁盘空间后重试，或者自己安装 Java 11 或更高版本。'
        java = await this.downloadPortableJre(onProgress)
      }

      stepFailure = '没能下载或安装 DavMail。请检查网络和磁盘空间后重试。'
      await this.ensureDavmailBinary(onProgress)

      stepFailure = '没能保存 DavMail 的设置，请重试。'
      onProgress?.({ stage: 'writing_config', message: '正在准备 DavMail 的设置…' })
      const currentSummary = this.readConfigSummary()
      const ports = await this.pickFreePorts({
        imapPort: input.imapPort ?? currentSummary.imapPort,
        smtpPort: input.smtpPort ?? currentSummary.smtpPort,
        caldavPort: input.caldavPort ?? currentSummary.caldavPort
      })

      const targetEmail = normalizeAccountEmail(input.userEmail)
      const activeTokenPath = this.tokenFilePath(targetEmail || undefined)
      const targetFingerprint = computeOAuthConfigFingerprint(input)

      const cipherKey = this.ensureCipherKey()
      const envLimit = Number.parseInt(process.env.DAVMAIL_FOLDER_SIZE_LIMIT ?? '', 10)
      const folderSizeLimit = Number.isFinite(envLimit) && envLimit > 0 ? envLimit : 500
      const propsText = buildDavmailProperties({
        authPreset: input.authPreset,
        clientId: input.clientId,
        tenantId: input.tenantId,
        redirectUri: input.redirectUri,
        scope: input.scope,
        imapPort: ports.imapPort,
        smtpPort: ports.smtpPort,
        caldavPort: ports.caldavPort,
        tokenFilePath: activeTokenPath,
        logFilePath: this.logFilePath(),
        folderSizeLimit
      })

      mkdirSync(dirname(this.propertiesPath()), { recursive: true })
      mkdirSync(dirname(activeTokenPath), { recursive: true })
      mkdirSync(dirname(this.logFilePath()), { recursive: true })
      writeFileSync(this.propertiesPath(), propsText, { encoding: 'utf8', mode: 0o600 })

      await this.stop()
      stepFailure = '没能启动 DavMail，请重试。'
      onProgress?.({ stage: 'starting', message: '正在启动 DavMail…' })
      const started = await this.startAndWaitReady(20_000)
      if (!started) {
        const msg = 'DavMail 启动后 20 秒内没有响应。请重试；如果还是不行，重新打开 MailAgent 再试。'
        onProgress?.({ stage: 'error', message: msg })
        return {
          ok: false,
          error: {
            code: 'E_START_TIMEOUT',
            message: msg,
            detail: `IMAP/SMTP 端口 ${ports.imapPort}/${ports.smtpPort} 未就绪，日志：${this.logFilePath()}`
          }
        }
      }

      stepFailure = '没能保存 DavMail 的设置，请重试。'
      const prevState = this.readAuthState()
      const alreadyVerified = Boolean(
        targetEmail &&
          existsSync(activeTokenPath) &&
          prevState.verifiedAccount === targetEmail &&
          prevState.verifiedConfigFingerprint === targetFingerprint
      )

      const trimmedEmail = input.userEmail?.trim()
      const buildEnvPatch = (): Record<string, string> => {
        const patch: Record<string, string> = {
          MAILAGENT_BACKEND: 'davmail',
          DAVMAIL_MANAGED: 'true',
          DAVMAIL_HOST: '127.0.0.1',
          DAVMAIL_IMAP_PORT: String(ports.imapPort),
          DAVMAIL_SMTP_PORT: String(ports.smtpPort),
          DAVMAIL_CALDAV_PORT: String(ports.caldavPort),
          DAVMAIL_POC_MODE: 'false',
          DAVMAIL_POC_CIPHER_KEY: cipherKey
        }
        if (trimmedEmail) {
          patch.USER_EMAIL = trimmedEmail
        }
        return patch
      }

      let restartRequired = false
      let pendingAuth = false

      if (alreadyVerified) {
        if (input.commitToEnv) {
          const res = writePatch(buildEnvPatch())
          if (!res.ok) {
            return {
              ok: false,
              error: envWriteError(res.error)
            }
          }
          restartRequired = res.restartRequired
        }
        this.writeAuthState({
          verifiedAccount: targetEmail,
          verifiedConfigFingerprint: targetFingerprint,
          verifiedAt: prevState.verifiedAt ?? Date.now(),
          pendingActivation: null
        })
      } else {
        pendingAuth = true
        this.writeAuthState({
          verifiedAccount: null,
          verifiedConfigFingerprint: null,
          verifiedAt: null,
          pendingActivation: input.commitToEnv
            ? {
                targetAccount: targetEmail,
                configFingerprint: targetFingerprint,
                envPatch: buildEnvPatch(),
                updatedAt: Date.now()
              }
            : null
        })
      }

      const status = await this.getStatus()
      onProgress?.({ stage: 'ready', message: '内置 DavMail 已就绪' })
      return { ok: true, status, restartRequired, pendingAuth }
    } catch (err) {
      onProgress?.({ stage: 'error', message: stepFailure })
      return {
        ok: false,
        error: { code: 'E_SETUP_FAILED', message: stepFailure, detail: (err as Error).message }
      }
    } finally {
      this.setupInFlight = false
    }
  }
}

let _instance: DavMailManager | null = null

export function getDavMailManager(): DavMailManager {
  if (!_instance) _instance = new DavMailManager()
  return _instance
}

export function _resetDavMailManagerForTests(next: DavMailManager | null = null): void {
  _instance = next
}

export function isPackagedApp(): boolean {
  try {
    return app.isPackaged === true
  } catch {
    return false
  }
}
