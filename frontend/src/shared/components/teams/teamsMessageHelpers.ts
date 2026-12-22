import DOMPurify from 'dompurify'
import { useRouter } from '@tanstack/react-router'

import {
  resolveTeamsMediaUrl,
  type TeamsAttachmentDto,
  type TeamsMessageDto,
  type TeamsOutboundItemDto
} from '@shared/api/teams'
import type { SearchSegment } from '@shared/api/types/search'
import { markedSegments } from '@shared/components/search/searchText'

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

/** 消息气泡：不描边，自己发的靠右、底色深一档，对方的靠左、底色浅。朝向发送人的那个角收小。 */
export const TEAMS_BUBBLE_MINE =
  'max-w-[78%] rounded-[var(--r-card)] rounded-tr-[var(--r-small)] bg-ink-fg/[0.09] px-3.5 py-2'
export const TEAMS_BUBBLE_THEIRS =
  'max-w-[78%] rounded-[var(--r-card)] rounded-tl-[var(--r-small)] bg-[var(--surface-card)] px-3.5 py-2'

export const TEAMS_RICH_HTML_CLASS =
  '[&_b]:font-semibold [&_strong]:font-semibold [&_i]:italic [&_em]:italic [&_u]:underline [&_s]:line-through [&_del]:line-through [&_mark]:rounded-[var(--r-small)] [&_mark]:bg-warn/25 [&_mark]:px-0.5 [&_mark]:text-ink-fg [&_code]:rounded-[var(--r-small)] [&_code]:bg-ink-fg/[0.06] [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.9em] [&_pre]:my-1.5 [&_pre]:overflow-x-auto [&_pre]:rounded-[var(--r-ctl)] [&_pre]:bg-ink-fg/[0.05] [&_pre]:p-2.5 [&_pre]:text-micro [&_pre_code]:bg-transparent [&_pre_code]:p-0 [&_a]:text-coral [&_a]:underline [&_blockquote]:my-1.5 [&_blockquote]:border-l-2 [&_blockquote]:border-ink-border [&_blockquote]:px-3 [&_blockquote]:py-0.5 [&_blockquote]:text-ink-fg-2 [&_ol]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-0.5 [&_ul]:my-1 [&_ul]:list-disc [&_ul]:pl-5 [&_table]:my-1.5 [&_table]:border-collapse [&_td]:border [&_td]:border-ink-border [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-ink-border [&_th]:bg-ink-fg/[0.04] [&_th]:px-2 [&_th]:py-1 [&_img]:cursor-zoom-in [&_[data-teams-mention="1"]]:inline-block [&_[data-teams-mention="1"]]:rounded-[var(--r-small)] [&_[data-teams-mention="1"]]:bg-ink-fg/[0.07] [&_[data-teams-mention="1"]]:px-1 [&_[data-teams-mention="1"]]:font-medium [&_[data-teams-mention-me="1"]]:font-semibold [&_[data-teams-mention-me="1"]]:text-coral'

const INLINE_SKIP_TAGS = new Set(['CODE', 'PRE', 'A', 'SCRIPT', 'STYLE', 'TEXTAREA'])
const INLINE_MARKDOWN_TOKEN_RE =
  /`([^`\n]+)`|\*\*([^\n]+?)\*\*|__([^\n]+?)__|~~([^\n]+?)~~|(?<!\*)\*(?!\*)([^\n*]+?)(?<!\*)\*(?!\*)/g

function upgradeInlineMarkdownNodes(doc: Document, root: HTMLElement): void {
  const walk = (node: Node): void => {
    if (node.nodeType === 1) {
      const el = node as Element
      if (INLINE_SKIP_TAGS.has(el.tagName)) return
      for (const child of Array.from(el.childNodes)) {
        walk(child)
      }
      return
    }
    if (node.nodeType !== 3) return
    const text = node.nodeValue ?? ''
    if (!text) return
    INLINE_MARKDOWN_TOKEN_RE.lastIndex = 0
    if (!INLINE_MARKDOWN_TOKEN_RE.test(text)) return
    INLINE_MARKDOWN_TOKEN_RE.lastIndex = 0
    const frag = doc.createDocumentFragment()
    let lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = INLINE_MARKDOWN_TOKEN_RE.exec(text)) !== null) {
      if (m.index > lastIndex) {
        frag.appendChild(doc.createTextNode(text.slice(lastIndex, m.index)))
      }
      if (m[1] !== undefined) {
        const el = doc.createElement('code')
        el.textContent = m[1]
        frag.appendChild(el)
      } else if (m[2] !== undefined || m[3] !== undefined) {
        const el = doc.createElement('strong')
        el.textContent = m[2] ?? m[3] ?? ''
        frag.appendChild(el)
      } else if (m[4] !== undefined) {
        const el = doc.createElement('del')
        el.textContent = m[4]
        frag.appendChild(el)
      } else if (m[5] !== undefined) {
        const el = doc.createElement('em')
        el.textContent = m[5]
        frag.appendChild(el)
      }
      lastIndex = m.index + m[0].length
    }
    if (lastIndex < text.length) {
      frag.appendChild(doc.createTextNode(text.slice(lastIndex)))
    }
    node.parentNode?.replaceChild(frag, node)
  }
  walk(root)
}

function escapeMdHtmlChars(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function sanitizeMdLinkUrl(raw: string): string {
  const trimmed = raw.trim()
  const colon = trimmed.indexOf(':')
  if (colon > 0 && !/[/?#]/.test(trimmed.slice(0, colon))) {
    const scheme = trimmed.slice(0, colon).toLowerCase()
    if (scheme !== 'http' && scheme !== 'https' && scheme !== 'mailto') return '#'
  }
  return trimmed
}

function renderMdInline(text: string): string {
  const codeSpans: string[] = []
  let work = text.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const idx = codeSpans.length
    codeSpans.push(`<code>${escapeMdHtmlChars(code)}</code>`)
    return `\uE002CODE_${idx}\uE003`
  })
  work = escapeMdHtmlChars(work)
  work = work.replace(/&lt;u&gt;([\s\S]+?)&lt;\/u&gt;/gi, '<u>$1</u>')
  work = work.replace(/&lt;mark&gt;([\s\S]+?)&lt;\/mark&gt;/gi, '<mark>$1</mark>')
  work = work.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, rawHref: string) => {
    const safeUrl = sanitizeMdLinkUrl(rawHref).replace(/"/g, '&quot;')
    return `<a href="${safeUrl}">${label}</a>`
  })
  work = work.replace(
    /\*\*(.+?)\*\*|__(.+?)__/g,
    (_m, a?: string, b?: string) => `<strong>${a ?? b ?? ''}</strong>`
  )
  work = work.replace(/~~(.+?)~~/g, '<del>$1</del>')
  work = work.replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, '<em>$1</em>')
  work = work.replace(/(?<![\w])_([^_\n]+)_(?![\w])/g, '<em>$1</em>')
  work = work.replace(/\n/g, '<br>')
  return work.replace(/\uE002CODE_(\d+)\uE003/g, (_m, i: string) => codeSpans[Number(i)] ?? '')
}

function isMdTableRow(line: string): boolean {
  const t = line.trim()
  return /^\|.*\|$/.test(t) && t.includes('|', 1)
}

function isMdTableSep(line: string): boolean {
  const t = line.trim()
  return /^\|[\s:|-]+\|$/.test(t) && t.includes('-', 1)
}

function splitMdTableCells(line: string): string[] {
  const t = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return t.split('|').map((c) => c.trim())
}

function markdownBlocksToRawHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const blocks: string[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (line.trim() === '') {
      i++
      continue
    }
    if (/^```/.test(line.trim())) {
      i++
      const codeLines: string[] = []
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++
      blocks.push(`<pre><code>${escapeMdHtmlChars(codeLines.join('\n'))}</code></pre>`)
      continue
    }
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push('<hr>')
      i++
      continue
    }
    const heading = /^\s*(#{1,6})\s+(.+)$/.exec(line)
    if (heading) {
      const level = Math.min(6, Math.max(1, heading[1].length))
      blocks.push(`<h${level}>${renderMdInline(heading[2])}</h${level}>`)
      i++
      continue
    }
    if (/^\s*>/.test(line)) {
      const qLines: string[] = []
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ''))
        i++
      }
      blocks.push(`<blockquote>${markdownBlocksToRawHtml(qLines.join('\n'))}</blockquote>`)
      continue
    }
    if (i + 1 < lines.length && isMdTableRow(line) && isMdTableSep(lines[i + 1])) {
      const header = splitMdTableCells(line)
      i += 2
      const bodyRows: string[][] = []
      while (i < lines.length && isMdTableRow(lines[i])) {
        bodyRows.push(splitMdTableCells(lines[i]))
        i++
      }
      const thead = `<thead><tr>${header.map((c) => `<th>${renderMdInline(c)}</th>`).join('')}</tr></thead>`
      const tbody =
        bodyRows.length > 0
          ? `<tbody>${bodyRows.map((cells) => `<tr>${cells.map((c) => `<td>${renderMdInline(c)}</td>`).join('')}</tr>`).join('')}</tbody>`
          : ''
      blocks.push(`<table>${thead}${tbody}</table>`)
      continue
    }
    const ulMatch = /^\s*[-*]\s+(.+)$/.exec(line)
    const olMatch = /^\s*\d+[.)]\s+(.+)$/.exec(line)
    if (ulMatch || olMatch) {
      const ordered = Boolean(olMatch)
      const tag = ordered ? 'ol' : 'ul'
      const itemRe = ordered ? /^\s*\d+[.)]\s+(.+)$/ : /^\s*[-*]\s+(.+)$/
      const items: string[] = []
      while (i < lines.length) {
        const m = itemRe.exec(lines[i])
        if (!m) break
        items.push(`<li>${renderMdInline(m[1])}</li>`)
        i++
      }
      blocks.push(`<${tag}>${items.join('')}</${tag}>`)
      continue
    }
    const pLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^```/.test(lines[i].trim()) &&
      !/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(lines[i]) &&
      !/^\s*#{1,6}\s+/.test(lines[i]) &&
      !/^\s*>/.test(lines[i]) &&
      !/^\s*(?:[-*]|\d+[.)])\s+/.test(lines[i]) &&
      !(i + 1 < lines.length && isMdTableRow(lines[i]) && isMdTableSep(lines[i + 1]))
    ) {
      pLines.push(lines[i])
      i++
    }
    blocks.push(`<p>${renderMdInline(pLines.join('\n'))}</p>`)
  }
  return blocks.join('')
}

/** Render Teams Markdown (with optional safe inline `<u>` / `<mark>`) into sanitized HTML. */
export function renderTeamsMarkdownToHtml(markdown: string): string {
  if (!markdown || !markdown.trim()) return ''
  return sanitizeTeamsHtml(markdownBlocksToRawHtml(markdown))
}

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
    ADD_TAGS: ['mark', 'at'],
    ADD_ATTR: ['itemtype', 'itemid', 'data-teams-mention', 'data-teams-mention-me'],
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
        img.setAttribute('class', 'max-w-full max-h-72 rounded-[var(--r-ctl)] my-1')
        continue
      }
      // Strictly drop any non-local-proxy img src (never touch remote AMS / external tracking URLs)
      img.remove()
    }

    const links = Array.from(doc.body.querySelectorAll('a'))
    for (const link of links) {
      const href = (link.getAttribute('href') ?? '').trim()
      if (href && isSensitiveTeamsUrl(href)) {
        const text = (link.textContent ?? '').trim()
        const safeText = isSensitiveTeamsUrl(text) ? '[Teams 链接]' : redactTeamsSensitiveUrls(text)
        link.replaceWith(doc.createTextNode(safeText || '[Teams 链接]'))
        continue
      }
      link.setAttribute('target', '_blank')
      link.setAttribute('rel', 'noopener noreferrer')
    }

    const rawMentions = Array.from(
      doc.body.querySelectorAll('at, span[itemtype*="Mention"], span[data-teams-mention="1"]')
    )
    for (const mNode of rawMentions) {
      const label = (mNode.textContent ?? '').trim().replace(/^@+/, '')
      if (!label) continue
      const pill = doc.createElement('span')
      pill.setAttribute('data-teams-mention', '1')
      pill.setAttribute(
        'data-teams-mention-me',
        mNode.getAttribute('data-teams-mention-me') === '1' ? '1' : '0'
      )
      pill.textContent = `@${label}`
      mNode.replaceWith(pill)
    }

    upgradeInlineMarkdownNodes(doc, doc.body)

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

const SENSITIVE_TEAMS_URL_RE = /https?:\/\/[^\s<>"')[\]]+/gi
const SENSITIVE_TEAMS_PARAM_RE = /(?:[?&#]|^)(?:skypetoken|access_token|tempauth|graphtoken)=/i
const SENSITIVE_TEAMS_HOSTS = new Set([
  'sharepoint.com',
  'sharepoint-df.com',
  'asyncgw.teams.microsoft.com',
  'asm.skype.com',
  'ng.msg.teams.microsoft.com',
  'svc.skype.com'
])
const SENSITIVE_TEAMS_SUFFIXES = [
  '.sharepoint.com',
  '.sharepoint-df.com',
  '.asyncgw.teams.microsoft.com',
  '.asm.skype.com',
  '.ng.msg.teams.microsoft.com',
  '.svc.skype.com'
]

function isSensitiveTeamsUrl(url: string): boolean {
  if (!url) return false
  if (SENSITIVE_TEAMS_PARAM_RE.test(url)) return true
  try {
    const host = new URL(url).hostname.trim().toLowerCase().replace(/\.+$/, '')
    if (!host) return false
    if (SENSITIVE_TEAMS_HOSTS.has(host)) return true
    return SENSITIVE_TEAMS_SUFFIXES.some((s) => host.endsWith(s))
  } catch {
    return true
  }
}

/** Redact SharePoint / AsyncGW / AMS / token-bearing URLs from Teams text before display. */
export function redactTeamsSensitiveUrls(
  value: string | null | undefined,
  placeholder = '[Teams 链接]'
): string {
  const text = value ?? ''
  if (!text) return ''
  return text.replace(SENSITIVE_TEAMS_URL_RE, (matched) => {
    const stripped = matched.replace(/[.,;:!?]+$/, '')
    const suffix = matched.slice(stripped.length)
    if (!stripped) return matched
    return isSensitiveTeamsUrl(stripped) ? `${placeholder}${suffix}` : matched
  })
}

/** 搜索片段切成命中和未命中的几段。命中标记可能落在链接中间，这种链接要先拼回来才认得出。 */
export function teamsSearchSegments(snippet: string | null | undefined): SearchSegment[] {
  const plain = (snippet ?? '').replace(/<\/?mark>/g, '')
  const redacted = redactTeamsSensitiveUrls(plain)
  return redacted === plain ? markedSegments(snippet) : [{ t: redacted }]
}

const RAW_TEAMS_ID_EMBED_RE = /(?:8:orgid:|8:teamsvisitor:|8:live:|8:spool:|8:acs:|19:|28:|48:)\S+/i

/** Reject raw Teams MRIs / thread IDs (8:orgid:, 19:, 28:, 48:) and redact sensitive URLs. */
export function cleanTeamsHumanLabel(value: string | null | undefined): string | null {
  const s = (value ?? '').trim()
  if (!s) return null
  if (/^(?:8:|19:|28:|48:)/i.test(s)) return null
  if (RAW_TEAMS_ID_EMBED_RE.test(s)) return null
  const redacted = redactTeamsSensitiveUrls(s).trim()
  return redacted || null
}

/** Optional router navigation hook safe in router-less component unit tests. */
export function useOptionalNavigate(): ((opts: { to: string; search?: unknown }) => void) | null {
  const router = useRouter({ warn: false })
  if (!router || typeof router.navigate !== 'function') return null
  return (opts) => {
    void router.navigate(opts as never)
  }
}
