import type React from 'react'
import type { PaletteCommand } from '@shared/state/command-context'
import type { PaletteScope } from './paletteMatters'

function resolveBuildTarget(): string | undefined {
  const metaTarget = (import.meta as unknown as { env?: { VITE_BUILD_TARGET?: string } }).env
    ?.VITE_BUILD_TARGET
  if (metaTarget) return metaTarget
  if (typeof process !== 'undefined') return process.env?.VITE_BUILD_TARGET
  return undefined
}

// G-A7 ① — 远程 web build 上 runSearchAgent 必返 E_UNSUPPORTED（LLM key 在桌面）。
export const IS_WEB = resolveBuildTarget() === 'web'

export const MAX_EMAIL_HITS = 50
export const MAX_JUMP_MAILBOXES = 3
// 通讯录 WP4「人」组：面板展示 8 条；服务端 limit 取 16 留出客户端滤 hidden 的余量。
export const MAX_CONTACT_HITS = 8
export const CONTACT_FETCH_LIMIT = 16
export const DEBOUNCE_MS = 250
export const MAX_SETTINGS_HITS = 4

const CJK_RATIO_THRESHOLD = 0.4
const CJK_RE = /[一-鿿㐀-䶿豈-﫿぀-ヿ]/g

// Static syntax legend shown in the empty-result tile.
export const SEARCH_SYNTAX_HINTS: ReadonlyArray<{ token: string; labelKey: string }> = [
  { token: 'from:', labelKey: 'palette.email.syntaxFrom' },
  { token: 'after:', labelKey: 'palette.email.syntaxAfter' },
  { token: 'has:attachment', labelKey: 'palette.email.syntaxHas' },
  { token: 'is:unread', labelKey: 'palette.email.syntaxUnread' }
]

// G-B3 — facet chips: clickable DSL tokens that toggle in/out of the query.
export const FIXED_FACETS: ReadonlyArray<{ token: string; labelKey: string }> = [
  { token: 'is:unread', labelKey: 'palette.facet.unread' },
  { token: 'has:attachment', labelKey: 'palette.facet.hasAttachment' }
]

/** 可以单独出错、单独重试的几路搜索。 */
export type PaletteProvider = 'matter' | 'contact' | 'library' | 'email'

export type Group =
  | PaletteProvider
  | 'jump'
  | 'recall'
  | 'command'
  | 'ai'
  | 'settings'
  | 'actions'
  /** 页面登记的命令，一次登记一组。 */
  | `context:${string}`

export interface JumpRow {
  id: string
  icon: React.ReactNode
  label: React.ReactNode
  isAiEntry?: boolean
  run(): void
}

export interface ContextGroup {
  group: Group
  title: string
  commands: readonly PaletteCommand[]
}

/** 最近搜索、已保存的搜索。 */
export interface RecallRow {
  id: string
  kind: 'history' | 'saved'
  label: string
  run(): void
  remove(): void
}

export interface SettingsRow {
  id: string
  label: string
  tabLabel: string
  run(): void
}

export interface ActionRow {
  id: string
  icon: React.ReactNode
  label: string
  meta: string
  iconTone: 'ok' | 'info'
  run(): void
}

export interface FlatEntry {
  /** 在整个面板里唯一。高亮按它跟随，结果刷新后不会落到别的行上。 */
  id: string
  group: Group
  isAiEntry?: boolean
  /** 只有没有别的行可选时，才默认高亮它。 */
  lowPriority?: boolean
  /** 还是上一次查询的结果，当前查询的还没到。 */
  stale?: boolean
  run(): void | Promise<void>
  /** ⌘⌫ 删除这一行。 */
  remove?(): void
}

/** 没有用方向键或鼠标选过时，高亮停在哪一行；没有可选的行时返回 -1。 */
export function defaultHighlight(flat: readonly FlatEntry[]): number {
  const pick = (match: (entry: FlatEntry) => boolean): number => flat.findIndex(match)
  for (const index of [
    pick((entry) => entry.group === 'ai'),
    pick((entry) => !entry.isAiEntry && !entry.lowPriority),
    pick((entry) => !entry.isAiEntry)
  ]) {
    if (index >= 0) return index
  }
  return flat.length > 0 ? 0 : -1
}

/** 底栏「↩」后面的说明（palette.kbd.* 的键）：按高亮行实际会做的事。 */
export function enterHintKey(entry: FlatEntry | undefined): string {
  if (!entry) return 'palette.kbd.open'
  if (entry.isAiEntry) return 'palette.kbd.aiSearch'
  if (entry.group === 'recall') return 'palette.kbd.search'
  if (
    entry.group === 'command' ||
    entry.group === 'actions' ||
    entry.group.startsWith('context:') ||
    entry.id.endsWith(':retry')
  ) {
    return 'palette.kbd.run'
  }
  return 'palette.kbd.open'
}

export interface ScopeItem {
  id: PaletteScope
  count: number
}

export function detectLang(s: string): 'zh' | 'en' {
  if (!s) return 'en'
  const matches = s.match(CJK_RE)
  const ratio = matches ? matches.length / s.length : 0
  return ratio >= CJK_RATIO_THRESHOLD ? 'zh' : 'en'
}
