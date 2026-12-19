import type * as http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { TeamsSessionState } from '@shared/teamsBridgeContract'

import { clearMasterKey, setMasterKeyHex } from '../auth/crypto'
import {
  _resetSessionStoreForTests,
  setTeamsDataDir,
  writeSessionState
} from '../auth/session-store'
import {
  _resetTokenRefreshForTests,
  getAuthState,
  setAuthStateListener,
  setSilentBrowserRefreshHandler,
  syncAuthStateFromSession
} from '../auth/token-refresh'
import { setBridgeLocalToken, startBridgeServer } from '../server'
import { OutboundScheduler, resetSchedulerForTests, setSchedulerForTests } from '../utils/http'

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.sig`
}

function buildTestSessionState(): TeamsSessionState {
  const exp = Math.floor(Date.now() / 1000) + 3600
  const oid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
  const tid = '11111111-2222-3333-4444-555555555555'

  const substrateJwt = makeJwt({ exp, oid, tid, aud: 'https://substrate.office.com' })
  const spacesJwt = makeJwt({ exp, oid, tid, aud: 'https://api.spaces.skype.com' })
  const authJwt = makeJwt({ exp, oid, tid, aud: 'https://chatsvcagg.teams.microsoft.com' })
  const skypeToken = makeJwt({ exp, skypeid: `orgid:${oid}` })

  const regionPayload = {
    item: {
      chatServiceAfd: 'https://teams.cloud.microsoft/api/chatsvc/amer',
      chatSvcAggAfd: 'https://teams.cloud.microsoft/api/csa/amer',
      middleTier: 'https://teams.cloud.microsoft/api/mt/apac'
    }
  }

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
            value: JSON.stringify(regionPayload)
          },
          {
            name: 'msal.substrate',
            value: JSON.stringify({
              credentialType: 'AccessToken',
              target: 'https://substrate.office.com/SubstrateSearch-Internal.ReadWrite',
              secret: substrateJwt
            })
          },
          {
            name: 'msal.spaces',
            value: JSON.stringify({
              credentialType: 'AccessToken',
              target: 'https://api.spaces.skype.com/user_impersonation',
              secret: spacesJwt
            })
          }
        ]
      }
    ],
    lastCoreRefreshAtMs: Date.now(),
    refreshTokenIssuedAtMs: Date.now()
  }
}

interface RecordedFetchCall {
  url: string
  method: string
  headers: Record<string, string>
}

describe('M4 bridge endpoints: calendar/meetings & transcripts/:threadId', () => {
  let tempDir: string
  let server: http.Server
  let port: number
  const localToken = 'm4-bridge-test-local-token-0123456789abcdef'

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'teams-bridge-m4-'))
    _resetSessionStoreForTests()
    _resetTokenRefreshForTests()
    resetSchedulerForTests()
    setMasterKeyHex('a7'.repeat(32))
    setTeamsDataDir(tempDir)
    setBridgeLocalToken(localToken)
    await writeSessionState(buildTestSessionState())
    syncAuthStateFromSession()
    const started = await startBridgeServer({ port: 0 })
    server = started.server
    port = started.port
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    resetSchedulerForTests()
    clearMasterKey()
    _resetTokenRefreshForTests()
    _resetSessionStoreForTests()
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('queries calendarView using per-service middleTier region without isCancelled eq false filter and normalizes fields', async () => {
    const calls: RecordedFetchCall[] = []
    setSchedulerForTests(
      new OutboundScheduler({
        refillRatePerSec: 100,
        burstCapacity: 20,
        p2RefillRatePerSec: 100,
        hostMinSpacingMs: { middleTier: 0, chatsvc: 0, substrate: 0, graph: 0, auth: 0 },
        fetchFn: async (input, init) => {
          const url = String(input)
          const headers = (init?.headers ?? {}) as Record<string, string>
          calls.push({ url, method: init?.method ?? 'GET', headers })
          return new Response(
            JSON.stringify({
              value: [
                {
                  objectId: 'evt-active-1',
                  cleanGlobalObjectId: '040000008200E00074C5B7101A82E00800000000ABCDEF',
                  iCalUid: '040000008200E00074C5B7101A82E00800000000ABCDEF',
                  type: 'SingleInstance',
                  isCancelled: false,
                  subject: 'Weekly Architecture Sync',
                  startTime: '2026-12-15T10:00:00Z',
                  endTime: '2026-12-15T11:00:00Z',
                  myResponseType: 'Accepted',
                  skypeTeamsData: JSON.stringify({ cid: '19:meeting_abc123@thread.v2' }),
                  skypeTeamsMeetingUrl:
                    'https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc123%40thread.v2/0?context=%7b%7d',
                  organizerName: 'Alice Wang',
                  organizerAddress: 'alice@contoso.com',
                  location: 'Teams',
                  isOnlineMeeting: true,
                  isOrganizer: false,
                  showAs: 'Busy',
                  lastModifiedTime: '2026-12-15T09:00:00Z'
                },
                {
                  objectId: 'evt-cancelled-2',
                  cleanGlobalObjectId: '  AABBCCDD11223344  ',
                  iCalUid: null,
                  eventType: 'Occurrence',
                  isCancelled: true,
                  subject: 'Cancelled Standup',
                  startTime: '2026-12-15T12:00:00Z',
                  endTime: '2026-12-15T12:30:00Z',
                  myResponseType: 'NotResponded',
                  skypeTeamsMeetingUrl:
                    'https://teams.microsoft.com/l/meetup-join/19%3ameeting_fallback456%40thread.v2/0?context=%7b%7d'
                }
              ]
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        }
      })
    )

    const res = await fetch(
      `http://127.0.0.1:${port}/internal/v1/calendar/meetings?startDate=2026-12-15T00:00:00Z&endDate=2026-12-16T00:00:00Z&limit=50`,
      { headers: { 'X-MailAgent-Local-Token': localToken } }
    )

    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      ok: boolean
      data: {
        count: number
        meetings: Array<{
          objectId: string
          cleanGlobalObjectId: string | null
          iCalUid: string | null
          eventType: string | null
          isCancelled: boolean
          skypeTeamsData: unknown
          skypeTeamsMeetingUrl: string | null
          threadId: string | null
          startTime: string
          endTime: string
          myResponseType: string | null
        }>
      }
    }

    expect(body.ok).toBe(true)
    expect(body.data.count).toBe(2)

    expect(calls).toHaveLength(1)
    const upstreamUrl = new URL(calls[0].url)
    expect(`${upstreamUrl.origin}${upstreamUrl.pathname}`).toBe(
      'https://teams.cloud.microsoft/api/mt/apac/v2.1/me/calendars/calendarView'
    )
    const filterParam = upstreamUrl.searchParams.get('$filter') ?? ''
    expect(filterParam.toLowerCase()).not.toContain('iscancelled eq false')
    const selectParam = upstreamUrl.searchParams.get('$select') ?? ''
    expect(selectParam).toContain('cleanGlobalObjectId')
    expect(selectParam).toContain('isCancelled')

    const [first, second] = body.data.meetings
    expect(first.objectId).toBe('evt-active-1')
    expect(first.cleanGlobalObjectId).toBe('040000008200e00074c5b7101a82e00800000000abcdef')
    expect(first.iCalUid).toBe('040000008200E00074C5B7101A82E00800000000ABCDEF')
    expect(first.isCancelled).toBe(false)
    expect(first.threadId).toBe('19:meeting_abc123@thread.v2')
    expect(first.myResponseType).toBe('Accepted')

    expect(second.objectId).toBe('evt-cancelled-2')
    expect(second.isCancelled).toBe(true)
    expect(second.cleanGlobalObjectId).toBe('aabbccdd11223344')
    expect(second.iCalUid).toBeNull()
    expect(second.eventType).toBe('Occurrence')
    expect(second.threadId).toBe('19:meeting_fallback456@thread.v2')
    expect(second.myResponseType).toBe('NotResponded')
  })

  it('serves working_set_files transcripts with verbatim .fffffff offset precision and computed speakers/entryCount', async () => {
    const threadId = '19:meeting_transcript_ws_1@thread.v2'

    setSchedulerForTests(
      new OutboundScheduler({
        refillRatePerSec: 100,
        burstCapacity: 20,
        p2RefillRatePerSec: 100,
        hostMinSpacingMs: { middleTier: 0, chatsvc: 0, substrate: 0, graph: 0, auth: 0 },
        fetchFn: async (input) => {
          const url = String(input)
          if (url.includes('WorkingSetFiles')) {
            return new Response(
              JSON.stringify({
                value: [
                  {
                    Visualization: { Title: 'Q4 Reliability Review' },
                    ItemProperties: {
                      Default: {
                        DriveId: 'drive-123',
                        MeetingCallId: 'call-456',
                        RecordingStartDateTime: '2026-12-15T10:00:00Z',
                        RecordingEndDateTime: '2026-12-15T10:45:00Z',
                        DocumentLink: 'https://contoso.sharepoint.com/sites/eng/recording.mp4',
                        TranscriptJson: JSON.stringify({
                          entries: [
                            {
                              speakerDisplayName: 'Alice Wang',
                              text: 'Hello everyone, let us review the telemetry.',
                              startOffset: '00:00:01.1234567',
                              endOffset: '00:00:05.7654321'
                            },
                            {
                              speakerDisplayName: 'Bob Chen',
                              text: 'Sounds good, latencies look solid.',
                              startOffset: '00:00:06.0000001',
                              endOffset: '00:00:09.9999999'
                            },
                            {
                              speakerDisplayName: 'Alice Wang',
                              text: 'Confirmed on P0 lane.',
                              startOffset: '00:00:10.0000000',
                              endOffset: '00:00:12.5000000'
                            }
                          ]
                        })
                      }
                    }
                  }
                ]
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          }
          return new Response(JSON.stringify({ messages: [] }), { status: 200 })
        }
      })
    )

    const res = await fetch(
      `http://127.0.0.1:${port}/internal/v1/transcripts/${encodeURIComponent(threadId)}`,
      { headers: { 'X-MailAgent-Local-Token': localToken } }
    )

    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      ok: boolean
      data: {
        source: string
        threadId: string
        meetingTitle?: string
        recordingStartTime?: string
        recordingEndTime?: string
        driveId?: string
        meetingCallId?: string
        documentLink?: string
        speakers: string[]
        entryCount: number
        entries: Array<{
          speakerName?: string
          text?: string
          startOffset?: string
          endOffset?: string
        }>
      }
    }

    expect(body.ok).toBe(true)
    expect(body.data.source).toBe('working_set_files')
    expect(body.data.threadId).toBe(threadId)
    expect(body.data.meetingTitle).toBe('Q4 Reliability Review')
    expect(body.data.recordingStartTime).toBe('2026-12-15T10:00:00Z')
    expect(body.data.recordingEndTime).toBe('2026-12-15T10:45:00Z')
    expect(body.data.driveId).toBe('drive-123')
    expect(body.data.meetingCallId).toBe('call-456')
    expect(body.data.documentLink).toBe('https://contoso.sharepoint.com/sites/eng/recording.mp4')
    expect(body.data.entryCount).toBe(3)
    expect(body.data.speakers).toEqual(['Alice Wang', 'Bob Chen'])
    expect(body.data.entries[0].startOffset).toBe('00:00:01.1234567')
    expect(body.data.entries[0].endOffset).toBe('00:00:05.7654321')
    expect(body.data.entries[1].startOffset).toBe('00:00:06.0000001')
    expect(body.data.entries[1].endOffset).toBe('00:00:09.9999999')
  })

  it('fetches ams_vtt fallback from allowlisted AMS host and rejects non-allowlisted amsTranscript URLs with HOST_NOT_ALLOWED', async () => {
    const threadId = '19:meeting_ams_1@thread.v2'
    const allowlistedUrl = 'https://us-api.asm.skype.com/v1/objects/obj-1/views/transcript'
    const evilUrl = 'https://evil.example.com/exfiltrate.vtt'
    const ipUrl = 'https://127.0.0.1/internal.vtt'

    let activeTranscriptUrl = allowlistedUrl
    const fetchedUrls: string[] = []

    setSchedulerForTests(
      new OutboundScheduler({
        refillRatePerSec: 100,
        burstCapacity: 20,
        p2RefillRatePerSec: 100,
        hostMinSpacingMs: { middleTier: 0, chatsvc: 0, substrate: 0, graph: 0, auth: 0 },
        fetchFn: async (input) => {
          const url = String(input)
          fetchedUrls.push(url)
          if (url.includes('WorkingSetFiles')) {
            return new Response(JSON.stringify({ value: [] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            })
          }
          if (url.includes('/api/chatsvc/')) {
            return new Response(
              JSON.stringify({
                messages: [
                  {
                    id: 'msg-call-1',
                    messagetype: 'RichText/Media_CallRecording',
                    originalarrivaltime: '2026-12-15T11:30:00.000Z',
                    content: `<URIObject type="Video.1/CallRecording"><item type="amsTranscript" uri="${activeTranscriptUrl}"></item></URIObject>`
                  }
                ]
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          }
          if (url === allowlistedUrl) {
            const vtt = [
              'WEBVTT',
              '',
              '00:01:02.0001234 --> 00:01:05.9876543',
              '<v Carol Lin>AMS VTT precision check.</v>'
            ].join('\n')
            return new Response(vtt, { status: 200, headers: { 'Content-Type': 'text/vtt' } })
          }
          return new Response('unexpected host', { status: 500 })
        }
      })
    )

    // 1) Allowlisted AMS host succeeds
    const okRes = await fetch(
      `http://127.0.0.1:${port}/internal/v1/transcripts/${encodeURIComponent(threadId)}`,
      { headers: { 'X-MailAgent-Local-Token': localToken } }
    )
    expect(okRes.status).toBe(200)
    const okBody = (await okRes.json()) as {
      ok: boolean
      data: {
        source: string
        speakers: string[]
        entryCount: number
        entries: Array<{ startOffset?: string; endOffset?: string; speakerName?: string; text?: string }>
      }
    }
    expect(okBody.ok).toBe(true)
    expect(okBody.data.source).toBe('ams_vtt')
    expect(okBody.data.speakers).toEqual(['Carol Lin'])
    expect(okBody.data.entryCount).toBe(1)
    expect(okBody.data.entries[0].startOffset).toBe('00:01:02.0001234')
    expect(okBody.data.entries[0].endOffset).toBe('00:01:05.9876543')
    expect(fetchedUrls).toContain(allowlistedUrl)

    // 2) Non-allowlisted domain rejected with 403 HOST_NOT_ALLOWED and zero fetch calls
    fetchedUrls.length = 0
    activeTranscriptUrl = evilUrl
    const evilRes = await fetch(
      `http://127.0.0.1:${port}/internal/v1/transcripts/${encodeURIComponent(threadId)}`,
      { headers: { 'X-MailAgent-Local-Token': localToken } }
    )
    expect(evilRes.status).toBe(403)
    const evilBody = (await evilRes.json()) as { ok: boolean; error: { code: string } }
    expect(evilBody.ok).toBe(false)
    expect(evilBody.error.code).toBe('HOST_NOT_ALLOWED')
    expect(fetchedUrls).not.toContain(evilUrl)

    // 3) IP literal rejected with 403 HOST_NOT_ALLOWED and zero fetch calls
    fetchedUrls.length = 0
    activeTranscriptUrl = ipUrl
    const ipRes = await fetch(
      `http://127.0.0.1:${port}/internal/v1/transcripts/${encodeURIComponent(threadId)}`,
      { headers: { 'X-MailAgent-Local-Token': localToken } }
    )
    expect(ipRes.status).toBe(403)
    const ipBody = (await ipRes.json()) as { ok: boolean; error: { code: string } }
    expect(ipBody.ok).toBe(false)
    expect(ipBody.error.code).toBe('HOST_NOT_ALLOWED')
    expect(fetchedUrls).not.toContain(ipUrl)
  })

  it('returns 403 FORBIDDEN on external-tenant transcript denial without triggering token refresh or reauth', async () => {
    const threadId = '19:meeting_external_tenant@thread.v2'
    const authTransitions: string[] = []
    const silentRefreshSpy = vi.fn(async () => ({
      ok: false as const,
      error: { code: 'REAUTH_REQUIRED' as const, message: 'should not be called', retryable: false }
    }))
    setSilentBrowserRefreshHandler(silentRefreshSpy)
    setAuthStateListener((state) => authTransitions.push(state))

    const upstreamCalls: string[] = []
    setSchedulerForTests(
      new OutboundScheduler({
        refillRatePerSec: 100,
        burstCapacity: 20,
        p2RefillRatePerSec: 100,
        hostMinSpacingMs: { middleTier: 0, chatsvc: 0, substrate: 0, graph: 0, auth: 0 },
        fetchFn: async (input) => {
          const url = String(input)
          upstreamCalls.push(url)
          if (url.includes('WorkingSetFiles')) {
            return new Response(JSON.stringify({ error: { code: 'AccessDenied' } }), {
              status: 403,
              headers: { 'Content-Type': 'application/json' }
            })
          }
          if (url.includes('/api/chatsvc/')) {
            return new Response('External tenant forbidden', { status: 403 })
          }
          return new Response('unexpected', { status: 500 })
        }
      })
    )

    const res = await fetch(
      `http://127.0.0.1:${port}/internal/v1/transcripts/${encodeURIComponent(threadId)}`,
      { headers: { 'X-MailAgent-Local-Token': localToken } }
    )

    expect(res.status).toBe(403)
    const body = (await res.json()) as { ok: boolean; error: { code: string } }
    expect(body.ok).toBe(false)
    expect(body.error.code).toBe('FORBIDDEN')
    expect(silentRefreshSpy).not.toHaveBeenCalled()
    expect(authTransitions).toEqual([])
    expect(getAuthState()).toBe('OK')
    expect(upstreamCalls.some((u) => u.includes('login.microsoftonline.com'))).toBe(false)
  })
})
