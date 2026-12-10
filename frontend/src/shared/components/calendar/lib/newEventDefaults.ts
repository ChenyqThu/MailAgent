// 新建日程时先填的起点：跟着正在看的日期走，而不是永远从「现在」算。

import type { CalendarView } from '@shared/router-instance'

import { isSameDay } from './format'
import { pxToMinutes, SNAP_MINUTES } from './timeGrid'

export interface NewEventDefaults {
  start: Date
  allDay: boolean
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

/** 双击时间轴的空白处：落在哪个 15 分钟格子里就从哪里开始。 */
export function newEventAtOffset(day: Date, offsetPx: number): NewEventDefaults {
  const slot = Math.floor(pxToMinutes(offsetPx) / SNAP_MINUTES) * SNAP_MINUTES
  const minutes = Math.min(Math.max(slot, 0), 24 * 60 - SNAP_MINUTES)
  return {
    start: new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes),
    allDay: false
  }
}
