/**
 * Message link building, conversation type detection, MRI normalization (P0 #5),
 * ID extraction, and timestamp utilities.
 */

const DEFAULT_TEAMS_LINK_BASE = 'https://teams.microsoft.com'

function safeDecode(component: string): string {
  try {
    return decodeURIComponent(component)
  } catch {
    return component
  }
}

/**
 * Normalizes a Teams MRI from any form (URL-form, percent-encoded, uppercase, bare)
 * into a canonical bare lowercase MRI (P0 #5).
 *
 * Examples:
 * - "https://amer.ng.msg.teams.microsoft.com/v1/users/ME/contacts/8%3Aorgid%3AABC?client=web"
 *   -> "8:orgid:abc"
 * - "orgid:ABC-DEF" -> "8:orgid:abc-def"
 * - "8:ORGID:AbCd" -> "8:orgid:abcd"
 */
export function normalizeMri(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return ''
  let trimmed = raw.trim()
  if (!trimmed) return ''

  // Strip URL prefix if URL-form
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      const segments = parsed.pathname.split('/').filter(Boolean)
      const last = segments[segments.length - 1] ?? ''
      trimmed = safeDecode(last).trim()
    } catch {
      const noQuery = trimmed.split(/[?#]/)[0]
      const segments = noQuery.split('/').filter(Boolean)
      trimmed = safeDecode(segments[segments.length - 1] ?? '').trim()
    }
  } else {
    trimmed = safeDecode(trimmed).trim()
  }

  const lower = trimmed.toLowerCase()
  if (lower.startsWith('orgid:')) {
    return `8:${lower}`
  }
  return lower
}

export function getConversationType(conversationId: string): 'channel' | 'meeting' | 'chat' {
  if (conversationId.includes('@thread.tacv2')) return 'channel'
  if (conversationId.includes('meeting_')) return 'meeting'
  return 'chat'
}

export function buildMessageLink(opts: {
  conversationId: string
  messageId: string | number
  tenantId?: string
  groupId?: string
  parentMessageId?: string
  teamsBaseUrl?: string
}): string {
  const base = opts.teamsBaseUrl ?? DEFAULT_TEAMS_LINK_BASE
  const msgId = typeof opts.messageId === 'string' ? opts.messageId : String(opts.messageId)
  const convType = getConversationType(opts.conversationId)
  const linkUrl = `${base}/l/message/${encodeURIComponent(opts.conversationId)}/${msgId}`
  const params = new URLSearchParams()
  if (convType === 'channel') {
    if (opts.tenantId) params.set('tenantId', opts.tenantId)
    if (opts.groupId) params.set('groupId', opts.groupId)
    params.set('parentMessageId', opts.parentMessageId ?? msgId)
    params.set('createdTime', msgId)
  } else {
    if (opts.tenantId) params.set('tenantId', opts.tenantId)
    params.set('context', '{"contextType":"chat"}')
  }
  const qs = params.toString()
  return qs ? `${linkUrl}?${qs}` : linkUrl
}

export function parseTeamsMessageUrl(
  url: string
): { conversationId: string; messageId?: string; threadRootId?: string } | null {
  const marker = '/l/message/'
  const markerIndex = url.indexOf(marker)
  if (markerIndex === -1) return null
  const rest = url.slice(markerIndex + marker.length)
  const queryStart = rest.indexOf('?')
  const path = queryStart === -1 ? rest : rest.slice(0, queryStart)
  const query = queryStart === -1 ? '' : rest.slice(queryStart + 1)
  const [rawConversationId = '', rawMessageId = ''] = path.split('/')
  const conversationId = safeDecode(rawConversationId)
  if (!conversationId) return null
  const messageId = safeDecode(rawMessageId) || undefined
  const parentMessageId = new URLSearchParams(query).get('parentMessageId')
  const threadRootId = parentMessageId ? safeDecode(parentMessageId) : undefined
  return { conversationId, messageId, threadRootId: threadRootId || undefined }
}

export function extractMessageTimestamp(
  source?: Record<string, unknown>,
  timestamp?: string
): string | undefined {
  if (timestamp) {
    const date = new Date(timestamp)
    if (!Number.isNaN(date.getTime())) {
      return String(date.getTime())
    }
  }
  if (source) {
    const messageId = source.MessageId ?? source.OriginalMessageId ?? source.ReferenceObjectId
    if (typeof messageId === 'string' && /^\d{13}$/.test(messageId)) {
      return messageId
    }
    const clientConvId = source.ClientConversationId
    if (typeof clientConvId === 'string' && clientConvId.includes(';messageid=')) {
      const match = clientConvId.match(/;messageid=(\d+)/)
      if (match) return match[1]
    }
  }
  return undefined
}

export function extractActivityTimestamp(msg: {
  originalarrivaltime?: string
  composetime?: string
  id?: string
}): string | null {
  if (msg.originalarrivaltime) return msg.originalarrivaltime
  if (msg.composetime) return msg.composetime
  if (msg.id) {
    const numericId = Number.parseInt(msg.id, 10)
    if (!Number.isNaN(numericId) && numericId > 0) {
      return new Date(numericId).toISOString()
    }
  }
  return null
}

export function decodeBase64Guid(base64: string): string | null {
  try {
    const bytes = Buffer.from(base64, 'base64')
    if (bytes.length !== 16) return null
    const hex = bytes.toString('hex')
    const guid = [
      hex.slice(6, 8) + hex.slice(4, 6) + hex.slice(2, 4) + hex.slice(0, 2),
      hex.slice(10, 12) + hex.slice(8, 10),
      hex.slice(14, 16) + hex.slice(12, 14),
      hex.slice(16, 20),
      hex.slice(20, 32)
    ].join('-')
    return guid.toLowerCase()
  } catch {
    return null
  }
}

function isLikelyBase64Guid(str: string): boolean {
  if (str.length < 22 || str.length > 24) return false
  return /^[A-Za-z0-9+/]+=*$/.test(str)
}

export function extractObjectId(identifier: string): string | null {
  if (!identifier) return null
  const normalized = normalizeMri(identifier)
  const guidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const resolveIdPart = (idPart: string): string | null => {
    if (guidPattern.test(idPart)) return idPart.toLowerCase()
    if (isLikelyBase64Guid(idPart)) return decodeBase64Guid(idPart)
    return null
  }

  if (normalized.startsWith('8:orgid:')) {
    return resolveIdPart(normalized.substring(8))
  }
  if (normalized.startsWith('orgid:')) {
    return resolveIdPart(normalized.substring(6))
  }
  if (identifier.includes('@')) {
    return resolveIdPart(identifier.split('@')[0])
  }
  return resolveIdPart(identifier)
}

export function buildOneOnOneConversationId(userId1: string, userId2: string): string | null {
  const id1 = extractObjectId(userId1)
  const id2 = extractObjectId(userId2)
  if (!id1 || !id2) return null
  const sorted = [id1, id2].sort()
  return `19:${sorted[0]}_${sorted[1]}@unq.gbl.spaces`
}
