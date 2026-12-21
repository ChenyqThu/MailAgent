// 原型用的检索模型：只为让交互是真的，不是落地算法。
import { ITEMS, SEMANTIC, type Item, type Kind } from './fixtures'

export const KINDS: ReadonlyArray<[Kind, string]> = [
  ['mail', '邮件'],
  ['teams', 'Teams'],
  ['matter', '事项'],
  ['file', '文件'],
  ['person', '联系人']
]
const TODAY = new Date('2026-12-21T12:00:00')

export interface Condition {
  label: string
  /** 输入框里对应的原文，移除条件时一起删掉。 */
  raw: string
  test(it: Item): boolean
}

/** 从输入里认出时间、发件人和附件条件，剩下的才是搜索词。 */
export function parse(input: string): { terms: string[]; conditions: Condition[] } {
  const conditions: Condition[] = []
  let rest = input
  const take = (re: RegExp, make: (m: RegExpMatchArray) => Omit<Condition, 'raw'>): void => {
    const m = rest.match(re)
    if (!m) return
    conditions.push({ raw: m[0], ...make(m) })
    rest = rest.replace(m[0], ' ')
  }
  const between =
    (a: string, b: string) =>
    (it: Item): boolean =>
      !!it.date && it.date >= a && it.date <= b
  take(/上周/, () => ({ label: '上周，12月14日至20日', test: between('2026-12-14', '2026-12-20') }))
  take(/上个?月/, () => ({ label: '11月', test: between('2026-11-01', '2026-11-31') }))
  take(/(?:^|\s)(\d{1,2})月(?=\s|$)/, (m) => {
    const mm = `2026-${m[1]!.padStart(2, '0')}`
    return { label: `2026年${Number(m[1])}月`, test: between(`${mm}-01`, `${mm}-31`) }
  })
  take(/(?:from:|来自)(\S+)/, (m) => ({
    label: `来自${m[1]!}`,
    test: (it) => it.who.includes(m[1]!)
  }))
  take(/有附件|has:attachment/, () => ({ label: '有附件', test: (it) => !!it.mail?.file }))
  return { terms: rest.trim().split(/\s+/).filter(Boolean), conditions }
}

export interface Results {
  terms: string[]
  conditions: Condition[]
  best: Item[]
  /** 按时间倒序。 */
  timeline: Item[]
  people: Item[]
  weak: Item[]
  similar: Item[]
}

const BEST = 3
const BEST_MIN_TOTAL = 8

export function search(input: string): Results {
  const { terms, conditions } = parse(input)
  const pass = (it: Item): boolean => conditions.every((c) => c.test(it))
  const has = (s?: string): boolean =>
    !!s && terms.length > 0 && terms.every((t) => s.toLowerCase().includes(t.toLowerCase()))
  const scored: Array<{ it: Item; score: number }> = []
  const weak: Item[] = []
  for (const it of ITEMS) {
    if (!pass(it)) continue
    const base =
      terms.length === 0
        ? 0.6
        : has(it.title)
          ? it.kind === 'person'
            ? 1.4
            : 1
          : has(it.who)
            ? 0.9
            : has(it.mail?.file)
              ? 0.7
              : has(it.text)
                ? 0.6
                : 0
    if (base === 0) {
      if (has(it.mail?.fileText)) weak.push(it)
      continue
    }
    const days = it.date ? (TODAY.getTime() - new Date(it.date).getTime()) / 86_400_000 : 0
    scored.push({ it, score: base * (0.5 + 0.5 * 0.5 ** (days / 90)) })
  }
  const byDate = (a: Item, b: Item): number => (b.date ?? '').localeCompare(a.date ?? '')
  const all = scored.map((s) => s.it)
  return {
    terms,
    conditions,
    best:
      all.length >= BEST_MIN_TOTAL && terms.length > 0
        ? [...scored]
            .sort((a, b) => b.score - a.score)
            .slice(0, BEST)
            .map((s) => s.it)
        : [],
    timeline: all.filter((it) => it.date).sort(byDate),
    people: all.filter((it) => !it.date),
    weak: weak.sort(byDate),
    similar: /价|报|quot/i.test(input) ? SEMANTIC.filter(pass) : []
  }
}

export const monthOf = (d: string): string => d.slice(0, 7)
export const monthLabel = (m: string): string =>
  `${m.startsWith('2026') ? '' : `${m.slice(0, 4)}年`}${Number(m.slice(5, 7))}月`
export const fullDay = (d: string): string => `${monthLabel(d)}${Number(d.slice(8))}日`
export const dayInMonth = (d: string): string =>
  `${Number(d.slice(8))}日 周${'日一二三四五六'[new Date(`${d}T12:00:00`).getDay()]!}`

/** 从本月到最早一条，中间没有结果的月份也占位，间距才能代表时间。 */
export function monthSpan(items: readonly Item[]): string[] {
  const last = items[items.length - 1]?.date
  if (!last) return []
  const out: string[] = []
  let y = 2026
  let m = 12
  while (`${y}-${String(m).padStart(2, '0')}` >= monthOf(last)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`)
    if (--m === 0) {
      m = 12
      y--
    }
  }
  return out
}
