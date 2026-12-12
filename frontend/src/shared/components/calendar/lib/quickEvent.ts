// ⌘K 里的一句话新建：「新建日程 明天 15:00 评审」「new event fri 3pm sync」。拆出日期、时刻和
// 写明的邮箱，剩下的当标题。只用来预填表单，用户确认后才保存；认不出的词留在标题里，不猜。

import type { EventAttendeeInput } from '@shared/api/types'

export interface QuickEvent {
  summary: string
  /** 没写日期也没写时刻时不给，表单用默认时间。 */
  start?: Date
  attendees?: EventAttendeeInput[]
}

const PREFIX = /^\s*(?:新建日程|new\s+event\b)\s*/i
const ZH_WEEKDAY: Record<string, number> = {
  日: 0,
  天: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6
}
const EN_WEEKDAY: Record<string, number> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6
}
const EMAIL = /(?:(?:和|与|跟|\bwith|\band)\s*)?([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/gi

function dayOf(now: Date, offset: number): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset)
}

/** 周 X：今天起最近的那一天；下周 X：下周（周一开始）的那一天。 */
function weekday(now: Date, target: number, nextWeek: boolean): Date {
  if (!nextWeek) return dayOf(now, (target - now.getDay() + 7) % 7)
  const toNextMonday = (8 - now.getDay()) % 7 || 7
  return dayOf(now, toNextMonday + ((target + 6) % 7))
}

function monthDay(now: Date, month: number, day: number): Date | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const d = new Date(now.getFullYear(), month - 1, day)
  return d < dayOf(now, 0) ? new Date(now.getFullYear() + 1, month - 1, day) : d
}

type Take = (re: RegExp) => RegExpExecArray | null

function takeDate(take: Take, now: Date): Date | null {
  const rel = take(/(大后天|后天|明天|今天)/)
  if (rel) return dayOf(now, { 今天: 0, 明天: 1, 后天: 2, 大后天: 3 }[rel[1]!]!)
  const zhWeek = take(/(下)?(?:周|星期|礼拜)([一二三四五六日天])/)
  if (zhWeek) return weekday(now, ZH_WEEKDAY[zhWeek[2]!]!, !!zhWeek[1])
  const zhDate = take(/(\d{1,2})月(\d{1,2})[日号]?/)
  if (zhDate) return monthDay(now, Number(zhDate[1]), Number(zhDate[2]))
  const enRel = take(/\b(today|tomorrow)\b/i)
  if (enRel) return dayOf(now, enRel[1]!.toLowerCase() === 'today' ? 0 : 1)
  const enWeek = take(
    /\b(next\s+)?(sun(?:day)?|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs(?:day)?)?|fri(?:day)?|sat(?:urday)?)\b/i
  )
  if (enWeek) return weekday(now, EN_WEEKDAY[enWeek[2]!.slice(0, 3).toLowerCase()]!, !!enWeek[1])
  const slash = take(/\b(\d{1,2})\/(\d{1,2})\b/)
  if (slash) return monthDay(now, Number(slash[1]), Number(slash[2]))
  return null
}

/** 返回 [时, 分]。 */
function takeTime(take: Take): [number, number] | null {
  const en = take(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i)
  if (en) {
    const h = Number(en[1]) % 12
    return [en[3]!.toLowerCase() === 'pm' ? h + 12 : h, Number(en[2] ?? 0)]
  }
  const zh = take(
    /(上午|早上|中午|下午|晚上)?\s*(\d{1,2})(?:[:：](\d{2})|点(?:(半)|(\d{1,2})分?)?)/
  )
  if (!zh) return null
  let h = Number(zh[2])
  const period = zh[1]
  if ((period === '下午' || period === '晚上') && h < 12) h += 12
  if (period === '中午' && h < 11) h += 12
  const m = zh[3] !== undefined ? Number(zh[3]) : zh[4] ? 30 : Number(zh[5] ?? 0)
  return h < 24 && m < 60 ? [h, m] : null
}

export function parseQuickEvent(input: string, now: Date): QuickEvent | null {
  const prefix = PREFIX.exec(input)
  if (!prefix) return null
  let rest = input.slice(prefix[0].length)
  if (rest.trim() === '') return null

  const attendees: EventAttendeeInput[] = []
  rest = rest.replace(EMAIL, (_m, email: string) => {
    attendees.push({ email })
    return ' '
  })
  const take: Take = (re) => {
    const m = re.exec(rest)
    if (m) rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}`
    return m
  }
  const date = takeDate(take, now)
  const time = takeTime(take)

  let start: Date | undefined
  if (date)
    start = new Date(date.getFullYear(), date.getMonth(), date.getDate(), ...(time ?? [9, 0]))
  else if (time) {
    start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), ...time)
    if (start <= now) start.setDate(start.getDate() + 1)
  }
  return {
    summary: rest.replace(/\s+/g, ' ').trim(),
    ...(start ? { start } : {}),
    ...(attendees.length > 0 ? { attendees } : {})
  }
}
