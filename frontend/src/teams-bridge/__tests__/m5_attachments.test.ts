import type * as http from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { TEAMS_SESSION_STATE_FILENAME, type TeamsSessionState } from '@shared/teamsBridgeContract'

import { clearMasterKey, setMasterKeyHex } from '../auth/crypto'
import {
  _resetSessionStoreForTests,
  setTeamsDataDir,
  writeSessionState
} from '../auth/session-store'
import { _resetTokenRefreshForTests, syncAuthStateFromSession } from '../auth/token-refresh'
import { UPLOAD_ROOTS_ENV } from '../constants'
import { setBridgeLocalToken, startBridgeServer } from '../server'
import { OutboundScheduler, resetSchedulerForTests, setSchedulerForTests } from '../utils/http'
import { openLocalUpload, parseUploadRoots } from '../utils/local-files'

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${header}.${body}.sig`
}

const SELF_OID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'
const PEER_OID = '11111111-2222-3333-4444-555555555555'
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
  const substrateJwt = makeJwt({
    exp,
    oid: SELF_OID,
    tid: TENANT_ID,
    aud: 'https://substrate.office.com'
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
            name: 'msal.substrate',
            value: JSON.stringify({
              credentialType: 'AccessToken',
              target: 'https://substrate.office.com/SubstrateSearch-Internal.ReadWrite',
              secret: substrateJwt
            })
          },
          {
            name: 'msal.graph',
            value: JSON.stringify({
              credentialType: 'AccessToken',
              target: 'https://graph.microsoft.com/Files.ReadWrite',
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

interface RecordedUploadRequest {
  url: string
  method: string
  headers: Record<string, string>
  bodyText: string
}

describe('M5 staged attachment upload & TEAMS_UPLOAD_ROOTS symlink hardening', () => {
  let rootTmp: string
  let dataDir: string
  let teamsUserDataDir: string
  let stagingRoot: string
  let siblingEvilDir: string
  let server: http.Server
  let port: number
  let prevUploadRoots: string | undefined
  const localToken = 'm5-attachments-test-token-0123456789abcdef'
  const oneOnOneConvId = `19:${PEER_OID}_${SELF_OID}@unq.gbl.spaces`

  beforeEach(async () => {
    prevUploadRoots = process.env[UPLOAD_ROOTS_ENV]
    rootTmp = mkdtempSync(join(tmpdir(), 'teams-bridge-m5-'))
    dataDir = join(rootTmp, 'data')
    teamsUserDataDir = join(rootTmp, 'userData', 'teams')
    stagingRoot = join(dataDir, 'compose_staging')
    siblingEvilDir = join(dataDir, 'compose_staging_evil')

    mkdirSync(dataDir, { recursive: true })
    mkdirSync(teamsUserDataDir, { recursive: true })
    mkdirSync(stagingRoot, { recursive: true })
    mkdirSync(siblingEvilDir, { recursive: true })

    // Sensitive files outside compose_staging
    writeFileSync(join(dataDir, 'sync_store.db'), 'sqlite-sync-store-secret')
    writeFileSync(join(dataDir, 'agent_config.db'), 'sqlite-agent-config-secret')
    writeFileSync(join(rootTmp, '.env'), 'OPENAI_API_KEY=sk-secret-env')
    writeFileSync(join(siblingEvilDir, 'secret.pdf'), 'evil-sibling-payload')

    _resetSessionStoreForTests()
    _resetTokenRefreshForTests()
    resetSchedulerForTests()
    setMasterKeyHex('c5'.repeat(32))
    setTeamsDataDir(teamsUserDataDir)
    setBridgeLocalToken(localToken)
    await writeSessionState(buildTestSessionState())
    syncAuthStateFromSession()

    process.env[UPLOAD_ROOTS_ENV] = stagingRoot

    const started = await startBridgeServer({ port: 0 })
    server = started.server
    port = started.port
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    if (prevUploadRoots === undefined) {
      delete process.env[UPLOAD_ROOTS_ENV]
    } else {
      process.env[UPLOAD_ROOTS_ENV] = prevUploadRoots
    }
    resetSchedulerForTests()
    clearMasterKey()
    _resetTokenRefreshForTests()
    _resetSessionStoreForTests()
    rmSync(rootTmp, { recursive: true, force: true })
  })

  it('fails closed when TEAMS_UPLOAD_ROOTS is unset, empty, relative, or filesystem root', async () => {
    expect(parseUploadRoots(undefined).ok).toBe(false)
    expect(parseUploadRoots('   ').ok).toBe(false)
    expect(parseUploadRoots('relative/compose_staging').ok).toBe(false)
    expect(parseUploadRoots('/').ok).toBe(false)

    delete process.env[UPLOAD_ROOTS_ENV]
    const stageDir = join(stagingRoot, '0123456789abcdef0123456789abcdef')
    mkdirSync(stageDir, { recursive: true })
    const validFile = join(stageDir, 'report.pdf')
    writeFileSync(validFile, 'pdf-content')

    const outboundCalls: string[] = []
    setSchedulerForTests(
      new OutboundScheduler({
        refillRatePerSec: 100,
        burstCapacity: 20,
        fetchFn: async (input) => {
          outboundCalls.push(String(input))
          return new Response('{}', { status: 500 })
        }
      })
    )

    const res = await fetch(`http://127.0.0.1:${port}/internal/v1/files/upload-chat`, {
      method: 'POST',
      headers: { 'X-MailAgent-Local-Token': localToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: oneOnOneConvId, filePaths: [validFile] })
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as { ok: boolean; error: { code: string } }
    expect(body.ok).toBe(false)
    expect(body.error.code).toBe('INVALID_INPUT')
    expect(outboundCalls).toHaveLength(0)
  })

  it('rejects ../ traversal, sibling-prefix collision, and symlinks to sync_store.db, agent_config.db, .env, and <userData>/teams/', async () => {
    const stageDir = join(stagingRoot, 'abcdef0123456789abcdef0123456789')
    mkdirSync(stageDir, { recursive: true })

    const symlinkToSyncDb = join(stageDir, 'leak-sync.db')
    const symlinkToAgentDb = join(stageDir, 'leak-agent.db')
    const symlinkToEnv = join(stageDir, 'leak-env.txt')
    const symlinkToTeamsSession = join(stageDir, 'leak-session.enc')

    symlinkSync(join(dataDir, 'sync_store.db'), symlinkToSyncDb)
    symlinkSync(join(dataDir, 'agent_config.db'), symlinkToAgentDb)
    symlinkSync(join(rootTmp, '.env'), symlinkToEnv)
    symlinkSync(join(teamsUserDataDir, TEAMS_SESSION_STATE_FILENAME), symlinkToTeamsSession)

    const outboundCalls: string[] = []
    setSchedulerForTests(
      new OutboundScheduler({
        refillRatePerSec: 100,
        burstCapacity: 20,
        fetchFn: async (input) => {
          outboundCalls.push(String(input))
          return new Response('{}', { status: 500 })
        }
      })
    )

    const attacks: Array<{ label: string; path: string; expectedCodes: string[] }> = [
      {
        label: 'direct ../ traversal to sync_store.db',
        path: `${stagingRoot}/../sync_store.db`,
        expectedCodes: ['INVALID_INPUT', 'FORBIDDEN']
      },
      {
        label: 'nested ../ traversal to .env',
        path: `${stageDir}/../../.env`,
        expectedCodes: ['INVALID_INPUT', 'FORBIDDEN']
      },
      {
        label: 'sibling-prefix compose_staging_evil bypass',
        path: join(siblingEvilDir, 'secret.pdf'),
        expectedCodes: ['FORBIDDEN', 'INVALID_INPUT']
      },
      {
        label: 'direct sync_store.db path',
        path: join(dataDir, 'sync_store.db'),
        expectedCodes: ['FORBIDDEN', 'INVALID_INPUT']
      },
      {
        label: 'symlink escape to sync_store.db',
        path: symlinkToSyncDb,
        expectedCodes: ['FORBIDDEN']
      },
      {
        label: 'symlink escape to agent_config.db',
        path: symlinkToAgentDb,
        expectedCodes: ['FORBIDDEN']
      },
      {
        label: 'symlink escape to .env',
        path: symlinkToEnv,
        expectedCodes: ['FORBIDDEN']
      },
      {
        label: 'symlink escape to <userData>/teams/session-state.enc',
        path: symlinkToTeamsSession,
        expectedCodes: ['FORBIDDEN']
      }
    ]

    for (const attack of attacks) {
      const directResult = await openLocalUpload(attack.path)
      expect(directResult.ok, `${attack.label} should be rejected directly`).toBe(false)
      if (!directResult.ok) {
        expect(attack.expectedCodes, attack.label).toContain(directResult.error.code)
      }

      const res = await fetch(`http://127.0.0.1:${port}/internal/v1/files/upload-chat`, {
        method: 'POST',
        headers: { 'X-MailAgent-Local-Token': localToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: oneOnOneConvId, filePaths: [attack.path] })
      })
      expect([400, 403], `${attack.label} HTTP status`).toContain(res.status)
      const body = (await res.json()) as { ok: boolean; error: { code: string } }
      expect(body.ok).toBe(false)
      expect(attack.expectedCodes, attack.label).toContain(body.error.code)
    }

    expect(outboundCalls).toHaveLength(0)
  })

  it('uploads valid staged attachment to Microsoft Teams Chat Files and grants read access with sendInvitation=false', async () => {
    const stageId = '00112233445566778899aabbccddeeff'
    const stageDir = join(stagingRoot, stageId)
    mkdirSync(stageDir, { recursive: true })
    const stagedFile = join(stageDir, 'proposal.pdf')
    const fileContent = 'PDF-binary-staged-attachment-payload'
    writeFileSync(stagedFile, fileContent)

    const recorded: RecordedUploadRequest[] = []
    setSchedulerForTests(
      new OutboundScheduler({
        refillRatePerSec: 100,
        burstCapacity: 20,
        hostMinSpacingMs: { middleTier: 0, chatsvc: 0, substrate: 0, graph: 0, auth: 0 },
        fetchFn: async (input, init) => {
          const url = String(input)
          const method = init?.method ?? 'GET'
          const headers = (init?.headers ?? {}) as Record<string, string>
          const bodyText =
            typeof init?.body === 'string'
              ? init.body
              : init?.body instanceof Uint8Array
                ? Buffer.from(init.body).toString('utf8')
                : ''
          recorded.push({ url, method, headers, bodyText })

          if (method === 'PUT' && url.includes('/Microsoft%20Teams%20Chat%20Files/proposal.pdf:/content')) {
            return new Response(
              JSON.stringify({
                id: 'drive-item-777',
                webUrl: 'https://contoso-my.sharepoint.com/personal/alice/Documents/Microsoft%20Teams%20Chat%20Files/proposal.pdf'
              }),
              { status: 201, headers: { 'Content-Type': 'application/json' } }
            )
          }

          if (method === 'GET' && url.includes('/me/drive/items/drive-item-777')) {
            return new Response(
              JSON.stringify({
                id: 'drive-item-777',
                name: 'proposal.pdf',
                size: Buffer.byteLength(fileContent),
                webUrl:
                  'https://contoso-my.sharepoint.com/personal/alice/Documents/Microsoft%20Teams%20Chat%20Files/proposal.pdf',
                eTag: '"{12345678-1234-1234-1234-1234567890AB},1"',
                sharepointIds: {
                  listId: 'list-1',
                  listItemUniqueId: '12345678-1234-1234-1234-1234567890ab',
                  siteId: 'site-1',
                  siteUrl: 'https://contoso-my.sharepoint.com/personal/alice',
                  webId: 'web-1'
                }
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          }

          if (method === 'POST' && url.includes('/me/drive/items/drive-item-777/invite')) {
            return new Response(JSON.stringify({ value: [{ roles: ['read'] }] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            })
          }

          return new Response('unexpected', { status: 500 })
        }
      })
    )

    const res = await fetch(`http://127.0.0.1:${port}/internal/v1/files/upload-chat`, {
      method: 'POST',
      headers: { 'X-MailAgent-Local-Token': localToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversationId: oneOnOneConvId, filePaths: [stagedFile] })
    })

    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      ok: boolean
      data: {
        files: Array<Record<string, unknown>>
        uploaded: Array<{ path: string; name: string; size: number; webUrl: string; sharedWith: number }>
        warnings: string[]
      }
    }

    expect(body.ok).toBe(true)
    expect(body.data.warnings).toEqual([])
    expect(body.data.uploaded).toHaveLength(1)
    expect(body.data.uploaded[0]).toMatchObject({
      path: stagedFile,
      name: 'proposal.pdf',
      size: Buffer.byteLength(fileContent),
      sharedWith: 1
    })
    expect(body.data.files).toHaveLength(1)
    expect(body.data.files[0]).toMatchObject({
      '@type': 'http://schema.skype.com/File',
      fileName: 'proposal.pdf',
      id: '12345678-1234-1234-1234-1234567890ab'
    })

    expect(recorded).toHaveLength(3)
    expect(recorded[0].method).toBe('PUT')
    expect(recorded[0].bodyText).toBe(fileContent)

    expect(recorded[2].method).toBe('POST')
    expect(recorded[2].url).toBe('https://graph.microsoft.com/v1.0/me/drive/items/drive-item-777/invite')
    const invitePayload = JSON.parse(recorded[2].bodyText) as {
      recipients: Array<{ objectId: string }>
      requireSignIn: boolean
      sendInvitation: boolean
      roles: string[]
    }
    expect(invitePayload).toEqual({
      recipients: [{ objectId: PEER_OID }],
      requireSignIn: true,
      sendInvitation: false,
      roles: ['read']
    })
  })

  it('uploads an inline image to the media store and references it below the escaped text', async () => {
    const stageDir = join(stagingRoot, 'ffeeddccbbaa99887766554433221100')
    mkdirSync(stageDir, { recursive: true })
    const stagedFile = join(stageDir, 'shot.png')
    writeFileSync(stagedFile, 'png-bytes')

    const recorded: RecordedUploadRequest[] = []
    setSchedulerForTests(
      new OutboundScheduler({
        refillRatePerSec: 100,
        burstCapacity: 20,
        hostMinSpacingMs: { middleTier: 0, chatsvc: 0, substrate: 0, graph: 0, auth: 0 },
        fetchFn: async (input, init) => {
          const url = String(input)
          recorded.push({
            url,
            method: init?.method ?? 'GET',
            headers: (init?.headers ?? {}) as Record<string, string>,
            bodyText:
              init?.body instanceof Uint8Array
                ? Buffer.from(init.body).toString('utf8')
                : String(init?.body ?? '')
          })
          const payload = url.endsWith('/v1/objects/') ? { id: '0-cus-d1-abcdef' } : {}
          return new Response(JSON.stringify(payload), {
            status: 201,
            headers: { 'Content-Type': 'application/json' }
          })
        }
      })
    )
    const post = async (path: string, body: unknown): Promise<Response> =>
      fetch(`http://127.0.0.1:${port}${path}`, {
        method: 'POST',
        headers: { 'X-MailAgent-Local-Token': localToken, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      })

    const upload = await post('/internal/v1/files/upload-inline-image', {
      conversationId: oneOnOneConvId,
      filePath: stagedFile
    })
    const image = ((await upload.json()) as { data: { objectId: string; url: string } }).data
    expect(image).toMatchObject({
      objectId: '0-cus-d1-abcdef',
      url: 'https://us-api.asm.skype.com/v1/objects/0-cus-d1-abcdef/views/imgo'
    })
    expect(recorded.map((r) => `${r.method} ${r.url}`)).toEqual([
      'POST https://us-prod.asyncgw.teams.microsoft.com/v1/objects/',
      'PUT https://us-prod.asyncgw.teams.microsoft.com/v1/objects/0-cus-d1-abcdef/content/imgpsh'
    ])
    expect(JSON.parse(recorded[0].bodyText).permissions).toEqual({ [oneOnOneConvId]: ['read'] })
    expect(recorded[1].bodyText).toBe('png-bytes')

    const messagesPath = `/internal/v1/conversations/${encodeURIComponent(oneOnOneConvId)}/messages`
    const sent = await post(messagesPath, {
      clientMessageId: '1234567890',
      content: 'a < b',
      inlineImages: [image]
    })
    expect(sent.status).toBe(200)
    const message = JSON.parse(recorded[2].bodyText) as { content: string; messagetype: string }
    expect(message.messagetype).toBe('RichText/Html')
    expect(message.content).toMatch(/a &lt; b.*<img [^>]*itemtype="http:\/\/schema.skype.com\/AMSImage"/s)
    expect(message.content).toContain(`src="${image.url}"`)

    const forged = await post(messagesPath, {
      clientMessageId: '1234567891',
      content: 'x',
      inlineImages: [{ ...image, url: 'https://evil.example/v1/objects/0-cus-d1-abcdef/views/imgo' }]
    })
    expect(forged.status).toBe(400)
    expect(recorded).toHaveLength(3)
  })
})
