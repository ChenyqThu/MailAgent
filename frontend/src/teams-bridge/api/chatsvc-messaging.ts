/**
 * Chat Service API - Messaging operations (P0 #5, #6, #8).
 *
 * Key invariants:
 * - Raw passthrough on read endpoints (content, properties, messagetype, version,
 *   timestamps, clientmessageid, rootMessageId, skypeeditedid, deleted tombstones with
 *   properties.deletetime, and system/call messages).
 * - Normalizes URL-form `from` into `fromNormalized` without mutating raw `from`.
 * - Rewrites `_metadata.syncState` host to active `teamsBaseUrl` and enforces
 *   `view=msnp24Equivalent|supportsMessageProperties` (M0 S2).
 * - `sendMessage` requires caller-supplied numeric `clientMessageId` and performs
 *   ZERO automatic retries (M0 S3).
 */
import { getUserDisplayName } from '../auth/token-extractor'
import { MRI_ORGID_PREFIX } from '../constants'
import type { ChatsvcMessagesResponse } from '../types/api-responses'
import { createError, type BridgeError } from '../types/errors'
import { err, ok, type Result } from '../types/result'
import type { PriorityLane, RawChatsvcMessage } from '../types/teams'
import { CHATSVC_API, getMessagingHeaders, getSkypeAuthHeaders } from '../utils/api-config'
import {
  assertOutboundSessionMatch,
  requireMessageAuthWithConfig,
  type ExpectedOutboundSession
} from '../utils/auth-guards'
import { httpRequest } from '../utils/http'
import { extractObjectId, normalizeMri } from '../utils/parsers-identifiers'
import { escapeHtmlChars, sanitizeLinkUrl } from '../utils/parsers-html'
import {
  buildQuotedReplyHtml,
  hasMarkdownFormatting,
  markdownToTeamsHtml
} from '../utils/parsers-markdown'
import { buildInlineImagesHtml, type InlineImageRef } from './inline-images'

const REQUIRED_VIEW = 'msnp24Equivalent|supportsMessageProperties'

function isTagMention(mri: string): boolean {
  return mri.startsWith('tag:')
}

function getActualMri(mri: string): string {
  return isTagMention(mri) ? mri.substring(4) : mri
}

/**
 * Rewrites `_metadata.syncState` URL to active `teamsBaseUrl` and enforces
 * `view=msnp24Equivalent|supportsMessageProperties` (M0 S2).
 */
export function rewriteSyncStateUrl(
  rawSyncState: string | undefined,
  teamsBaseUrl: string
): string | undefined {
  if (!rawSyncState || typeof rawSyncState !== 'string') return undefined
  try {
    const base = new URL(teamsBaseUrl)
    const parsed = new URL(rawSyncState, teamsBaseUrl)
    parsed.protocol = base.protocol
    parsed.host = base.host
    parsed.searchParams.delete('view')
    const restParams = parsed.searchParams.toString()
    const basePart = `${parsed.origin}${parsed.pathname}`
    return restParams
      ? `${basePart}?view=${REQUIRED_VIEW}&${restParams}`
      : `${basePart}?view=${REQUIRED_VIEW}`
  } catch {
    return rawSyncState
  }
}

/**
 * Adds `fromNormalized` (bare lowercase MRI) without mutating raw `from` (P0 #5, #6).
 */
export function annotateRawMessage<T extends RawChatsvcMessage>(msg: T): T {
  if (typeof msg.from === 'string' && msg.from) {
    return {
      ...msg,
      fromNormalized: normalizeMri(msg.from)
    }
  }
  return msg
}

export function buildThreadMessagesUrl(
  baseUrl: string,
  options: { limit: number; startTime?: string | number; cursor?: string; syncState?: string }
): string {
  const params = new URLSearchParams(options.cursor ?? '')
  params.delete('view')

  if (options.syncState) {
    // Support both raw syncState token and full syncState URL
    if (options.syncState.includes('://') || options.syncState.includes('syncState=')) {
      try {
        const parsed = new URL(options.syncState, 'https://teams.microsoft.com')
        for (const [k, v] of parsed.searchParams.entries()) {
          if (k !== 'view' && k !== 'pageSize') {
            params.set(k, v)
          }
        }
      } catch {
        params.set('syncState', options.syncState)
      }
    } else {
      params.set('syncState', options.syncState)
    }
  }

  params.set('pageSize', String(options.limit))
  if (!options.cursor && !options.syncState && options.startTime !== undefined) {
    params.set('startTime', String(options.startTime))
  }
  const qs = params.toString()
  return qs
    ? `${baseUrl}?view=${REQUIRED_VIEW}&${qs}`
    : `${baseUrl}?view=${REQUIRED_VIEW}`
}

export function cursorFromBackwardLink(backwardLink?: string): string | undefined {
  if (!backwardLink) return undefined
  try {
    const params = new URL(backwardLink).searchParams
    params.delete('view')
    params.delete('pageSize')
    return params.toString() || undefined
  } catch {
    return undefined
  }
}

export async function getThreadMessagesRaw(
  conversationId: string,
  options: {
    limit?: number
    startTime?: string | number
    cursor?: string
    syncState?: string
    replyToMessageId?: string
    priority?: PriorityLane
  } = {}
): Promise<
  Result<
    {
      conversationId: string
      messages: RawChatsvcMessage[]
      _metadata: {
        backwardLink?: string
        syncState?: string
      }
      olderCursor?: string
    },
    BridgeError
  >
> {
  const authResult = requireMessageAuthWithConfig()
  if (!authResult.ok) return authResult
  const { region, baseUrl } = authResult.value
  const limit = Math.min(200, Math.max(1, options.limit ?? 50))
  const endpoint = CHATSVC_API.messages(region, conversationId, options.replyToMessageId, baseUrl)
  const url = buildThreadMessagesUrl(endpoint, {
    limit,
    startTime: options.startTime,
    cursor: options.cursor,
    syncState: options.syncState
  })

  const buildHeaders = (): Record<string, string> => {
    const fresh = requireMessageAuthWithConfig()
    if (!fresh.ok) return getSkypeAuthHeaders('', '', baseUrl)
    return getSkypeAuthHeaders(fresh.value.auth.skypeToken, fresh.value.auth.authToken, baseUrl)
  }

  const response = await httpRequest<ChatsvcMessagesResponse>(url, {
    method: 'GET',
    priority: options.priority ?? 'P1_DELTA',
    headers: buildHeaders(),
    rebuildHeaders: buildHeaders
  })
  if (!response.ok) return response

  if (!response.value.data || !Array.isArray(response.value.data.messages)) {
    return err(createError('UPSTREAM_ERROR', 'Invalid messages payload from Teams'))
  }
  const rawMessages = response.value.data.messages.map((m) => annotateRawMessage(m))
  const meta = response.value.data?._metadata ?? {}
  const rewrittenSyncState = rewriteSyncStateUrl(
    typeof meta.syncState === 'string' ? meta.syncState : undefined,
    baseUrl
  )
  const backwardLink = typeof meta.backwardLink === 'string' ? meta.backwardLink : undefined

  return ok({
    conversationId,
    messages: rawMessages,
    _metadata: {
      backwardLink,
      syncState: rewrittenSyncState
    },
    olderCursor: cursorFromBackwardLink(backwardLink)
  })
}

export async function getSingleMessageRaw(
  conversationId: string,
  messageId: string,
  priority: PriorityLane = 'P0_INTERACTIVE'
): Promise<Result<RawChatsvcMessage, BridgeError>> {
  const authResult = requireMessageAuthWithConfig()
  if (!authResult.ok) return authResult
  const { region, baseUrl } = authResult.value
  const url = CHATSVC_API.singleMessage(region, conversationId, messageId, baseUrl)

  const buildHeaders = (): Record<string, string> => {
    const fresh = requireMessageAuthWithConfig()
    if (!fresh.ok) return getSkypeAuthHeaders('', '', baseUrl)
    return getSkypeAuthHeaders(fresh.value.auth.skypeToken, fresh.value.auth.authToken, baseUrl)
  }

  const response = await httpRequest<RawChatsvcMessage>(url, {
    method: 'GET',
    priority,
    headers: buildHeaders(),
    rebuildHeaders: buildHeaders
  })
  if (!response.ok) return response

  return ok(annotateRawMessage(response.value.data))
}

export async function getConversationRaw(
  conversationId: string,
  priority: PriorityLane = 'P1_DELTA'
): Promise<Result<Record<string, unknown>, BridgeError>> {
  const authResult = requireMessageAuthWithConfig()
  if (!authResult.ok) return authResult
  const { region, baseUrl } = authResult.value
  const url = `${CHATSVC_API.conversation(region, conversationId, baseUrl)}?view=msnp24Equivalent`

  const buildHeaders = (): Record<string, string> => {
    const fresh = requireMessageAuthWithConfig()
    if (!fresh.ok) return getSkypeAuthHeaders('', '', baseUrl)
    return getSkypeAuthHeaders(fresh.value.auth.skypeToken, fresh.value.auth.authToken, baseUrl)
  }

  const response = await httpRequest<Record<string, unknown>>(url, {
    method: 'GET',
    priority,
    headers: buildHeaders(),
    rebuildHeaders: buildHeaders
  })
  if (!response.ok) return response
  return ok(response.value.data)
}

export function isChannelThread(productType?: string, threadType?: string): boolean {
  if (productType) return productType.includes('Channel') || productType === 'TeamsTeam'
  return threadType === 'topic' || threadType === 'space'
}

export async function getRosterRaw(
  conversationId: string,
  priority: PriorityLane = 'P1_DELTA'
): Promise<
  Result<
    {
      members: Array<{
        id: string
        rawId: string
        mri?: string
        role?: string
        friendlyName?: string
        email?: string
        tenantId?: string
        userType?: string
        isGuest?: boolean
        isExternal?: boolean
      }>
      isChannel: boolean
      threadType?: string
      productThreadType?: string
    },
    BridgeError
  >
> {
  const authResult = requireMessageAuthWithConfig()
  if (!authResult.ok) return authResult
  const { region, baseUrl } = authResult.value
  const url = CHATSVC_API.thread(region, conversationId, baseUrl)

  const buildHeaders = (): Record<string, string> => {
    const fresh = requireMessageAuthWithConfig()
    if (!fresh.ok) return getSkypeAuthHeaders('', '', baseUrl)
    return getSkypeAuthHeaders(fresh.value.auth.skypeToken, fresh.value.auth.authToken, baseUrl)
  }

  const response = await httpRequest<{
    members?: Array<{
      id?: string
      mri?: string
      role?: string
      friendlyName?: string
      displayName?: string
      email?: string
      userPrincipalName?: string
      tenantId?: string
      tenantid?: string
      userType?: string
      type?: string
      isGuest?: boolean | string
      isExternal?: boolean | string
    }>
    properties?: { productThreadType?: string; threadType?: string }
  }>(url, {
    method: 'GET',
    priority,
    headers: buildHeaders(),
    rebuildHeaders: buildHeaders
  })
  if (!response.ok) return response

  const data = response.value.data
  if (!data || !Array.isArray(data.members)) {
    return err(createError('UPSTREAM_ERROR', 'Invalid thread roster payload from Teams'))
  }

  const members = data.members
    .filter((m) => typeof m.id === 'string' && m.id.trim().length > 0)
    .map((m) => {
      const normalizedId = normalizeMri(m.id!)
      const tenantIdRaw = typeof m.tenantId === 'string' ? m.tenantId : m.tenantid
      const emailRaw = typeof m.email === 'string' ? m.email : m.userPrincipalName
      const friendlyRaw = typeof m.friendlyName === 'string' ? m.friendlyName : m.displayName
      const userTypeRaw = typeof m.userType === 'string' ? m.userType : m.type
      const isGuestVal =
        typeof m.isGuest === 'boolean'
          ? m.isGuest
          : typeof m.isGuest === 'string'
            ? m.isGuest.toLowerCase() === 'true'
            : undefined
      const isExternalVal =
        typeof m.isExternal === 'boolean'
          ? m.isExternal
          : typeof m.isExternal === 'string'
            ? m.isExternal.toLowerCase() === 'true'
            : undefined
      return {
        id: normalizedId,
        rawId: m.id!,
        mri: typeof m.mri === 'string' ? normalizeMri(m.mri) : normalizedId,
        ...(typeof m.role === 'string' ? { role: m.role } : {}),
        ...(typeof friendlyRaw === 'string' ? { friendlyName: friendlyRaw } : {}),
        ...(typeof emailRaw === 'string' && emailRaw.trim() ? { email: emailRaw.trim() } : {}),
        ...(typeof tenantIdRaw === 'string' && tenantIdRaw.trim()
          ? { tenantId: tenantIdRaw.trim() }
          : {}),
        ...(typeof userTypeRaw === 'string' && userTypeRaw.trim()
          ? { userType: userTypeRaw.trim() }
          : {}),
        ...(isGuestVal !== undefined ? { isGuest: isGuestVal } : {}),
        ...(isExternalVal !== undefined ? { isExternal: isExternalVal } : {})
      }
    })

  const threadType = data.properties?.threadType
  const productThreadType = data.properties?.productThreadType
  return ok({
    members,
    isChannel: isChannelThread(productThreadType, threadType?.toLowerCase()),
    threadType,
    productThreadType
  })
}

export interface SendMessageMention {
  mri: string
  displayName: string
  mentionType?: string
}

export interface SendMessageOptions {
  clientMessageId: string
  contentType?: 'markdown' | 'text' | 'html' | 'auto'
  replyToMessageId?: string
  quotedMessageId?: string
  quotedPreview?: string
  quotedSenderName?: string
  quotedSenderMri?: string
  quotedSentAtMs?: number
  quotedTimestampLabel?: string
  quoteContext?: {
    senderMri?: string
    senderName?: string
    previewText?: string
    timestampLabel?: string
    sentAtMs?: number
  }
  subject?: string
  mentions?: SendMessageMention[]
  files?: Array<Record<string, unknown>>
  /** Uploaded with `uploadInlineImage`; shown below the text, in order. */
  inlineImages?: InlineImageRef[]
  strictMentions?: boolean
  expectedUserMri?: string
  expectedTenantId?: string
  expectedSessionGeneration?: number
}

export function buildMentionHtml(displayName: string, itemId: number, mri: string): string {
  const spanHtml = `<span itemtype="http://schema.skype.com/Mention" itemscope itemid="${itemId}">${escapeHtmlChars(displayName)}</span>`
  if (isTagMention(mri)) return spanHtml
  return `<readonly class="skipProofing" itemtype="http://schema.skype.com/Mention" contenteditable="false" spellcheck="false">${spanHtml}</readonly>`
}

export function buildMentionsProperty(mentions: SendMessageMention[]): string {
  const mentionObjects = mentions.map((mention, index) => ({
    '@type': 'http://schema.skype.com/Mention',
    itemid: String(index),
    mri: getActualMri(mention.mri),
    mentionType: mention.mentionType ?? (isTagMention(mention.mri) ? 'tag' : 'person'),
    displayName: mention.displayName
  }))
  return JSON.stringify(mentionObjects)
}

export function parseContentWithMentionsAndLinks(content: string): {
  html: string
  mentions: SendMessageMention[]
} {
  const mentionPattern = /@\[([^\]]+)\]\(([^)]+)\)/g
  const linkPattern = /(?<!@)\[([^\]]+)\]\((https?:\/\/[^)\s]+|mailto:[^)\s]+)\)/g

  const findAll = (
    pattern: RegExp,
    type: 'mention' | 'link'
  ): Array<{
    index: number
    length: number
    type: 'mention' | 'link'
    text: string
    target: string
  }> => {
    const results: Array<{
      index: number
      length: number
      type: 'mention' | 'link'
      text: string
      target: string
    }> = []
    let match: RegExpExecArray | null
    while ((match = pattern.exec(content)) !== null) {
      results.push({
        index: match.index,
        length: match[0].length,
        type,
        text: match[1],
        target: match[2]
      })
    }
    return results
  }

  const mentionMatches = findAll(mentionPattern, 'mention')
  const matches = [...mentionMatches, ...findAll(linkPattern, 'link')].sort(
    (a, b) => a.index - b.index
  )

  if (matches.length === 0) {
    return { html: markdownToTeamsHtml(content), mentions: [] }
  }

  const mentions: SendMessageMention[] = []
  const placeholders = new Map<string, string>()
  let mentionId = mentionMatches.length
  let placeholderContent = content

  for (let i = matches.length - 1; i >= 0; i--) {
    const m = matches[i]
    const placeholder = `\uE000MCP_PH_${i}\uE001`
    let html: string
    if (m.type === 'mention') {
      mentions.push({ mri: m.target, displayName: m.text })
      html = buildMentionHtml(m.text, --mentionId, m.target)
    } else {
      const safeText = escapeHtmlChars(m.text)
      const safeUrl = sanitizeLinkUrl(m.target).replace(/"/g, '&quot;')
      html = `<a href="${safeUrl}">${safeText}</a>`
    }
    placeholders.set(placeholder, html)
    placeholderContent =
      placeholderContent.substring(0, m.index) +
      placeholder +
      placeholderContent.substring(m.index + m.length)
  }

  mentions.reverse()
  let result = markdownToTeamsHtml(placeholderContent)
  for (const [placeholder, html] of placeholders) {
    result = result.replace(placeholder, html)
  }
  return { html: result, mentions }
}

function hasMentionOrLink(content: string): boolean {
  return (
    /@\[[^\]]+\]\([^)]+\)/.test(content) ||
    /(?<!@)\[[^\]]+\]\((?:https?:\/\/|mailto:)[^)\s]+\)/.test(content)
  )
}

export function resolveMessageContent(
  content: string,
  contentType: 'markdown' | 'text' | 'html' | 'auto' = 'markdown'
): { content: string; messagetype: string; mentions: SendMessageMention[] } {
  switch (contentType) {
    case 'text':
      return { content, messagetype: 'Text', mentions: [] }
    case 'html':
      return { content, messagetype: 'RichText/Html', mentions: [] }
    case 'auto':
      if (!hasMarkdownFormatting(content) && !hasMentionOrLink(content)) {
        return { content, messagetype: 'Text', mentions: [] }
      }
    // fallthrough
    case 'markdown':
    default: {
      const parsed = parseContentWithMentionsAndLinks(content)
      return { content: parsed.html, messagetype: 'RichText/Html', mentions: parsed.mentions }
    }
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normalizeMentionMriForMatch(mri: string): string {
  const actual = getActualMri(mri.trim()).trim()
  return actual ? normalizeMri(actual) : ''
}

function normalizeMentionTypeForMatch(mention: SendMessageMention): string {
  const raw = mention.mentionType?.trim().toLowerCase()
  if (raw) return raw
  return isTagMention(mention.mri.trim()) ? 'tag' : 'person'
}

function validateStrictMentions(
  resolved: SendMessageMention[],
  explicit: SendMessageMention[] | undefined
): Result<SendMessageMention[], BridgeError> {
  const approved = (explicit ?? [])
    .filter((m) => m.mri?.trim() && m.displayName?.trim())
    .map((m) => ({
      mri: m.mri.trim(),
      displayName: m.displayName.trim(),
      ...(m.mentionType?.trim() ? { mentionType: m.mentionType.trim() } : {})
    }))

  const consumedIndexes = new Set<number>()
  const result: SendMessageMention[] = []

  for (const inline of resolved) {
    const inlineType = normalizeMentionTypeForMatch(inline)
    const inlineMri = normalizeMentionMriForMatch(inline.mri)
    const inlineDisplay = (inline.displayName ?? '').trim()
    let matchedIndex = -1
    if (inlineMri && inlineDisplay) {
      matchedIndex = approved.findIndex(
        (entry, idx) =>
          !consumedIndexes.has(idx) &&
          normalizeMentionTypeForMatch(entry) === inlineType &&
          normalizeMentionMriForMatch(entry.mri) === inlineMri &&
          entry.displayName === inlineDisplay
      )
      if (matchedIndex === -1) {
        const existsInApproved = approved.some(
          (entry) =>
            normalizeMentionTypeForMatch(entry) === inlineType &&
            normalizeMentionMriForMatch(entry.mri) === inlineMri &&
            entry.displayName === inlineDisplay
        )
        if (existsInApproved) {
          return err(
            createError(
              'INVALID_INPUT',
              'Inline mention count exceeds approved mentions'
            )
          )
        }
      }
    }
    if (matchedIndex === -1) {
      return err(createError('INVALID_INPUT', 'Unapproved inline mention in markdown content'))
    }
    consumedIndexes.add(matchedIndex)
    result.push({ ...approved[matchedIndex] })
  }

  return ok(result)
}

function injectExplicitMentionsIntoMarkdown(
  content: string,
  mentions: SendMessageMention[] | undefined,
  strictMentions = true
): string {
  if (!mentions || mentions.length === 0) return content
  const grouped = new Map<string, { name: string; mri: string; count: number }>()
  for (const mention of mentions) {
    const name = mention.displayName?.trim()
    const mri = mention.mri?.trim()
    if (!name || !mri) continue
    const key = `${name}\u0000${normalizeMentionMriForMatch(mri) || mri}`
    const prev = grouped.get(key)
    if (prev) {
      prev.count += 1
    } else {
      grouped.set(key, { name, mri, count: 1 })
    }
  }

  const sorted = [...grouped.values()].sort((a, b) => b.name.length - a.name.length)
  let updated = content
  for (const { name, mri, count } of sorted) {
    const explicitToken = `@[${name}](${mri})`
    const existingPattern = new RegExp(escapeRegExp(explicitToken), 'g')
    const existingCount = (updated.match(existingPattern) ?? []).length
    const needed = strictMentions ? Math.max(0, count - existingCount) : Number.POSITIVE_INFINITY
    if (needed === 0) continue

    const plainPattern = new RegExp(`(?<!\\w)@${escapeRegExp(name)}(?![\\w(\\[])`, 'g')
    if (!strictMentions) {
      updated = updated.replace(plainPattern, explicitToken)
      continue
    }
    let replaced = 0
    updated = updated.replace(plainPattern, (match) => {
      if (replaced >= needed) return match
      replaced += 1
      return explicitToken
    })
  }
  return updated
}

function mergeResolvedAndExplicitMentions(
  resolved: SendMessageMention[],
  explicit: SendMessageMention[] | undefined
): SendMessageMention[] {
  if (!explicit || explicit.length === 0) return resolved
  const merged = resolved.map((m) => ({ ...m }))
  for (const ext of explicit) {
    if (!ext.mri?.trim() || !ext.displayName?.trim()) continue
    const extMriNorm = normalizeMentionMriForMatch(ext.mri)
    const extName = ext.displayName.trim()
    const existing = merged.find(
      (item) =>
        normalizeMentionMriForMatch(item.mri) === extMriNorm &&
        item.displayName.trim() === extName
    )
    if (existing) {
      if (ext.mentionType && !existing.mentionType) {
        existing.mentionType = ext.mentionType
      }
    } else {
      merged.push({
        mri: ext.mri.trim(),
        displayName: extName,
        ...(ext.mentionType ? { mentionType: ext.mentionType } : {})
      })
    }
  }
  return merged
}

/**
 * Sends a message to a Teams conversation (P0 #8, P1 #17).
 * - REQUIRES caller-supplied numeric `clientMessageId` (rejects missing/non-numeric with INVALID_INPUT).
 * - Performs ZERO automatic retries (M0 S3).
 * - Never implicitly calls createOneOnOneThread on 404.
 */
export async function sendMessage(
  conversationId: string,
  content: string,
  options: SendMessageOptions
): Promise<
  Result<
    { clientMessageId: string; serverMessageId?: string; originalArrivalTime?: number },
    BridgeError
  >
> {
  if (!options?.clientMessageId || !/^\d+$/.test(options.clientMessageId)) {
    return err(
      createError(
        'INVALID_INPUT',
        'clientMessageId is required and must be a numeric string (P0 #8)'
      )
    )
  }

  const sessionCheck = assertOutboundSessionMatch(options)
  if (!sessionCheck.ok) return sessionCheck

  const authResult = requireMessageAuthWithConfig()
  if (!authResult.ok) return authResult
  const { auth, region, baseUrl } = authResult.value

  const displayName = getUserDisplayName() || 'User'
  const requestedType = options.contentType ?? 'markdown'
  const strictMentions = options.strictMentions !== false
  const hasExplicitMentions = Boolean(options.mentions && options.mentions.length > 0)
  const contentWithMentions =
    requestedType === 'html'
      ? content
      : injectExplicitMentionsIntoMarkdown(content, options.mentions, strictMentions)
  const hasMentionTokens = /@\[[^\]]+\]\([^)]+\)/.test(contentWithMentions)
  const effectiveType =
    requestedType === 'text' && (hasExplicitMentions || hasMentionTokens) && hasMentionTokens
      ? 'markdown'
      : requestedType

  const resolved = resolveMessageContent(contentWithMentions, effectiveType)

  let allMentions: SendMessageMention[]
  if (strictMentions) {
    const validated = validateStrictMentions(resolved.mentions, options.mentions)
    if (!validated.ok) return validated
    allMentions = validated.value
  } else {
    allMentions = mergeResolvedAndExplicitMentions(resolved.mentions, options.mentions)
  }

  let finalContent = resolved.content
  let finalMessageType = resolved.messagetype
  if (options.inlineImages && options.inlineImages.length > 0) {
    const imagesHtml = buildInlineImagesHtml(options.inlineImages)
    if (!imagesHtml.ok) return imagesHtml
    const textHtml =
      finalMessageType === 'Text' && finalContent
        ? `<p>${escapeHtmlChars(finalContent)}</p>`
        : finalContent
    finalContent = `${content.trim() ? textHtml : ''}${imagesHtml.value}`
    finalMessageType = 'RichText/Html'
  }
  const quotedId = options.quotedMessageId?.trim()
  if (quotedId) {
    const rawSenderMri = options.quotedSenderMri ?? options.quoteContext?.senderMri
    const normalizedSenderMri = rawSenderMri?.trim() ? normalizeMri(rawSenderMri.trim()) : undefined
    const quoteHtml = buildQuotedReplyHtml({
      messageId: quotedId,
      senderMri: normalizedSenderMri,
      senderName: options.quotedSenderName ?? options.quoteContext?.senderName,
      previewText: options.quotedPreview ?? options.quoteContext?.previewText,
      timestampLabel: options.quotedTimestampLabel ?? options.quoteContext?.timestampLabel,
      sentAtMs: options.quotedSentAtMs ?? options.quoteContext?.sentAtMs
    })
    const bodyHtml =
      finalMessageType === 'Text' ? `<p>${escapeHtmlChars(finalContent)}</p>` : finalContent
    finalContent = `${quoteHtml}${bodyHtml}`
    finalMessageType = 'RichText/Html'
  }

  const body: Record<string, unknown> = {
    content: finalContent,
    messagetype: finalMessageType,
    contenttype: 'text',
    imdisplayname: displayName,
    clientmessageid: options.clientMessageId
  }

  const properties: Record<string, unknown> = {}
  if (allMentions.length > 0) {
    properties.mentions = buildMentionsProperty(allMentions)
  }
  if (options.subject && options.subject.trim()) {
    properties.subject = options.subject.trim()
  }
  if (options.files && options.files.length > 0) {
    properties.files = JSON.stringify(options.files)
  }
  if (Object.keys(properties).length > 0) {
    body.properties = properties
  }

  const url = CHATSVC_API.messages(region, conversationId, options.replyToMessageId, baseUrl)
  const expectedSession: ExpectedOutboundSession = {
    expectedUserMri: options.expectedUserMri,
    expectedTenantId: options.expectedTenantId,
    expectedSessionGeneration: options.expectedSessionGeneration
  }
  const finalSessionCheck = assertOutboundSessionMatch(expectedSession)
  if (!finalSessionCheck.ok) return finalSessionCheck

  const response = await httpRequest<Record<string, unknown>>(url, {
    method: 'POST',
    priority: 'P0_INTERACTIVE',
    headers: getMessagingHeaders(auth.skypeToken, auth.authToken, baseUrl),
    body: JSON.stringify(body),
    beforeDispatch: () => assertOutboundSessionMatch(expectedSession)
  })
  if (!response.ok) return response

  const payload = response.value.data
  const rawArrival = payload?.OriginalArrivalTime ?? payload?.originalArrivalTime
  const parsedArrival =
    typeof rawArrival === 'number' && Number.isFinite(rawArrival)
      ? rawArrival
      : typeof rawArrival === 'string' && /^\d+$/.test(rawArrival.trim())
        ? Number(rawArrival.trim())
        : undefined
  const serverMessageId =
    typeof rawArrival === 'string' && /^\d+$/.test(rawArrival.trim())
      ? rawArrival.trim()
      : parsedArrival !== undefined
        ? String(parsedArrival)
        : undefined

  return ok({
    clientMessageId: options.clientMessageId,
    ...(serverMessageId !== undefined ? { serverMessageId } : {}),
    ...(parsedArrival !== undefined ? { originalArrivalTime: parsedArrival } : {})
  })
}

export async function editMessage(
  conversationId: string,
  messageId: string,
  newContent: string,
  contentType: 'markdown' | 'text' | 'html' | 'auto' = 'markdown',
  mentions?: SendMessageMention[],
  options?: ExpectedOutboundSession
): Promise<Result<{ messageId: string; conversationId: string }, BridgeError>> {
  const sessionCheck = assertOutboundSessionMatch(options)
  if (!sessionCheck.ok) return sessionCheck

  const authResult = requireMessageAuthWithConfig()
  if (!authResult.ok) return authResult
  const { auth, region, baseUrl } = authResult.value

  const displayName = getUserDisplayName() || 'User'
  const hasExplicitMentions = Boolean(mentions && mentions.length > 0)
  const contentWithMentions =
    contentType === 'html'
      ? newContent
      : injectExplicitMentionsIntoMarkdown(newContent, mentions, true)
  const hasMentionTokens = /@\[[^\]]+\]\([^)]+\)/.test(contentWithMentions)
  const effectiveType =
    contentType === 'text' && (hasExplicitMentions || hasMentionTokens) && hasMentionTokens
      ? 'markdown'
      : contentType
  const resolved = resolveMessageContent(contentWithMentions, effectiveType)
  const validatedMentions = validateStrictMentions(resolved.mentions, mentions)
  if (!validatedMentions.ok) return validatedMentions
  const mergedMentions = validatedMentions.value

  const body: Record<string, unknown> = {
    id: messageId,
    type: 'Message',
    conversationid: conversationId,
    content: resolved.content,
    messagetype: resolved.messagetype,
    contenttype: 'text',
    imdisplayname: displayName
  }
  if (mergedMentions.length > 0) {
    body.properties = { mentions: buildMentionsProperty(mergedMentions) }
  }

  const url = CHATSVC_API.editMessage(region, conversationId, messageId, baseUrl)
  const response = await httpRequest(url, {
    method: 'PUT',
    priority: 'P0_INTERACTIVE',
    headers: getMessagingHeaders(auth.skypeToken, auth.authToken, baseUrl),
    body: JSON.stringify(body),
    beforeDispatch: () => assertOutboundSessionMatch(options)
  })
  if (!response.ok) return response
  return ok({ messageId, conversationId })
}

export async function deleteMessage(
  conversationId: string,
  messageId: string,
  options?: ExpectedOutboundSession
): Promise<Result<{ messageId: string; conversationId: string; softDeleted: true }, BridgeError>> {
  if (!conversationId.trim() || !messageId.trim()) {
    return err(createError('INVALID_INPUT', 'conversationId and messageId are required'))
  }
  const sessionCheck = assertOutboundSessionMatch(options)
  if (!sessionCheck.ok) return sessionCheck

  const authResult = requireMessageAuthWithConfig()
  if (!authResult.ok) return authResult
  const { auth, region, baseUrl } = authResult.value

  const url = CHATSVC_API.deleteMessage(region, conversationId, messageId, baseUrl)
  const response = await httpRequest(url, {
    method: 'DELETE',
    priority: 'P0_INTERACTIVE',
    headers: getMessagingHeaders(auth.skypeToken, auth.authToken, baseUrl),
    beforeDispatch: () => assertOutboundSessionMatch(options)
  })
  if (!response.ok) return response
  return ok({ messageId, conversationId, softDeleted: true })
}

export function extractOneOnOneMemberIds(conversationId: string): [string, string] | null {
  const match = /^19:(.+)@unq\.gbl\.spaces$/.exec(conversationId)
  if (!match) return null
  const parts = match[1].split('_')
  if (parts.length !== 2 || parts.some((p) => p.length === 0)) return null
  return [parts[0], parts[1]]
}

export function buildOneOnOneThreadBody(memberIds: [string, string]): Record<string, unknown> {
  return {
    members: memberIds.map((id) => ({ id: `${MRI_ORGID_PREFIX}${id}`, role: 'Admin' })),
    properties: {
      threadType: 'chat',
      fixedRoster: 'true',
      uniquerosterthread: 'true'
    }
  }
}

/** Explicit 1:1 thread creation endpoint (`POST /internal/v1/conversations/:id/ensure-one-on-one`). */
export async function ensureOneOnOneThread(
  conversationId: string,
  options?: ExpectedOutboundSession
): Promise<Result<{ conversationId: string; created: boolean }, BridgeError>> {
  const memberIds = extractOneOnOneMemberIds(conversationId)
  if (!memberIds) {
    return err(
      createError(
        'INVALID_INPUT',
        `Conversation "${conversationId}" is not a valid 1:1 @unq.gbl.spaces ID`
      )
    )
  }

  const sessionCheck = assertOutboundSessionMatch(options)
  if (!sessionCheck.ok) return sessionCheck

  const authResult = requireMessageAuthWithConfig()
  if (!authResult.ok) return authResult
  const { auth, region, baseUrl } = authResult.value

  const response = await httpRequest(CHATSVC_API.createThread(region, baseUrl), {
    method: 'POST',
    priority: 'P0_INTERACTIVE',
    headers: getMessagingHeaders(auth.skypeToken, auth.authToken, baseUrl),
    body: JSON.stringify(buildOneOnOneThreadBody(memberIds)),
    beforeDispatch: () => assertOutboundSessionMatch(options)
  })
  if (!response.ok) return response
  return ok({ conversationId, created: true })
}

export interface AddGroupChatMemberInput {
  mri: string
  role?: 'Admin' | 'User'
  shareHistoryTime?: number
}

const STANDARD_GROUP_THREAD_RE = /^19:(?!meeting_)[^@]+@thread\.v2$/i

/**
 * Adds members to a standard group chat (`19:...@thread.v2`), zero automatic retries.
 * Strictly rejected for 1:1, meeting, channel, and system threads.
 */
export async function addGroupChatMembers(
  conversationId: string,
  members: AddGroupChatMemberInput[],
  options?: ExpectedOutboundSession
): Promise<Result<{ conversationId: string; addedCount: number }, BridgeError>> {
  const convId = (conversationId ?? '').trim()
  if (!STANDARD_GROUP_THREAD_RE.test(convId)) {
    return err(
      createError('INVALID_INPUT', 'Only standard group chats support adding members', {
        retryable: false
      })
    )
  }
  if (!Array.isArray(members) || members.length === 0) {
    return err(createError('INVALID_INPUT', 'members array must be non-empty'))
  }

  const seenMris = new Set<string>()
  const cleaned: Array<{ id: string; role: 'Admin' | 'User'; shareHistoryTime?: number }> = []
  for (const entry of members) {
    if (!entry || typeof entry.mri !== 'string') continue
    const normMri = normalizeMri(entry.mri)
    const objectId = extractObjectId(normMri)
    const canonicalMri = objectId ? `${MRI_ORGID_PREFIX}${objectId}` : normMri
    if (!canonicalMri || !canonicalMri.startsWith('8:')) {
      return err(createError('INVALID_INPUT', `Invalid member MRI: ${String(entry.mri)}`))
    }
    if (seenMris.has(canonicalMri)) continue
    seenMris.add(canonicalMri)
    const item: { id: string; role: 'Admin' | 'User'; shareHistoryTime?: number } = {
      id: canonicalMri,
      role: entry.role === 'User' ? 'User' : 'Admin'
    }
    if (
      typeof entry.shareHistoryTime === 'number' &&
      Number.isFinite(entry.shareHistoryTime) &&
      entry.shareHistoryTime > 0
    ) {
      item.shareHistoryTime = Math.trunc(entry.shareHistoryTime)
    }
    cleaned.push(item)
  }

  if (cleaned.length === 0) {
    return err(createError('INVALID_INPUT', 'No valid member MRIs provided'))
  }

  const sessionCheck = assertOutboundSessionMatch(options)
  if (!sessionCheck.ok) return sessionCheck

  const authResult = requireMessageAuthWithConfig()
  if (!authResult.ok) return authResult
  const { auth, region, baseUrl } = authResult.value

  const url = CHATSVC_API.addMembers(region, convId, baseUrl)
  const response = await httpRequest(url, {
    method: 'POST',
    priority: 'P0_INTERACTIVE',
    headers: getMessagingHeaders(auth.skypeToken, auth.authToken, baseUrl),
    body: JSON.stringify({ members: cleaned }),
    beforeDispatch: () => assertOutboundSessionMatch(options)
  })
  if (!response.ok) return response
  return ok({ conversationId: convId, addedCount: cleaned.length })
}

export function getOneOnOneChatId(otherUserIdentifier: string): Result<
  { conversationId: string; otherUserId: string; currentUserId: string },
  BridgeError
> {
  const authResult = requireMessageAuthWithConfig()
  if (!authResult.ok) return authResult
  const { auth } = authResult.value
  const currentUserId = extractObjectId(auth.userMri)
  const otherUserId = extractObjectId(otherUserIdentifier)
  if (!currentUserId || !otherUserId) {
    return err(createError('INVALID_INPUT', 'Invalid user identifier'))
  }
  const sorted = [currentUserId, otherUserId].sort()
  return ok({
    conversationId: `19:${sorted[0]}_${sorted[1]}@unq.gbl.spaces`,
    otherUserId,
    currentUserId
  })
}
