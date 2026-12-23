// F32 — Calendar 模块跨 view 共享的纯 format helpers.
// 老代码 DayView/WeekView/MonthView/AgendaView/EventBlock/EventDetailPanel/
// EventFormModal 各自重复定义 pad / ymd / shortTime / isSameDay /
// isTodayLocal 5 个 helpers (~17 处), 抽到这里所有 view 共用.
//
// 不放 hooks/useCalendarEvents.ts 里, 那是 react-query hook 文件, format
// helpers 是纯函数无 hook 依赖, 单独文件更清晰且单测友好.

import type { TFunction } from 'i18next'

import { eventDays } from './eventDays'
import { weekdayLong } from './weekdays'

/** 数字补零到 2 位 (e.g. 5 → "05"). 时分秒格式化用. */
export function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** Date → "YYYY-MM-DD" 本地时区. mini-month / 日历 group key 通用. */
export function ymd(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** ISO datetime string → "HH:MM" 本地时区. 事件时间块 + agenda time 共用. */
export function shortTime(iso: string): string {
  const d = new Date(iso)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 日历格子里的时刻「9:30」，小时不补零，省出一位给标题。 */
export function clockTime(iso: string): string {
  const d = new Date(iso)
  return `${d.getHours()}:${pad(d.getMinutes())}`
}

/** 格子里的一段「9:30 – 11:00」：拖动预览和还没建的草稿。 */
export function clockRangeText(start: Date, end: Date): string {
  return `${clockTime(start.toISOString())} – ${clockTime(end.toISOString())}`
}

/** 提示里的起止时刻「09:30 – 11:00」；`withDate` 时前面带上开始那天的 M/D 和星期（挪到了别的
 *  日子）。 */
export function timeRangeText(
  startIso: string,
  endIso: string,
  withDate: boolean,
  t: TFunction
): string {
  const time = `${shortTime(startIso)} – ${shortTime(endIso)}`
  if (!withDate) return time
  const start = new Date(startIso)
  return `${start.getMonth() + 1}/${start.getDate()} ${weekdayLong(t, start.getDay())} ${time}`
}

/** 「3 月 18 日」；不是今年才带年份。 */
export function dayText(t: TFunction, d: Date, withYear = !isThisYear(d)): string {
  const m = d.getMonth() + 1
  const parts = {
    y: d.getFullYear(),
    month: t(`calendar.month.${m}`, `${m} 月`),
    d: d.getDate()
  }
  return withYear
    ? t('calendar.shared.dayWithYear', '{y} 年 {month} {d} 日', parts)
    : t('calendar.shared.day', '{month} {d} 日', parts)
}

/** 「3 月 18 日 周三」。 */
export function dayAndWeekdayText(t: TFunction, d: Date): string {
  return t('calendar.shared.dayAndWeekday', '{day} {weekday}', {
    day: dayText(t, d),
    weekday: weekdayLong(t, d.getDay())
  })
}

/** 「3 月 18 日 周三 14:00」。 */
export function momentText(t: TFunction, iso: string): string {
  return `${dayAndWeekdayText(t, new Date(iso))} ${shortTime(iso)}`
}

/** 日程的起止：「3 月 18 日 周三 14:00 – 14:30」，跨天时两头都写日期，全天写「全天」。 */
export function eventTimeText(
  t: TFunction,
  startIso: string,
  endIso: string,
  isAllDay: boolean
): string {
  if (isAllDay) {
    const { firstDay, lastDay } = eventDays(startIso, endIso, true)
    const days = isSameDay(firstDay, lastDay)
      ? dayAndWeekdayText(t, firstDay)
      : `${dayAndWeekdayText(t, firstDay)} – ${dayAndWeekdayText(t, lastDay)}`
    return `${days} ${t('calendar.shared.allDay', '全天')}`
  }
  const sameDay = isSameDay(new Date(startIso), new Date(endIso))
  return `${momentText(t, startIso)} – ${sameDay ? shortTime(endIso) : momentText(t, endIso)}`
}

function isThisYear(d: Date): boolean {
  return d.getFullYear() === new Date().getFullYear()
}

/** 两个 Date 是否同一天 (本地时区, 不比时间). */
export function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getDate() === b.getDate() &&
    a.getMonth() === b.getMonth() &&
    a.getFullYear() === b.getFullYear()
  )
}

/** d 是否就是 "今天" (本地时区). */
export function isTodayLocal(d: Date): boolean {
  return isSameDay(d, new Date())
}
