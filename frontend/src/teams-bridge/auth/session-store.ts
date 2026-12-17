/**
 * Secure session state storage & MemorySessionCache (P0 #1 REWRITE).
 *
 * - Storage root is strictly TEAMS_DATA_DIR (<userData>/teams/); NEVER reads or writes
 *   ~/.teams-mcp-server/ automatically.
 * - Atomic tmp+fsync+rename writes (mode 0o600, parent dir 0o700).
 * - In-memory MemorySessionCache eliminates repeated disk reads and scryptSync.
 * - Explicit cleanupLegacyDir() only called on manual POST /internal/v1/auth/cleanup-legacy.
 */
import { randomBytes } from 'node:crypto'
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'

import {
  TEAMS_CONFIG_FILENAME,
  TEAMS_DEV_TOKEN_FILENAME,
  TEAMS_SESSION_STATE_FILENAME,
  type TeamsSessionState,
  type TeamsStorageOrigin
} from '@shared/teamsBridgeContract'

import { TEAMS_HOSTS } from '../constants'
import * as log from '../utils/logger'
import { decryptSessionJson, encryptSessionJson, hasMasterKey } from './crypto'
import { decryptStorageState } from './msal-cache-crypto'

const SECURE_DIR_MODE = 0o700
const SECURE_FILE_MODE = 0o600

export interface PersistedBridgeConfig {
  enabled?: boolean
  syncPaused?: boolean
}

let configuredDataDir: string | null = null
let sessionGeneration = 0

export function getSessionGeneration(): number {
  return sessionGeneration
}

export function incrementSessionGeneration(): number {
  sessionGeneration += 1
  return sessionGeneration
}

export function setTeamsDataDir(dir: string): void {
  const trimmed = dir.trim()
  if (!trimmed) {
    throw new Error('TEAMS_DATA_DIR cannot be empty')
  }
  configuredDataDir = path.resolve(trimmed)
}

export function getTeamsDataDir(): string {
  if (configuredDataDir) return configuredDataDir
  const fromEnv = process.env.TEAMS_DATA_DIR?.trim()
  if (!fromEnv) {
    throw new Error('TEAMS_DATA_DIR is not configured')
  }
  return path.resolve(fromEnv)
}

export function sessionStatePath(): string {
  return path.join(getTeamsDataDir(), TEAMS_SESSION_STATE_FILENAME)
}

export function bridgeConfigPath(): string {
  return path.join(getTeamsDataDir(), TEAMS_CONFIG_FILENAME)
}

export function devTokenPath(): string {
  return path.join(getTeamsDataDir(), TEAMS_DEV_TOKEN_FILENAME)
}

/** Legacy standalone msteams-mcp directory — NEVER auto-accessed. */
export function legacySessionDirPath(): string {
  return process.platform === 'win32'
    ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'teams-mcp-server')
    : path.join(os.homedir(), '.teams-mcp-server')
}

export function legacyDirExists(): boolean {
  try {
    return fs.existsSync(legacySessionDirPath())
  } catch {
    return false
  }
}

export async function cleanupLegacyDir(): Promise<{ removed: boolean; path: string }> {
  const legacyPath = legacySessionDirPath()
  if (!fs.existsSync(legacyPath)) {
    return { removed: false, path: legacyPath }
  }
  await fsp.rm(legacyPath, { recursive: true, force: true })
  return { removed: true, path: legacyPath }
}

/**
 * Atomic file write protocol (Contract 1 §1.2):
 * 1. Ensure parent dir exists with mode 0o700
 * 2. Write payload to <target>.tmp.<pid>.<randomHex> with { mode: 0o600, flag: 'wx' }
 * 3. handle.sync() + handle.close()
 * 4. fs.rename(tmpPath, targetPath)
 * 5. best-effort fsync on parent directory fd
 */
export async function atomicWriteFile0600(targetPath: string, data: string): Promise<void> {
  const dir = path.dirname(targetPath)
  await fsp.mkdir(dir, { recursive: true, mode: SECURE_DIR_MODE })
  try {
    await fsp.chmod(dir, SECURE_DIR_MODE)
  } catch {
    /* ignore chmod errors on unsupported fs */
  }

  const tmpPath = `${targetPath}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`
  const handle = await fsp.open(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, SECURE_FILE_MODE)
  try {
    await handle.writeFile(data, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }

  await fsp.rename(tmpPath, targetPath)
  try {
    await fsp.chmod(targetPath, SECURE_FILE_MODE)
  } catch {
    /* ignore */
  }

  // Best-effort directory fsync
  try {
    const dirHandle = await fsp.open(dir, 'r')
    try {
      await dirHandle.sync()
    } finally {
      await dirHandle.close()
    }
  } catch {
    /* APFS/macOS/Windows may reject O_RDONLY directory fsync */
  }
}

export interface DerivedTokenCache {
  substrateToken?: string
  substrateTokenExpiry?: number
  extractedAt: number
}

/**
 * In-memory session cache — eliminates repeated disk reads and decryption.
 */
class MemorySessionCache {
  private loaded = false
  private state: TeamsSessionState | null = null
  private tokenCache: DerivedTokenCache | null = null
  private writeQueue: Promise<void> = Promise.resolve()

  hasSessionFile(): boolean {
    try {
      return fs.existsSync(sessionStatePath())
    } catch {
      return false
    }
  }

  getState(): TeamsSessionState | null {
    if (this.loaded) return this.state
    if (!hasMasterKey()) return null
    const filePath = sessionStatePath()
    if (!fs.existsSync(filePath)) {
      this.loaded = true
      this.state = null
      return null
    }
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown
      const plaintext = decryptSessionJson(raw)
      const parsed = JSON.parse(plaintext) as TeamsSessionState
      decryptStorageState(parsed)
      this.state = parsed
      this.loaded = true
      return this.state
    } catch (error) {
      log.error(
        'session-store',
        `Failed to load session state: ${error instanceof Error ? error.message : String(error)}`
      )
      this.loaded = true
      this.state = null
      return null
    }
  }

  async setState(nextState: TeamsSessionState, expectedGeneration?: number): Promise<boolean> {
    if (expectedGeneration !== undefined && expectedGeneration !== sessionGeneration) {
      return false
    }
    decryptStorageState(nextState)
    const serialized = JSON.stringify(encryptSessionJson(JSON.stringify(nextState)), null, 2)
    const filePath = sessionStatePath()
    const op = this.writeQueue.then(async () => {
      if (expectedGeneration !== undefined && expectedGeneration !== sessionGeneration) {
        return false
      }
      await atomicWriteFile0600(filePath, serialized)
      if (expectedGeneration !== undefined && expectedGeneration !== sessionGeneration) {
        return false
      }
      this.state = nextState
      this.loaded = true
      this.tokenCache = null
      return true
    })
    this.writeQueue = op.then(
      () => undefined,
      () => undefined
    )
    return op
  }

  async clear(): Promise<void> {
    incrementSessionGeneration()
    this.state = null
    this.loaded = true
    this.tokenCache = null
    await this.writeQueue.catch(() => undefined)
    const filePath = sessionStatePath()
    try {
      await fsp.unlink(filePath)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw error
      }
    }
  }

  getTokenCache(): DerivedTokenCache | null {
    return this.tokenCache
  }

  setTokenCache(cache: DerivedTokenCache | null): void {
    this.tokenCache = cache
  }

  resetMemoryOnly(): void {
    this.loaded = false
    this.state = null
    this.tokenCache = null
  }
}

export const memorySessionCache = new MemorySessionCache()

export function hasSessionState(): boolean {
  return memorySessionCache.getState() !== null || memorySessionCache.hasSessionFile()
}

export function readSessionState(): TeamsSessionState | null {
  return memorySessionCache.getState()
}

export async function writeSessionState(
  state: TeamsSessionState,
  expectedGeneration?: number
): Promise<boolean> {
  return memorySessionCache.setState(state, expectedGeneration)
}

export const saveSessionState = writeSessionState

export async function clearSessionState(): Promise<void> {
  await memorySessionCache.clear()
}

export function readTokenCache(): DerivedTokenCache | null {
  return memorySessionCache.getTokenCache()
}

export function writeTokenCache(cache: DerivedTokenCache): void {
  memorySessionCache.setTokenCache(cache)
}

export function clearTokenCache(): void {
  memorySessionCache.setTokenCache(null)
}

export function readPersistedBridgeConfig(): PersistedBridgeConfig {
  try {
    const filePath = bridgeConfigPath()
    if (!fs.existsSync(filePath)) return {}
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<PersistedBridgeConfig>
    return {
      enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : undefined,
      syncPaused: typeof parsed.syncPaused === 'boolean' ? parsed.syncPaused : undefined
    }
  } catch {
    return {}
  }
}

export async function writePersistedBridgeConfig(
  patch: Partial<PersistedBridgeConfig>
): Promise<PersistedBridgeConfig> {
  const current = readPersistedBridgeConfig()
  const next: PersistedBridgeConfig = {
    ...current,
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    ...(patch.syncPaused !== undefined ? { syncPaused: patch.syncPaused } : {})
  }
  await atomicWriteFile0600(bridgeConfigPath(), `${JSON.stringify(next, null, 2)}\n`)
  return next
}

export async function writeDevTokenFile(token: string): Promise<string> {
  const filePath = devTokenPath()
  await atomicWriteFile0600(filePath, `${token}\n`)
  return filePath
}

export async function unlinkDevTokenFile(): Promise<void> {
  try {
    const filePath = devTokenPath()
    if (fs.existsSync(filePath)) {
      await fsp.unlink(filePath)
    }
  } catch {
    /* ignore */
  }
}

const TEAMS_ORIGINS = TEAMS_HOSTS.map((host) => `https://${host}`)

function decodeJwtExp(token: string): number | null {
  try {
    const parts = token.split('.')
    if (parts.length < 2) return null
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      exp?: unknown
    }
    return typeof payload.exp === 'number' ? payload.exp : null
  } catch {
    return null
  }
}

function substrateTokenStatus(localStorage: TeamsStorageOrigin['localStorage']): 'live' | 'stale' | undefined {
  let stale: 'stale' | undefined
  for (const item of localStorage ?? []) {
    try {
      const entry = JSON.parse(item.value) as { target?: unknown; secret?: unknown }
      if (
        typeof entry.target === 'string' &&
        entry.target.toLowerCase().includes('substratesearch') &&
        typeof entry.secret === 'string' &&
        entry.secret.startsWith('ey')
      ) {
        const exp = decodeJwtExp(entry.secret)
        if (exp !== null && exp * 1000 > Date.now()) return 'live'
        stale = 'stale'
      }
    } catch {
      // ignore non-JSON
    }
  }
  return stale
}

export function getTeamsOrigin(state: TeamsSessionState): TeamsStorageOrigin | null {
  if (!state.origins) return null
  let staleOrigin: TeamsStorageOrigin | undefined
  for (const origin of state.origins) {
    if (!TEAMS_ORIGINS.includes(origin.origin)) continue
    const status = substrateTokenStatus(origin.localStorage)
    if (status === 'live') return origin
    if (status === 'stale') staleOrigin ??= origin
  }
  if (staleOrigin) return staleOrigin
  for (const knownOrigin of TEAMS_ORIGINS) {
    const origin = state.origins.find((o) => o.origin === knownOrigin)
    if (origin) return origin
  }
  return null
}

export function _resetSessionStoreForTests(): void {
  configuredDataDir = null
  sessionGeneration = 0
  memorySessionCache.resetMemoryOnly()
}
