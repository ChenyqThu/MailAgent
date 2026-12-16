import DOMPurify from 'dompurify'
import { useRouter } from '@tanstack/react-router'

import {
  resolveTeamsMediaUrl,
  type TeamsAttachmentDto,
  type TeamsMessageDto,
  type TeamsOutboundItemDto
} from '@shared/api/teams'

export interface TeamsReactionItem {
  key: string
  emoji: string
  count: number
}

const REACTION_EMOJI_MAP: Record<string, string> = {
  like: '👍',
  heart: '❤️',
  laugh: '😆',
  surprised: '😮',
  sad: '😢',
  angry: '😠'
}

/**
 * Normalize backend `reactions` (array, map, or JSON string) into uniform display pills.
 */
export function parseTeamsReactions(raw: unknown): TeamsReactionItem[] {
  if (!raw) return []
  let data: unknown = raw
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw)
    } catch {
      return []
    }
  }
  const items: TeamsReactionItem[] = []
  if (Array.isArray(data)) {
    for (const entry of data) {
      if (!entry || typeof entry !== 'object') continue
      const rec = entry as Record<string, unknown>
      const key = String(rec.key ?? rec.type ?? rec.emoji ?? '').trim()
      if (!key) continue
      const users = Array.isArray(rec.users) ? rec.users : null
      const count =
        typeof rec.count === 'number'
          ? rec.count
          : users !== null
            ? users.length
            : 1
      if (count <= 0) continue
      const emoji =
        typeof rec.emoji === 'string' && rec.emoji.trim()
          ? rec.emoji.trim()
          : REACTION_EMOJI_MAP[key.toLowerCase()] ?? key
      items.push({ key, emoji, count })
    }
    return items
  }
  if (typeof data === 'object' && data !== null) {
    for (const [key, val] of Object.entries(data as Record<string, unknown>)) {
      if (!key) continue
      let count = 0
      if (typeof val === 'number') count = val
      else if (Array.isArray(val)) count = val.length
      else if (val && typeof val === 'object') {
        const rec = val as Record<string, unknown>
        if (typeof rec.count === 'number') count = rec.count
        else if (Array.isArray(rec.users)) count = rec.users.length
      }
      if (count <= 0) continue
      const emoji = REACTION_EMOJI_MAP[key.toLowerCase()] ?? key
      items.push({ key, emoji, count })
    }
  }
  return items
}

const SAFE_TEAMS_URI_REGEXP = /^(?:https?:|mailto:|tel:|\/api\/teams\/media\/)/i

/**
 * Sanitize Teams message HTML and strictly strip any external/remote image `src`
 * so the renderer NEVER loads remote AMS URLs or leaks credentials.
 * Only `/api/teams/media/{id}` (rewritten to active serve-api baseUrl) is kept.
 */
export function sanitizeTeamsHtml(
  html: string,
  attachments: readonly TeamsAttachmentDto[] = []
): string {
  const clean = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: [
      'iframe',
      'object',
      'embed',
      'form',
      'input',
      'button',
      'video',
      'audio',
      'track',
      'link',
      'base',
      'meta',
      'script',
      'style'
    ],
    FORBID_ATTR: ['onerror', 'onclick', 'onload', 'onmouseover', 'style'],
    ALLOWED_URI_REGEXP: SAFE_TEAMS_URI_REGEXP
  })

  if (typeof DOMParser === 'undefined') return clean

  try {
    const doc = new DOMParser().parseFromString(clean, 'text/html')
    // Strip leading reply blockquote (rendered separately as a clickable quote card)
    const firstBq = doc.body.querySelector('blockquote[itemtype*="Reply"], blockquote[itemid]')
    if (firstBq) firstBq.remove()

    const attachmentById = new Map<number, TeamsAttachmentDto>()
    for (const att of attachments) attachmentById.set(att.id, att)

    const imgs = Array.from(doc.body.querySelectorAll('img'))
    for (const img of imgs) {
      const itemtype = img.getAttribute('itemtype') ?? ''
      const alt = img.getAttribute('alt') ?? ''
      if (itemtype.includes('Emoji') && alt) {
        img.replaceWith(doc.createTextNode(alt))
        continue
      }
      const src = img.getAttribute('src') ?? ''
      const match = /^\/api\/teams\/media\/(\d+)(?:[/?#].*)?$/.exec(src)
      if (match) {
        const attId = Number(match[1])
        const att = attachmentById.get(attId)
        if (att?.cacheState === 'gone') {
          img.remove()
          continue
        }
        img.setAttribute('src', resolveTeamsMediaUrl(src, attId))
        img.setAttribute('loading', 'lazy')
        img.setAttribute('class', 'max-w-full max-h-72 rounded-md border border-ink-border my-1')
        continue
      }
      // Strictly drop any non-local-proxy img src (never touch remote AMS / external tracking URLs)
      img.remove()
    }

    const links = Array.from(doc.body.querySelectorAll('a'))
    for (const link of links) {
      link.setAttribute('target', '_blank')
      link.setAttribute('rel', 'noopener noreferrer')
    }

    return doc.body.innerHTML.trim()
  } catch {
    return clean
  }
}

export type TeamsStreamRow =
  | { type: 'loadOlder'; key: string }
  | { type: 'dayDivider'; key: string; timestampMs: number }
  | { type: 'unreadDivider'; key: string; firstUnreadMessageId: number }
  | { type: 'systemGroup'; key: string; events: TeamsMessageDto[] }
  | {
      type: 'message'
      key: string
      message: TeamsMessageDto
      isChannelPost: boolean
      groupedWithPrev: boolean
    }
  | { type: 'outbound'; key: string; outbound: TeamsOutboundItemDto }

const GROUP_WINDOW_MS = 5 * 60 * 1000

function localDayKey(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
}

function sameSender(a: TeamsMessageDto, b: TeamsMessageDto): boolean {
  if (a.senderMri && b.senderMri) return a.senderMri === b.senderMri
  if (a.isFromMe !== b.isFromMe) return false
  return Boolean(a.senderName && a.senderName === b.senderName)
}

const VISIBLE_OUTBOUND_STATUSES = new Set([
  'queued',
  'sending',
  'sent',
  'unknown',
  'failed'
])

function collectSyncedIds(messages: readonly TeamsMessageDto[]): {
  clientIds: Set<string>
  serverIds: Set<number>
} {
  const clientIds = new Set<string>()
  const serverIds = new Set<number>()
  const visit = (msg: TeamsMessageDto): void => {
    serverIds.add(msg.messageId)
    if (msg.clientMessageId) clientIds.add(msg.clientMessageId)
    if (msg.replies) {
      for (const rep of msg.replies) visit(rep)
    }
  }
  for (const m of messages) visit(m)
  return { clientIds, serverIds }
}

export function buildTeamsStreamRows(
  messages: readonly TeamsMessageDto[],
  opts: {
    hasOlder: boolean
    chatType: string
    outbound?: readonly TeamsOutboundItemDto[]
    unreadAfterId?: number | null
  }
): TeamsStreamRow[] {
  const rows: TeamsStreamRow[] = []
  if (opts.hasOlder) {
    rows.push({ type: 'loadOlder', key: 'load-older' })
  }

  let lastDayKey: string | null = null
  let prevUserMsg: TeamsMessageDto | null = null
  let unreadDividerInserted = false
  const unreadHorizon = opts.unreadAfterId

  let systemBatch: TeamsMessageDto[] = []
  const flushSystemBatch = (): void => {
    if (systemBatch.length === 0) return
    const firstId = systemBatch[0].messageId
    const lastId = systemBatch[systemBatch.length - 1].messageId
    rows.push({
      type: 'systemGroup',
      key: `sys:${firstId}-${lastId}`,
      events: systemBatch
    })
    systemBatch = []
    prevUserMsg = null
  }

  for (const msg of messages) {
    const curDayKey = localDayKey(msg.sentAtMs)
    if (curDayKey !== lastDayKey) {
      flushSystemBatch()
      lastDayKey = curDayKey
      rows.push({
        type: 'dayDivider',
        key: `day:${curDayKey}`,
        timestampMs: msg.sentAtMs
      })
      prevUserMsg = null
    }

    if ((msg.kind === 'system' || msg.kind === 'call') && msg.deletedAtMs === null) {
      systemBatch.push(msg)
      continue
    }
    flushSystemBatch()

    if (!unreadDividerInserted && unreadHorizon != null && msg.deletedAtMs === null) {
      const hasUnreadDirect = !msg.isFromMe && msg.messageId > unreadHorizon
      const hasUnreadReply = Boolean(
        msg.replies?.some(
          (rep) => rep.deletedAtMs === null && !rep.isFromMe && rep.messageId > unreadHorizon
        )
      )
      if (hasUnreadDirect || hasUnreadReply) {
        unreadDividerInserted = true
        rows.push({
          type: 'unreadDivider',
          key: 'unread-divider',
          firstUnreadMessageId: msg.messageId
        })
        prevUserMsg = null
      }
    }

    const isChannelPost = opts.chatType === 'channel' && msg.threadRootId === null
    const canGroup =
      prevUserMsg !== null &&
      !isChannelPost &&
      prevUserMsg.deletedAtMs === null &&
      msg.deletedAtMs === null &&
      !msg.subject &&
      !msg.mentionsMe &&
      msg.sentAtMs - prevUserMsg.sentAtMs <= GROUP_WINDOW_MS &&
      sameSender(prevUserMsg, msg)

    rows.push({
      type: 'message',
      key: `msg:${msg.messageId}`,
      message: msg,
      isChannelPost,
      groupedWithPrev: canGroup
    })
    prevUserMsg = msg
  }
  flushSystemBatch()

  if (opts.outbound && opts.outbound.length > 0) {
    const { clientIds, serverIds } = collectSyncedIds(messages)
    const pendingOutbound = [...opts.outbound]
      .filter((item) => {
        if (!VISIBLE_OUTBOUND_STATUSES.has(item.status)) return false
        if (item.clientMessageId && clientIds.has(item.clientMessageId)) return false
        if (item.serverMessageId !== null && serverIds.has(item.serverMessageId)) return false
        if (
          item.status === 'sent' &&
          opts.hasOlder &&
          messages.length > 0 &&
          item.serverMessageId !== null &&
          item.serverMessageId < messages[0].messageId
        ) {
          return false
        }
        return true
      })
      .sort((a, b) => a.createdAtMs - b.createdAtMs)

    for (const outbound of pendingOutbound) {
      rows.push({
        type: 'outbound',
        key: `out:${outbound.outboundId}`,
        outbound
      })
    }
  }

  return rows
}

export interface TeamsMatterAnchor {
  conversationId: string
  focusMessageId: number | null
  focusThreadRootId: number | null
}

/**
 * Parse cross-DB `matter_resource` anchor (`conv:<cid>`, `thread:<cid>/<rootId>`, `msg:<cid>/<msgId>`).
 * Strictly rejects `episode:*` anchors per §4.2 / Contract 2 §2.5.
 */
export function parseTeamsMatterAnchor(externalKey: string): TeamsMatterAnchor | null {
  if (externalKey.startsWith('conv:')) {
    const cid = externalKey.slice('conv:'.length).trim()
    return cid ? { conversationId: cid, focusMessageId: null, focusThreadRootId: null } : null
  }
  if (externalKey.startsWith('thread:')) {
    const rest = externalKey.slice('thread:'.length)
    const slash = rest.lastIndexOf('/')
    if (slash <= 0) return null
    const cid = rest.slice(0, slash).trim()
    const rootId = Number(rest.slice(slash + 1))
    if (!cid || !Number.isFinite(rootId)) return null
    return { conversationId: cid, focusMessageId: rootId, focusThreadRootId: rootId }
  }
  if (externalKey.startsWith('msg:')) {
    const rest = externalKey.slice('msg:'.length)
    const slash = rest.lastIndexOf('/')
    if (slash <= 0) return null
    const cid = rest.slice(0, slash).trim()
    const msgId = Number(rest.slice(slash + 1))
    if (!cid || !Number.isFinite(msgId)) return null
    return { conversationId: cid, focusMessageId: msgId, focusThreadRootId: null }
  }
  return null
}

export function formatTeamsTimestamp(ms: number, language: string): string {
  try {
    return new Intl.DateTimeFormat(language, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(ms))
  } catch {
    return new Date(ms).toLocaleString()
  }
}

export function formatTeamsTimeShort(ms: number, language: string): string {
  try {
    return new Intl.DateTimeFormat(language, {
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(ms))
  } catch {
    return new Date(ms).toLocaleTimeString()
  }
}

export function formatTeamsDayLabel(
  ms: number,
  language: string,
  labels: { today: string; yesterday: string }
): string {
  const now = new Date()
  const target = new Date(ms)
  const key = localDayKey(ms)
  if (key === localDayKey(now.getTime())) return labels.today
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (key === localDayKey(yesterday.getTime())) return labels.yesterday
  try {
    const sameYear = now.getFullYear() === target.getFullYear()
    return new Intl.DateTimeFormat(language, {
      ...(sameYear ? {} : { year: 'numeric' }),
      month: 'short',
      day: 'numeric',
      weekday: 'short'
    }).format(target)
  } catch {
    return target.toLocaleDateString()
  }
}

export function formatFreshnessSeconds(lastSyncAtMs: number | null, nowMs: number): number | null {
  if (!lastSyncAtMs || lastSyncAtMs <= 0) return null
  return Math.max(0, Math.floor((nowMs - lastSyncAtMs) / 1000))
}

export function buildTeamsNativeAnchor(opts: {
  conversationId: string
  focusMessageId?: number | null
  focusThreadRootId?: number | null
  scope: 'conv' | 'focused'
}): string {
  if (opts.scope === 'focused') {
    if (opts.focusMessageId) {
      return `msg:${opts.conversationId}/${opts.focusMessageId}`
    }
    if (opts.focusThreadRootId) {
      return `thread:${opts.conversationId}/${opts.focusThreadRootId}`
    }
  }
  return `conv:${opts.conversationId}`
}

export function formatTranscriptOffsetMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  const pad2 = (n: number): string => String(n).padStart(2, '0')
  return hours > 0 ? `${pad2(hours)}:${pad2(mins)}:${pad2(secs)}` : `${pad2(mins)}:${pad2(secs)}`
}

export const MAX_TEAMS_ATTACHMENT_BYTES = 15 * 1024 * 1024

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  const chunkSize = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize)
    binary += String.fromCharCode(...slice)
  }
  return btoa(binary)
}

export function formatBytesShort(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Reject raw Teams MRIs / thread IDs (8:orgid:, 19:, 28:, 48:) from human display slots. */
export function cleanTeamsHumanLabel(value: string | null | undefined): string | null {
  const s = (value ?? '').trim()
  if (!s) return null
  if (/^(?:8:|19:|28:|48:)/i.test(s)) return null
  return s
}

/** Optional router navigation hook safe in router-less component unit tests. */
export function useOptionalNavigate(): ((opts: { to: string; search?: unknown }) => void) | null {
  const router = useRouter({ warn: false })
  if (!router || typeof router.navigate !== 'function') return null
  return (opts) => {
    void router.navigate(opts as never)
  }
}
