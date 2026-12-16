import type * as http from 'node:http'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { clearMasterKey, setMasterKeyHex } from '../auth/crypto'
import { _resetSessionStoreForTests, setTeamsDataDir } from '../auth/session-store'
import { _resetTokenRefreshForTests } from '../auth/token-refresh'
import { resolveIsDevMode } from '../index'
import { setBridgeLocalToken, startBridgeServer } from '../server'
import { resetSchedulerForTests } from '../utils/http'

describe('teams-bridge loopback HTTP server', () => {
  let tempDir: string
  let server: http.Server
  let port: number
  const token = 'test-local-api-token-hex-1234567890'

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'teams-bridge-srv-'))
    _resetSessionStoreForTests()
    _resetTokenRefreshForTests()
    resetSchedulerForTests()
    setMasterKeyHex('d4'.repeat(32))
    setTeamsDataDir(tempDir)
    setBridgeLocalToken(token)
    const started = await startBridgeServer({ port: 0 })
    server = started.server
    port = started.port
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    clearMasterKey()
    _resetTokenRefreshForTests()
    _resetSessionStoreForTests()
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('rejects unauthenticated requests with 401 AUTH_REQUIRED', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/internal/v1/health`)
    expect(res.status).toBe(401)
    const body = (await res.json()) as { ok: boolean; error: { code: string } }
    expect(body.ok).toBe(false)
    expect(body.error.code).toBe('AUTH_REQUIRED')
  })

  it('serves health, auth/status, sync pause/resume, and rejects send without clientMessageId', async () => {
    const hdrs = { 'X-MailAgent-Local-Token': token, 'Content-Type': 'application/json' }

    const healthRes = await fetch(`http://127.0.0.1:${port}/internal/v1/health`, { headers: hdrs })
    expect(healthRes.status).toBe(200)
    const health = (await healthRes.json()) as { ok: boolean; data: { status: string; syncPaused: boolean } }
    expect(health.ok).toBe(true)
    expect(health.data.status).toBe('ok')
    expect(health.data.syncPaused).toBe(false)

    const pauseRes = await fetch(`http://127.0.0.1:${port}/internal/v1/sync/pause`, {
      method: 'POST',
      headers: hdrs
    })
    expect(pauseRes.status).toBe(200)
    const pausedBody = (await pauseRes.json()) as { data: { syncPaused: boolean } }
    expect(pausedBody.data.syncPaused).toBe(true)

    const resumeRes = await fetch(`http://127.0.0.1:${port}/internal/v1/sync/resume`, {
      method: 'POST',
      headers: hdrs
    })
    expect(resumeRes.status).toBe(200)
    const resumedBody = (await resumeRes.json()) as { data: { syncPaused: boolean } }
    expect(resumedBody.data.syncPaused).toBe(false)

    const authStatusRes = await fetch(`http://127.0.0.1:${port}/internal/v1/auth/status`, { headers: hdrs })
    expect(authStatusRes.status).toBe(200)
    const authBody = (await authStatusRes.json()) as { data: { hasSession: boolean; authState: string } }
    expect(authBody.data.hasSession).toBe(false)
    expect(authBody.data.authState).toBe('AUTH_REQUIRED')

    const sendMissingId = await fetch(
      `http://127.0.0.1:${port}/internal/v1/conversations/48%3Anotes/messages`,
      {
        method: 'POST',
        headers: hdrs,
        body: JSON.stringify({ content: 'hello' })
      }
    )
    expect(sendMissingId.status).toBe(400)
    const errBody = (await sendMissingId.json()) as { error: { code: string } }
    expect(errBody.error.code).toBe('INVALID_INPUT')
  })

  it('rejects non-loopback Host header with 403 HOST_NOT_ALLOWED', async () => {
    const net = await import('node:net')
    const rawResponse = await new Promise<string>((resolve, reject) => {
      const sock = net.createConnection({ host: '127.0.0.1', port }, () => {
        sock.write(
          `GET /internal/v1/health HTTP/1.1\r\nHost: evil.attacker.com\r\nX-MailAgent-Local-Token: ${token}\r\nConnection: close\r\n\r\n`
        )
      })
      let data = ''
      sock.on('data', (chunk) => {
        data += chunk.toString('utf8')
      })
      sock.on('end', () => resolve(data))
      sock.on('error', reject)
    })
    expect(rawResponse).toContain('403 Forbidden')
    expect(rawResponse).toContain('HOST_NOT_ALLOWED')
  })

  it('handles explicit cleanup-legacy safely without touching unrelated files', async () => {
    const marker = join(tempDir, 'keep-me')
    mkdirSync(marker)
    writeFileSync(join(marker, 'ok.txt'), 'ok')
    const res = await fetch(`http://127.0.0.1:${port}/internal/v1/auth/cleanup-legacy`, {
      method: 'POST',
      headers: { 'X-MailAgent-Local-Token': token }
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; data: { removed: boolean; path: string } }
    expect(body.ok).toBe(true)
    expect(typeof body.data.removed).toBe('boolean')
    expect(body.data.path).toContain('teams-mcp-server')
    expect(existsSync(join(marker, 'ok.txt'))).toBe(true)
  })

  it('disables dev token mode when TEAMS_BRIDGE_DEV_MODE is 0 even if NODE_ENV is unset', () => {
    expect(resolveIsDevMode({ TEAMS_BRIDGE_DEV_MODE: '0' })).toBe(false)
    expect(resolveIsDevMode({ TEAMS_BRIDGE_DEV_MODE: '0', NODE_ENV: 'development' })).toBe(false)
    expect(resolveIsDevMode({ TEAMS_BRIDGE_DEV_MODE: '1', NODE_ENV: 'production' })).toBe(true)
    expect(resolveIsDevMode({ NODE_ENV: 'production' })).toBe(false)
    expect(resolveIsDevMode({})).toBe(true)
  })
})
