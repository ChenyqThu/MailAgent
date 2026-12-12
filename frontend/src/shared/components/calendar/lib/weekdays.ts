// 阶段1·1.7 (F25/F26) — 周标签单源. 之前 5 处散落且语言混杂:
// WEEK_CHAR(CalendarToolbar) / weekDays(AgendaView) / MM_DOW(DayView MiniMonth)
// / DOW_EN(WeekView+MonthView) / DOW_EN_FULL(DayView 表头).
//
// 网格表头用短标签 (calendar.weekday.short.*: 英文 MON…, 中文 周一…), 组头等处用全称。

import type { TFunction } from 'i18next'

/** 月网格的列序 (周一首), 值是 Date.getDay() 索引。 */
export const MONTH_COLUMN_DAYS = [1, 2, 3, 4, 5, 6, 0] as const

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const
const LONG_FALLBACK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const

/** Date.getDay() 索引 (周日=0) → 本地化周几全称 ('周日' / 'Sun'). */
export function weekdayLong(t: TFunction, day: number): string {
  return t(`calendar.weekday.long.${DAY_KEYS[day]}`, LONG_FALLBACK[day])
}

/** Date.getDay() 索引 (周日=0) → 网格表头的短标签 ('周一' / 'MON'). */
export function weekdayShort(t: TFunction, day: number): string {
  return t(`calendar.weekday.short.${DAY_KEYS[day]}`, LONG_FALLBACK[day])
}
