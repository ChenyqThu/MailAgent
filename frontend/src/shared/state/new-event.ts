// 新建日程表单的可见性和预填：全局动作，从日历页、邮件详情或 ⌘K 都能打开（仿 compose-new）。
// 表单挂在 NewEventHost（全局单实例）。

import { create } from 'zustand'

import type { EventAttendeeInput } from '@shared/api/types'

export interface NewEventPrefill {
  /** 开始时间；缺省从大约一小时后的整点或半点开始。 */
  start?: Date
  /** 结束时间，全天时是最后一天。缺省是一小时，全天则是当天。 */
  end?: Date
  allDay?: boolean
  summary?: string
  attendees?: EventAttendeeInput[]
  description?: string
  location?: string
  calendarName?: string
  /** 先填的内容里有用户刚写的：不改就关掉也要存成草稿。 */
  typed?: boolean
  /** 直接接着写上次收起的草稿（「继续编辑」）。 */
  resumeDraft?: boolean
}

interface NewEventStore {
  /** null = 表单关着。打开期间引用不变：表单按引用判断要不要重新预填。 */
  request: NewEventPrefill | null
}

export const useNewEventStore = create<NewEventStore>(() => ({ request: null }))

/** 表单已经开着时不换内容，免得冲掉正在写的（⌘K 在表单上面也能打开）。 */
export function openNewEvent(prefill: NewEventPrefill = {}): void {
  if (useNewEventStore.getState().request !== null) return
  useNewEventStore.setState({ request: { ...prefill } })
}

export function closeNewEvent(): void {
  useNewEventStore.setState({ request: null })
}
