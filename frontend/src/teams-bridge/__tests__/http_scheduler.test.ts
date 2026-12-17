import { describe, expect, it, vi } from 'vitest'

import { assertAllowedCredentialHost, OutboundScheduler } from '../utils/http'

function jsonRes(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  })
}

describe('OutboundScheduler & credential host allowlist (P0 #2, #3, #4)', () => {
  it('enforces fixed HTTPS credential host allowlist and rejects IP/userinfo/unlisted hosts', () => {
    const allowed = [
      'https://teams.microsoft.com/api/chatsvc/amer/v1/users/ME/conversations',
      'https://teams.cloud.microsoft/api/csa/amer/api/v3/teams/users/me',
      'https://amer.ng.msg.teams.microsoft.com/v1/users/ME/messages',
      'https://as-prod.asyncgw.teams.microsoft.com/v1/objects/abc',
      'https://us-api.asm.skype.com/v1/objects/xyz/views/img',
      'https://tplinkglobal.sharepoint.com/sites/eng/doc.xlsx',
      'https://tplinkglobal-my.sharepoint.com/personal/u/doc.xlsx',
      'https://substrate.office.com/searchservice/api/v2/query',
      'https://graph.microsoft.com/v1.0/me/drive',
      'https://login.microsoftonline.com/tid/oauth2/v2.0/token',
      'https://authsvc.teams.microsoft.com/v1.0/authz'
    ]
    for (const u of allowed) {
      expect(assertAllowedCredentialHost(u).ok, `expected allow: ${u}`).toBe(true)
    }

    const rejected = [
      'http://teams.microsoft.com/v1',
      'https://127.0.0.1/secret',
      'https://169.254.169.254/latest/meta-data',
      'https://[::1]/secret',
      'https://user:pass@teams.microsoft.com/v1',
      'https://statics.teams.cdn.office.net/evergreen-assets/emoji.png',
      'https://sharepoint.com/root',
      'https://evilsharepoint.com/steal',
      'https://evil.example.com/phish'
    ]
    for (const u of rejected) {
      const res = assertAllowedCredentialHost(u)
      expect(res.ok, `expected reject: ${u}`).toBe(false)
      if (!res.ok) expect(res.error.code).toBe('HOST_NOT_ALLOWED')
    }
  })

  it('blocks 3xx redirects with HOST_NOT_ALLOWED and passes redirect:manual to fetch', async () => {
    const fetchSpy = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe('manual')
      return new Response(null, { status: 302, headers: { location: 'https://evil.example.com/' } })
    })
    const scheduler = new OutboundScheduler({ fetchFn: fetchSpy as unknown as typeof fetch })
    const res = await scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/test', {
      priority: 'P0_INTERACTIVE'
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.code).toBe('HOST_NOT_ALLOWED')
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('treats 403 as FORBIDDEN with zero auth refresh and zero retries', async () => {
    const refreshSpy = vi.fn(async () => ({ ok: true as const, value: undefined }))
    const fetchSpy = vi.fn(async () => jsonRes({ message: 'Forbidden' }, 403))
    const scheduler = new OutboundScheduler({
      fetchFn: fetchSpy as unknown as typeof fetch,
      onUnauthorizedRefresh: refreshSpy
    })

    const res = await scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/test', {
      method: 'GET',
      priority: 'P0_INTERACTIVE'
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error.code).toBe('FORBIDDEN')
    expect(refreshSpy).not.toHaveBeenCalled()
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('serializes at most 1 refresh + 1 retry on GET 401, and never retries POST/PUT', async () => {
    let calls = 0
    const refreshSpy = vi.fn(async () => ({ ok: true as const, value: undefined }))
    const getFetch = vi.fn(async () => {
      calls++
      if (calls === 1) return jsonRes({}, 401)
      return jsonRes({ ok: true }, 200)
    })

    const scheduler = new OutboundScheduler({
      fetchFn: getFetch as unknown as typeof fetch,
      onUnauthorizedRefresh: refreshSpy
    })

    const getRes = await scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/test', {
      method: 'GET',
      priority: 'P0_INTERACTIVE'
    })
    expect(getRes.ok).toBe(true)
    expect(refreshSpy).toHaveBeenCalledTimes(1)
    expect(getFetch).toHaveBeenCalledTimes(2)

    // Non-idempotent POST on 401 and 500: ZERO auto-retry (M0 S3)
    const postFetch = vi.fn(async () => jsonRes({}, 401))
    const postScheduler = new OutboundScheduler({
      fetchFn: postFetch as unknown as typeof fetch,
      onUnauthorizedRefresh: refreshSpy
    })
    const post401 = await postScheduler.request(
      'https://teams.cloud.microsoft/api/chatsvc/amer/v1/users/ME/conversations/c1/messages',
      { method: 'POST', priority: 'P0_INTERACTIVE', body: '{}' }
    )
    expect(post401.ok).toBe(false)
    if (!post401.ok) expect(post401.error.code).toBe('AUTH_EXPIRED')
    expect(postFetch).toHaveBeenCalledTimes(1)

    const post500Fetch = vi.fn(async () => jsonRes({}, 500))
    const post500Scheduler = new OutboundScheduler({
      fetchFn: post500Fetch as unknown as typeof fetch
    })
    const post500 = await post500Scheduler.request(
      'https://teams.cloud.microsoft/api/chatsvc/amer/v1/users/ME/conversations/c1/messages',
      { method: 'PUT', priority: 'P0_INTERACTIVE', body: '{}' }
    )
    expect(post500.ok).toBe(false)
    expect(post500Fetch).toHaveBeenCalledTimes(1)
  })

  it('trips global circuit breaker after 3 consecutive 429/503s and recovers via HALF_OPEN', async () => {
    let now = 1_000_000
    let failMode = true
    const fetchSpy = vi.fn(async () => {
      if (failMode) {
        return jsonRes({ error: 'throttled' }, 429, { 'Retry-After': '1' })
      }
      return jsonRes({ ok: true }, 200)
    })

    const scheduler = new OutboundScheduler({
      fetchFn: fetchSpy as unknown as typeof fetch,
      nowFn: () => now,
      circuitBreakerThreshold: 3,
      circuitBreakerOpenMs: 15 * 60 * 1000
    })

    // 3 consecutive 429s separated by Retry-After=1s
    const r1 = await scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/1', {
      priority: 'P1_DELTA'
    })
    expect(r1.ok).toBe(false)
    now += 1500
    const r2 = await scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/2', {
      priority: 'P1_DELTA'
    })
    expect(r2.ok).toBe(false)
    now += 1500
    const r3 = await scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/3', {
      priority: 'P1_DELTA'
    })
    expect(r3.ok).toBe(false)

    expect(scheduler.getStatus().circuitState).toBe('OPEN')

    // While OPEN, P1 fails immediately with CIRCUIT_OPEN and zero fetch calls
    const callCountAtOpen = fetchSpy.mock.calls.length
    const blocked = await scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/4', {
      priority: 'P1_DELTA'
    })
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) expect(blocked.error.code).toBe('CIRCUIT_OPEN')
    expect(fetchSpy.mock.calls.length).toBe(callCountAtOpen)

    // Advance 15 minutes -> HALF_OPEN -> 1 P1 probe succeeds -> CLOSED
    now += 15 * 60 * 1000 + 100
    failMode = false
    const probe = await scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/5', {
      priority: 'P1_DELTA'
    })
    expect(probe.ok).toBe(true)
    expect(scheduler.getStatus().circuitState).toBe('CLOSED')
  })

  it('reserves 1 concurrency slot for P0_INTERACTIVE while P1_DELTA occupies background slot, and blocks P1/P2 when paused', async () => {
    let releaseP1!: () => void
    const p1Gate = new Promise<void>((resolve) => {
      releaseP1 = resolve
    })
    const order: string[] = []

    const fetchSpy = vi.fn(async (url: RequestInfo | URL) => {
      const s = String(url)
      if (s.endsWith('/p1-slow')) {
        order.push('p1-start')
        await p1Gate
        order.push('p1-end')
      } else {
        order.push('p0')
      }
      return jsonRes({ ok: true }, 200)
    })

    const scheduler = new OutboundScheduler({
      fetchFn: fetchSpy as unknown as typeof fetch,
      maxConcurrent: 2,
      burstCapacity: 5
    })

    const p1Promise = scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/p1-slow', {
      priority: 'P1_DELTA'
    })
    // Wait microtask for P1 to start
    await Promise.resolve()
    await Promise.resolve()

    // P0 must run immediately using the reserved slot even while P1 is still in-flight!
    const p0Res = await scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/p0', {
      priority: 'P0_INTERACTIVE'
    })
    expect(p0Res.ok).toBe(true)
    expect(order).toEqual(['p1-start', 'p0'])

    releaseP1()
    await p1Promise
    expect(order).toEqual(['p1-start', 'p0', 'p1-end'])

    // Pause sync -> P1 and P2 fail immediately with SYNC_PAUSED
    scheduler.setSyncPaused(true)
    const pausedP1 = await scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/p1', {
      priority: 'P1_DELTA'
    })
    expect(pausedP1.ok).toBe(false)
    if (!pausedP1.ok) expect(pausedP1.error.code).toBe('SYNC_PAUSED')
  })

  it('rejects queued mutating P0_INTERACTIVE requests on setSyncPaused(true) and enforces beforeDispatch before fetch (P1-07)', async () => {
    let releaseP0!: () => void
    const p0Gate = new Promise<void>((resolve) => {
      releaseP0 = resolve
    })
    const seenUrls: string[] = []
    const fetchSpy = vi.fn(async (url: RequestInfo | URL) => {
      const s = String(url)
      seenUrls.push(s)
      if (s.endsWith('/blocker')) {
        await p0Gate
      }
      return jsonRes({ ok: true }, 200)
    })

    const scheduler = new OutboundScheduler({
      fetchFn: fetchSpy as unknown as typeof fetch,
      maxConcurrent: 2,
      burstCapacity: 5
    })

    // Occupy background + 1 P0 slot? Note maxConcurrent=2 and burstCapacity allows queuing when 2 are in flight:
    const p1Blocker = scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/blocker', {
      priority: 'P1_DELTA'
    })
    const p0Blocker = scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/blocker', {
      priority: 'P0_INTERACTIVE'
    })
    await Promise.resolve()

    const queuedPost = scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/send-later', {
      method: 'POST',
      priority: 'P0_INTERACTIVE'
    })
    const queuedGet = scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/read-later', {
      method: 'GET',
      priority: 'P0_INTERACTIVE'
    })

    // Pausing immediately drains & rejects queued mutating P0 tasks while keeping queued GET
    scheduler.setSyncPaused(true)
    const pausedPostRes = await queuedPost
    expect(pausedPostRes.ok).toBe(false)
    if (!pausedPostRes.ok) expect(pausedPostRes.error.code).toBe('SYNC_PAUSED')

    // New mutating P0 request while paused fails immediately
    const directPausedPost = await scheduler.request(
      'https://teams.cloud.microsoft/api/chatsvc/amer/v1/send-now',
      { method: 'POST', priority: 'P0_INTERACTIVE' }
    )
    expect(directPausedPost.ok).toBe(false)
    if (!directPausedPost.ok) expect(directPausedPost.error.code).toBe('SYNC_PAUSED')

    releaseP0()
    await p1Blocker
    await p0Blocker
    const getRes = await queuedGet
    expect(getRes.ok).toBe(true)
    expect(seenUrls.some((u) => u.endsWith('/send-later') || u.endsWith('/send-now'))).toBe(false)

    // beforeDispatch failure blocks fetchFn right before dispatch
    scheduler.setSyncPaused(false)
    const guarded = await scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/guarded', {
      method: 'POST',
      priority: 'P0_INTERACTIVE',
      beforeDispatch: () => ({
        ok: false,
        error: { code: 'AUTH_REQUIRED', message: 'session switched', retryable: false }
      })
    })
    expect(guarded.ok).toBe(false)
    if (!guarded.ok) expect(guarded.error.code).toBe('AUTH_REQUIRED')
    expect(seenUrls.some((u) => u.endsWith('/guarded'))).toBe(false)
  })

  it('reserves burst tokens for P0_INTERACTIVE so P1 saturation does not starve interactive calls', async () => {
    const order: string[] = []
    const now = 5_000_000
    const fetchSpy = vi.fn(async (url: RequestInfo | URL) => {
      order.push(String(url).split('/').pop() || '')
      return jsonRes({ ok: true }, 200)
    })

    const scheduler = new OutboundScheduler({
      fetchFn: fetchSpy as unknown as typeof fetch,
      nowFn: () => now,
      burstCapacity: 5,
      refillRatePerSec: 0.5,
      maxConcurrent: 2,
      hostMinSpacingMs: {}
    })

    // Drain P1 across 4 concurrent calls; P1 stops at the 2-token P0 reserve (runs 3, keeps 2 for P0)
    const p1a = scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/p1-1', {
      priority: 'P1_DELTA'
    })
    const p1b = scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/p1-2', {
      priority: 'P1_DELTA'
    })
    const p1c = scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/p1-3', {
      priority: 'P1_DELTA'
    })
    const p1d = scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/p1-4', {
      priority: 'P1_DELTA'
    })
    await Promise.all([p1a, p1b, p1c])
    await new Promise((r) => setTimeout(r, 20))
    // p1-4 must still be queued waiting for P0 reserve to refill
    expect(order).toEqual(['p1-1', 'p1-2', 'p1-3'])

    // Two back-to-back P0_INTERACTIVE requests (get_roster + resolve_profiles) use the reserved 2 tokens immediately!
    const p0a = await scheduler.request('https://teams.cloud.microsoft/api/chatsvc/amer/v1/p0-roster', {
      priority: 'P0_INTERACTIVE'
    })
    const p0b = await scheduler.request(
      'https://teams.cloud.microsoft/api/chatsvc/amer/v1/p0-profiles',
      { priority: 'P0_INTERACTIVE' }
    )
    expect(p0a.ok).toBe(true)
    expect(p0b.ok).toBe(true)
    expect(order).toEqual(['p1-1', 'p1-2', 'p1-3', 'p0-roster', 'p0-profiles'])

    scheduler.setSyncPaused(true)
    await p1d
  })
})
