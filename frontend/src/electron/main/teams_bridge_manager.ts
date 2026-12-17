/**
 * Teams Bridge Supervisor (`TeamsBridgeManager`) in Electron main.
 *
 * Modeled after `DavMailManager` and `BackendLifecycleManager`:
 * - Spawns single-instance `utilityProcess.fork` on `127.0.0.1:18790` (zero system Node).
 * - Opt-in gate (Owner Decision D2): when `enabled === false` (default), bridge is NOT
 *   spawned and zero outbound network requests occur.
 * - Master key (`32-byte` random AES-256-GCM key) wrapped by Electron `safeStorage` into
 *   `<userData>/teams/master.key.enc` (mode 0o600), unwrapped in main memory and sent to
 *   the bridge strictly via `utilityProcess.postMessage` (never CLI argv or env).
 * - Loopback auth token (`getLocalApiToken()`) also sent via `postMessage`.
 * - Pipes stdout/stderr immediately to `<DATA_ROOT>/logs/teams-bridge.log` via
 *   `rotateLogChain` (`LOG_ROTATION_KEEP = 4`) with secret redaction.
 * - Exponential crash-restart backoff `[2000, 5000, 10_000, 30_000]` ms, max 5 restarts,
 *   slow retry `60_000` ms thereafter, reset after 5m stable run.
 */
import Database from 'better-sqlite3'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import {
  app,
  safeStorage,
  utilityProcess,
  type BrowserWindow,
  type UtilityProcess
} from 'electron'
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  createWriteStream,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
  type WriteStream
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { AUTH_REMIND_DAYS } from '@shared/lib/davmailThresholds'
import {
  DEFAULT_TEAMS_BRIDGE_PORT,
  TEAMS_BRIDGE_HOST,
  TEAMS_CONFIG_FILENAME,
  TEAMS_DATA_DIR_NAME,
  TEAMS_MASTER_KEY_FILENAME,
  TEAMS_SESSION_STATE_FILENAME,
  type BridgeErrorCode,
  type BridgeToMainMessage,
  type MainToBridgeMessage,
  type TeamsAuthBrowser,
  type TeamsAuthStatusResponse,
  type TeamsBridgeHealth,
  type TeamsCleanupLegacyResult,
  type TeamsIpcActionResult,
  type TeamsIpcStatus
} from '@shared/teamsBridgeContract'

import { cleanupLegacyDir, legacyDirExists } from '../../teams-bridge/auth/session-store'
import { redactSecrets } from '../../teams-bridge/utils/logger'
import { rotateLogChain } from './backend_lifecycle'
import { resolveDataRoot, resolveDbPath } from './db'
import { mainDirname } from './lib/esm-paths'
import { getTeamsBridgeToken, LOCAL_TOKEN_HEADER } from './local_token'
import { publishNotificationToCenter } from './notification_fanout'
import { createTeamsAuthBrowser, TeamsAuthError } from './teams_auth_browser'

const CRASH_BACKOFF_MS = [2000, 5000, 10_000, 30_000]
const MAX_CRASH_RESTARTS = 5
const CRASH_SLOW_RETRY_MS = 60_000
const CRASH_STABLE_RUN_MS = 5 * 60_000
const STOP_GRACE_MS = 3000
const READY_PROBE_TIMEOUT_MS = 15_000
const READY_POLL_INTERVAL_MS = 200

export interface UtilityProcessLike {
  pid?: number
  stdout: NodeJS.ReadableStream | null
  stderr: NodeJS.ReadableStream | null
  postMessage(message: MainToBridgeMessage): void
  kill(): boolean
  on(event: 'message', listener: (message: unknown) => void): this
  on(event: 'exit', listener: (code: number) => void): this
  once(event: 'exit', listener: (code: number) => void): this
}

export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
}

export interface TeamsBridgeManagerDeps {
  resolveDataDir?: () => string
  resolveLogRoot?: () => string
  resolveStagingDir?: () => string
  resolveEntryPath?: () => string
  resolvePort?: () => number
  resolveTeamsDbPath?: () => string
  getBridgeTokenFn?: () => string
  getLocalToken?: () => string
  safeStorage?: SafeStorageLike
  forkProcess?: (
    modulePath: string,
    args: string[],
    options: { serviceName: string; stdio: 'pipe'; env: NodeJS.ProcessEnv }
  ) => UtilityProcessLike
  authBrowser?: TeamsAuthBrowser
  getHostWindow?: () => BrowserWindow | null
  fetchFn?: typeof fetch
  createWriteStreamFn?: typeof createWriteStream
  onStatusChanged?: (status: TeamsIpcStatus) => void
  staleSweep?: (port: number) => void | Promise<void>
  crashStableRunMs?: number
}

function atomicWriteSync0600(targetPath: string, payload: string | Buffer): void {
  const dir = dirname(targetPath)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    chmodSync(dir, 0o700)
  } catch {
    /* ignore */
  }
  const tmpPath = `${targetPath}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`
  const fd = openSync(
    tmpPath,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL,
    0o600
  )
  try {
    if (typeof payload === 'string') {
      writeSync(fd, payload, null, 'utf8')
    } else {
      writeSync(fd, payload, 0, payload.length, null)
    }
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(tmpPath, targetPath)
  try {
    chmodSync(targetPath, 0o600)
  } catch {
    /* ignore */
  }
}

function listListeningPids(port: number): number[] {
  if (process.platform === 'win32') return []
  try {
    const out = execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], {
      encoding: 'utf8',
      timeout: 3000
    })
    const pids: number[] = []
    for (const line of out.split('\n')) {
      const pid = Number.parseInt(line.trim(), 10)
      if (Number.isFinite(pid) && pid > 0 && pid !== process.pid) {
        pids.push(pid)
      }
    }
    return pids
  } catch (error) {
    const status =
      error && typeof error === 'object' && 'status' in error
        ? (error as { status?: number }).status
        : undefined
    const stdout =
      error && typeof error === 'object' && 'stdout' in error
        ? String((error as { stdout?: unknown }).stdout ?? '')
        : ''
    if (status === 1 && stdout.trim() === '') {
      return []
    }
    return []
  }
}

export async function defaultStaleBridgeSweep(port: number): Promise<void> {
  if (!Number.isFinite(port) || port <= 0) return

  if (process.platform !== 'win32') {
    const pids = listListeningPids(port)
    const killedBridgePids: number[] = []
    for (const pid of pids) {
      let cmd = ''
      try {
        cmd = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], {
          encoding: 'utf8',
          timeout: 3000
        })
      } catch {
        continue
      }
      if (!cmd.includes('teams-bridge')) continue
      try {
        process.kill(pid, 'SIGTERM')
        killedBridgePids.push(pid)
      } catch {
        /* ignore */
      }
    }

    if (killedBridgePids.length > 0) {
      const waitDeadline = Date.now() + 800
      while (Date.now() < waitDeadline) {
        const stillListening = listListeningPids(port)
        if (!killedBridgePids.some((pid) => stillListening.includes(pid))) break
        await new Promise((r) => setTimeout(r, 50))
      }
    }

    const remaining = listListeningPids(port)
    if (remaining.length > 0) {
      throw Object.assign(
        new Error(`Port 127.0.0.1:${port} is already in use (pid ${remaining.join(', ')})`),
        { bridgeCode: 'PORT_IN_USE' }
      )
    }
  }

  // Fail closed if any listener (including unrelated or cross-user processes) still holds port
  await new Promise<void>((resolve, reject) => {
    const probeServer = createServer()
    probeServer.once('error', (err: NodeJS.ErrnoException) => {
      reject(
        Object.assign(
          new Error(`Port 127.0.0.1:${port} is already in use (${err.code ?? err.message})`),
          { bridgeCode: 'PORT_IN_USE' }
        )
      )
    })
    probeServer.listen(port, TEAMS_BRIDGE_HOST, () => {
      probeServer.close((closeErr) => (closeErr ? reject(closeErr) : resolve()))
    })
  })
}

export class TeamsBridgeManager {
  private readonly customResolveDataDir?: () => string
  private readonly customResolveLogRoot?: () => string
  private readonly customResolveStagingDir?: () => string
  private readonly customResolveEntryPath?: () => string
  private readonly customResolvePort?: () => number
  private readonly customResolveTeamsDbPath?: () => string
  private readonly getBridgeTokenFn: () => string
  private readonly safeStorageApi: SafeStorageLike
  private readonly forkFn: (
    modulePath: string,
    args: string[],
    options: { serviceName: string; stdio: 'pipe'; env: NodeJS.ProcessEnv }
  ) => UtilityProcessLike
  private readonly customAuthBrowser?: TeamsAuthBrowser
  private readonly getHostWindow: () => BrowserWindow | null
  private readonly fetchFn: typeof fetch
  private readonly createWriteStreamFn: typeof createWriteStream
  private readonly statusListeners = new Set<(status: TeamsIpcStatus) => void>()
  private readonly staleSweepFn: (port: number) => void | Promise<void>
  private readonly crashStableRunMs: number

  private child: UtilityProcessLike | null = null
  private logStream: WriteStream | null = null
  private authBrowserInstance: TeamsAuthBrowser | null = null
  private intentionallyStopped = false
  private spawnedAt: number | null = null
  private restartAttempts = 0
  private restartTimer: NodeJS.Timeout | null = null
  private stableRunTimer: NodeJS.Timeout | null = null
  private stopInFlight: Promise<void> | null = null
  private bridgeReady = false
  private startInFlight: Promise<boolean> | null = null
  private lastError: { code: BridgeErrorCode | string; message: string } | null = null
  private lastExpiryNotifyAtMs = 0

  constructor(deps: TeamsBridgeManagerDeps = {}) {
    this.customResolveDataDir = deps.resolveDataDir
    this.customResolveLogRoot = deps.resolveLogRoot
    this.customResolveStagingDir = deps.resolveStagingDir
    this.customResolveEntryPath = deps.resolveEntryPath
    this.customResolvePort = deps.resolvePort
    this.customResolveTeamsDbPath = deps.resolveTeamsDbPath
    this.getBridgeTokenFn = deps.getBridgeTokenFn ?? deps.getLocalToken ?? getTeamsBridgeToken
    this.safeStorageApi = deps.safeStorage ?? safeStorage
    this.forkFn =
      deps.forkProcess ??
      ((modulePath, args, options) =>
        utilityProcess.fork(modulePath, args, options) as unknown as UtilityProcess)
    this.customAuthBrowser = deps.authBrowser
    this.getHostWindow = deps.getHostWindow ?? (() => null)
    this.fetchFn = deps.fetchFn ?? fetch
    this.createWriteStreamFn = deps.createWriteStreamFn ?? createWriteStream
    if (deps.onStatusChanged) this.statusListeners.add(deps.onStatusChanged)
    this.staleSweepFn = deps.staleSweep ?? defaultStaleBridgeSweep
    this.crashStableRunMs = deps.crashStableRunMs ?? CRASH_STABLE_RUN_MS
  }

  onStatusChanged(listener: (status: TeamsIpcStatus) => void): () => void {
    this.statusListeners.add(listener)
    return () => this.statusListeners.delete(listener)
  }

  private async emitStatusChanged(): Promise<void> {
    if (this.statusListeners.size === 0) return
    const status = await this.getStatus()
    for (const listener of this.statusListeners) {
      try {
        listener(status)
      } catch {
        /* ignore listener errors */
      }
    }
  }

  resolveDataDir(): string {
    if (this.customResolveDataDir) return this.customResolveDataDir()
    const fromEnv = process.env.TEAMS_DATA_DIR?.trim()
    if (fromEnv) return fromEnv
    return join(app.getPath('userData'), TEAMS_DATA_DIR_NAME)
  }

  resolvePort(): number {
    if (this.customResolvePort) return this.customResolvePort()
    const raw = process.env.TEAMS_BRIDGE_PORT
    const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN
    return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TEAMS_BRIDGE_PORT
  }

  resolveEntryPath(): string {
    if (this.customResolveEntryPath) return this.customResolveEntryPath()
    const candidates = [
      join(mainDirname, 'teams-bridge/index.mjs'),
      join(mainDirname, 'teams-bridge/index.js'),
      join(mainDirname, '../teams-bridge/index.mjs'),
      join(mainDirname, '../teams-bridge/index.js')
    ]
    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate
    }
    return candidates[0]
  }

  resolveLogRoot(): string {
    return this.customResolveLogRoot ? this.customResolveLogRoot() : resolveDataRoot()
  }

  resolveStagingDir(): string {
    const stagingDir = this.customResolveStagingDir
      ? this.customResolveStagingDir()
      : join(this.resolveLogRoot(), 'data', 'compose_staging')
    return stagingDir
  }

  masterKeyPath(): string {
    return join(this.resolveDataDir(), TEAMS_MASTER_KEY_FILENAME)
  }

  configPath(): string {
    return join(this.resolveDataDir(), TEAMS_CONFIG_FILENAME)
  }

  sessionStatePath(): string {
    return join(this.resolveDataDir(), TEAMS_SESSION_STATE_FILENAME)
  }

  logFilePath(): string {
    return join(this.resolveLogRoot(), 'logs', 'teams-bridge.log')
  }

  getAuthBrowser(): TeamsAuthBrowser {
    if (!this.authBrowserInstance) {
      this.authBrowserInstance =
        this.customAuthBrowser ??
        createTeamsAuthBrowser({
          teamsDataDir: this.resolveDataDir(),
          getHostWindow: this.getHostWindow
        })
    }
    return this.authBrowserInstance
  }

  private readConfig(): { enabled: boolean; syncPaused: boolean } {
    const cfgPath = this.configPath()
    if (!existsSync(cfgPath)) return { enabled: false, syncPaused: false }
    try {
      const parsed = JSON.parse(readFileSync(cfgPath, 'utf8')) as {
        enabled?: unknown
        syncPaused?: unknown
      }
      return {
        enabled: parsed.enabled === true,
        syncPaused: parsed.syncPaused === true
      }
    } catch {
      return { enabled: false, syncPaused: false }
    }
  }

  private writeConfigPatch(patch: Partial<{ enabled: boolean; syncPaused: boolean }>): void {
    const current = this.readConfig()
    const next = {
      enabled: patch.enabled ?? current.enabled,
      syncPaused: patch.syncPaused ?? current.syncPaused
    }
    atomicWriteSync0600(this.configPath(), `${JSON.stringify(next, null, 2)}\n`)
  }

  isEnabled(): boolean {
    return this.readConfig().enabled
  }

  isRunning(): boolean {
    return Boolean(this.child && !this.stopInFlight)
  }

  /**
   * Unwraps or creates the 32-byte AES-256-GCM master key via Electron safeStorage (P0 #1).
   * Fails closed with KEY_UNAVAILABLE if safeStorage encryption is unavailable.
   */
  ensureMasterKeyHex(): string {
    if (!this.safeStorageApi.isEncryptionAvailable()) {
      const err = Object.assign(
        new Error('Electron safeStorage encryption is unavailable on this machine'),
        { bridgeCode: 'KEY_UNAVAILABLE' as BridgeErrorCode }
      )
      throw err
    }

    const keyPath = this.masterKeyPath()
    if (existsSync(keyPath)) {
      const wrapped = readFileSync(keyPath)
      const hex = this.safeStorageApi.decryptString(wrapped).trim()
      if (/^[0-9a-fA-F]{64}$/.test(hex)) {
        return hex
      }
      throw Object.assign(new Error('Corrupt wrapped master.key.enc'), {
        bridgeCode: 'KEY_UNAVAILABLE' as BridgeErrorCode
      })
    }

    const masterHex = randomBytes(32).toString('hex')
    const encrypted = this.safeStorageApi.encryptString(masterHex)
    atomicWriteSync0600(keyPath, encrypted)
    return masterHex
  }

  private attachLogDrain(child: UtilityProcessLike): void {
    try {
      const logPath = this.logFilePath()
      mkdirSync(dirname(logPath), { recursive: true })
      rotateLogChain(logPath)
      const stream = this.createWriteStreamFn(logPath, { flags: 'w' })
      stream.on('error', () => undefined)
      this.logStream = stream
      child.stdout?.on('data', (chunk: Buffer | string) => {
        const text = redactSecrets(typeof chunk === 'string' ? chunk : chunk.toString('utf8'))
        stream.write(text)
      })
      child.stderr?.on('data', (chunk: Buffer | string) => {
        const text = redactSecrets(typeof chunk === 'string' ? chunk : chunk.toString('utf8'))
        stream.write(text)
      })
    } catch (err) {
      console.error('[teams_bridge_manager] log drain failed, falling back to resume()', err)
      this.logStream = null
      child.stdout?.resume()
      child.stderr?.resume()
    }
  }

  private closeLogStream(): void {
    if (this.logStream) {
      try {
        this.logStream.end()
      } catch {
        /* ignore */
      }
      this.logStream = null
    }
  }

  private handleChildMessage(child: UtilityProcessLike, raw: unknown): void {
    const msg = raw as BridgeToMainMessage | undefined
    if (!msg || typeof msg !== 'object') return

    if (msg.type === 'ready') {
      this.bridgeReady = true
      this.lastError = null
      return
    }

    if (msg.type === 'auth-state-changed') {
      if (msg.authState === 'REAUTH_REQUIRED') {
        void publishNotificationToCenter({
          category: 'action_required',
          source: 'teams',
          severity: 'critical',
          title: 'Microsoft Teams sign-in expired',
          body: msg.reason || 'Please sign in to Microsoft Teams again to resume sync.',
          dedupeKey: 'teams:reauth_required',
          payload: { link: { type: 'teams_reauth' } }
        })
      }
      void this.emitStatusChanged()
      return
    }

    if (msg.type === 'request-silent-refresh') {
      void this.getAuthBrowser()
        .silentRefresh({ currentState: msg.currentState, timeoutMs: msg.timeoutMs })
        .then(
          (result) => {
            child.postMessage({
              type: 'browser-auth-result',
              requestId: msg.requestId,
              ok: true,
              result
            })
          },
          (error: unknown) => {
            const code: BridgeErrorCode =
              error instanceof TeamsAuthError ? error.code : 'REAUTH_REQUIRED'
            child.postMessage({
              type: 'browser-auth-result',
              requestId: msg.requestId,
              ok: false,
              code,
              message: error instanceof Error ? error.message : String(error)
            })
          }
        )
      return
    }

    if (msg.type === 'request-interactive-login') {
      void this.getAuthBrowser()
        .interactiveLogin({ timeoutMs: msg.timeoutMs })
        .then(
          (result) => {
            child.postMessage({
              type: 'browser-auth-result',
              requestId: msg.requestId,
              ok: true,
              result
            })
          },
          (error: unknown) => {
            const code: BridgeErrorCode =
              error instanceof TeamsAuthError ? error.code : 'BROWSER_ERROR'
            child.postMessage({
              type: 'browser-auth-result',
              requestId: msg.requestId,
              ok: false,
              code,
              message: error instanceof Error ? error.message : String(error)
            })
          }
        )
      return
    }

    if (msg.type === 'request-clear-browser-profile') {
      void this.getAuthBrowser()
        .clearProfile()
        .then(
          () => {
            child.postMessage({
              type: 'browser-clear-result',
              requestId: msg.requestId,
              ok: true
            })
          },
          (error: unknown) => {
            console.error('[teams_bridge_manager] request-clear-browser-profile failed', error)
            const code: BridgeErrorCode =
              error instanceof TeamsAuthError ? error.code : 'BROWSER_ERROR'
            child.postMessage({
              type: 'browser-clear-result',
              requestId: msg.requestId,
              ok: false,
              code,
              message: error instanceof Error ? error.message : String(error)
            })
          }
        )
    }
  }

  private scheduleCrashRestart(): void {
    if (this.intentionallyStopped || !this.isEnabled()) return

    let delayMs: number
    if (this.restartAttempts >= MAX_CRASH_RESTARTS) {
      delayMs = CRASH_SLOW_RETRY_MS
    } else {
      const idx = Math.min(this.restartAttempts, CRASH_BACKOFF_MS.length - 1)
      delayMs = CRASH_BACKOFF_MS[idx]
      this.restartAttempts += 1
    }

    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      if (this.intentionallyStopped || !this.isEnabled() || this.child) return
      void this.startAndWaitReady(READY_PROBE_TIMEOUT_MS)
    }, delayMs)
    if (typeof this.restartTimer.unref === 'function') this.restartTimer.unref()
  }

  /**
   * Starts the Teams Bridge utilityProcess ONLY if `teams.enabled === true` (opt-in gate D2).
   * Returns `true` when ready, `false` when disabled or failed.
   */
  async startAndWaitReady(timeoutMs: number = READY_PROBE_TIMEOUT_MS): Promise<boolean> {
    if (!this.isEnabled()) {
      return false
    }
    if (this.child && this.bridgeReady) {
      return true
    }
    if (this.startInFlight) {
      return this.startInFlight
    }

    this.startInFlight = this.startInternal(timeoutMs).finally(() => {
      this.startInFlight = null
    })
    return this.startInFlight
  }

  private async startInternal(timeoutMs: number): Promise<boolean> {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    if (this.stableRunTimer) {
      clearTimeout(this.stableRunTimer)
      this.stableRunTimer = null
    }
    this.intentionallyStopped = false

    let masterKeyHex: string
    try {
      masterKeyHex = this.ensureMasterKeyHex()
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'bridgeCode' in error
          ? String((error as { bridgeCode: unknown }).bridgeCode)
          : 'KEY_UNAVAILABLE'
      this.lastError = {
        code,
        message: error instanceof Error ? error.message : String(error)
      }
      return false
    }

    const port = this.resolvePort()
    try {
      await this.staleSweepFn(port)
    } catch (error) {
      const code =
        error && typeof error === 'object' && 'bridgeCode' in error
          ? String((error as { bridgeCode: unknown }).bridgeCode)
          : 'PORT_IN_USE'
      this.lastError = {
        code,
        message: error instanceof Error ? error.message : String(error)
      }
      void this.emitStatusChanged()
      return false
    }

    const dataDir = this.resolveDataDir()
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    const stagingDir = this.resolveStagingDir()
    if (
      stagingDir === dataDir ||
      stagingDir === join(this.resolveLogRoot(), 'data')
    ) {
      throw new Error(`Unsafe TEAMS_UPLOAD_ROOTS staging directory: ${stagingDir}`)
    }
    mkdirSync(stagingDir, { recursive: true, mode: 0o700 })

    const entryPath = this.resolveEntryPath()
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      TEAMS_DATA_DIR: dataDir,
      TEAMS_BRIDGE_PORT: String(port),
      TEAMS_BRIDGE_DEV_MODE: app?.isPackaged ? '0' : '1',
      TEAMS_AUTH_SCHEME: process.env.TEAMS_AUTH_SCHEME ?? 'electron-partition',
      TEAMS_UPLOAD_ROOTS: stagingDir
    }
    // Guarantee secrets are never passed in env or argv
    delete env.TEAMS_MASTER_KEY
    delete env.TEAMS_BRIDGE_LOCAL_TOKEN
    delete env.MAILAGENT_LOCAL_API_TOKEN

    const startupNonce = randomBytes(16).toString('hex')
    const bridgeToken = this.getBridgeTokenFn()

    let resolveListening!: (ok: boolean) => void
    let settledListening = false
    const settleListening = (val: boolean): void => {
      if (settledListening) return
      settledListening = true
      resolveListening(val)
    }
    const listeningPromise = new Promise<boolean>((resolve) => {
      resolveListening = resolve
    })

    this.bridgeReady = false
    const child = this.forkFn(entryPath, [], {
      serviceName: 'teams-bridge',
      stdio: 'pipe',
      env
    })
    this.child = child
    this.spawnedAt = Date.now()
    this.attachLogDrain(child)

    child.on('message', (msg) => {
      const m = msg as
        | { type?: unknown; startupNonce?: unknown }
        | undefined
      if (
        m &&
        typeof m === 'object' &&
        m.type === 'bridge-listening' &&
        m.startupNonce === startupNonce &&
        this.child === child
      ) {
        settleListening(true)
        return
      }
      this.handleChildMessage(child, msg)
    })

    child.on('exit', (code) => {
      settleListening(false)
      if (this.stableRunTimer) {
        clearTimeout(this.stableRunTimer)
        this.stableRunTimer = null
      }
      if (this.child === child) {
        this.child = null
        this.bridgeReady = false
        this.closeLogStream()
      }
      if (!this.intentionallyStopped) {
        console.error(`[teams_bridge_manager] bridge exited unexpectedly (code=${code})`)
        if (this.spawnedAt !== null && Date.now() - this.spawnedAt >= this.crashStableRunMs) {
          this.restartAttempts = 0
        }
        this.scheduleCrashRestart()
        void this.emitStatusChanged()
      }
    })

    const browser = this.getAuthBrowser() as { getSanitizedUserAgent?: () => string }
    const userAgent =
      typeof browser.getSanitizedUserAgent === 'function'
        ? browser.getSanitizedUserAgent()
        : undefined

    // Transfer master key, dedicated bridge token, and startupNonce strictly in-memory via postMessage
    const initPayload = {
      type: 'init-secrets',
      masterKeyHex,
      localApiToken: bridgeToken,
      startupNonce,
      ...(userAgent ? { userAgent } : {})
    }
    child.postMessage(initPayload as MainToBridgeMessage)

    const deadline = Date.now() + timeoutMs
    const listeningTimer = setTimeout(() => settleListening(false), timeoutMs)
    if (typeof listeningTimer.unref === 'function') listeningTimer.unref()
    const listened = await listeningPromise
    clearTimeout(listeningTimer)

    if (!listened || this.child !== child) {
      this.lastError = {
        code: this.child === child ? 'TIMEOUT' : 'UPSTREAM_ERROR',
        message:
          this.child === child
            ? `Teams Bridge did not emit bridge-listening on 127.0.0.1:${port} within ${timeoutMs}ms`
            : `Teams Bridge exited before listening on 127.0.0.1:${port}`
      }
      return false
    }

    while (Date.now() < deadline) {
      if (this.child !== child) return false
      const health = await this.probeHealth(port, startupNonce)
      if (health) {
        this.bridgeReady = true
        this.lastError = null
        // P2-07: Only reset restartAttempts after CRASH_STABLE_RUN_MS of continuous uptime
        if (this.stableRunTimer) clearTimeout(this.stableRunTimer)
        this.stableRunTimer = setTimeout(() => {
          this.stableRunTimer = null
          if (this.child === child && this.bridgeReady) {
            this.restartAttempts = 0
          }
        }, this.crashStableRunMs)
        if (typeof this.stableRunTimer.unref === 'function') this.stableRunTimer.unref()
        void this.emitStatusChanged()
        return true
      }
      await new Promise((r) => setTimeout(r, READY_POLL_INTERVAL_MS))
    }

    this.lastError = {
      code: 'TIMEOUT',
      message: `Teams Bridge did not respond with matching instanceNonce on 127.0.0.1:${port} within ${timeoutMs}ms`
    }
    return false
  }

  private async probeHealth(
    port: number,
    expectedNonce: string
  ): Promise<(TeamsBridgeHealth & { instanceNonce?: string }) | null> {
    try {
      const res = await this.fetchFn(`http://${TEAMS_BRIDGE_HOST}:${port}/internal/v1/health`, {
        method: 'GET',
        headers: {
          [LOCAL_TOKEN_HEADER]: this.getBridgeTokenFn()
        },
        signal: AbortSignal.timeout(1500)
      })
      if (!res.ok) return null
      const json = (await res.json()) as {
        ok?: boolean
        data?: TeamsBridgeHealth & { instanceNonce?: string }
      }
      if (!json.ok || json.data?.status !== 'ok') return null
      if (json.data.instanceNonce !== expectedNonce) return null
      return json.data
    } catch {
      return null
    }
  }

  private async callBridge<T>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown
  ): Promise<{ ok: true; data: T } | { ok: false; code: BridgeErrorCode | string; message: string }> {
    const port = this.resolvePort()
    try {
      const res = await this.fetchFn(`http://${TEAMS_BRIDGE_HOST}:${port}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          [LOCAL_TOKEN_HEADER]: this.getBridgeTokenFn()
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {})
      })
      const json = (await res.json()) as {
        ok?: boolean
        data?: T
        error?: { code?: string; message?: string }
      }
      if (!res.ok || !json.ok) {
        return {
          ok: false,
          code: json.error?.code ?? 'UPSTREAM_ERROR',
          message: json.error?.message ?? `Bridge HTTP ${res.status}`
        }
      }
      return { ok: true, data: json.data as T }
    } catch (error) {
      return {
        ok: false,
        code: 'NETWORK_ERROR',
        message: error instanceof Error ? error.message : String(error)
      }
    }
  }

  async stop(): Promise<void> {
    if (this.stopInFlight) return this.stopInFlight
    this.stopInFlight = this.stopInternal().finally(() => {
      this.stopInFlight = null
    })
    return this.stopInFlight
  }

  private async stopInternal(): Promise<void> {
    this.intentionallyStopped = true
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    if (this.stableRunTimer) {
      clearTimeout(this.stableRunTimer)
      this.stableRunTimer = null
    }
    const child = this.child
    if (!child) {
      this.bridgeReady = false
      this.closeLogStream()
      return
    }
    const exited = new Promise<void>((resolve) => {
      child.once('exit', () => resolve())
    })
    try {
      child.postMessage({ type: 'shutdown' })
    } catch {
      /* ignore */
    }
    const timedOut = await Promise.race([
      exited.then(() => false),
      new Promise<boolean>((r) => setTimeout(() => r(true), STOP_GRACE_MS))
    ])
    if (timedOut) {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      await Promise.race([exited, new Promise<void>((r) => setTimeout(r, 1500))])
    }
    this.child = null
    this.bridgeReady = false
    this.closeLogStream()
  }

  async getStatus(): Promise<TeamsIpcStatus> {
    const cfg = this.readConfig()
    const port = this.resolvePort()
    const legacyExists = legacyDirExists()
    const scheme = this.getAuthBrowser().scheme

    if (!cfg.enabled || !this.isRunning() || !this.bridgeReady) {
      const hasSessionFile = existsSync(this.sessionStatePath())
      return {
        enabled: cfg.enabled,
        running: this.isRunning(),
        connected: false,
        hasSession: hasSessionFile,
        authState: 'AUTH_REQUIRED',
        syncPaused: cfg.syncPaused,
        circuitState: 'CLOSED',
        circuitResetAtMs: null,
        account: null,
        capabilities: { messaging: false, calendar: false, substrate: false, graph: false },
        lastRefreshAtMs: null,
        nextProactiveRefreshAtMs: null,
        interactiveAuthAtMs: null,
        authExpiresAtMs: null,
        authDaysLeft: null,
        scheme,
        legacyDirExists: legacyExists,
        bridgePort: port,
        error: this.lastError
      }
    }

    const [healthRes, authRes] = await Promise.all([
      this.callBridge<TeamsBridgeHealth>('GET', '/internal/v1/health'),
      this.callBridge<TeamsAuthStatusResponse>('GET', '/internal/v1/auth/status')
    ])

    if (!healthRes.ok || !authRes.ok) {
      const failed = !healthRes.ok ? healthRes : (authRes as { code: string; message: string })
      return {
        enabled: cfg.enabled,
        running: this.isRunning(),
        connected: false,
        hasSession: existsSync(this.sessionStatePath()),
        authState: 'AUTH_REQUIRED',
        syncPaused: cfg.syncPaused,
        circuitState: 'CLOSED',
        circuitResetAtMs: null,
        account: null,
        capabilities: { messaging: false, calendar: false, substrate: false, graph: false },
        lastRefreshAtMs: null,
        nextProactiveRefreshAtMs: null,
        interactiveAuthAtMs: null,
        authExpiresAtMs: null,
        authDaysLeft: null,
        scheme,
        legacyDirExists: legacyExists,
        bridgePort: port,
        error: { code: failed.code, message: failed.message }
      }
    }

    const h = healthRes.data
    const a = authRes.data
    const authDaysLeft = h.authDaysLeft ?? a.authDaysLeft ?? null
    const nowMs = Date.now()
    if (
      h.authState === 'OK' &&
      typeof authDaysLeft === 'number' &&
      authDaysLeft <= AUTH_REMIND_DAYS &&
      nowMs - this.lastExpiryNotifyAtMs >= 12 * 3_600_000
    ) {
      this.lastExpiryNotifyAtMs = nowMs
      const isExpired = authDaysLeft <= 0
      void publishNotificationToCenter({
        category: 'action_required',
        source: 'teams',
        severity: isExpired ? 'critical' : 'warning',
        title: isExpired
          ? 'Microsoft Teams sign-in expired'
          : `Microsoft Teams sign-in expires in ${Math.max(0, Math.floor(authDaysLeft))} day(s)`,
        body: 'Corporate 30-day session window reached; click to re-authorize Microsoft Teams.',
        dedupeKey: isExpired ? 'teams:reauth_expired' : 'teams:reauth_expiring_soon',
        payload: { link: { type: 'teams_reauth' } }
      })
    }
    return {
      enabled: cfg.enabled,
      running: true,
      connected: a.hasSession && h.authState === 'OK',
      hasSession: a.hasSession,
      authState: h.authState,
      syncPaused: h.syncPaused,
      circuitState: h.circuitState,
      circuitResetAtMs: h.circuitResetAtMs,
      account: h.account,
      capabilities: a.capabilities,
      lastRefreshAtMs: h.lastRefreshAtMs,
      nextProactiveRefreshAtMs: h.nextProactiveRefreshAtMs,
      interactiveAuthAtMs: h.interactiveAuthAtMs ?? a.interactiveAuthAtMs ?? null,
      authExpiresAtMs: h.authExpiresAtMs ?? a.authExpiresAtMs ?? null,
      authDaysLeft,
      scheme: h.scheme,
      legacyDirExists: a.legacyDirExists,
      bridgePort: port,
      error: this.lastError
    }
  }

  async setEnabled(enabled: boolean): Promise<TeamsIpcActionResult<TeamsIpcStatus>> {
    this.writeConfigPatch({ enabled })
    if (enabled) {
      const ok = await this.startAndWaitReady(READY_PROBE_TIMEOUT_MS)
      if (!ok) {
        return {
          ok: false,
          error: this.lastError ?? {
            code: 'UPSTREAM_ERROR',
            message: 'Failed to start Teams Bridge'
          }
        }
      }
    } else {
      await this.stop()
    }
    const status = await this.getStatus()
    void this.emitStatusChanged()
    return { ok: true, data: status }
  }

  async login(): Promise<TeamsIpcActionResult<TeamsIpcStatus>> {
    this.writeConfigPatch({ enabled: true })
    const ready = await this.startAndWaitReady(READY_PROBE_TIMEOUT_MS)
    if (!ready) {
      return {
        ok: false,
        error: this.lastError ?? {
          code: 'KEY_UNAVAILABLE',
          message: 'Failed to start Teams Bridge for sign-in'
        }
      }
    }
    const res = await this.callBridge<TeamsAuthStatusResponse>('POST', '/internal/v1/auth/login', {})
    if (!res.ok) {
      return { ok: false, error: { code: res.code, message: res.message } }
    }
    const status = await this.getStatus()
    void this.emitStatusChanged()
    return { ok: true, data: status }
  }

  private teamsDbPath(): string {
    if (this.customResolveTeamsDbPath) return this.customResolveTeamsDbPath()
    const envPath = process.env['TEAMS_STORE_DB_PATH']?.trim()
    if (envPath) return resolve(envPath)
    return join(dirname(resolveDbPath()), 'teams_store.db')
  }

  async logout(): Promise<TeamsIpcActionResult<TeamsIpcStatus>> {
    let bridgeError: { code: BridgeErrorCode | string; message: string } | null = null
    let browserError: { code: BridgeErrorCode | string; message: string } | null = null
    let dbError: { code: BridgeErrorCode | string; message: string } | null = null

    if (this.isRunning() && this.bridgeReady) {
      const res = await this.callBridge('POST', '/internal/v1/auth/logout', {
        skipBrowserClearIpc: true
      })
      if (!res.ok) {
        bridgeError = { code: res.code, message: res.message }
      }
    } else {
      try {
        const stateFile = this.sessionStatePath()
        if (existsSync(stateFile)) {
          rmSync(stateFile)
        }
      } catch (err) {
        bridgeError = {
          code: 'UPSTREAM_ERROR',
          message: err instanceof Error ? err.message : String(err)
        }
      }
    }

    try {
      await this.getAuthBrowser().clearProfile()
    } catch (err) {
      browserError = {
        code: err instanceof TeamsAuthError ? err.code : 'BROWSER_ERROR',
        message: err instanceof Error ? err.message : String(err)
      }
    }

    const teamsStoreDbPath = this.teamsDbPath()
    if (existsSync(teamsStoreDbPath)) {
      let db: Database.Database | null = null
      try {
        db = new Database(teamsStoreDbPath, { timeout: 5000 })
        const tableRows = db
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all() as Array<{ name: string }>
        const tables = new Set(tableRows.map((r) => r.name))
        const now = Date.now()
        db.transaction(() => {
          if (tables.has('teams_account')) {
            db!
              .prepare(
                "UPDATE teams_account SET auth_state = 'disconnected', updated_at_ms = ? WHERE auth_state != 'disconnected'"
              )
              .run(now)
          }
          if (tables.has('teams_outbound')) {
            db!
              .prepare(
                "UPDATE teams_outbound SET status = 'cancelled', error_code = 'AUTH_REQUIRED', error_message = 'Signed out of Teams', updated_at_ms = ? WHERE status = 'queued'"
              )
              .run(now)
          }
        })()
      } catch (err) {
        dbError = {
          code: 'DB_ERROR',
          message: err instanceof Error ? err.message : String(err)
        }
      } finally {
        try {
          db?.close()
        } catch {
          /* ignore close error */
        }
      }
    }

    if (bridgeError || browserError || dbError) {
      const first = bridgeError ?? browserError ?? dbError!
      const messages = [bridgeError?.message, browserError?.message, dbError?.message].filter(
        Boolean
      )
      const combinedMessage = messages.join('; ')
      void this.emitStatusChanged()
      return {
        ok: false,
        error: { code: first.code, message: combinedMessage }
      }
    }

    const status = await this.getStatus()
    void this.emitStatusChanged()
    return { ok: true, data: status }
  }

  async pause(): Promise<TeamsIpcActionResult<TeamsIpcStatus>> {
    this.writeConfigPatch({ syncPaused: true })
    if (this.isRunning() && this.bridgeReady) {
      const res = await this.callBridge('POST', '/internal/v1/sync/pause', {})
      if (!res.ok) {
        return { ok: false, error: { code: res.code, message: res.message } }
      }
    }
    const status = await this.getStatus()
    void this.emitStatusChanged()
    return { ok: true, data: status }
  }

  async resume(): Promise<TeamsIpcActionResult<TeamsIpcStatus>> {
    this.writeConfigPatch({ syncPaused: false })
    if (this.isRunning() && this.bridgeReady) {
      const res = await this.callBridge('POST', '/internal/v1/sync/resume', {})
      if (!res.ok) {
        return { ok: false, error: { code: res.code, message: res.message } }
      }
    }
    const status = await this.getStatus()
    void this.emitStatusChanged()
    return { ok: true, data: status }
  }

  async cleanupLegacy(): Promise<TeamsIpcActionResult<TeamsCleanupLegacyResult>> {
    if (this.isRunning() && this.bridgeReady) {
      const res = await this.callBridge<TeamsCleanupLegacyResult>(
        'POST',
        '/internal/v1/auth/cleanup-legacy',
        {}
      )
      if (!res.ok) {
        return { ok: false, error: { code: res.code, message: res.message } }
      }
      void this.emitStatusChanged()
      return { ok: true, data: res.data }
    }
    const result = await cleanupLegacyDir()
    void this.emitStatusChanged()
    return { ok: true, data: result }
  }
}

let _manager: TeamsBridgeManager | null = null

export function getTeamsBridgeManager(): TeamsBridgeManager {
  if (!_manager) {
    _manager = new TeamsBridgeManager()
  }
  return _manager
}

export function _setTeamsBridgeManagerForTests(mgr: TeamsBridgeManager | null): void {
  _manager = mgr
}
