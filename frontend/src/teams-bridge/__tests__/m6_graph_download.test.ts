import type * as http from 'node:http'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { TeamsSessionState } from '@shared/teamsBridgeContract'

import {
  resetDownloadLookupFnForTests,
  setDownloadLookupFnForTests
} from '../api/graph-files-api'
import { MEDIA_PROXY_MAX_BYTES } from '../api/media-proxy'
import { clearMasterKey, setMasterKeyHex } from '../auth/crypto'
import {
  _resetSessionStoreForTests,
  setTeamsDataDir,
  writeSessionState
} from '../auth/session-store'
import { _resetTokenRefreshForTests, syncAuthStateFromSession } from '../auth/token-refresh'
import { setBridgeLocalToken, startBridgeServer } from '../server'
import { OutboundScheduler, resetSchedulerForTests, setSchedulerForTests } from '../utils/http'

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.sig`
}

const SELF_OID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const TENANT_ID = '99999999-8888-7777-6666-555555555555'

function buildTestSessionState(): TeamsSessionState {
  const exp = Math.floor(Date.now() / 1000) + 3600
  const graphJwt = makeJwt({ exp, oid: SELF_OID, tid: TENANT_ID, aud: 'https://graph.microsoft.com' })
  const authJwt = makeJwt({
    exp,
    oid: SELF_OID,
    tid: TENANT_ID,
    aud: 'https://chatsvcagg.teams.microsoft.com'
  })
  const skypeToken = makeJwt({ exp, skypeid: `orgid:${SELF_OID}` })

  return {
    cookies: [
      {
        name: 'skypetoken_asm',
        value: skypeToken,
        domain: '.asm.skype.com',
        path: '/',
        expires: exp,
        httpOnly: true,
        secure: true
      },
      {
        name: 'authtoken',
        value: `Bearer%3D${encodeURIComponent(authJwt)}`,
        domain: 'teams.microsoft.com',
        path: '/',
        expires: exp,
        httpOnly: true,
        secure: true
      }
    ],
    origins: [
      {
        origin: 'https://teams.cloud.microsoft',
        localStorage: [
          {
            name: 'ts.0000.cache.DISCOVER-REGION-GTM',
            value: JSON.stringify({
              item: {
                chatServiceAfd: 'https://teams.cloud.microsoft/api/chatsvc/amer',
                chatSvcAggAfd: 'https://teams.cloud.microsoft/api/csa/amer',
                middleTier: 'https://teams.cloud.microsoft/api/mt/amer'
              }
            })
          },
          {
            name: 'msal.graph',
            value: JSON.stringify({
              credentialType: 'AccessToken',
              target: 'https://graph.microsoft.com/Files.Read.All',
              secret: graphJwt
            })
          }
        ]
      }
    ],
    lastCoreRefreshAtMs: Date.now(),
    lastGraphRefreshAtMs: Date.now(),
    refreshTokenIssuedAtMs: Date.now()
  }
}

interface RecordedFetch {
  url: string
  method: string
  redirect?: RequestRedirect
  headers: Record<string, string>
}

function normalizeHeaders(hdrs: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!hdrs) return out
  const h = new Headers(hdrs)
  h.forEach((v, k) => {
    out[k.toLowerCase()] = v
  })
  return out
}

describe('M6 bridge Graph file download (POST /internal/v1/files/download)', () => {
  let rootTmp: string
  let teamsUserDataDir: string
  let server: http.Server
  let port: number
  const localToken = 'm6-graph-download-test-token-0123456789'

  beforeEach(async () => {
    rootTmp = mkdtempSync(join(tmpdir(), 'teams-bridge-m6-dl-'))
    teamsUserDataDir = join(rootTmp, 'userData', 'teams')
    mkdirSync(teamsUserDataDir, { recursive: true })

    _resetSessionStoreForTests()
    _resetTokenRefreshForTests()
    resetSchedulerForTests()
    setMasterKeyHex('e6'.repeat(32))
    setTeamsDataDir(teamsUserDataDir)
    setBridgeLocalToken(localToken)
    await writeSessionState(buildTestSessionState())
    syncAuthStateFromSession()
    setDownloadLookupFnForTests(async () => [{ address: '52.105.1.10', family: 4 }])

    const started = await startBridgeServer({ port: 0 })
    server = started.server
    port = started.port
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    resetDownloadLookupFnForTests()
    resetSchedulerForTests()
    clearMasterKey()
    _resetTokenRefreshForTests()
    _resetSessionStoreForTests()
    rmSync(rootTmp, { recursive: true, force: true })
  })

  it('requires X-MailAgent-Local-Token and validates inputs', async () => {
    const unauth = await fetch(`http://127.0.0.1:${port}/internal/v1/files/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ driveId: 'd1', itemId: 'i1' })
    })
    expect(unauth.status).toBe(401)

    const missingTarget = await fetch(`http://127.0.0.1:${port}/internal/v1/files/download`, {
      method: 'POST',
      headers: { 'X-MailAgent-Local-Token': localToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({})
    })
    expect(missingTarget.status).toBe(400)

    const badMax = await fetch(`http://127.0.0.1:${port}/internal/v1/files/download`, {
      method: 'POST',
      headers: { 'X-MailAgent-Local-Token': localToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ driveId: 'd1', itemId: 'i1', maxBytes: -1 })
    })
    expect(badMax.status).toBe(400)

    const badHost = await fetch(`http://127.0.0.1:${port}/internal/v1/files/download`, {
      method: 'POST',
      headers: { 'X-MailAgent-Local-Token': localToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ shareUrl: 'https://evil.example.com/file.pdf' })
    })
    expect(badHost.status).toBe(403)
  })

  it('computes Graph Shares URI, strips all auth headers on 302 CDN redirect, and streams binary with Content-Type and X-File-Size', async () => {
    const shareUrl = 'https://contoso.sharepoint.com/sites/eng/Shared Documents/Q4 Plan.pdf'
    const expectedSharesId = `u!${Buffer.from(shareUrl, 'utf8').toString('base64url')}`
    const cdnUrl = 'https://contoso.sharepoint.com/_layouts/15/download.aspx?UniqueId=123&tempauth=sig'
    const payload = Buffer.from('%PDF-1.4\nhello world\n', 'utf8')
    const calls: RecordedFetch[] = []

    setSchedulerForTests(
      new OutboundScheduler({
        refillRatePerSec: 100,
        burstCapacity: 20,
        p2RefillRatePerSec: 100,
        p2BurstCapacity: 20,
        fetchFn: async (input, init) => {
          const url = String(input)
          const headers = normalizeHeaders(init?.headers)
          calls.push({ url, method: init?.method ?? 'GET', redirect: init?.redirect, headers })

          if (url.startsWith('https://graph.microsoft.com/')) {
            return new Response(null, {
              status: 302,
              headers: { Location: cdnUrl }
            })
          }
          if (url === cdnUrl) {
            return new Response(payload, {
              status: 200,
              headers: {
                'Content-Type': 'application/pdf',
                'Content-Length': String(payload.length)
              }
            })
          }
          return new Response('unexpected', { status: 500 })
        }
      })
    )

    const res = await fetch(`http://127.0.0.1:${port}/internal/v1/files/download`, {
      method: 'POST',
      headers: { 'X-MailAgent-Local-Token': localToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ shareUrl })
    })

    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(res.headers.get('x-file-size')).toBe(String(payload.length))
    const bytes = Buffer.from(await res.arrayBuffer())
    expect(bytes.equals(payload)).toBe(true)

    expect(calls).toHaveLength(2)
    expect(calls[0].url).toBe(`https://graph.microsoft.com/v1.0/shares/${expectedSharesId}/driveItem/content`)
    expect(calls[0].redirect).toBe('manual')
    expect(calls[0].headers['authorization']).toMatch(/^Bearer /)

    expect(calls[1].url).toBe(cdnUrl)
    expect(calls[1].redirect).toBe('manual')
    expect(calls[1].headers['authorization']).toBeUndefined()
    expect(calls[1].headers['authentication']).toBeUndefined()
    expect(calls[1].headers['cookie']).toBeUndefined()
    expect(calls[1].headers['skypetoken']).toBeUndefined()
  })

  it('supports driveId+itemId route and rejects non-HTTPS, loopback, and private IP redirect targets', async () => {
    const badRedirects = [
      'http://contoso.sharepoint.com/insecure.pdf',
      'https://localhost/secret.pdf',
      'https://127.0.0.1/secret.pdf',
      'https://[::1]/secret.pdf',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.5/internal.pdf',
      'https://192.168.1.10/router.pdf',
      'https://contoso.sharepoint.com:8443/non443.pdf',
      'https://evil-cdn.example.com/untrusted.pdf'
    ]

    for (const badLocation of badRedirects) {
      const calls: string[] = []
      setSchedulerForTests(
        new OutboundScheduler({
          refillRatePerSec: 100,
          burstCapacity: 20,
          p2RefillRatePerSec: 100,
          p2BurstCapacity: 20,
          fetchFn: async (input) => {
            calls.push(String(input))
            return new Response(null, { status: 307, headers: { Location: badLocation } })
          }
        })
      )

      const res = await fetch(`http://127.0.0.1:${port}/internal/v1/files/download`, {
        method: 'POST',
        headers: { 'X-MailAgent-Local-Token': localToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ driveId: 'drv-1', itemId: 'itm-2' })
      })
      expect(res.status, badLocation).toBe(403)
      const body = (await res.json()) as { ok: boolean; error: { code: string } }
      expect(body.ok).toBe(false)
      expect(body.error.code).toBe('HOST_NOT_ALLOWED')
      expect(calls).toEqual(['https://graph.microsoft.com/v1.0/drives/drv-1/items/itm-2/content'])
    }
  })

  it('aborts oversize files cleanly on Content-Length pre-check and streaming byte counter', async () => {
    // 1. Content-Length pre-check > maxBytes
    setSchedulerForTests(
      new OutboundScheduler({
        refillRatePerSec: 100,
        burstCapacity: 20,
        p2RefillRatePerSec: 100,
        p2BurstCapacity: 20,
        fetchFn: async () =>
          new Response(Buffer.alloc(200), {
            status: 200,
            headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': '200' }
          })
      })
    )
    const clRes = await fetch(`http://127.0.0.1:${port}/internal/v1/files/download`, {
      method: 'POST',
      headers: { 'X-MailAgent-Local-Token': localToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ driveId: 'drv-1', itemId: 'itm-big', maxBytes: 100 })
    })
    expect(clRes.status).toBe(413)

    // 2. Streaming chunked response without Content-Length exceeding maxBytes
    let cancelled = false
    let pulls = 0
    setSchedulerForTests(
      new OutboundScheduler({
        refillRatePerSec: 100,
        burstCapacity: 20,
        p2RefillRatePerSec: 100,
        p2BurstCapacity: 20,
        fetchFn: async () => {
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              pulls += 1
              if (pulls <= 10) {
                controller.enqueue(new Uint8Array(60))
              } else {
                controller.close()
              }
            },
            cancel() {
              cancelled = true
            }
          })
          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'application/octet-stream' }
          })
        }
      })
    )
    const streamRes = await fetch(`http://127.0.0.1:${port}/internal/v1/files/download`, {
      method: 'POST',
      headers: { 'X-MailAgent-Local-Token': localToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ driveId: 'drv-1', itemId: 'itm-stream-big', maxBytes: 100 })
    })
    expect(streamRes.status).toBe(413)
    expect(cancelled).toBe(true)
    expect(pulls).toBeLessThan(10)
  })

  it('defaults to P2 priority (blocked when syncPaused) and supports p0 override', async () => {
    const scheduler = new OutboundScheduler({
      refillRatePerSec: 100,
      burstCapacity: 20,
      p2RefillRatePerSec: 100,
      p2BurstCapacity: 20,
      fetchFn: async () =>
        new Response(Buffer.from('ok-bytes'), {
          status: 200,
          headers: { 'Content-Type': 'text/plain', 'Content-Length': '8' }
        })
    })
    scheduler.setSyncPaused(true)
    setSchedulerForTests(scheduler)

    const p2Res = await fetch(`http://127.0.0.1:${port}/internal/v1/files/download`, {
      method: 'POST',
      headers: { 'X-MailAgent-Local-Token': localToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ driveId: 'd1', itemId: 'i1' })
    })
    expect(p2Res.status).toBe(503)
    const p2Err = (await p2Res.json()) as { error: { code: string } }
    expect(p2Err.error.code).toBe('SYNC_PAUSED')

    const p0Res = await fetch(`http://127.0.0.1:${port}/internal/v1/files/download`, {
      method: 'POST',
      headers: { 'X-MailAgent-Local-Token': localToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ driveId: 'd1', itemId: 'i1', priority: 'p0' })
    })
    expect(p0Res.status).toBe(200)
    expect(await p0Res.text()).toBe('ok-bytes')
  })

  it('enforces strict host-family binding per authMode on GET /internal/v1/media/fetch (P1-1)', async () => {
    const calls: string[] = []
    setSchedulerForTests(
      new OutboundScheduler({
        refillRatePerSec: 100,
        burstCapacity: 20,
        fetchFn: async (input) => {
          calls.push(String(input))
          return new Response(Buffer.from('media-ok'), {
            status: 200,
            headers: { 'Content-Type': 'application/octet-stream' }
          })
        }
      })
    )

    // Disallowed cross-family combinations MUST be rejected with 403 HOST_NOT_ALLOWED
    const forbiddenCases = [
      { authMode: 'skypetoken', url: 'https://contoso.sharepoint.com/sites/eng/secret.pdf' },
      { authMode: 'skypetoken', url: 'https://graph.microsoft.com/v1.0/me/drive' },
      { authMode: 'skypetoken', url: 'https://teams.microsoft.com/api/chatsvc/amer/v1/test' },
      { authMode: 'bearer_graph', url: 'https://contoso.sharepoint.com/sites/eng/secret.pdf' },
      { authMode: 'bearer_graph', url: 'https://us-api.asm.skype.com/v1/objects/1/views/img' },
      { authMode: 'bearer_teams', url: 'https://contoso.sharepoint.com/sites/eng/secret.pdf' },
      { authMode: 'bearer_teams', url: 'https://graph.microsoft.com/v1.0/me' },
      { authMode: 'bearer_teams', url: 'https://as-prod.asyncgw.teams.microsoft.com/v1/objects/1' }
    ]

    for (const tc of forbiddenCases) {
      const res = await fetch(
        `http://127.0.0.1:${port}/internal/v1/media/fetch?url=${encodeURIComponent(tc.url)}&authMode=${tc.authMode}`,
        { headers: { 'X-MailAgent-Local-Token': localToken } }
      )
      expect(res.status, `${tc.authMode} -> ${tc.url}`).toBe(403)
      const body = (await res.json()) as { error: { code: string } }
      expect(body.error.code).toBe('HOST_NOT_ALLOWED')
    }
    expect(calls).toHaveLength(0)

    // Valid family-matched requests succeed
    const allowedCases = [
      { authMode: 'skypetoken', url: 'https://as-prod.asyncgw.teams.microsoft.com/v1/objects/1/views/img' },
      { authMode: 'skypetoken', url: 'https://us-api.asm.skype.com/v1/objects/1/views/img' },
      { authMode: 'bearer_graph', url: 'https://graph.microsoft.com/v1.0/me/photo/$value' },
      { authMode: 'bearer_teams', url: 'https://teams.cloud.microsoft/api/chatsvc/amer/v1/test' }
    ]
    for (const tc of allowedCases) {
      const res = await fetch(
        `http://127.0.0.1:${port}/internal/v1/media/fetch?url=${encodeURIComponent(tc.url)}&authMode=${tc.authMode}`,
        { headers: { 'X-MailAgent-Local-Token': localToken } }
      )
      expect(res.status, `${tc.authMode} -> ${tc.url}`).toBe(200)
    }
    expect(calls).toHaveLength(allowedCases.length)
  })

  it('rejects Graph redirects whose DNS resolves to private/loopback/link-local/CGNAT IPs (P2-01)', async () => {
    const privateIps = [
      '127.0.0.1',
      '10.0.0.5',
      '169.254.169.254',
      '100.64.1.2',
      '172.16.0.1',
      '192.168.1.1',
      '::1',
      'fc00::1',
      'fe80::1',
      '::ffff:127.0.0.1'
    ]
    for (const ip of privateIps) {
      setDownloadLookupFnForTests(async () => [{ address: ip, family: ip.includes(':') ? 6 : 4 }])
      const calls: string[] = []
      setSchedulerForTests(
        new OutboundScheduler({
          refillRatePerSec: 100,
          burstCapacity: 20,
          p2RefillRatePerSec: 100,
          p2BurstCapacity: 20,
          fetchFn: async (input) => {
            calls.push(String(input))
            return new Response(null, {
              status: 302,
              headers: { Location: 'https://cdn.sharepoint.com/file.pdf' }
            })
          }
        })
      )

      const res = await fetch(`http://127.0.0.1:${port}/internal/v1/files/download`, {
        method: 'POST',
        headers: { 'X-MailAgent-Local-Token': localToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ driveId: 'drv-1', itemId: 'itm-dns' })
      })
      expect(res.status, ip).toBe(403)
      const body = (await res.json()) as { error: { code: string } }
      expect(body.error.code).toBe('HOST_NOT_ALLOWED')
      expect(calls).toHaveLength(1)
    }
  })

  it('caps media-proxy streaming at 25 MB and caps/redacts upstream error bodies at 512 chars (P2-02)', async () => {
    expect(MEDIA_PROXY_MAX_BYTES).toBe(25 * 1024 * 1024)

    // 1. Oversize Content-Length rejected before buffering
    setSchedulerForTests(
      new OutboundScheduler({
        refillRatePerSec: 100,
        burstCapacity: 20,
        fetchFn: async () =>
          new Response(new Uint8Array(0), {
            status: 200,
            headers: {
              'Content-Type': 'application/octet-stream',
              'Content-Length': String(MEDIA_PROXY_MAX_BYTES + 1)
            }
          })
      })
    )
    const bigMediaRes = await fetch(
      `http://127.0.0.1:${port}/internal/v1/media/fetch?url=${encodeURIComponent('https://as-prod.asyncgw.teams.microsoft.com/v1/objects/big')}&authMode=skypetoken`,
      { headers: { 'X-MailAgent-Local-Token': localToken } }
    )
    expect(bigMediaRes.status).toBe(400)
    const bigMediaJson = (await bigMediaRes.json()) as { error: { code: string; message: string } }
    expect(bigMediaJson.error.code).toBe('INVALID_INPUT')

    // 2. Oversize chunked media stream aborts cleanly
    let cancelled = false
    let pulls = 0
    setSchedulerForTests(
      new OutboundScheduler({
        refillRatePerSec: 100,
        burstCapacity: 20,
        fetchFn: async () => {
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              pulls += 1
              if (pulls <= 30) {
                controller.enqueue(new Uint8Array(1024 * 1024)) // 1 MB chunks -> >25 MB
              } else {
                controller.close()
              }
            },
            cancel() {
              cancelled = true
            }
          })
          return new Response(stream, {
            status: 200,
            headers: { 'Content-Type': 'application/octet-stream' }
          })
        }
      })
    )
    const streamRes = await fetch(
      `http://127.0.0.1:${port}/internal/v1/media/fetch?url=${encodeURIComponent('https://as-prod.asyncgw.teams.microsoft.com/v1/objects/stream-big')}&authMode=skypetoken`,
      { headers: { 'X-MailAgent-Local-Token': localToken } }
    )
    expect(streamRes.status).toBe(400)
    expect(cancelled).toBe(true)
    expect(pulls).toBeLessThan(30)

    // 3. Upstream error body is redacted and capped at 512 chars
    const secretJwt = makeJwt({ sub: 'super-secret-claim' })
    const longErr = `Authorization: Bearer ${secretJwt} ` + 'X'.repeat(1000)
    setSchedulerForTests(
      new OutboundScheduler({
        refillRatePerSec: 100,
        burstCapacity: 20,
        fetchFn: async () => new Response(longErr, { status: 500 })
      })
    )
    const errRes = await fetch(
      `http://127.0.0.1:${port}/internal/v1/media/fetch?url=${encodeURIComponent('https://as-prod.asyncgw.teams.microsoft.com/v1/objects/err')}&authMode=skypetoken`,
      { headers: { 'X-MailAgent-Local-Token': localToken } }
    )
    expect(errRes.status).toBe(502)
    const errJson = (await errRes.json()) as { error: { message: string } }
    expect(errJson.error.message).not.toContain('super-secret-claim')
    expect(errJson.error.message.length).toBeLessThanOrEqual('HTTP 500: '.length + 512)
  })
})
