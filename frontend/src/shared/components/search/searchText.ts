// 搜索界面里的文字：日期、条件标签、预览正文。

import type { TFunction } from 'i18next'

import type { SearchCondition, SearchSegment } from '@shared/api/types/search'
import { cleanSnippet } from '@shared/lib/mail_parse'

const pad = (n: number): string => String(n).padStart(2, '0')

export function currentMonth(now = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}`
}

/** 新建一个 `Intl.DateTimeFormat` 要几十微秒，还占一块浏览器内存，成批回收时会卡住几百毫秒。
 *  一屏有几十个日期，所以同样的写法只建一次。 */
const formatters = new Map<string, Intl.DateTimeFormat>()

function format(date: Date, lang: string, options: Intl.DateTimeFormatOptions): string {
  const key = `${lang}${JSON.stringify(options)}`
  let formatter = formatters.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(lang, options)
    formatters.set(key, formatter)
  }
  return formatter.format(date)
}

/** 今年的不写年份。 */
function yearOf(date: Date): Intl.DateTimeFormatOptions {
  return date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }
}

/** `2026-12-17` 按本地时间解析，直接 new Date 会当成 UTC。 */
function parseDay(day: string): Date {
  return new Date(`${day}T12:00:00`)
}

export function monthLabel(month: string, lang: string): string {
  const date = parseDay(`${month}-01`)
  return format(date, lang, { ...yearOf(date), month: 'short' })
}

/** 12月17日 */
export function fullDay(iso: string, lang: string): string {
  const date = new Date(iso)
  return format(date, lang, { ...yearOf(date), month: 'short', day: 'numeric' })
}

/** 17日 周四。已经在月份标题下面，不再写月份。 */
export function dayInMonth(iso: string, lang: string): string {
  const date = new Date(iso)
  return `${format(date, lang, { day: 'numeric' })} ${format(date, lang, { weekday: 'short' })}`
}

function rangeText(since: string, until: string, t: TFunction, lang: string): string {
  const from = parseDay(since)
  const to = parseDay(until)
  if (since === until) return fullDay(`${since}T12:00:00`, lang)
  const sameYear = from.getFullYear() === to.getFullYear()
  const sameMonth = sameYear && from.getMonth() === to.getMonth()
  const lastDay = new Date(to.getFullYear(), to.getMonth() + 1, 0).getDate()
  if (sameYear && from.getDate() === 1 && to.getDate() === lastDay) {
    if (sameMonth) return format(from, lang, { year: 'numeric', month: 'short' })
    if (from.getMonth() === 0 && to.getMonth() === 11) {
      return format(from, lang, { year: 'numeric' })
    }
  }
  return t('search.condition.range', {
    from: fullDay(`${since}T12:00:00`, lang),
    to: sameMonth ? format(to, lang, { day: 'numeric' }) : fullDay(`${until}T12:00:00`, lang)
  })
}

export function conditionLabel(
  { raw, field, value, since, until }: SearchCondition,
  t: TFunction,
  lang: string
): string {
  if (field === 'date') {
    // 「上周」这类说法，把它实际指的日期写在后面；「9月」「after:…」本身就是日期，不重复。
    const relative = !/\d/.test(raw)
    if (since && until) {
      const range = rangeText(since, until, t, lang)
      // 「上周，报价」的 raw 带着后面的逗号。
      return relative
        ? t('search.condition.relative', { raw: raw.replace(/[，、]$/, ''), range })
        : range
    }
    if (since) return t('search.condition.since', { date: fullDay(`${since}T12:00:00`, lang) })
    if (until) return t('search.condition.until', { date: fullDay(`${until}T12:00:00`, lang) })
  }
  if (field === 'from' && value) return t('search.condition.from', { name: value })
  if (field === 'has_attachment') return t('search.condition.hasAttachment')
  return raw
}

/** 从输入里删掉这个条件的原文，只删一处。它带着的 `OR` 一起删，单独剩下的 `OR` 不是合法写法。 */
export function removeCondition(query: string, raw: string): string {
  const text = raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // 优先找前后都断开的那一处：`from:a` 也会出现在 `-from:a`、`from:ab` 里。
  // 「9月」这类说法后面可以直接接别的词。
  const match =
    new RegExp(`(?<!\\S)${text}(?!\\S)`).exec(query) ?? new RegExp(`(?<!\\S)${text}`).exec(query)
  if (!match) return query
  const before = query.slice(0, match.index).trimEnd()
  const after = query.slice(match.index + raw.length).trimStart()
  const joined = /(^|\s)OR$/.test(before)
    ? `${before.slice(0, -2)} ${after}`
    : `${before} ${after.replace(/^OR(?!\S)/, '')}`
  return joined.replace(/\s+/g, ' ').trim()
}

/** 预览正文里标出搜索词。 */
export function markTerms(text: string, terms: readonly string[]): SearchSegment[] {
  const words = terms.filter((term) => term !== '')
  if (words.length === 0) return [{ t: text }]
  const pattern = words.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  return text
    .split(new RegExp(`(${pattern})`, 'gi'))
    .map((part, i) => (i % 2 ? { t: part, hit: true } : { t: part }))
    .filter((part) => part.t !== '')
}

export type TextBlock = { kind: 'text'; text: string } | { kind: 'table'; rows: string[][] }

const MAX_BLOCKS = 120
const MAX_TABLE_ROWS = 40

/** 把 markdown 正文拆成预览用的段落和表格，去掉标记。只取开头一部分。 */
export function textBlocks(markdown: string): TextBlock[] {
  const blocks: TextBlock[] = []
  for (const line of markdown.split(/\r?\n/)) {
    if (blocks.length >= MAX_BLOCKS) break
    const text = cleanSnippet(line, Infinity)
    if (text === null) continue
    const cells = /^\s*\|(.+)\|\s*$/
      .exec(line)?.[1]
      .split('|')
      .map((cell) => cell.trim())
    if (cells === undefined) {
      blocks.push({ kind: 'text', text })
      continue
    }
    const last = blocks.at(-1)
    if (last?.kind !== 'table') blocks.push({ kind: 'table', rows: [cells] })
    else if (last.rows.length < MAX_TABLE_ROWS) last.rows.push(cells)
  }
  return blocks
}

export const plainText = (parts: readonly SearchSegment[]): string =>
  parts.map((part) => part.t).join('')

/** 后端的片段里命中词包在 `<mark>` 里，其余是纯文本。 */
export function markedSegments(html: string | null | undefined): SearchSegment[] {
  return (html ?? '')
    .split(/<mark>(.*?)<\/mark>/s)
    .map((text, i) => (i % 2 ? { t: text, hit: true } : { t: text }))
    .filter((part) => part.t !== '')
}
