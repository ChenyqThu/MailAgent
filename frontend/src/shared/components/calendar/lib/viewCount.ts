// 来源栏底部的日程数：只数当前视图这段时间里看得见的条数（周期会议按场次算，事项和 Agent 排程也算），
// 文案按视图说清是哪段时间。月视图的格子会带上前后月的几天，这里只数这个月本身。

import type { AgendaEntry } from '@shared/api/types'
import type { CalendarView } from '@shared/router-instance'

import { addDays, startOfMonth, startOfWeek, todayStartLocal } from '../hooks/useCalendarEvents'

import { eventDays } from './eventDays'

/** 对应 calendar.statusbar.rangeCount 下的键。this* / today 表示这段时间包含今天。 */
export type ViewCountRange =
  | 'today'
  | 'day'
  | 'thisWeek'
  | 'week'
  | 'thisMonth'
  | 'month'
  | 'agenda'

export interface ViewCountWindow {
  range: ViewCountRange
  /** 本地 00:00。 */
  from: Date
  /** 本地 00:00，不含。 */
  to: Date
}

/** 周期会议表没有时间范围，返回 null。agenda 与 AgendaView 默认的 14 天一致。 */
export function viewCountWindow(
  view: CalendarView,
  currentDate: Date,
  now: Date
): ViewCountWindow | null {
  const contains = (from: Date, to: Date): boolean =>
    now.getTime() >= from.getTime() && now.getTime() < to.getTime()
  if (view === 'today') {
    const from = new Date(currentDate.getFullYear(), currentDate.getMonth(), currentDate.getDate())
    const to = addDays(from, 1)
    return { range: contains(from, to) ? 'today' : 'day', from, to }
  }
  if (view === 'week') {
    const from = startOfWeek(currentDate)
    const to = addDays(from, 7)
    return { range: contains(from, to) ? 'thisWeek' : 'week', from, to }
  }
  if (view === 'month') {
    const from = startOfMonth(currentDate)
    const to = new Date(from.getFullYear(), from.getMonth() + 1, 1)
    return { range: contains(from, to) ? 'thisMonth' : 'month', from, to }
  }
  if (view === 'agenda') {
    const from = todayStartLocal()
    return { range: 'agenda', from, to: addDays(from, 14) }
  }
  return null
}

/** 落在这段时间里的条数；跨天的只算一条。 */
export function countInWindow(entries: readonly AgendaEntry[], win: ViewCountWindow): number {
  return entries.filter((e) => {
    const { firstDay, lastDay } = eventDays(e.startIso, e.endIso, e.allDay)
    return lastDay.getTime() >= win.from.getTime() && firstDay.getTime() < win.to.getTime()
  }).length
}
