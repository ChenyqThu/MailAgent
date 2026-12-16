import { existsSync, mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  clearMasterKey,
  decryptSessionJson,
  encryptSessionJson,
  hasMasterKey,
  setMasterKeyHex
} from '../auth/crypto'
import {
  _resetSessionStoreForTests,
  atomicWriteFile0600,
  clearSessionState,
  getTeamsDataDir,
  memorySessionCache,
  readSessionState,
  sessionStatePath,
  setTeamsDataDir,
  writeSessionState
} from '../auth/session-store'

describe('teams-bridge storage & crypto (P0 #1)', () => {
  let tempDir: string

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'teams-bridge-storage-'))
    _resetSessionStoreForTests()
    clearMasterKey()
    setTeamsDataDir(tempDir)
  })

  afterEach(() => {
    clearMasterKey()
    _resetSessionStoreForTests()
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('fails closed with KEY_UNAVAILABLE when master key is not initialized (no hostname/scrypt fallback)', () => {
    expect(hasMasterKey()).toBe(false)
    expect(() => encryptSessionJson('{"hello":"world"}')).toThrow(/Master key is not initialized/)
    try {
      encryptSessionJson('test')
    } catch (err) {
      expect((err as { bridgeError?: { code: string } }).bridgeError?.code).toBe('KEY_UNAVAILABLE')
    }
  })

  it('encrypts and decrypts with AES-256-GCM and AAD, rejecting tampered envelopes', () => {
    const keyHex = 'a1'.repeat(32)
    setMasterKeyHex(keyHex)
    expect(hasMasterKey()).toBe(true)

    const payload = JSON.stringify({ secret: 'top-secret-session' })
    const env = encryptSessionJson(payload)
    expect(env.version).toBe(2)
    expect(decryptSessionJson(env)).toBe(payload)

    // Tamper tag -> GCM must reject
    const badTag = Buffer.from(env.tag, 'base64')
    badTag[0] ^= 0xff
    expect(() => decryptSessionJson({ ...env, tag: badTag.toString('base64') })).toThrow()
  })

  it('performs atomic tmp+fsync+rename writes with 0600 mode and leaves no temp files', async () => {
    const target = join(tempDir, 'nested', 'secret.enc')
    await atomicWriteFile0600(target, 'encrypted-payload')
    expect(existsSync(target)).toBe(true)
    const mode = statSync(target).mode & 0o777
    expect(mode).toBe(0o600)

    const files = await import('node:fs/promises').then((m) => m.readdir(join(tempDir, 'nested')))
    expect(files).toEqual(['secret.enc'])
  })

  it('stores session-state.enc strictly under TEAMS_DATA_DIR and serves MemorySessionCache without re-reading disk', async () => {
    setMasterKeyHex('b2'.repeat(32))
    expect(getTeamsDataDir()).toBe(tempDir)

    const session = {
      cookies: [
        {
          name: 'skypetoken_asm',
          value: 'skype-jwt',
          domain: '.asm.skype.com',
          path: '/',
          expires: Math.floor(Date.now() / 1000) + 3600,
          httpOnly: true,
          secure: true
        }
      ],
      origins: [
        {
          origin: 'https://teams.cloud.microsoft',
          localStorage: []
        }
      ],
      lastCoreRefreshAtMs: 12345
    }

    await writeSessionState(session)
    const diskPath = sessionStatePath()
    expect(diskPath).toBe(join(tempDir, 'session-state.enc'))
    expect(existsSync(diskPath)).toBe(true)
    expect(statSync(diskPath).mode & 0o777).toBe(0o600)

    // Delete disk file and verify MemorySessionCache still serves the in-memory state
    rmSync(diskPath)
    const cached = readSessionState()
    expect(cached?.lastCoreRefreshAtMs).toBe(12345)

    // Reset memory cache -> now missing disk file returns null
    memorySessionCache.resetMemoryOnly()
    expect(readSessionState()).toBeNull()

    await writeSessionState(session)
    await clearSessionState()
    expect(existsSync(diskPath)).toBe(false)
    expect(readSessionState()).toBeNull()
  })

  it('atomicWriteFile0600 works when parent dir already exists with custom files', async () => {
    const sub = join(tempDir, 'existing')
    mkdirSync(sub, { recursive: true })
    const marker = join(sub, 'other.txt')
    writeFileSync(marker, 'ok')
    await atomicWriteFile0600(join(sub, 'target.enc'), 'v2')
    expect(existsSync(marker)).toBe(true)
    expect(existsSync(join(sub, 'target.enc'))).toBe(true)
  })
})
