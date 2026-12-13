// 键盘改期：⌥↑ / ⌥↓ 把选中的日程提前或推后 15 分钟，⌥← / ⌥→ 挪到前一天或后一天。
// 和拖动改期走同一个入口（onReschedule = useEventReschedule）：撤销、周期会议只改这一场、
// 失败回弹都在那里。哪一场能改由调用方决定（getTarget 返回 null = 现在没有能改的）。

import type { CalendarEventOccurrence } from '@shared/api/types'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { useCalendarTimeOverrides } from '@shared/state/calendar-time-override'

import type { EventRescheduleInput } from '../EventBlock'
import { occurrenceKey } from '../lib/occurrence-key'
import { SNAP_MINUTES, addLocalDays } from '../lib/timeGrid'

import { calendarKeysYield } from './useCalendarShortcuts'

/** 推后 15 分钟（step 为负是提前）。 */
export const nudgeByMinutes =
  (step: number) =>
  (ms: number): number =>
    ms + step * SNAP_MINUTES * 60_000
/** 挪到后一天（step 为负是前一天）。 */
export const nudgeByDays =
  (step: number) =>
  (ms: number): number =>
    addLocalDays(ms, step)

/** 键盘和 ⌘K 共用：把这一场按 shift 挪动后的起止。刚改过还没同步回来时，从改过之后的时间接着挪。 */
export function nudgedTimes(
  occ: CalendarEventOccurrence,
  shift: (ms: number) => number
): EventRescheduleInput {
  const shown = useCalendarTimeOverrides.getState().overrides[occurrenceKey(occ)]
  const startMs = Date.parse(shown?.startIso ?? occ.occurrence_start_iso)
  const endMs = Date.parse(shown?.endIso ?? occ.occurrence_end_iso)
  const nextStart = shift(startMs)
  return {
    startIso: new Date(nextStart).toISOString(),
    endIso: new Date(nextStart + (endMs - startMs)).toISOString(),
    mode: 'move'
  }
}

export function useNudgeShortcuts(
  getTarget: () => CalendarEventOccurrence | null,
  onReschedule: ((occ: CalendarEventOccurrence, next: EventRescheduleInput) => void) | undefined
): void {
  const nudge = (evt: KeyboardEvent, shift: (ms: number) => number): boolean => {
    if (evt.repeat || calendarKeysYield(evt.target)) return false
    const occ = getTarget()
    // 全天日程挪 15 分钟没有意义，挪天要换全天的写法，留给编辑弹窗。
    if (!occ || occ.is_all_day || !onReschedule) return false
    evt.preventDefault()
    onReschedule(occ, nudgedTimes(occ, shift))
    return true
  }
  const enabled = { enabled: onReschedule !== undefined }
  useKeymapShortcut(
    'calNudgeTime',
    (evt) => nudge(evt, nudgeByMinutes(evt.key === 'ArrowUp' ? -1 : 1)),
    enabled
  )
  useKeymapShortcut(
    'calNudgeDay',
    (evt) => nudge(evt, nudgeByDays(evt.key === 'ArrowLeft' ? -1 : 1)),
    enabled
  )
}
