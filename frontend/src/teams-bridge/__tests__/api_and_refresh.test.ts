import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { getCalendarView } from '../api/calendar-api'
import { MT_API } from '../utils/api-config'
import { getActivityFeedRaw } from '../api/chatsvc-activity'
import { getThreadMessagesRaw, rewriteSyncStateUrl, sendMessage } from '../api/chatsvc-messaging'
import { getTranscriptContent } from '../api/transcript-api'
import { clearMasterKey, setMasterKeyHex } from '../auth/crypto'
import {
  _resetSessionStoreForTests,
  clearSessionState,
  getSessionGeneration,
  readSessionState,
  saveSessionState,
  sessionStatePath,
  setTeamsDataDir,
  writeSessionState
} from '../auth/session-store'
import { extractMessageAuth, extractRegionConfig } from '../auth/token-extractor'
import {
  _resetTokenRefreshForTests,
  applyBrowserSessionResult,
  computeInteractiveAuthExpiry,
  logoutSession,
  refreshCoreTokens,
  refreshGraphToken,
  runProactiveRefreshTick,
  setAuthState,
  setAuthStateListener,
  setSilentBrowserRefreshHandler
} from '../auth/token-refresh'
import { clearRegionCache } from '../utils/auth-guards'
import { OutboundScheduler, setSchedulerForTests } from '../utils/http'
import { redactSecrets } from '../utils/logger'
import { normalizeMri } from '../utils/parsers-identifiers'

function makeFakeJwt(payload: Record<string, unknown>): string {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${h}.${p}.sig`
}

describe('teams-bridge API P0 #5-#9, proactive refresh & secret redaction', () => {
  let tempDir: string
  const futureExp = Math.floor(Date.now() / 1000) + 7200

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'teams-bridge-api-'))
    _resetSessionStoreForTests()
    _resetTokenRefreshForTests()
    clearRegionCache()
    setMasterKeyHex('c3'.repeat(32))
    setTeamsDataDir(tempDir)

    const skypeJwt = makeFakeJwt({ skypeid: 'orgid:11111111-1111-1111-1111-111111111111', exp: futureExp })
    const spacesJwt = makeFakeJwt({
      oid: '11111111-1111-1111-1111-111111111111',
      tid: 'tid-1',
      name: 'Bob User',
      upn: 'bob@example.com',
      exp: futureExp
    })
    const substrateJwt = makeFakeJwt({
      oid: '11111111-1111-1111-1111-111111111111',
      tid: 'tid-1',
      name: 'Bob User',
      exp: futureExp
    })
    const graphJwt = makeFakeJwt({
      aud: 'https://graph.microsoft.com',
      exp: futureExp
    })

    await writeSessionState({
      cookies: [
        {
          name: 'skypetoken_asm',
          value: skypeJwt,
          domain: '.asm.skype.com',
          path: '/',
          expires: futureExp,
          httpOnly: true,
          secure: true
        },
        {
          name: 'authtoken',
          value: `Bearer%3D${encodeURIComponent(spacesJwt)}`,
          domain: 'teams.microsoft.com',
          path: '/',
          expires: futureExp,
          httpOnly: false,
          secure: true
        }
      ],
      origins: [
        {
          origin: 'https://teams.cloud.microsoft',
          localStorage: [
            {
              name: 'tmp.auth.v1.Discover.DISCOVER-REGION-GTM',
              value: JSON.stringify({
                item: {
                  chatServiceAfd: 'https://teams.cloud.microsoft/api/chatsvc/amer',
                  chatSvcAggAfd: 'https://teams.cloud.microsoft/api/csa/amer',
                  middleTier: 'https://teams.cloud.microsoft/api/mt/apac'
                }
              })
            },
            {
              name: 'rt-key',
              value: JSON.stringify({
                credentialType: 'RefreshToken',
                clientId: 'client-1',
                homeAccountId: 'home-1',
                environment: 'login.windows.net',
                secret: 'rt-secret-1'
              })
            },
            {
              name: 'sub-key',
              value: JSON.stringify({
                credentialType: 'AccessToken',
                realm: 'tid-1',
                target: 'https://substrate.office.com/SubstrateSearch-Internal.ReadWrite',
                secret: substrateJwt
              })
            },
            {
              name: 'spaces-key',
              value: JSON.stringify({
                credentialType: 'AccessToken',
                realm: 'tid-1',
                target: 'https://api.spaces.skype.com/Authorization.ReadWrite',
                secret: spacesJwt
              })
            },
            {
              name: 'graph-key',
              value: JSON.stringify({
                credentialType: 'AccessToken',
                realm: 'tid-1',
                target: 'https://graph.microsoft.com/Mail.Read',
                secret: graphJwt
              })
            }
          ]
        }
      ],
      lastCoreRefreshAtMs: Date.now(),
      refreshTokenIssuedAtMs: Date.now()
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    clearMasterKey()
    _resetTokenRefreshForTests()
    _resetSessionStoreForTests()
    clearRegionCache()
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('normalizes URL-form percent-encoded MRIs to bare lowercase MRIs (P0 #5)', () => {
    expect(
      normalizeMri(
        'https://amer.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8%3Aorgid%3A22222222-2222-2222-2222-222222222222?client=web'
      )
    ).toBe('8:orgid:22222222-2222-2222-2222-222222222222')
    expect(normalizeMri('orgid:AABBCC')).toBe('8:orgid:aabbcc')
    expect(normalizeMri('8:ORGID:1234')).toBe('8:orgid:1234')
  })

  it('preserves per-service DISCOVER-REGION-GTM split (amer chatsvc vs apac mt) (M0 S1)', () => {
    const region = extractRegionConfig()
    expect(region?.region).toBe('amer')
    expect(region?.csaRegion).toBe('amer')
    expect(region?.regionPartition).toBe('apac')
    expect(region?.hasPartition).toBe(false)
    expect(region?.teamsBaseUrl).toBe('https://teams.cloud.microsoft')
  })

  it('passes through raw messages incl. tombstones/system msgs and rewrites syncState host + view (P0 #6, M0 S2)', async () => {
    const rewritten = rewriteSyncStateUrl(
      'https://teams.microsoft.com/api/chatsvc/amer/v1/users/ME/conversations/c1/messages?view=msnp24Equivalent&syncState=tok123',
      'https://teams.cloud.microsoft'
    )
    expect(rewritten).toBe(
      'https://teams.cloud.microsoft/api/chatsvc/amer/v1/users/ME/conversations/c1/messages?view=msnp24Equivalent|supportsMessageProperties&syncState=tok123'
    )

    let requestedUrl = ''
    const fetchSpy = vi.fn(async (url: RequestInfo | URL) => {
      requestedUrl = String(url)
      return new Response(
        JSON.stringify({
          messages: [
            {
              id: '100',
              version: '105',
              messagetype: 'RichText/Html',
              from: 'https://amer.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8%3Aorgid%3A2222',
              content: '<p>Hello</p>',
              properties: { edittime: '105' },
              skypeeditedid: '99'
            },
            {
              id: '101',
              version: '106',
              messagetype: 'RichText/Html',
              from: '8:orgid:2222',
              content: '',
              properties: { deletetime: '106' }
            },
            {
              id: '102',
              version: '102',
              messagetype: 'Event/Call',
              from: '8:orgid:2222',
              content: '<partlist type="ended"/>',
              properties: {}
            }
          ],
          _metadata: {
            syncState:
              'https://teams.microsoft.com/api/chatsvc/amer/v1/users/ME/conversations/19%3Ac1/messages?view=msnp24Equivalent&syncState=nextTok'
          }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    })
    setSchedulerForTests(new OutboundScheduler({ fetchFn: fetchSpy as unknown as typeof fetch }))

    const res = await getThreadMessagesRaw('19:c1@thread.v2', { limit: 20 })
    expect(res.ok).toBe(true)
    expect(requestedUrl).toContain('https://teams.cloud.microsoft/api/chatsvc/amer/')
    expect(requestedUrl).toContain('view=msnp24Equivalent|supportsMessageProperties')
    if (res.ok) {
      expect(res.value.messages).toHaveLength(3)
      // Raw `from` untouched; `fromNormalized` added
      expect(res.value.messages[0].from).toContain('https://amer.ng.msg.teams.microsoft.com')
      expect(res.value.messages[0].fromNormalized).toBe('8:orgid:2222')
      expect(res.value.messages[0].content).toBe('<p>Hello</p>')
      expect(res.value.messages[1].properties?.deletetime).toBe('106')
      expect(res.value.messages[2].messagetype).toBe('Event/Call')
      expect(res.value._metadata.syncState).toBe(
        'https://teams.cloud.microsoft/api/chatsvc/amer/v1/users/ME/conversations/19%3Ac1/messages?view=msnp24Equivalent|supportsMessageProperties&syncState=nextTok'
      )
    }
  })

  it('preserves 48:notifications properties.activity verbatim (M0 S2)', async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          messages: [
            {
              id: '200',
              clumpId: 'nr:system:clump:Reactions',
              messagetype: 'Text',
              content: '',
              properties: {
                activity: {
                  activityType: 'mentionInChat',
                  sourceThreadId: '19:chan@thread.tacv2',
                  sourceMessageId: '150',
                  sourceReplyChainId: '140'
                }
              }
            }
          ],
          _metadata: {}
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )
    setSchedulerForTests(new OutboundScheduler({ fetchFn: fetchSpy as unknown as typeof fetch }))

    const res = await getActivityFeedRaw({ limit: 10 })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.value.messages[0].clumpId).toBe('nr:system:clump:Reactions')
      const act = res.value.messages[0].properties?.activity as { sourceThreadId?: string }
      expect(act.sourceThreadId).toBe('19:chan@thread.tacv2')
    }
  })

  it('requires caller-supplied numeric clientMessageId on sendMessage with zero auto-retry (P0 #8)', async () => {
    const fetchSpy = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body)) as { clientmessageid: string }
      expect(parsed.clientmessageid).toBe('1768920100000123456')
      return new Response(JSON.stringify({ OriginalArrivalTime: 1768920100123 }), {
        status: 201,
        headers: { 'content-type': 'application/json' }
      })
    })
    setSchedulerForTests(new OutboundScheduler({ fetchFn: fetchSpy as unknown as typeof fetch }))

    // Missing or non-numeric clientMessageId -> INVALID_INPUT, 0 network calls
    const missing = await sendMessage('48:notes', 'hi', { clientMessageId: '' })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error.code).toBe('INVALID_INPUT')

    const uuidAttempt = await sendMessage('48:notes', 'hi', {
      clientMessageId: '550e8400-e29b-41d4-a716-446655440000'
    })
    expect(uuidAttempt.ok).toBe(false)
    if (!uuidAttempt.ok) expect(uuidAttempt.error.code).toBe('INVALID_INPUT')
    expect(fetchSpy).not.toHaveBeenCalled()

    const valid = await sendMessage('48:notes', 'hi', { clientMessageId: '1768920100000123456' })
    expect(valid.ok).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('requests calendarView with cleanGlobalObjectId & isCancelled and omits isCancelled eq false filter (P0 #9)', async () => {
    let capturedUrl = ''
    const fetchSpy = vi.fn(async (url: RequestInfo | URL) => {
      capturedUrl = String(url)
      return new Response(
        JSON.stringify({
          value: [
            {
              objectId: 'evt-1',
              cleanGlobalObjectId: '040000008200E000',
              iCalUid: null,
              eventType: 'Occurrence',
              isCancelled: true,
              skypeTeamsData: JSON.stringify({ cid: '19:meeting_abc@thread.v2' }),
              skypeTeamsMeetingUrl: 'https://teams.microsoft.com/l/meetup-join/abc',
              startTime: '2026-01-20T10:00:00Z',
              endTime: '2026-01-20T11:00:00Z'
            }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    })
    setSchedulerForTests(new OutboundScheduler({ fetchFn: fetchSpy as unknown as typeof fetch }))

    const res = await getCalendarView()
    expect(res.ok).toBe(true)
    expect(capturedUrl).toContain('https://teams.cloud.microsoft/api/mt/apac/v2.1/me/calendars/calendarView')
    expect(capturedUrl).toContain('cleanGlobalObjectId')
    expect(capturedUrl).toContain('isCancelled')
    expect(decodeURIComponent(capturedUrl)).not.toContain('isCancelled eq false')
    if (res.ok) {
      expect(res.value.meetings[0].isCancelled).toBe(true)
      expect(res.value.meetings[0].cleanGlobalObjectId).toBe('040000008200e000')
      expect(res.value.meetings[0].threadId).toBe('19:meeting_abc@thread.v2')
    }
  })

  it('preserves 7-digit .fffffff TimeSpan ticks in TranscriptJson and blocks non-allowlisted AMS fallback (P0 #4, M0 S4)', async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(
        JSON.stringify({
          value: [
            {
              Visualization: { Title: 'Sync Meeting' },
              ItemProperties: {
                Default: {
                  DriveId: 'drv-1',
                  MeetingCallId: 'call-1',
                  RecordingStartDateTime: '2026-01-20T10:00:00Z',
                  RecordingEndDateTime: '2026-01-20T10:30:00Z',
                  DocumentLink: 'https://tplinkglobal.sharepoint.com/rec.mp4',
                  TranscriptJson: JSON.stringify({
                    entries: [
                      {
                        startOffset: '00:02:03.6712974',
                        endOffset: '00:02:08.8261541',
                        speakerDisplayName: 'Alice',
                        text: 'Hello'
                      }
                    ]
                  })
                }
              }
            }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    )
    setSchedulerForTests(new OutboundScheduler({ fetchFn: fetchSpy as unknown as typeof fetch }))

    const res = await getTranscriptContent('19:meeting_1@thread.v2')
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.value.entries[0].startOffset).toBe('00:02:03.6712974')
      expect(res.value.entries[0].endOffset).toBe('00:02:08.8261541')
    }
  })

  it('runs 20h proactive refresh and Graph invalid_grant core-refresh-first recovery (P0 #7)', async () => {
    const graphCalls: number[] = []
    let coreRefreshed = false

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const s = String(url)
      if (s.includes('/oauth2/v2.0/token')) {
        const body = String(init?.body ?? '')
        if (body.includes('graph.microsoft.com')) {
          graphCalls.push(graphCalls.length + 1)
          if (!coreRefreshed) {
            return new Response(
              JSON.stringify({ error: 'invalid_grant', error_description: 'AADSTS70008: expired' }),
              { status: 400, headers: { 'content-type': 'application/json' } }
            )
          }
          return new Response(
            JSON.stringify({
              access_token: makeFakeJwt({ aud: 'https://graph.microsoft.com', exp: futureExp + 3600 }),
              expires_in: 3600,
              scope: 'https://graph.microsoft.com/.default'
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          )
        }
        coreRefreshed = true
        const scopeStr = body.includes('substrate.office.com')
          ? 'https://substrate.office.com/SubstrateSearch-Internal.ReadWrite'
          : body.includes('api.spaces.skype.com')
            ? 'https://api.spaces.skype.com/Authorization.ReadWrite'
            : 'https://chatsvcagg.teams.microsoft.com/user_impersonation'
        return new Response(
          JSON.stringify({
            access_token: makeFakeJwt({ oid: '11111111-1111-1111-1111-111111111111', exp: futureExp + 3600 }),
            expires_in: 3600,
            scope: scopeStr
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      if (s.includes('authsvc.teams.microsoft.com')) {
        return new Response(
          JSON.stringify({ tokens: { skypeToken: makeFakeJwt({ skypeid: 'orgid:111', exp: futureExp + 3600 }), expiresIn: 3600 } }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response('{}', { status: 404 })
    })

    // Graph invalid_grant triggers 1 core refresh first, then retries Graph once
    const gRes = await refreshGraphToken()
    expect(gRes.ok).toBe(true)
    expect(graphCalls).toEqual([1, 2])

    // Proactive refresh skips when fresh, runs when >= 20h
    const freshTick = await runProactiveRefreshTick({
      isPaused: () => false,
      nowFn: () => Date.now()
    })
    expect(freshTick.ran).toBe(false)

    setSilentBrowserRefreshHandler(async () => ({
      ok: false,
      error: { code: 'REAUTH_REQUIRED', message: 'MFA required', retryable: false }
    }))

    const staleTick = await runProactiveRefreshTick({
      isPaused: () => false,
      nowFn: () => Date.now() + 21 * 3600 * 1000
    })
    expect(staleTick.ran).toBe(true)
    expect(staleTick.reason).toBe('core_failed:REAUTH_REQUIRED')
  })

  function mockTokenEndpoints(opts: { skypeStatus: number }): void {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const s = String(url)
      if (s.includes('/oauth2/v2.0/token')) {
        const body = String(init?.body ?? '')
        const scope = body.includes('substrate.office.com')
          ? 'https://substrate.office.com/SubstrateSearch-Internal.ReadWrite'
          : body.includes('api.spaces.skype.com')
            ? 'https://api.spaces.skype.com/Authorization.ReadWrite'
            : 'https://chatsvcagg.teams.microsoft.com/user_impersonation'
        return Response.json({
          access_token: makeFakeJwt({
            oid: '11111111-1111-1111-1111-111111111111',
            exp: futureExp + 3600
          }),
          expires_in: 3600,
          scope
        })
      }
      if (s.includes('authsvc.teams.microsoft.com')) {
        if (opts.skypeStatus !== 200) return new Response('{}', { status: opts.skypeStatus })
        const skypeToken = makeFakeJwt({ skypeid: 'orgid:111', exp: futureExp + 3600 })
        return Response.json({ tokens: { skypeToken, expiresIn: 3600 } })
      }
      return new Response('{}', { status: 404 })
    })
  }

  it('completes the message cookies when the silent refresh captures the page before it sets them', async () => {
    mockTokenEndpoints({ skypeStatus: 200 })
    const current = readSessionState()!
    setSilentBrowserRefreshHandler(async () => ({
      ok: true,
      value: { cookies: [], origins: current.origins, userAgent: 'UA' }
    }))

    const res = await refreshCoreTokens({ forceBrowser: true })

    expect(res.ok).toBe(true)
    expect(extractMessageAuth()).not.toBeNull()
  })

  it('repairs a stored session without message cookies on the next tick instead of waiting 20h', async () => {
    mockTokenEndpoints({ skypeStatus: 200 })
    const now = Date.now()
    await writeSessionState({
      ...readSessionState()!,
      cookies: [],
      refreshTokenIssuedAtMs: now,
      lastCoreRefreshAtMs: now
    })
    setAuthState('OK')

    const tick = await runProactiveRefreshTick({ isPaused: () => false })

    expect(tick).toEqual({ ran: true, reason: 'refreshed' })
    expect(extractMessageAuth()).not.toBeNull()
  })

  it('asks for a new sign-in when the tick cannot restore the message cookies', async () => {
    mockTokenEndpoints({ skypeStatus: 403 })
    const now = Date.now()
    await writeSessionState({
      ...readSessionState()!,
      cookies: [],
      refreshTokenIssuedAtMs: now,
      lastCoreRefreshAtMs: now
    })
    setAuthState('OK')
    const states: string[] = []
    setAuthStateListener((state) => states.push(state))

    const tick = await runProactiveRefreshTick({ isPaused: () => false })

    expect(tick).toEqual({ ran: true, reason: 'messaging_unavailable' })
    expect(states).toEqual(['REAUTH_REQUIRED'])
  })

  it('tracks interactiveAuthAtMs separately from silent refreshes for 30-day expiry warnings', async () => {
    const dayMs = 86_400_000
    const baseMs = Date.now() - 28 * dayMs
    await writeSessionState({
      cookies: [],
      origins: [
        {
          origin: 'https://teams.cloud.microsoft',
          localStorage: [
            {
              name: 'sub-key',
              value: JSON.stringify({
                credentialType: 'AccessToken',
                realm: 'tid-1',
                target: 'https://substrate.office.com/SubstrateSearch-Internal.ReadWrite',
                secret: makeFakeJwt({ oid: '111', tid: 'tid-1', exp: futureExp })
              })
            }
          ]
        }
      ],
      refreshTokenIssuedAtMs: baseMs,
      interactiveAuthAtMs: baseMs,
      lastCoreRefreshAtMs: baseMs
    })

    const expBefore = computeInteractiveAuthExpiry(undefined, Date.now(), 30)
    expect(expBefore.interactiveAuthAtMs).toBe(baseMs)
    expect(expBefore.authDaysLeft).toBeLessThanOrEqual(2.1)
    expect(expBefore.authDaysLeft).toBeGreaterThanOrEqual(1.9)

    // Silent refresh updates refreshTokenIssuedAtMs/lastCoreRefreshAtMs but preserves interactiveAuthAtMs
    const silentRes = await applyBrowserSessionResult(
      {
        cookies: [],
        origins: [
          {
            origin: 'https://teams.cloud.microsoft',
            localStorage: [
              {
                name: 'sub-key',
                value: JSON.stringify({
                  credentialType: 'AccessToken',
                  realm: 'tid-1',
                  target: 'https://substrate.office.com/SubstrateSearch-Internal.ReadWrite',
                  secret: makeFakeJwt({ oid: '111', tid: 'tid-1', exp: futureExp })
                })
              }
            ]
          }
        ],
        userAgent: 'Mozilla/5.0'
      },
      { interactive: false }
    )
    expect(silentRes.ok).toBe(true)
    if (silentRes.ok) {
      expect(silentRes.value.interactiveAuthAtMs).toBe(baseMs)
    }

    // Interactive login resets interactiveAuthAtMs to now (~30 days left)
    const loginRes = await applyBrowserSessionResult(
      {
        cookies: [],
        origins: [
          {
            origin: 'https://teams.cloud.microsoft',
            localStorage: [
              {
                name: 'sub-key',
                value: JSON.stringify({
                  credentialType: 'AccessToken',
                  realm: 'tid-1',
                  target: 'https://substrate.office.com/SubstrateSearch-Internal.ReadWrite',
                  secret: makeFakeJwt({ oid: '111', tid: 'tid-1', exp: futureExp })
                })
              }
            ]
          }
        ],
        userAgent: 'Mozilla/5.0'
      },
      { interactive: true }
    )
    expect(loginRes.ok).toBe(true)
    if (loginRes.ok) {
      expect(loginRes.value.interactiveAuthAtMs).toBeGreaterThan(baseMs)
      const expAfter = computeInteractiveAuthExpiry(loginRes.value, loginRes.value.interactiveAuthAtMs, 30)
      expect(expAfter.authDaysLeft).toBe(30)
    }
  })

  it('builds Teams user profilepicturev2 URL for avatar fetching', () => {
    const partUrl = MT_API.userProfilePicture(
      'amer-02',
      true,
      '8:orgid:alice',
      'Alice Chen',
      'https://teams.cloud.microsoft'
    )
    expect(partUrl).toBe(
      'https://teams.cloud.microsoft/api/mt/part/amer-02/beta/users/8%3Aorgid%3Aalice/profilepicturev2?size=HR96x96&displayname=Alice%20Chen'
    )
    const simpleUrl = MT_API.userProfilePicture(
      'amer',
      false,
      '8:orgid:bob',
      undefined,
      'https://teams.microsoft.com'
    )
    expect(simpleUrl).toBe(
      'https://teams.microsoft.com/api/mt/amer/beta/users/8%3Aorgid%3Abob/profilepicturev2?size=HR96x96'
    )
  })

  it('redacts tokens, JWTs, cookies, and local tokens from logs', () => {
    const jwt = makeFakeJwt({ sub: 'secret' })
    const raw = `Authorization: Bearer ${jwt} Authentication: skypetoken=abc123456789 X-MailAgent-Local-Token: tok999 {"refresh_token":"rt-xyz"}`
    const clean = redactSecrets(raw)
    expect(clean).not.toContain(jwt)
    expect(clean).not.toContain('abc123456789')
    expect(clean).not.toContain('tok999')
    expect(clean).not.toContain('rt-xyz')
  })

  it('aborts in-flight refresh and refuses saveSessionState when logout increments sessionGeneration (P1-08)', async () => {
    const startGen = getSessionGeneration()
    let releaseFetch!: () => void
    const fetchGate = new Promise<void>((resolve) => {
      releaseFetch = resolve
    })

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const s = String(url)
      if (s.includes('/oauth2/v2.0/token')) {
        await fetchGate
        return new Response(
          JSON.stringify({
            access_token: makeFakeJwt({ oid: '111', exp: futureExp + 3600 }),
            expires_in: 3600,
            scope: 'https://substrate.office.com/SubstrateSearch-Internal.ReadWrite'
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      return new Response('{}', { status: 404 })
    })

    setSilentBrowserRefreshHandler(async () => ({
      ok: false,
      error: { code: 'AUTH_REQUIRED', message: 'logged out', retryable: false }
    }))

    const refreshPromise = refreshCoreTokens()
    await new Promise((r) => setTimeout(r, 15))

    await logoutSession()
    expect(getSessionGeneration()).toBeGreaterThan(startGen)
    expect(readSessionState()).toBeNull()

    releaseFetch()
    const refreshRes = await refreshPromise
    expect(refreshRes.ok).toBe(false)
    expect(readSessionState()).toBeNull()

    // Direct saveSessionState with stale generation is refused
    const wrote = await saveSessionState(
      {
        cookies: [],
        origins: []
      },
      startGen
    )
    expect(wrote).toBe(false)
    expect(readSessionState()).toBeNull()

    // Propagates unlink errors when session file exists but cannot be removed
    const fs = await import('node:fs')
    const stateFile = sessionStatePath()
    fs.writeFileSync(stateFile, '{"stale":true}')
    fs.chmodSync(tempDir, 0o500)
    try {
      await expect(clearSessionState()).rejects.toThrow()
    } finally {
      fs.chmodSync(tempDir, 0o700)
    }
  })
})
