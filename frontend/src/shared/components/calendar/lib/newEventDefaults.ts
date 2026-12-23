// 新建日程时先填的起点：跟着正在看的日期走，而不是永远从「现在」算。

import type { CalendarView } from '@shared/router-instance'

import { isSameDay } from './format'
import { pxToMinutes, SNAP_MINUTES } from './timeGrid'

export interface NewEventDefaults {
  start: Date
  allDay: boolean
}

/** 在格子里拖出来或双击出来的一段。全天时 end 是最后一天。 */
export interface NewEventRange extends NewEventDefaults {
  end: Date
}

/** 严格晚于 now 的下一个整点或半点。 */
function nextHalfHour(now: Date): Date {
  const next = new Date(now)
  next.setMinutes(now.getMinutes() < 30 ? 30 : 60, 0, 0)
  return next
}

function nineOn(day: Date): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9)
}

/** 那一天的默认开始时间：今天取下一个半点，其他日子取 9:00。 */
function startOn(day: Date, now: Date): Date {
  return isSameDay(day, now) ? nextHalfHour(now) : nineOn(day)
}

export function newEventDefaults(view: CalendarView, currentDate: Date, now: Date): NewEventDefaults {
  switch (view) {
    case 'today':
    case 'week':
      return { start: startOn(currentDate, now), allDay: false }
    case 'month':
      return newEventOnDay(currentDate, now)
    default:
      return { start: nextHalfHour(now), allDay: false }
  }
}

/** 某一天的全天日程。start 的时刻只在用户取消「全天」后用到，日期必须是那一天。 */
export function newEventOnDay(day: Date, now: Date): NewEventDefaults {
  const start = startOn(day, now)
  return { start: isSameDay(start, day) ? start : nineOn(day), allDay: true }
}

/** 月视图里从一天拖到另一天，两头都算。 */
export function newEventAcrossDays(from: Date, to: Date, now: Date): NewEventRange {
  const [first, last] = from <= to ? [from, to] : [to, from]
  return { ...newEventOnDay(first, now), end: last }
}

/** 离当天 00:00 这么多 px 落在哪个 15 分钟格子里，返回格子开头的分钟数。 */
function slotAt(offsetPx: number): number {
  const slot = Math.floor(pxToMinutes(offsetPx) / SNAP_MINUTES) * SNAP_MINUTES
  return Math.min(Math.max(slot, 0), 24 * 60 - SNAP_MINUTES)
}

const minuteOf = (day: Date, minutes: number): Date =>
  new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes)

/** 双击时间轴的空白处：从落在的那一格起一小时，不过午夜。 */
export function newEventAtOffset(day: Date, offsetPx: number): NewEventRange {
  const from = slotAt(offsetPx)
  return {
    start: minuteOf(day, from),
    end: minuteOf(day, Math.min(from + 60, 24 * 60)),
    allDay: false
  }
}

/** 在时间轴上从一处拖到另一处，上下都行：按下和松手的两格都算在内。 */
export function newEventBetween(day: Date, fromPx: number, toPx: number): NewEventRange {
  const a = slotAt(fromPx)
  const b = slotAt(toPx)
  return {
    start: minuteOf(day, Math.min(a, b)),
    end: minuteOf(day, Math.max(a, b) + SNAP_MINUTES),
    allDay: false
  }
}
