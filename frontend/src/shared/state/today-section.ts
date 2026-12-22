// 今日页的分节，自上而下：需要我、待回复、正在做、已替你做的、接下来。
// 数字键、⌘K 和主菜单里的「需要我」都用它跳到某一节，今日页读到后滚过去。

import { create } from 'zustand'

export const TODAY_SECTIONS = ['decide', 'reply', 'doing', 'done', 'next'] as const
export type TodaySectionId = (typeof TODAY_SECTIONS)[number]

interface TodaySectionState {
  section: TodaySectionId
  /** 每次跳转自增 —— 让「再跳同一节」也能触发读侧重新滚动。 */
  nonce: number
  setSection(next: TodaySectionId): void
}

export const useTodaySection = create<TodaySectionState>((set) => ({
  section: 'decide',
  nonce: 0,
  setSection: (next) => set((s) => ({ section: next, nonce: s.nonce + 1 }))
}))
