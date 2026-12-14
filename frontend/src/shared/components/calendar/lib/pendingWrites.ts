// 日历写入在本地数据追上之前的界面状态：删除中的先隐藏，改过的先显示新值，回复过的先显示
// 新状态，新建的先显示出来。useCalendarAgenda 和 useCalendarEventsInWindow 在返回前统一套用，各视图不用管。
//
// 纯函数，零 hooks import 链（同 agendaLayout.ts / monthGrid.ts）。

import type { AgendaEntry, CalendarEventOccurrence } from '@shared/api/types'
import type { PendingCreate } from '@shared/state/calendar-pending-creates'
import type { CalendarReply } from '@shared/state/calendar-replies'
import type { CalendarTimeOverride } from '@shared/state/calendar-time-override'

import { agendaOrigin, type OverlaidEntry } from './agenda-origin'
import { eventDays, eventStartMs } from './eventDays'
import { occurrenceOriginIso } from './occurrence-key'

// ── 删除 ────────────────────────────────────────────────────────────────

export type RecurrenceScope = 'this' | 'future' | 'series'

/** 删除走 `deferCommit` 时 `hide.scope` 的值。 */
export const CALENDAR_HIDE_SCOPE = 'calendar-event'

/** 一次删除盖住哪些场次。originIso 是选中那一场的原始起点。 */
export function deleteHideId(uid: string, scope: RecurrenceScope, originIso: string): string {
  return scope === 'series' ? `series:${uid}` : `${scope}:${Date.parse(originIso)}:${uid}`
}

function isDeleted(hidden: ReadonlySet<string>, uid: string, originIso: string): boolean {
  const originMs = Date.parse(originIso)
  if (hidden.has(`series:${uid}`) || hidden.has(`this:${originMs}:${uid}`)) return true
  for (const id of hidden) {
    const [scope, fromMs] = id.split(':', 2)
    if (scope === 'future' && id === `future:${fromMs}:${uid}` && originMs >= Number(fromMs)) {
      return true
    }
  }
  return false
}

export function dropDeletedOccurrences(
  occs: CalendarEventOccurrence[],
  hidden: ReadonlySet<string>
): CalendarEventOccurrence[] {
  if (hidden.size === 0) return occs
  return occs.filter((o) => !isDeleted(hidden, o.ical_uid, occurrenceOriginIso(o)))
}

export function dropDeletedEntries(
  entries: AgendaEntry[],
  hidden: ReadonlySet<string>
): AgendaEntry[] {
  if (hidden.size === 0) return entries
  return entries.filter(
    (e) =>
      e.source !== 'mail' ||
      !e.icalUid ||
      !isDeleted(hidden, e.icalUid, e.recurrenceId || agendaOrigin(e).startIso)
  )
}

// ── 新建 ────────────────────────────────────────────────────────────────

const PENDING_CREATE_UID = 'pending-create:'

/** 还没写进 Exchange 的新建日程：服务端没有这一场，不能打开详情、编辑或删除。 */
export function isPendingCreateUid(uid: string | null | undefined): boolean {
  return !!uid?.startsWith(PENDING_CREATE_UID)
}

/** 把还没同步回来的新建日程按窗口补进列表。同步回来同标题同起点的那一场之后不再补。 */
export function withPendingCreates(
  entries: AgendaEntry[],
  creates: readonly PendingCreate[],
  window: { fromIso: string; toIso: string }
): AgendaEntry[] {
  if (creates.length === 0) return entries
  const fromMs = Date.parse(window.fromIso)
  const toMs = Date.parse(window.toIso)
  const added: AgendaEntry[] = []
  for (const c of creates) {
    const { firstDay, lastDay } = eventDays(c.startIso, c.endIso, c.allDay)
    // 全天日程按日期算：存的 UTC 零点在西半球是前一天的下午。
    const inWindow = c.allDay
      ? eventStartMs(c.startIso, true) < toMs && lastDay.getTime() + 86_400_000 > fromMs
      : Date.parse(c.startIso) < toMs && Date.parse(c.endIso) > fromMs
    const synced = entries.some(
      (e) =>
        e.source === 'mail' &&
        e.title.trim() === c.title.trim() &&
        Date.parse(e.startIso) === Date.parse(c.startIso)
    )
    if (!inWindow || synced) continue
    added.push({
      id: `${PENDING_CREATE_UID}${c.id}`,
      source: 'mail',
      hot: false,
      title: c.title,
      startIso: c.startIso,
      endIso: c.endIso,
      allDay: c.allDay,
      multiDay: firstDay.getTime() !== lastDay.getTime(),
      icalUid: `${PENDING_CREATE_UID}${c.id}`,
      recurrenceId: null,
      ...(c.calendarName ? { calendarName: c.calendarName } : {})
    })
  }
  return added.length > 0 ? [...entries, ...added] : entries
}

// ── 编辑与改期 ──────────────────────────────────────────────────────────

type Overrides = Readonly<Record<string, CalendarTimeOverride>>

/** 「整个系列」的覆盖用这个键（只放标题和地点）；单场的键是 occurrenceKey。 */
export function seriesOverrideKey(uid: string): string {
  return `series:${uid}`
}

/** agenda 端点与 events 端点的 ISO 写法可能不同（Z 与 +00:00），按时刻对键。 */
function overrideLookup(
  overrides: Overrides
): (row: {
  id: number | null | undefined
  uid: string | null | undefined
  recurrenceId: string | null | undefined
  startIso: string
}) => CalendarTimeOverride | null {
  const byMoment = new Map<string, CalendarTimeOverride>()
  for (const [key, value] of Object.entries(overrides)) {
    const dash = key.indexOf('-')
    byMoment.set(`${key.slice(0, dash)}-${Date.parse(key.slice(dash + 1))}`, value)
  }
  return ({ id, uid, recurrenceId, startIso }) => {
    // 单独改过的场次有自己的标题和地点，改整个系列不动它。
    const series = uid && !recurrenceId ? overrides[seriesOverrideKey(uid)] : undefined
    const own = byMoment.get(`${id}-${Date.parse(startIso)}`)
    return series || own ? { ...series, ...own } : null
  }
}

export function overlayEntries(entries: AgendaEntry[], overrides: Overrides): AgendaEntry[] {
  if (Object.keys(overrides).length === 0) return entries
  const lookup = overrideLookup(overrides)
  return entries.map((e): AgendaEntry => {
    if (e.source !== 'mail') return e
    const ov = lookup({
      id: e.eventId,
      uid: e.icalUid,
      recurrenceId: e.recurrenceId,
      startIso: e.startIso
    })
    if (!ov) return e
    const next: OverlaidEntry = { ...e, title: ov.summary ?? e.title }
    if (ov.startIso && ov.endIso) {
      next.origin = { startIso: e.startIso, endIso: e.endIso }
      next.startIso = ov.startIso
      next.endIso = ov.endIso
      next.allDay = ov.isAllDay ?? e.allDay
      const { firstDay, lastDay } = eventDays(ov.startIso, ov.endIso, next.allDay)
      next.multiDay = firstDay.getTime() !== lastDay.getTime()
    }
    return next
  })
}

/** 一场日程现在该显示的样子。起止也换成新值，只用于展示：换过起点的不能再拿去算 occurrenceKey
 *  或 recurrenceId。 */
export function displayOccurrence(
  occ: CalendarEventOccurrence,
  overrides: Overrides,
  replies: readonly CalendarReply[]
): CalendarEventOccurrence {
  const [shown] = overlayOccurrences([occ], overrides, replies)
  const ov = overrideLookup(overrides)({
    id: occ.id,
    uid: occ.ical_uid,
    recurrenceId: occ.recurrence_id,
    startIso: occ.occurrence_start_iso
  })
  if (!ov?.startIso || !ov.endIso) return shown
  return {
    ...shown,
    occurrence_start_iso: ov.startIso,
    occurrence_end_iso: ov.endIso,
    is_all_day: ov.isAllDay ?? occ.is_all_day
  }
}

/** 这一场还没同步回来的改动（时间、标题、地点、与会者、描述）；没有就是 null。 */
export function pendingOverrideFor(
  occ: CalendarEventOccurrence,
  overrides: Overrides
): CalendarTimeOverride | null {
  return overrideLookup(overrides)({
    id: occ.id,
    uid: occ.ical_uid,
    recurrenceId: occ.recurrence_id,
    startIso: occ.occurrence_start_iso
  })
}

/** 标题、地点、与会者、回复状态换成新值；起止保持原样，occurrenceKey 才不会变。 */
export function overlayOccurrences(
  occs: CalendarEventOccurrence[],
  overrides: Overrides,
  replies: readonly CalendarReply[]
): CalendarEventOccurrence[] {
  if (Object.keys(overrides).length === 0 && replies.length === 0) return occs
  const lookup = overrideLookup(overrides)
  return occs.map((o) => {
    const ov = lookup({
      id: o.id,
      uid: o.ical_uid,
      recurrenceId: o.recurrence_id,
      startIso: o.occurrence_start_iso
    })
    const reply = pendingReplyStatus(replies, o.ical_uid, occurrenceOriginIso(o))
    if (!ov && !reply) return o
    return {
      ...o,
      summary: ov?.summary ?? o.summary,
      location: ov?.location ?? o.location,
      attendees: ov?.attendees ?? o.attendees,
      response_status: reply ?? o.response_status
    }
  })
}

// ── 回复邀请 ────────────────────────────────────────────────────────────

/** 这一场刚点过的回复；没有就是 null，按服务端的状态显示。后点的盖住先点的，回复整个系列
 *  盖住每一场。 */
export function pendingReplyStatus(
  replies: readonly CalendarReply[],
  uid: string,
  originIso: string | null
): string | null {
  const originMs = originIso === null ? null : Date.parse(originIso)
  const hit = replies.findLast(
    (r) => r.uid === uid && (r.originMs === null || r.originMs === originMs)
  )
  return hit?.status ?? null
}
