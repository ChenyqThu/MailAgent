// 撰写内容的本地恢复槽。标签快照只覆盖主窗口里开着标签的邮件，而且只在首次改动和卸载时写；
// 恢复槽覆盖所有撰写（写新邮件、独立窗口里的回复），输入过程中持续写入 localStorage，所以
// 退出、崩溃、重载之后还能接着写。发出、丢弃、存成草稿之后清除。
//
// 写入前会精简（去掉内嵌图片，过长的正文只留文字）。要一字不差地放回撰写窗口时（撤销发送、
// 撤销丢弃），走内存里的交接，不经过这里。

import {
  readComposeTabDraft,
  type ComposeTabDraft,
  type ComposeTabDraftMode
} from '@shared/components/email/compose/composeTabDraft'
import { plaintextToHtml } from '@shared/lib/plaintext_html'

/** 一个撰写面板写的是什么：哪封邮件、哪种方式。写新邮件时 internalId 不起作用。 */
export interface ComposePlace {
  readonly mode: ComposeTabDraftMode
  readonly internalId: number
}

export function composePlaceKey({ mode, internalId }: ComposePlace): string {
  if (mode === 'new') return 'new'
  return mode === 'draft-edit' ? `draft:${internalId}` : `${mode}:${internalId}`
}

// ── 恢复槽 ───────────────────────────────────────────────────────────────

const STORAGE_PREFIX = 'mailagent.composeRecovery.v1:'
const NEW_PREFIX = 'new:'
/** 槽位上限，超过时丢最旧的。 */
const MAX_SLOTS = 20
/** 正文超过这个长度就只存文字：localStorage 总共只有几 MB，还要给别的功能用。 */
const MAX_BODY_CHARS = 200_000

const INLINE_IMAGE_RE = /<img\b[^>]*\bsrc\s*=\s*(["'])data:[^"']*\1[^>]*>/gi

/** 写新邮件没有对象可以当键，每次打开用一个新的：两封没写完的新邮件互不覆盖。 */
export function createNewSlotKey(): string {
  return `${NEW_PREFIX}${crypto.randomUUID()}`
}

function htmlToPlainText(html: string): string {
  const withBreaks = html.replace(/<br\s*\/?>|<\/(?:p|div|li|h[1-6]|tr|blockquote|pre)>/gi, '$&\n')
  return new DOMParser().parseFromString(withBreaks, 'text/html').body.textContent ?? ''
}

function slim(draft: ComposeTabDraft): ComposeTabDraft {
  if (draft.bodyHtml === null) return draft
  let body = draft.bodyHtml.replace(INLINE_IMAGE_RE, '')
  if (body.length > MAX_BODY_CHARS) {
    body = plaintextToHtml(htmlToPlainText(body).slice(0, MAX_BODY_CHARS))
  }
  return body === draft.bodyHtml ? draft : { ...draft, bodyHtml: body, trimmed: true }
}

function slotKeys(): string[] {
  const keys: string[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (key?.startsWith(STORAGE_PREFIX)) keys.push(key.slice(STORAGE_PREFIX.length))
  }
  return keys
}

function slotsByAge(): Array<{ key: string; savedAtMs: number }> {
  return slotKeys()
    .map((key) => ({ key, savedAtMs: readRecoverySlot(key)?.savedAtMs ?? 0 }))
    .sort((a, b) => a.savedAtMs - b.savedAtMs)
}

export function readRecoverySlot(key: string): ComposeTabDraft | null {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + key)
    return raw === null ? null : readComposeTabDraft(JSON.parse(raw))
  } catch {
    return null
  }
}

export function writeRecoverySlot(key: string, draft: ComposeTabDraft): void {
  try {
    const isNewSlot = localStorage.getItem(STORAGE_PREFIX + key) === null
    if (isNewSlot) {
      const slots = slotsByAge()
      for (const old of slots.slice(0, Math.max(0, slots.length - MAX_SLOTS + 1))) {
        clearRecoverySlot(old.key)
      }
    }
    localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(slim(draft)))
  } catch (err) {
    // 配额满或存储不可用：撰写照常进行，只是这一刻没有本地备份。
    console.warn('[compose-recovery] 写入失败', err)
  }
}

export function clearRecoverySlot(key: string): void {
  try {
    localStorage.removeItem(STORAGE_PREFIX + key)
  } catch {
    // 存储不可用时本来就没写进去。
  }
}

/** 最近一封没写完的新邮件。 */
export function latestNewSlotKey(): string | null {
  try {
    return (
      slotsByAge()
        .filter(({ key }) => key.startsWith(NEW_PREFIX))
        .at(-1)?.key ?? null
    )
  } catch {
    return null
  }
}

// ── 内存交接 ─────────────────────────────────────────────────────────────

export interface ComposeHandoff {
  draft: ComposeTabDraft
  /** 写新邮件时接着用哪个恢复槽。 */
  slotKey?: string
  focusBody?: boolean
  /** 与 focusBody 一起用：光标放回原来的位置，缺省放在正文末尾。 */
  bodySelection?: { from: number; to: number }
  /** 焦点放回这个名称（aria-label）的输入框。 */
  focusField?: string
  /** 换回复方式带过来的正文：预填到了也不再填入或提示插入建议回复。 */
  bodyFinal?: boolean
  /** 换回复方式带过来的收件人都是用户自己加的；新方式恰好也会自动带入时，再换回去仍要留下。 */
  added?: readonly string[]
}

const handoffs = new Map<string, ComposeHandoff>()

/** 留给下一个在这个位置打开的撰写面板：它打开后原样放回这份内容，优先于其他来源。 */
export function stashComposeHandoff(place: ComposePlace, handoff: ComposeHandoff): void {
  handoffs.set(composePlaceKey(place), handoff)
}

export function peekComposeHandoff(place: ComposePlace): ComposeHandoff | null {
  return handoffs.get(composePlaceKey(place)) ?? null
}

export function dropComposeHandoff(place: ComposePlace, handoff: ComposeHandoff): void {
  const key = composePlaceKey(place)
  if (handoffs.get(key) === handoff) handoffs.delete(key)
}

// ── 打开撰写时用哪一份 ───────────────────────────────────────────────────

export interface ComposeRestore {
  draft: ComposeTabDraft
  /** 'slot' = 上次没发出、也没存成草稿的内容，面板要说明它是恢复出来的。 */
  from: 'handoff' | 'tab' | 'slot'
  handoff?: ComposeHandoff
}

/** 交接优先；标签快照和恢复槽取较新的，一样新时取标签快照（它没有精简过）。 */
export function resolveComposeRestore(
  place: ComposePlace,
  slotKey: string,
  tabDraft: ComposeTabDraft | null
): ComposeRestore | null {
  const handoff = peekComposeHandoff(place)
  if (handoff !== null) return { draft: handoff.draft, from: 'handoff', handoff }
  const tab = tabDraft?.mode === place.mode ? tabDraft : null
  const slot = readRecoverySlot(slotKey)
  if (slot !== null && slot.mode === place.mode) {
    if (tab === null || (slot.savedAtMs ?? 0) > (tab.savedAtMs ?? 0)) {
      return { draft: slot, from: 'slot' }
    }
  }
  return tab === null ? null : { draft: tab, from: 'tab' }
}

/** Test escape. */
export function __resetComposeRecovery(): void {
  handoffs.clear()
  for (const key of slotKeys()) clearRecoverySlot(key)
}
