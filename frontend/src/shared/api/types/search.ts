// 统一搜索的响应形状，约定见 docs/plans/search-optimization/contract.md。

export const SEARCH_KINDS = ['mail', 'teams', 'matter', 'file', 'person'] as const
export type SearchKind = (typeof SEARCH_KINDS)[number]

export interface SearchSegment {
  t: string
  hit?: boolean
}

export interface SearchThreadMail {
  internal_id: number
  who: string
  date: string
  snippet: SearchSegment[]
}

interface ItemBase {
  /** 类型加主键，如 `mail:123`，全局唯一。 */
  id: string
  who: string
  who_hit: boolean
  title: SearchSegment[]
  /** 标题已经全部命中时为空。 */
  snippet: SearchSegment[]
  matched: 'name' | 'title' | 'who' | 'filename' | 'body' | 'attachment'
  /** 联系人为 null。 */
  date: string | null
}

export interface SearchMailItem extends ItemBase {
  kind: 'mail'
  ref: { internal_id: number; mailbox: string | null }
  /** 会话里命中的邮件，2 封及以上才有，最多 20 封。 */
  thread?: SearchThreadMail[]
  thread_count?: number
  filename?: string
}

export interface SearchTeamsItem extends ItemBase {
  kind: 'teams'
  ref: {
    conversation_id: string
    message_id: number
    thread_root_id: number | null
    chat_type: string
  }
  /** 一对一时为空。 */
  chat_title?: string | null
  day_count?: number
}

export interface SearchMatterItem extends ItemBase {
  kind: 'matter'
  ref: { public_id: string }
  status?: string
}

export interface SearchFileItem extends ItemBase {
  kind: 'file'
  ref: { file_id: number }
  ext?: string
  folder?: string
}

export interface SearchPersonItem extends ItemBase {
  kind: 'person'
  ref: { contact_id: number }
  email?: string | null
  org?: string | null
}

export type SearchItem =
  | SearchMailItem
  | SearchTeamsItem
  | SearchMatterItem
  | SearchFileItem
  | SearchPersonItem

export interface SearchCondition {
  /** 输入里的原文，移除条件时从输入里删掉一处。 */
  raw: string
  field: string
  value?: string
  since?: string
  until?: string
}

export interface SearchMonth {
  /** `2026-12` */
  month: string
  count: number
}

export type SearchCounts = Record<SearchKind | 'all' | 'weak', number>

export interface SearchResponse {
  query: {
    terms: string[]
    conditions: SearchCondition[]
    sort: 'default' | 'date' | 'oldest'
    warnings: string[]
  }
  counts: SearchCounts
  /** 查询出错的类型，其他类型照常返回。 */
  failed: SearchKind[]
  best: SearchItem[]
  /** 和 items 严格同序，用来算每个月的起始行。 */
  months: SearchMonth[]
  items: SearchItem[]
  offset: number
  total: number
  snapshot: string
  took_ms: number
}

export interface SearchSimilarResponse {
  available: boolean
  items: SearchItem[]
}
