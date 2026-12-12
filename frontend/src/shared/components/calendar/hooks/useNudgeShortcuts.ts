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
    // 刚改过还没同步回来时，从改过之后的时间接着挪。
    const shown = useCalendarTimeOverrides.getState().overrides[occurrenceKey(occ)]
    const startMs = Date.parse(shown?.startIso ?? occ.occurrence_start_iso)
    const endMs = Date.parse(shown?.endIso ?? occ.occurrence_end_iso)
    const nextStart = shift(startMs)
    onReschedule(occ, {
      startIso: new Date(nextStart).toISOString(),
      endIso: new Date(nextStart + (endMs - startMs)).toISOString(),
      mode: 'move'
    })
    return true
  }
  const enabled = { enabled: onReschedule !== undefined }
  useKeymapShortcut(
    'calNudgeTime',
    (evt) => nudge(evt, (ms) => ms + (evt.key === 'ArrowUp' ? -1 : 1) * SNAP_MINUTES * 60_000),
    enabled
  )
  useKeymapShortcut(
    'calNudgeDay',
    (evt) => nudge(evt, (ms) => addLocalDays(ms, evt.key === 'ArrowLeft' ? -1 : 1)),
    enabled
  )
}
