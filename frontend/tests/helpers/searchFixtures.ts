// 统一搜索的假后端：按契约分页返回，数据全部虚构。

import type {
  SearchItem,
  SearchKind,
  SearchMailItem,
  SearchResponse
} from '../../src/shared/api/types/search'
import type { SearchParams } from '../../src/shared/api/search'

export function mail(id: number, title: string, date: string, over: object = {}): SearchMailItem {
  return {
    id: `mail:${id}`,
    kind: 'mail',
    who: '王小明',
    who_hit: false,
    title: [{ t: title }],
    snippet: [],
    matched: 'title',
    date,
    ref: { internal_id: id, mailbox: '收件箱' },
    ...over
  }
}

export function teams(id: number, text: string, date: string): SearchItem {
  return {
    id: `teams:${id}`,
    kind: 'teams',
    who: '李四',
    who_hit: false,
    title: [{ t: text }],
    snippet: [],
    matched: 'body',
    date,
    ref: { conversation_id: 'c1', message_id: id, thread_root_id: null, chat_type: 'group' },
    chat_title: '项目群'
  }
}

/** 从 2026 年 12 月往回 `months` 个月，每月 `perMonth` 封。 */
export function manyMails(months: number, perMonth: number): SearchMailItem[] {
  return Array.from({ length: months * perMonth }, (_, i) => {
    const back = Math.floor(i / perMonth)
    const day = String(28 - Math.floor(((i % perMonth) * 27) / perMonth)).padStart(2, '0')
    const month = new Date(Date.UTC(2026, 11 - back, 1)).toISOString().slice(0, 7)
    return mail(i + 1, `周报 ${i + 1}`, `${month}-${day}T12:00:00Z`)
  })
}

export interface FakeData {
  items: SearchItem[]
  best?: SearchItem[]
  weak?: number
  over?: Partial<SearchResponse>
  snapshot?: string
}

export function respond(
  { items, best = [], weak = 0, over = {}, snapshot = 's1' }: FakeData,
  params: SearchParams,
  { offset, limit }: { offset: number; limit: number }
): SearchResponse {
  const shown = params.kind === 'all' ? items : items.filter((item) => item.kind === params.kind)
  const months: SearchResponse['months'] = []
  for (const { date } of shown) {
    const month = (date ?? '').slice(0, 7)
    if (month === '') continue
    const last = months.at(-1)
    if (last?.month === month) last.count += 1
    else months.push({ month, count: 1 })
  }
  const n = (kind: SearchKind): number => items.filter((item) => item.kind === kind).length
  return {
    query: { terms: [params.q], conditions: [], sort: 'default', warnings: [] },
    counts: {
      all: items.length,
      weak,
      mail: n('mail'),
      teams: n('teams'),
      matter: n('matter'),
      file: n('file'),
      person: n('person')
    },
    failed: [],
    best,
    months,
    items: shown.slice(offset, offset + limit),
    offset,
    total: shown.length,
    snapshot,
    took_ms: 1,
    ...over
  }
}
