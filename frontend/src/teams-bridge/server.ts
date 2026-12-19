/**
 * Internal loopback HTTP server (`127.0.0.1:18790`) for the Node Teams Bridge.
 * Implements all Contract 1 §1.6 routes with X-MailAgent-Local-Token timing-safe auth,
 * Host header loopback verification, and JSON envelopes.
 */
import { timingSafeEqual } from 'node:crypto'
import * as http from 'node:http'

import {
  DEFAULT_TEAMS_BRIDGE_PORT,
  TEAMS_BRIDGE_HOST,
  type TeamsAuthScheme,
  type TeamsAuthStatusResponse,
  type TeamsBridgeHealth
} from '@shared/teamsBridgeContract'

import { prepareChatAttachments } from './api/chat-attachments'
import { getActivityFeedRaw } from './api/chatsvc-activity'
import { getConversationsRaw } from './api/chatsvc-conversations'
import {
  addGroupChatMembers,
  deleteMessage,
  editMessage,
  ensureOneOnOneThread,
  getConversationRaw,
  getRosterRaw,
  getSingleMessageRaw,
  getThreadMessagesRaw,
  sendMessage,
  type AddGroupChatMemberInput,
  type SendMessageMention
} from './api/chatsvc-messaging'
import { markAsRead } from './api/chatsvc-readstatus'
import { getCalendarView } from './api/calendar-api'
import { getFavoritesRaw, getMyTeamsAndChannels } from './api/csa-api'
import { downloadGraphFile } from './api/graph-files-api'
import { uploadInlineImage, type InlineImageRef } from './api/inline-images'
import { fetchMediaBytes, type MediaAuthMode } from './api/media-proxy'
import { fetchUserAvatar, resolveProfiles } from './api/profile-api'
import { searchMessages, searchPeople } from './api/substrate-api'
import { getTranscriptContent } from './api/transcript-api'
import {
  cleanupLegacyDir,
  getSessionGeneration,
  legacyDirExists,
  readPersistedBridgeConfig,
  readSessionState,
  writePersistedBridgeConfig
} from './auth/session-store'
import {
  extractGraphToken,
  extractSkypeSpacesTokenEntry,
  extractSubstrateToken,
  getAccountSummary,
  getCapabilities,
  getSkypeTokenExpiryMs
} from './auth/token-extractor'
import {
  applyBrowserSessionResult,
  computeInteractiveAuthExpiry,
  getAuthState,
  getNextProactiveRefreshAtMs,
  logoutSession,
  refreshCoreTokens,
  refreshGraphToken,
  syncAuthStateFromSession
} from './auth/token-refresh'
import { getPushStatus, reconcilePushChannel } from './push/push-channel'
import { createError, httpStatusForErrorCode, type BridgeError } from './types/errors'
import type { Result } from './types/result'
import type { PriorityLane } from './types/teams'
import { clearRegionCache } from './utils/auth-guards'
import { getScheduler } from './utils/http'
import * as log from './utils/logger'

export interface BridgeServerHooks {
  scheme?: TeamsAuthScheme
  requestInteractiveLogin?: () => Promise<Result<void, BridgeError>>
  requestClearBrowserProfile?: () => Promise<void>
}

let expectedLocalToken: string | null = null
let expectedStartupNonce: string | null = null
let activeHooks: BridgeServerHooks = {}

export function setBridgeLocalToken(token: string): void {
  expectedLocalToken = token.trim()
}

export function getBridgeLocalToken(): string | null {
  return expectedLocalToken
}

export function setBridgeStartupNonce(nonce: string | null): void {
  expectedStartupNonce = nonce ? nonce.trim() : null
}

export function getBridgeStartupNonce(): string | null {
  return expectedStartupNonce
}

export function setBridgeServerHooks(hooks: BridgeServerHooks): void {
  activeHooks = hooks
}

function isTimingSafeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8')
  const bufB = Buffer.from(b, 'utf8')
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

function isAllowedLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false
  const hostOnly = hostHeader.split(':')[0]?.toLowerCase()
  return hostOnly === '127.0.0.1' || hostOnly === 'localhost'
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  })
  res.end(body)
}

function sendOk(res: http.ServerResponse, data: unknown, status = 200): void {
  sendJson(res, status, { ok: true, data })
}

function sendErr(res: http.ServerResponse, error: BridgeError, statusOverride?: number): void {
  const status = statusOverride ?? httpStatusForErrorCode(error.code)
  sendJson(res, status, { ok: false, error })
}

function parsePriority(
  raw: string | null | undefined,
  fallback: PriorityLane
): PriorityLane {
  if (!raw) return fallback
  const lower = raw.toLowerCase()
  if (lower === 'p0' || lower === 'p0_interactive') return 'P0_INTERACTIVE'
  if (lower === 'p1' || lower === 'p1_delta') return 'P1_DELTA'
  if (lower === 'p2' || lower === 'p2_backfill') return 'P2_BACKFILL'
  return fallback
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let total = 0
  const maxBytes = 2 * 1024 * 1024
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) {
      throw Object.assign(new Error('Request body too large'), { statusCode: 413 })
    }
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim()
  if (!raw) return {}
  const parsed = JSON.parse(raw) as unknown
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Object.assign(new Error('Expected JSON object body'), { statusCode: 400 })
  }
  return parsed as Record<string, unknown>
}

export function buildHealthPayload(): TeamsBridgeHealth & { instanceNonce?: string } {
  syncAuthStateFromSession()
  const schedulerStatus = getScheduler().getStatus()
  const session = readSessionState()
  const expiry = computeInteractiveAuthExpiry(session)
  return {
    status: 'ok',
    ...(expectedStartupNonce ? { instanceNonce: expectedStartupNonce } : {}),
    authState: getAuthState(),
    syncPaused: schedulerStatus.syncPaused,
    sessionGeneration: getSessionGeneration(),
    circuitState: schedulerStatus.circuitState,
    circuitResetAtMs: schedulerStatus.circuitResetAtMs,
    account: getAccountSummary(session),
    lastRefreshAtMs: session?.lastCoreRefreshAtMs ?? null,
    nextProactiveRefreshAtMs: getNextProactiveRefreshAtMs(session),
    interactiveAuthAtMs: expiry.interactiveAuthAtMs,
    authExpiresAtMs: expiry.authExpiresAtMs,
    authDaysLeft: expiry.authDaysLeft,
    scheme: activeHooks.scheme ?? 'electron-partition',
    queueDepth: schedulerStatus.queueDepth
  }
}

export function buildAuthStatusPayload(): TeamsAuthStatusResponse {
  syncAuthStateFromSession()
  const session = readSessionState()
  const expiry = computeInteractiveAuthExpiry(session)
  return {
    hasSession: Boolean(session),
    authState: getAuthState(),
    capabilities: getCapabilities(session),
    legacyDirExists: legacyDirExists(),
    account: getAccountSummary(session),
    lastRefreshAtMs: session?.lastCoreRefreshAtMs ?? null,
    refreshTokenIssuedAtMs: session?.refreshTokenIssuedAtMs ?? null,
    nextProactiveRefreshAtMs: getNextProactiveRefreshAtMs(session),
    interactiveAuthAtMs: expiry.interactiveAuthAtMs,
    authExpiresAtMs: expiry.authExpiresAtMs,
    authDaysLeft: expiry.authDaysLeft,
    expiresAtMs: {
      skypeToken: session ? getSkypeTokenExpiryMs(session) : null,
      substrateToken: session ? (extractSubstrateToken(session)?.expiryMs ?? null) : null,
      skypeSpacesToken: session ? (extractSkypeSpacesTokenEntry(session)?.expiryMs ?? null) : null,
      graphToken: session ? (extractGraphToken(session)?.expiryMs ?? null) : null
    }
  }
}

export async function handleBridgeRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse
): Promise<void> {
  try {
    if (!isAllowedLoopbackHostHeader(req.headers.host)) {
      sendErr(
        res,
        createError('HOST_NOT_ALLOWED', 'Non-loopback Host header rejected', { retryable: false }),
        403
      )
      return
    }

    const tokenHeader = req.headers['x-mailagent-local-token']
    const providedToken = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader
    if (!expectedLocalToken || !providedToken || !isTimingSafeEqual(providedToken, expectedLocalToken)) {
      sendErr(
        res,
        createError('AUTH_REQUIRED', 'Missing or invalid X-MailAgent-Local-Token', {
          retryable: false
        }),
        401
      )
      return
    }

    const method = (req.method ?? 'GET').toUpperCase()
    const url = new URL(req.url ?? '/', `http://${TEAMS_BRIDGE_HOST}`)
    const pathname = url.pathname

    // Local control & status routes
    if (method === 'GET' && pathname === '/internal/v1/health') {
      sendOk(res, buildHealthPayload())
      return
    }

    if (method === 'POST' && pathname === '/internal/v1/sync/pause') {
      getScheduler().setSyncPaused(true)
      void reconcilePushChannel()
      await writePersistedBridgeConfig({ syncPaused: true }).catch(() => undefined)
      sendOk(res, buildHealthPayload())
      return
    }

    if (method === 'POST' && pathname === '/internal/v1/sync/resume') {
      getScheduler().setSyncPaused(false)
      void reconcilePushChannel()
      await writePersistedBridgeConfig({ syncPaused: false }).catch(() => undefined)
      sendOk(res, buildHealthPayload())
      return
    }

    if (method === 'GET' && pathname === '/internal/v1/push/status') {
      sendOk(res, getPushStatus())
      return
    }

    if (method === 'GET' && pathname === '/internal/v1/auth/status') {
      sendOk(res, buildAuthStatusPayload())
      return
    }

    if (method === 'POST' && pathname === '/internal/v1/auth/login') {
      if (!activeHooks.requestInteractiveLogin) {
        sendErr(
          res,
          createError('BROWSER_ERROR', 'Interactive login is only available under Electron supervisor')
        )
        return
      }
      const loginRes = await activeHooks.requestInteractiveLogin()
      if (!loginRes.ok) {
        sendErr(res, loginRes.error)
        return
      }
      sendOk(res, buildAuthStatusPayload())
      return
    }

    if (method === 'POST' && pathname === '/internal/v1/auth/refresh') {
      const body = await readJsonBody(req)
      const forceBrowser = body.forceBrowser === true
      const resource = body.resource === 'graph' ? 'graph' : 'core'
      if (resource === 'graph') {
        const gRes = await refreshGraphToken()
        if (!gRes.ok) {
          sendErr(res, gRes.error)
          return
        }
      } else {
        const cRes = await refreshCoreTokens({ forceBrowser })
        if (!cRes.ok) {
          sendErr(res, cRes.error)
          return
        }
      }
      sendOk(res, buildAuthStatusPayload())
      return
    }

    if (method === 'POST' && pathname === '/internal/v1/auth/logout') {
      const body = await readJsonBody(req).catch((): Record<string, unknown> => ({}))
      await logoutSession()
      clearRegionCache()
      if (body.skipBrowserClearIpc !== true && activeHooks.requestClearBrowserProfile) {
        await activeHooks.requestClearBrowserProfile()
      }
      sendOk(res, buildAuthStatusPayload())
      return
    }

    if (method === 'POST' && pathname === '/internal/v1/auth/cleanup-legacy') {
      const result = await cleanupLegacyDir()
      sendOk(res, result)
      return
    }

    // Conversations list
    if (method === 'GET' && pathname === '/internal/v1/conversations') {
      const limitRaw = url.searchParams.get('limit')
      const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined
      const page = url.searchParams.get('page') ?? undefined
      const priority = parsePriority(url.searchParams.get('priority'), 'P1_DELTA')
      const result = await getConversationsRaw({ limit, page, priority })
      if (!result.ok) {
        sendErr(res, result.error)
        return
      }
      sendOk(res, result.value)
      return
    }

    // Activity feed
    if (method === 'GET' && pathname === '/internal/v1/activity-feed') {
      const limitRaw = url.searchParams.get('limit')
      const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined
      const syncState = url.searchParams.get('syncState') ?? undefined
      const priority = parsePriority(url.searchParams.get('priority'), 'P1_DELTA')
      const result = await getActivityFeedRaw({ limit, syncState, priority })
      if (!result.ok) {
        sendErr(res, result.error)
        return
      }
      sendOk(res, result.value)
      return
    }

    // CSA teams & favorites
    if (method === 'GET' && pathname === '/internal/v1/csa/teams') {
      const priority = parsePriority(url.searchParams.get('priority'), 'P1_DELTA')
      const result = await getMyTeamsAndChannels(priority)
      if (!result.ok) {
        sendErr(res, result.error)
        return
      }
      sendOk(res, result.value)
      return
    }

    if (method === 'GET' && pathname === '/internal/v1/csa/favorites') {
      const priority = parsePriority(url.searchParams.get('priority'), 'P1_DELTA')
      const result = await getFavoritesRaw(priority)
      if (!result.ok) {
        sendErr(res, result.error)
        return
      }
      sendOk(res, result.value)
      return
    }

    // Profiles resolve
    if (method === 'POST' && pathname === '/internal/v1/profiles/resolve') {
      const body = await readJsonBody(req)
      if (!Array.isArray(body.mris) || body.mris.some((m) => typeof m !== 'string')) {
        sendErr(res, createError('INVALID_INPUT', 'mris must be an array of strings'))
        return
      }
      const priority = parsePriority(
        typeof body.priority === 'string' ? body.priority : undefined,
        'P2_BACKFILL'
      )
      const result = await resolveProfiles(body.mris as string[], priority)
      if (!result.ok) {
        sendErr(res, result.error)
        return
      }
      sendOk(res, result.value)
      return
    }

    // Server search fallback
    if (method === 'POST' && pathname === '/internal/v1/search/messages') {
      const body = await readJsonBody(req)
      const query = typeof body.query === 'string' ? body.query : ''
      const from = typeof body.from === 'number' ? body.from : undefined
      const size = typeof body.size === 'number' ? body.size : undefined
      const result = await searchMessages(query, { from, size })
      if (!result.ok) {
        sendErr(res, result.error)
        return
      }
      sendOk(res, result.value)
      return
    }

    // Substrate people search (for human group add-member UI)
    if (method === 'POST' && pathname === '/internal/v1/people/search') {
      const body = await readJsonBody(req)
      const query = typeof body.query === 'string' ? body.query : ''
      const limit = typeof body.limit === 'number' ? body.limit : undefined
      const priority = parsePriority(
        typeof body.priority === 'string' ? body.priority : undefined,
        'P0_INTERACTIVE'
      )
      const result = await searchPeople(query, { limit, priority })
      if (!result.ok) {
        sendErr(res, result.error)
        return
      }
      sendOk(res, result.value)
      return
    }

    // Calendar meetings
    if (method === 'GET' && pathname === '/internal/v1/calendar/meetings') {
      const startDate = url.searchParams.get('startDate') ?? undefined
      const endDate = url.searchParams.get('endDate') ?? undefined
      const limitRaw = url.searchParams.get('limit')
      const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined
      const priority = parsePriority(url.searchParams.get('priority'), 'P1_DELTA')
      const result = await getCalendarView({ startDate, endDate, limit, priority })
      if (!result.ok) {
        sendErr(res, result.error)
        return
      }
      sendOk(res, result.value)
      return
    }

    // Transcripts
    const transcriptMatch = /^\/internal\/v1\/transcripts\/([^/]+)$/.exec(pathname)
    if (method === 'GET' && transcriptMatch) {
      const threadId = decodeURIComponent(transcriptMatch[1])
      const meetingDate = url.searchParams.get('meetingDate') ?? undefined
      const priority = parsePriority(url.searchParams.get('priority'), 'P0_INTERACTIVE')
      const result = await getTranscriptContent(threadId, { meetingDate, priority })
      if (!result.ok) {
        sendErr(res, result.error)
        return
      }
      sendOk(res, result.value)
      return
    }

    // User avatar fetch (binary image)
    if (method === 'GET' && pathname === '/internal/v1/avatars/user') {
      const mri = url.searchParams.get('mri') ?? ''
      const email = url.searchParams.get('email') ?? undefined
      const displayName = url.searchParams.get('displayName') ?? undefined
      const priority = parsePriority(url.searchParams.get('priority'), 'P1_DELTA')
      if (!mri) {
        sendErr(res, createError('INVALID_INPUT', 'mri query parameter is required'))
        return
      }
      const result = await fetchUserAvatar({ mri, email, displayName, priority })
      if (!result.ok) {
        sendErr(res, result.error)
        return
      }
      res.writeHead(200, {
        'Content-Type': result.value.contentType,
        'Content-Length': String(result.value.body.length),
        'Cache-Control': 'no-store'
      })
      res.end(result.value.body)
      return
    }

    // Media fetch (binary stream)
    if (method === 'GET' && pathname === '/internal/v1/media/fetch') {
      const targetUrl = url.searchParams.get('url') ?? ''
      const authMode = (url.searchParams.get('authMode') ?? 'skypetoken') as MediaAuthMode
      if (!targetUrl) {
        sendErr(res, createError('INVALID_INPUT', 'url query parameter is required'))
        return
      }
      const result = await fetchMediaBytes(targetUrl, authMode)
      if (!result.ok) {
        sendErr(res, result.error)
        return
      }
      res.writeHead(200, {
        'Content-Type': result.value.contentType,
        'Content-Length': String(result.value.body.length),
        'Cache-Control': 'no-store'
      })
      res.end(result.value.body)
      return
    }

    // File upload for chat
    if (method === 'POST' && pathname === '/internal/v1/files/upload-chat') {
      const body = await readJsonBody(req)
      const conversationId = typeof body.conversationId === 'string' ? body.conversationId : ''
      const filePaths = Array.isArray(body.filePaths)
        ? body.filePaths.filter((p): p is string => typeof p === 'string')
        : typeof body.filePath === 'string'
          ? [body.filePath]
          : []
      if (!conversationId || filePaths.length === 0) {
        sendErr(res, createError('INVALID_INPUT', 'conversationId and filePath(s) are required'))
        return
      }
      const expectedGen =
        typeof body.expectedSessionGeneration === 'number' &&
        Number.isFinite(body.expectedSessionGeneration)
          ? Math.trunc(body.expectedSessionGeneration)
          : undefined
      const result = await prepareChatAttachments(conversationId, filePaths, {
        expectedUserMri:
          typeof body.expectedUserMri === 'string' ? body.expectedUserMri : undefined,
        expectedTenantId:
          typeof body.expectedTenantId === 'string' ? body.expectedTenantId : undefined,
        expectedSessionGeneration: expectedGen
      })
      if (!result.ok) {
        sendErr(res, result.error)
        return
      }
      sendOk(res, result.value)
      return
    }

    // Inline image upload (Teams media store)
    if (method === 'POST' && pathname === '/internal/v1/files/upload-inline-image') {
      const body = await readJsonBody(req)
      const conversationId = typeof body.conversationId === 'string' ? body.conversationId : ''
      const filePath = typeof body.filePath === 'string' ? body.filePath : ''
      if (!conversationId || !filePath) {
        sendErr(res, createError('INVALID_INPUT', 'conversationId and filePath are required'))
        return
      }
      const result = await uploadInlineImage(conversationId, filePath, {
        expectedUserMri: typeof body.expectedUserMri === 'string' ? body.expectedUserMri : undefined,
        expectedTenantId:
          typeof body.expectedTenantId === 'string' ? body.expectedTenantId : undefined,
        expectedSessionGeneration:
          typeof body.expectedSessionGeneration === 'number' &&
          Number.isFinite(body.expectedSessionGeneration)
            ? Math.trunc(body.expectedSessionGeneration)
            : undefined
      })
      if (!result.ok) {
        sendErr(res, result.error)
        return
      }
      sendOk(res, result.value)
      return
    }

    // Graph / SharePoint file download (binary stream, P2 default, overrideable to P0)
    if (method === 'POST' && pathname === '/internal/v1/files/download') {
      const body = await readJsonBody(req)
      const shareUrl =
        typeof body.shareUrl === 'string' && body.shareUrl.trim() ? body.shareUrl.trim() : undefined
      const siteId =
        typeof body.siteId === 'string' && body.siteId.trim() ? body.siteId.trim() : undefined
      const driveId =
        typeof body.driveId === 'string' && body.driveId.trim() ? body.driveId.trim() : undefined
      const itemId =
        typeof body.itemId === 'string' && body.itemId.trim() ? body.itemId.trim() : undefined

      let maxBytes: number | undefined
      if (body.maxBytes !== undefined) {
        if (typeof body.maxBytes !== 'number' || !Number.isFinite(body.maxBytes) || body.maxBytes <= 0) {
          sendErr(res, createError('INVALID_INPUT', 'maxBytes must be a positive number'), 400)
          return
        }
        maxBytes = body.maxBytes
      }

      let priority: PriorityLane = 'P2_BACKFILL'
      if (body.priority !== undefined) {
        if (typeof body.priority !== 'string') {
          sendErr(res, createError('INVALID_INPUT', 'priority must be p0 or p2'), 400)
          return
        }
        const lower = body.priority.toLowerCase()
        if (lower === 'p0' || lower === 'p0_interactive') priority = 'P0_INTERACTIVE'
        else if (lower === 'p2' || lower === 'p2_backfill') priority = 'P2_BACKFILL'
        else if (lower === 'p1' || lower === 'p1_delta') priority = 'P1_DELTA'
        else {
          sendErr(res, createError('INVALID_INPUT', 'priority must be p0 or p2'), 400)
          return
        }
      }

      const result = await downloadGraphFile({
        shareUrl,
        siteId,
        driveId,
        itemId,
        maxBytes,
        priority
      })
      if (!result.ok) {
        const { httpStatus, ...cleanErr } = result.error
        sendErr(res, cleanErr, httpStatus)
        return
      }
      res.writeHead(200, {
        'Content-Type': result.value.contentType,
        'Content-Length': String(result.value.size),
        'X-File-Size': String(result.value.size),
        'Cache-Control': 'no-store'
      })
      res.end(result.value.body)
      return
    }

    // Conversation-scoped routes
    const convSingleMsgMatch =
      /^\/internal\/v1\/conversations\/([^/]+)\/messages\/([^/]+)$/.exec(pathname)
    if (convSingleMsgMatch) {
      const conversationId = decodeURIComponent(convSingleMsgMatch[1])
      const messageId = decodeURIComponent(convSingleMsgMatch[2])

      if (method === 'GET') {
        const priority = parsePriority(url.searchParams.get('priority'), 'P0_INTERACTIVE')
        const result = await getSingleMessageRaw(conversationId, messageId, priority)
        if (!result.ok) {
          sendErr(res, result.error)
          return
        }
        sendOk(res, result.value)
        return
      }

      if (method === 'PUT') {
        const body = await readJsonBody(req)
        const content = typeof body.content === 'string' ? body.content : ''
        const contentType =
          body.contentType === 'text' ||
          body.contentType === 'html' ||
          body.contentType === 'auto' ||
          body.contentType === 'markdown'
            ? body.contentType
            : 'markdown'
        const mentions = Array.isArray(body.mentions)
          ? (body.mentions as SendMessageMention[])
          : undefined
        const result = await editMessage(conversationId, messageId, content, contentType, mentions)
        if (!result.ok) {
          sendErr(res, result.error)
          return
        }
        sendOk(res, result.value)
        return
      }

      if (method === 'DELETE') {
        const result = await deleteMessage(conversationId, messageId)
        if (!result.ok) {
          sendErr(res, result.error)
          return
        }
        sendOk(res, result.value)
        return
      }
    }

    const convMessagesMatch = /^\/internal\/v1\/conversations\/([^/]+)\/messages$/.exec(pathname)
    if (convMessagesMatch) {
      const conversationId = decodeURIComponent(convMessagesMatch[1])

      if (method === 'GET') {
        const limitRaw = url.searchParams.get('limit')
        const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined
        const startTime = url.searchParams.get('startTime') ?? undefined
        const cursor = url.searchParams.get('cursor') ?? undefined
        const syncState = url.searchParams.get('syncState') ?? undefined
        const replyToMessageId = url.searchParams.get('replyToMessageId') ?? undefined
        const priority = parsePriority(url.searchParams.get('priority'), 'P1_DELTA')
        const result = await getThreadMessagesRaw(conversationId, {
          limit,
          startTime,
          cursor,
          syncState,
          replyToMessageId,
          priority
        })
        if (!result.ok) {
          sendErr(res, result.error)
          return
        }
        sendOk(res, result.value)
        return
      }

      if (method === 'POST') {
        const body = await readJsonBody(req)
        const clientMessageId =
          typeof body.clientMessageId === 'string' ? body.clientMessageId : ''
        const content = typeof body.content === 'string' ? body.content : ''
        const contentType =
          body.contentType === 'text' ||
          body.contentType === 'html' ||
          body.contentType === 'auto' ||
          body.contentType === 'markdown'
            ? body.contentType
            : 'markdown'
        const parseIdField = (val: unknown): string | undefined => {
          if (typeof val === 'string') {
            const trimmed = val.trim()
            return trimmed || undefined
          }
          if (typeof val === 'number' && Number.isFinite(val)) {
            return String(Math.trunc(val))
          }
          return undefined
        }
        const rawSentAtMs = body.quotedSentAtMs
        const quotedSentAtMs =
          typeof rawSentAtMs === 'number' && Number.isFinite(rawSentAtMs)
            ? rawSentAtMs
            : typeof rawSentAtMs === 'string' && /^\d+$/.test(rawSentAtMs.trim())
              ? Number(rawSentAtMs.trim())
              : undefined
        const result = await sendMessage(conversationId, content, {
          clientMessageId,
          contentType,
          replyToMessageId: parseIdField(body.replyToMessageId),
          quotedMessageId: parseIdField(body.quotedMessageId),
          quotedPreview:
            typeof body.quotedPreview === 'string' ? body.quotedPreview : undefined,
          quotedSenderName:
            typeof body.quotedSenderName === 'string' ? body.quotedSenderName : undefined,
          quotedSenderMri:
            typeof body.quotedSenderMri === 'string' ? body.quotedSenderMri : undefined,
          quotedSentAtMs,
          quotedTimestampLabel:
            typeof body.quotedTimestampLabel === 'string' ? body.quotedTimestampLabel : undefined,
          quoteContext:
            body.quoteContext && typeof body.quoteContext === 'object'
              ? (body.quoteContext as {
                  senderMri?: string
                  senderName?: string
                  previewText?: string
                  timestampLabel?: string
                  sentAtMs?: number
                })
              : undefined,
          subject: typeof body.subject === 'string' ? body.subject : undefined,
          inlineImages: Array.isArray(body.inlineImages)
            ? body.inlineImages.filter(
                (item): item is InlineImageRef =>
                  Boolean(item) &&
                  typeof item === 'object' &&
                  typeof (item as InlineImageRef).objectId === 'string' &&
                  typeof (item as InlineImageRef).url === 'string'
              )
            : undefined,
          mentions: Array.isArray(body.mentions)
            ? (body.mentions as SendMessageMention[])
            : undefined,
          files: Array.isArray(body.files)
            ? (body.files as Array<Record<string, unknown>>)
            : undefined,
          strictMentions: true,
          expectedUserMri:
            typeof body.expectedUserMri === 'string' ? body.expectedUserMri : undefined,
          expectedTenantId:
            typeof body.expectedTenantId === 'string' ? body.expectedTenantId : undefined,
          expectedSessionGeneration:
            typeof body.expectedSessionGeneration === 'number' &&
            Number.isFinite(body.expectedSessionGeneration)
              ? Math.trunc(body.expectedSessionGeneration)
              : undefined
        })
        if (!result.ok) {
          sendErr(res, result.error)
          return
        }
        sendOk(res, result.value)
        return
      }
    }

    const convRosterMatch = /^\/internal\/v1\/conversations\/([^/]+)\/roster$/.exec(pathname)
    if (method === 'GET' && convRosterMatch) {
      const conversationId = decodeURIComponent(convRosterMatch[1])
      const priority = parsePriority(url.searchParams.get('priority'), 'P1_DELTA')
      const result = await getRosterRaw(conversationId, priority)
      if (!result.ok) {
        sendErr(res, result.error)
        return
      }
      sendOk(res, result.value)
      return
    }

    const convMembersMatch = /^\/internal\/v1\/conversations\/([^/]+)\/members$/.exec(pathname)
    if (method === 'POST' && convMembersMatch) {
      const conversationId = decodeURIComponent(convMembersMatch[1])
      const body = await readJsonBody(req)
      const members = Array.isArray(body.members)
        ? (body.members as AddGroupChatMemberInput[])
        : []
      const result = await addGroupChatMembers(conversationId, members, {
        expectedUserMri:
          typeof body.expectedUserMri === 'string' ? body.expectedUserMri : undefined,
        expectedTenantId:
          typeof body.expectedTenantId === 'string' ? body.expectedTenantId : undefined,
        expectedSessionGeneration:
          typeof body.expectedSessionGeneration === 'number' &&
          Number.isFinite(body.expectedSessionGeneration)
            ? Math.trunc(body.expectedSessionGeneration)
            : undefined
      })
      if (!result.ok) {
        sendErr(res, result.error)
        return
      }
      sendOk(res, result.value)
      return
    }

    const convEnsureMatch =
      /^\/internal\/v1\/conversations\/([^/]+)\/ensure-one-on-one$/.exec(pathname)
    if (method === 'POST' && convEnsureMatch) {
      const conversationId = decodeURIComponent(convEnsureMatch[1])
      const result = await ensureOneOnOneThread(conversationId)
      if (!result.ok) {
        sendErr(res, result.error)
        return
      }
      sendOk(res, result.value)
      return
    }

    const convReadHorizonMatch =
      /^\/internal\/v1\/conversations\/([^/]+)\/read-horizon$/.exec(pathname)
    if (method === 'PUT' && convReadHorizonMatch) {
      const conversationId = decodeURIComponent(convReadHorizonMatch[1])
      const body = await readJsonBody(req)
      const messageId = typeof body.messageId === 'string' ? body.messageId : ''
      if (!messageId) {
        sendErr(res, createError('INVALID_INPUT', 'messageId is required'))
        return
      }
      const result = await markAsRead(conversationId, messageId)
      if (!result.ok) {
        sendErr(res, result.error)
        return
      }
      sendOk(res, result.value)
      return
    }

    const convMetaMatch = /^\/internal\/v1\/conversations\/([^/]+)$/.exec(pathname)
    if (method === 'GET' && convMetaMatch) {
      const conversationId = decodeURIComponent(convMetaMatch[1])
      const priority = parsePriority(url.searchParams.get('priority'), 'P1_DELTA')
      const result = await getConversationRaw(conversationId, priority)
      if (!result.ok) {
        sendErr(res, result.error)
        return
      }
      sendOk(res, result.value)
      return
    }

    sendErr(res, createError('NOT_FOUND', `Unknown route: ${method} ${pathname}`), 404)
  } catch (error) {
    const status =
      error && typeof error === 'object' && 'statusCode' in error
        ? Number((error as { statusCode: number }).statusCode)
        : 500
    const bridgeErr =
      error && typeof error === 'object' && 'bridgeError' in error
        ? (error as { bridgeError: BridgeError }).bridgeError
        : createError(
            status === 400 ? 'INVALID_INPUT' : 'UPSTREAM_ERROR',
            error instanceof Error ? error.message : String(error),
            { retryable: false }
          )
    sendErr(res, bridgeErr, status)
  }
}

export function createBridgeServer(hooks: BridgeServerHooks = {}): http.Server {
  setBridgeServerHooks(hooks)
  getScheduler().setUnauthorizedRefreshHandler(() => refreshCoreTokens())
  const persisted = readPersistedBridgeConfig()
  if (persisted.syncPaused !== undefined) {
    getScheduler().setSyncPaused(persisted.syncPaused)
  }
  return http.createServer((req, res) => {
    void handleBridgeRequest(req, res)
  })
}

export async function startBridgeServer(opts: {
  port?: number
  startupNonce?: string
  hooks?: BridgeServerHooks
} = {}): Promise<{ server: http.Server; port: number }> {
  if (opts.startupNonce !== undefined) {
    setBridgeStartupNonce(opts.startupNonce)
  }
  const rawPort = opts.port ?? Number(process.env.TEAMS_BRIDGE_PORT ?? DEFAULT_TEAMS_BRIDGE_PORT)
  const port = Number.isFinite(rawPort) && rawPort >= 0 ? rawPort : DEFAULT_TEAMS_BRIDGE_PORT
  const server = createBridgeServer(opts.hooks)

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, TEAMS_BRIDGE_HOST, () => {
      server.removeListener('error', reject)
      resolve()
    })
  })

  const addr = server.address()
  const actualPort = typeof addr === 'object' && addr ? addr.port : port
  log.info('server', `Teams Bridge listening on http://${TEAMS_BRIDGE_HOST}:${actualPort}`)
  return { server, port: actualPort }
}

export { applyBrowserSessionResult }
