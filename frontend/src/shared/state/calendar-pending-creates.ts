// 还没写进 Exchange 的新建日程。带与会者的新建走延迟提交（请求一发出 Exchange 就会通知与会者，
// 撤销窗口内撤销 = 请求从未发出），这段时间服务端还没有这一场，日历先按表单内容显示它。
//
// 发出成功后多留一阵（OVERRIDE_TTL_MS）等同步把真的那一行带回来；带回来以后按标题和起点认出是
// 同一场，不再重复显示（lib/pendingWrites withPendingCreates）。撤销或失败立即撤掉。

import { create } from 'zustand'

import { OVERRIDE_TTL_MS } from './calendar-time-override'

export interface PendingCreate {
  id: number
  title: string
  startIso: string
  endIso: string
  allDay: boolean
  calendarName?: string
}

interface PendingCreateStore {
  creates: readonly PendingCreate[]
  add(entry: Omit<PendingCreate, 'id'>): number
  remove(id: number): void
  /** 已经写进 Exchange：过一阵自动撤掉。 */
  expire(id: number): void
}

let nextId = 1

export const usePendingCalendarCreates = create<PendingCreateStore>((set, get) => ({
  creates: [],
  add(entry) {
    const id = nextId++
    set((s) => ({ creates: [...s.creates, { ...entry, id }] }))
    return id
  },
  remove(id) {
    set((s) => ({ creates: s.creates.filter((c) => c.id !== id) }))
  },
  expire(id) {
    setTimeout(() => get().remove(id), OVERRIDE_TTL_MS)
  }
}))
