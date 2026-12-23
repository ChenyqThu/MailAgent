// 刚点过的会议邀请回复。点下去界面立即换成新状态，8 秒后才真正发给组织者；撤销或发送失败就
// 撤掉这一条，界面回到服务端的状态。
//
// 发送成功后多留一阵（OVERRIDE_TTL_MS）：详情侧栏拿的是打开时的快照，邮件里的邀请卡读的是
// 主事件那一行，都不保证马上看得到新状态。

import { create } from 'zustand'

import { OVERRIDE_TTL_MS } from './calendar-time-override'

export interface CalendarReply {
  id: number
  uid: string
  /** 回复的是哪一场（原始起点）；null 表示整个系列或非周期日程。 */
  originMs: number | null
  status: 'ACCEPTED' | 'TENTATIVE' | 'DECLINED'
}

interface ReplyStore {
  /** 按点击先后排列，后面的优先。 */
  replies: readonly CalendarReply[]
  add(reply: Omit<CalendarReply, 'id'>): number
  remove(id: number): void
  /** 已经发出：过一阵自动撤掉。 */
  expire(id: number): void
}

let nextId = 1

export const useCalendarReplies = create<ReplyStore>((set, get) => ({
  replies: [],
  add(reply) {
    const id = nextId++
    set((s) => ({ replies: [...s.replies, { ...reply, id }] }))
    return id
  },
  remove(id) {
    set((s) => ({ replies: s.replies.filter((r) => r.id !== id) }))
  },
  expire(id) {
    setTimeout(() => get().remove(id), OVERRIDE_TTL_MS)
  }
}))
