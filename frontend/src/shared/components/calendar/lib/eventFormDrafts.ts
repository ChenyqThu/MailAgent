// 日程表单没保存就关掉时留下的草稿，只在内存里，按「新建」或「哪一场」分开存。
// 下次打开同一个目标时提示可以恢复；保存成功或用户丢弃后删掉。

import type { CalendarEventOccurrence, EventAttendeeInput } from '@shared/api/types'

import { occurrenceOriginIso } from './occurrence-key'
import type { RRuleState } from './rrule'

export interface EventFormDraft {
  summary: string
  startLocal: string
  endLocal: string
  isAllDay: boolean
  startDate: string
  endDate: string
  location: string
  description: string
  calendarName: string
  chips: EventAttendeeInput[]
  rruleState: RRuleState
  rruleDirty: boolean
  attendeesDirty: boolean
  descriptionDirty: boolean
}

const NEW_KEY = 'new'
const drafts = new Map<string, EventFormDraft>()

/** 新建是一个槽位；编辑按「哪个系列的哪一场」。 */
export function eventDraftKey(occurrence: CalendarEventOccurrence | null): string {
  return occurrence ? `${occurrence.ical_uid}|${occurrenceOriginIso(occurrence)}` : NEW_KEY
}

export function saveEventDraft(key: string, draft: EventFormDraft): void {
  drafts.set(key, draft)
}

export function peekEventDraft(key: string): EventFormDraft | null {
  return drafts.get(key) ?? null
}

export function clearEventDraft(key: string): void {
  drafts.delete(key)
}

/** Test escape。 */
export function __resetEventDrafts(): void {
  drafts.clear()
}
