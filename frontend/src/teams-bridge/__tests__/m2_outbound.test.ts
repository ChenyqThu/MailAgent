import type * as http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { clearMasterKey, setMasterKeyHex } from '../auth/crypto'
import {
  _resetSessionStoreForTests,
  setTeamsDataDir,
  writeSessionState
} from '../auth/session-store'
import { _resetTokenRefreshForTests } from '../auth/token-refresh'
import { setBridgeLocalToken, startBridgeServer } from '../server'
import { clearRegionCache } from '../utils/auth-guards'
import { OutboundScheduler, resetSchedulerForTests, setSchedulerForTests } from '../utils/http'
import { hasMarkdownFormatting, markdownToTeamsHtml } from '../utils/parsers-markdown'

function makeFakeJwt(payload: Record<string, unknown>): string {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${h}.${p}.sig`
}

describe('M2 bridge outbound routes, P1 #17 quoted reply, ensure-one-on-one & softDelete', () => {
  let tempDir: string
  let server: http.Server
  let port: number
  const token = 'm2-bridge-test-local-token-123456'

  beforeEach(async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'teams-bridge-m2-'))
    _resetSessionStoreForTests()
    _resetTokenRefreshForTests()
    clearRegionCache()
    resetSchedulerForTests()
    setMasterKeyHex('a5'.repeat(32))
    setTeamsDataDir(tempDir)
    setBridgeLocalToken(token)

    const futureExp = Math.floor(Date.now() / 1000) + 7200
    const skypeJwt = makeFakeJwt({
      skypeid: 'orgid:11111111-1111-1111-1111-111111111111',
      exp: futureExp
    })
    const spacesJwt = makeFakeJwt({
      oid: '11111111-1111-1111-1111-111111111111',
      tid: 'tenant-1',
      name: 'Alice',
      upn: 'alice@example.com',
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
              name: 'spaces-key',
              value: JSON.stringify({
                credentialType: 'AccessToken',
                realm: 'tenant-1',
                target: 'https://api.spaces.skype.com/Authorization.ReadWrite',
                secret: spacesJwt
              })
            }
          ]
        }
      ],
      lastCoreRefreshAtMs: Date.now()
    })

    const started = await startBridgeServer({ port: 0 })
    server = started.server
    port = started.port
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    clearMasterKey()
    _resetTokenRefreshForTests()
    _resetSessionStoreForTests()
    clearRegionCache()
    resetSchedulerForTests()
    rmSync(tempDir, { recursive: true, force: true })
  })

  const headers = {
    'X-MailAgent-Local-Token': token,
    'Content-Type': 'application/json'
  }

  it('assembles P1 #17 quoted reply blockquote alongside @mention HTML and resolves serverMessageId from OriginalArrivalTime', async () => {
    let capturedUrl = ''
    let capturedBody: Record<string, unknown> = {}

    const fetchSpy = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(url)
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return new Response(JSON.stringify({ OriginalArrivalTime: 1797370538189 }), {
        status: 201,
        headers: { 'content-type': 'application/json' }
      })
    })
    setSchedulerForTests(new OutboundScheduler({ fetchFn: fetchSpy as unknown as typeof fetch }))

    const res = await fetch(
      `http://127.0.0.1:${port}/internal/v1/conversations/${encodeURIComponent('19:chan@thread.tacv2')}/messages`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          clientMessageId: '1797370536014218458',
          content: 'Thanks @Bob, deploying **now**',
          contentType: 'markdown',
          replyToMessageId: 1768919300000,
          quotedMessageId: 1768919400000,
          quotedPreview: 'Can you ship <today>?',
          quotedSenderName: 'Bob',
          quotedSenderMri: 'https://amer.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8%3Aorgid%3A2222',
          quotedSentAtMs: Date.UTC(2026, 0, 20, 14, 30, 0),
          mentions: [{ mri: '8:orgid:2222', displayName: 'Bob', mentionType: 'person' }]
        })
      }
    )

    expect(res.status).toBe(200)
    const json = (await res.json()) as {
      ok: boolean
      data: { clientMessageId: string; serverMessageId?: string; originalArrivalTime?: number }
    }
    expect(json.ok).toBe(true)
    expect(json.data).toEqual({
      clientMessageId: '1797370536014218458',
      serverMessageId: '1797370538189',
      originalArrivalTime: 1797370538189
    })

    expect(capturedUrl).toContain('19%3Achan%40thread.tacv2%3Bmessageid%3D1768919300000/messages')
    expect(capturedBody.clientmessageid).toBe('1797370536014218458')
    expect(capturedBody.messagetype).toBe('RichText/Html')

    const html = String(capturedBody.content)
    expect(html.startsWith('<blockquote itemscope itemtype="http://schema.skype.com/Reply" itemid="1768919400000">')).toBe(true)
    expect(html).toContain('<strong itemprop="mri" itemid="8:orgid:2222">Bob</strong>')
    expect(html).toContain('<span itemprop="time" itemid="1768919400000">2026-01-20 14:30 UTC</span>')
    expect(html).toContain('<p itemprop="preview">Can you ship &lt;today&gt;?</p></blockquote>')
    expect(html).toContain('<span itemtype="http://schema.skype.com/Mention" itemscope itemid="0">Bob</span>')
    expect(html).toContain('<b>now</b>')

    const props = capturedBody.properties as { mentions?: string }
    expect(props?.mentions).toBeDefined()
    const parsedMentions = JSON.parse(String(props.mentions)) as Array<Record<string, unknown>>
    expect(parsedMentions).toEqual([
      {
        '@type': 'http://schema.skype.com/Mention',
        itemid: '0',
        mri: '8:orgid:2222',
        mentionType: 'person',
        displayName: 'Bob'
      }
    ])
  })

  it('assembles quoted reply blockquote even when optional preview/sender/sentAtMs are omitted and deduplicates @[Name](mri) mentions', async () => {
    let capturedBody: Record<string, unknown> = {}

    const fetchSpy = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return new Response(JSON.stringify({ OriginalArrivalTime: '1797370539999' }), {
        status: 201,
        headers: { 'content-type': 'application/json' }
      })
    })
    setSchedulerForTests(new OutboundScheduler({ fetchFn: fetchSpy as unknown as typeof fetch }))

    const res = await fetch(
      `http://127.0.0.1:${port}/internal/v1/conversations/${encodeURIComponent('48:notes')}/messages`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          clientMessageId: '1797370536014218459',
          content: 'Ack @[Carol](8:orgid:3333)',
          contentType: 'text',
          quotedMessageId: '1768919500000',
          mentions: [{ mri: '8:orgid:3333', displayName: 'Carol', mentionType: 'person' }]
        })
      }
    )

    expect(res.status).toBe(200)
    const json = (await res.json()) as {
      ok: boolean
      data: { clientMessageId: string; serverMessageId?: string; originalArrivalTime?: number }
    }
    expect(json.data).toEqual({
      clientMessageId: '1797370536014218459',
      serverMessageId: '1797370539999',
      originalArrivalTime: 1797370539999
    })

    const html = String(capturedBody.content)
    expect(html.startsWith('<blockquote itemscope itemtype="http://schema.skype.com/Reply" itemid="1768919500000">')).toBe(true)
    expect(html).toContain('</blockquote>')
    expect(html).toContain('<span itemtype="http://schema.skype.com/Mention" itemscope itemid="0">Carol</span>')

    const parsedMentions = JSON.parse(String((capturedBody.properties as { mentions: string }).mentions)) as unknown[]
    expect(parsedMentions).toHaveLength(1)
  })

  it('enforces ZERO automatic retries on POST, PUT, and DELETE across 401, 500, and timeout (M0 S3)', async () => {
    const refreshSpy = vi.fn(async () => ({ ok: true as const, value: undefined }))

    // POST -> 401: zero refresh, zero retry
    const post401Fetch = vi.fn(async () => new Response('{}', { status: 401 }))
    setSchedulerForTests(
      new OutboundScheduler({
        fetchFn: post401Fetch as unknown as typeof fetch,
        onUnauthorizedRefresh: refreshSpy
      })
    )
    const r401 = await fetch(
      `http://127.0.0.1:${port}/internal/v1/conversations/${encodeURIComponent('48:notes')}/messages`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientMessageId: '1797370536014218460', content: 'hi' })
      }
    )
    expect(r401.status).toBe(401)
    expect(post401Fetch).toHaveBeenCalledTimes(1)
    expect(refreshSpy).not.toHaveBeenCalled()

    // POST -> 500: zero retry
    const post500Fetch = vi.fn(async () => new Response('boom', { status: 500 }))
    setSchedulerForTests(new OutboundScheduler({ fetchFn: post500Fetch as unknown as typeof fetch }))
    const r500 = await fetch(
      `http://127.0.0.1:${port}/internal/v1/conversations/${encodeURIComponent('48:notes')}/messages`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientMessageId: '1797370536014218461', content: 'hi' })
      }
    )
    expect(r500.status).toBe(502)
    expect(post500Fetch).toHaveBeenCalledTimes(1)

    // POST -> Timeout / AbortError: zero retry
    const postTimeoutFetch = vi.fn(async () => {
      const err = new Error('The operation was aborted')
      err.name = 'AbortError'
      throw err
    })
    setSchedulerForTests(new OutboundScheduler({ fetchFn: postTimeoutFetch as unknown as typeof fetch }))
    const rTimeout = await fetch(
      `http://127.0.0.1:${port}/internal/v1/conversations/${encodeURIComponent('48:notes')}/messages`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientMessageId: '1797370536014218462', content: 'hi' })
      }
    )
    expect(rTimeout.status).toBe(504)
    expect(postTimeoutFetch).toHaveBeenCalledTimes(1)

    // POST -> 404 on @unq.gbl.spaces: does NOT implicitly create thread or retry
    const post404Fetch = vi.fn(async () => new Response('{}', { status: 404 }))
    setSchedulerForTests(new OutboundScheduler({ fetchFn: post404Fetch as unknown as typeof fetch }))
    const r404 = await fetch(
      `http://127.0.0.1:${port}/internal/v1/conversations/${encodeURIComponent('19:aaaa_bbbb@unq.gbl.spaces')}/messages`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ clientMessageId: '1797370536014218463', content: 'hi' })
      }
    )
    expect(r404.status).toBe(404)
    expect(post404Fetch).toHaveBeenCalledTimes(1)

    // PUT -> 500: zero retry
    const put500Fetch = vi.fn(async () => new Response('err', { status: 500 }))
    setSchedulerForTests(new OutboundScheduler({ fetchFn: put500Fetch as unknown as typeof fetch }))
    const rPut500 = await fetch(
      `http://127.0.0.1:${port}/internal/v1/conversations/${encodeURIComponent('48:notes')}/messages/1768919400000`,
      {
        method: 'PUT',
        headers,
        body: JSON.stringify({ content: 'edited' })
      }
    )
    expect(rPut500.status).toBe(502)
    expect(put500Fetch).toHaveBeenCalledTimes(1)

    // DELETE -> 500: zero retry
    const del500Fetch = vi.fn(async () => new Response('err', { status: 500 }))
    setSchedulerForTests(new OutboundScheduler({ fetchFn: del500Fetch as unknown as typeof fetch }))
    const rDel500 = await fetch(
      `http://127.0.0.1:${port}/internal/v1/conversations/${encodeURIComponent('48:notes')}/messages/1768919400000`,
      {
        method: 'DELETE',
        headers: { 'X-MailAgent-Local-Token': token }
      }
    )
    expect(rDel500.status).toBe(502)
    expect(del500Fetch).toHaveBeenCalledTimes(1)
  })

  it('handles explicit POST /ensure-one-on-one and rejects invalid non-1:1 conversation IDs', async () => {
    let capturedUrl = ''
    let capturedBody: Record<string, unknown> = {}
    const fetchSpy = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(url)
      capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return new Response('{}', { status: 201 })
    })
    setSchedulerForTests(new OutboundScheduler({ fetchFn: fetchSpy as unknown as typeof fetch }))

    const invalid = await fetch(
      `http://127.0.0.1:${port}/internal/v1/conversations/${encodeURIComponent('19:groupchat@thread.v2')}/ensure-one-on-one`,
      {
        method: 'POST',
        headers: { 'X-MailAgent-Local-Token': token }
      }
    )
    expect(invalid.status).toBe(400)
    expect(fetchSpy).not.toHaveBeenCalled()

    const convId = '19:11111111-1111-1111-1111-111111111111_22222222-2222-2222-2222-222222222222@unq.gbl.spaces'
    const okRes = await fetch(
      `http://127.0.0.1:${port}/internal/v1/conversations/${encodeURIComponent(convId)}/ensure-one-on-one`,
      {
        method: 'POST',
        headers: { 'X-MailAgent-Local-Token': token }
      }
    )
    expect(okRes.status).toBe(200)
    const body = (await okRes.json()) as { ok: boolean; data: { conversationId: string; created: boolean } }
    expect(body.ok).toBe(true)
    expect(body.data).toEqual({ conversationId: convId, created: true })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(capturedUrl).toBe('https://teams.cloud.microsoft/api/chatsvc/amer/v1/threads')
    expect(capturedBody).toEqual({
      members: [
        { id: '8:orgid:11111111-1111-1111-1111-111111111111', role: 'Admin' },
        { id: '8:orgid:22222222-2222-2222-2222-222222222222', role: 'Admin' }
      ],
      properties: {
        threadType: 'chat',
        fixedRoster: 'true',
        uniquerosterthread: 'true'
      }
    })
  })

  it('handles DELETE /conversations/:id/messages/:messageId with behavior=softDelete', async () => {
    let capturedUrl = ''
    let capturedMethod = ''
    const fetchSpy = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      capturedUrl = String(url)
      capturedMethod = String(init?.method ?? '')
      return new Response(null, { status: 200 })
    })
    setSchedulerForTests(new OutboundScheduler({ fetchFn: fetchSpy as unknown as typeof fetch }))

    const res = await fetch(
      `http://127.0.0.1:${port}/internal/v1/conversations/${encodeURIComponent('19:chat@thread.v2')}/messages/1797370538189`,
      {
        method: 'DELETE',
        headers: { 'X-MailAgent-Local-Token': token }
      }
    )
    expect(res.status).toBe(200)
    const json = (await res.json()) as {
      ok: boolean
      data: { messageId: string; conversationId: string; softDeleted: boolean }
    }
    expect(json.ok).toBe(true)
    expect(json.data).toEqual({
      messageId: '1797370538189',
      conversationId: '19:chat@thread.v2',
      softDeleted: true
    })
    expect(capturedMethod).toBe('DELETE')
    expect(capturedUrl).toBe(
      'https://teams.cloud.microsoft/api/chatsvc/amer/v1/users/ME/conversations/19%3Achat%40thread.v2/messages/1797370538189?behavior=softDelete'
    )
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('converts **bold**, <u>underline</u>, and <mark>highlight</mark> to Teams HTML while escaping raw HTML', () => {
    const md = '**AAA** and <u>**under**</u> and <mark>hi</mark> and <script>x</script>'
    expect(hasMarkdownFormatting('<u>x</u>')).toBe(true)
    const html = markdownToTeamsHtml(md)
    expect(html).toContain('<b>AAA</b>')
    expect(html).toContain('<u><b>under</b></u>')
    expect(html).toContain('<mark>hi</mark>')
    expect(html).toContain('&lt;script&gt;x&lt;/script&gt;')
  })
})
