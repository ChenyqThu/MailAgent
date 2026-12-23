// 日程表单的值和提交内容之间的换算。完整表单和拖动新建的小卡片共用。

import type { EventCreateOpts } from '@shared/api/types'
import type { NewEventPrefill } from '@shared/state/new-event'

import type { EventFormDraft } from './eventFormDrafts'
import { pad, ymd } from './format'
import { diffLocalDays, localDay } from './monthGrid'
import { buildRRule, defaultRRuleState, WEEKDAYS } from './rrule'
import { addLocalDays } from './timeGrid'

const HOUR_MS = 60 * 60 * 1000

/** Date → 'YYYY-MM-DDTHH:MM' (本地时区, datetime-local 友好). */
export function toDatetimeLocal(d: Date): string {
  return `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 'YYYY-MM-DDTHH:MM' (本地) → ISO with local tz offset.
 *  CLI _parse_iso_datetime_strict 要求 tz, 这里附本地 offset 保留语义. */
export function localToIsoWithOffset(localStr: string): string {
  const [datePart, timePart] = localStr.split('T')
  const [y, mo, d] = datePart.split('-').map(Number)
  const [h, mi] = timePart.split(':').map(Number)
  const dt = new Date(y, mo - 1, d, h, mi)
  const tzOff = -dt.getTimezoneOffset()
  const sign = tzOff >= 0 ? '+' : '-'
  const tzH = pad(Math.floor(Math.abs(tzOff) / 60))
  const tzM = pad(Math.abs(tzOff) % 60)
  return `${datePart}T${timePart}:00${sign}${tzH}:${tzM}`
}

/** date str ± n 天 (UTC 运算, 避免本地时区偏移导致跨日). */
export function addDaysToDateStr(ds: string, n: number): string {
  const [y, mo, d] = ds.split('-').map(Number)
  const dt = new Date(Date.UTC(y, mo - 1, d + n))
  return dt.toISOString().slice(0, 10)
}

/** 'YYYY-MM-DD…' 那一天在重复规则里的写法（'MO'…'SU'）。 */
export function weekdayOf(dateStr: string): string {
  const [y, mo, d] = dateStr.slice(0, 10).split('-').map(Number)
  return WEEKDAYS[(new Date(y, mo - 1, d).getDay() + 6) % 7]
}

/** 新建时先填的值。没给起点就从大约一小时后的整点或半点开始；没给终点就是一小时，全天则是当天。 */
export function newEventValues(prefill: NewEventPrefill): EventFormDraft {
  const start = prefill.start ?? new Date(Date.now() + HOUR_MS)
  if (!prefill.start) start.setMinutes(Math.floor(start.getMinutes() / 30) * 30, 0, 0)
  const isAllDay = prefill.allDay ?? false
  const hourLater = start.getTime() + HOUR_MS
  // 全天时两组输入框都跨同样的天数，取消「全天」后结束日期不变。
  const days =
    isAllDay && prefill.end
      ? diffLocalDays(localDay(prefill.end.getTime()), localDay(start.getTime()))
      : 0
  const end = isAllDay ? addLocalDays(hourLater, days) : (prefill.end?.getTime() ?? hourLater)
  return {
    summary: prefill.summary ?? '',
    startLocal: toDatetimeLocal(start),
    endLocal: toDatetimeLocal(new Date(end)),
    isAllDay,
    startDate: ymd(start),
    endDate: ymd(new Date(addLocalDays(start.getTime(), days))),
    location: prefill.location ?? '',
    description: prefill.description ?? '',
    calendarName: prefill.calendarName ?? '',
    chips: prefill.attendees ?? [],
    rruleState: defaultRRuleState(),
    rruleDirty: false,
    attendeesDirty: false,
    descriptionDirty: false
  }
}

/** 全天: UTC midnight Z + end exclusive (inclusive endDate +1); 非全天: 本地 datetime + tz offset. */
export function isosOf(v: EventFormDraft): { startIso: string; endIso: string } {
  return v.isAllDay
    ? {
        startIso: `${v.startDate}T00:00:00Z`,
        endIso: `${addDaysToDateStr(v.endDate, 1)}T00:00:00Z`
      }
    : { startIso: localToIsoWithOffset(v.startLocal), endIso: localToIsoWithOffset(v.endLocal) }
}

export function createOptsOf(v: EventFormDraft): EventCreateOpts {
  return {
    summary: v.summary,
    ...isosOf(v),
    location: v.location || undefined,
    description: v.description || undefined,
    attendees: v.chips.length > 0 ? v.chips : undefined,
    calendarName: v.calendarName || undefined,
    rrule: buildRRule(v.rruleState) || undefined,
    isAllDay: v.isAllDay || undefined
  }
}
