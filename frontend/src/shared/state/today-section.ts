// 「今日」域二级栏 ↔ 主区的分区手递手（task 08-27-l4-tab-workspace P1）。
//
// 写侧: DomainPanel 的 TodayNavPanel（当天五节跳转行）。
// 读侧: TodaySurface —— 主区五节与这份词表**一一对应**（P4c 起；P1-P3 的
// `SECTION_TO_GROUP` 过渡映射已随之删除）。选中节同时是主标签面包屑的第二段。
//
// 五节自上而下：需要我 / 助手正在做 / 今天的会 / 待回邮件 / 临期事项（阶段 1B 契约 4.1）。
// 分节 id 沿用旧的五个，只调顺序：数字键、二级栏和面包屑都按 id 对应。

import { create } from 'zustand'

export const TODAY_SECTIONS = ['decide', 'out', 'meet', 'reply', 'due'] as const
export type TodaySectionId = (typeof TODAY_SECTIONS)[number]

/** 二级栏的组：前两节归「需要你」，后三节归「今天」。 */
export const TODAY_SECTION_GROUPS: ReadonlyArray<{
  readonly labelKey: string
  readonly sections: readonly TodaySectionId[]
}> = [
  { labelKey: 'today.nav.groupNeedYou', sections: ['decide', 'out'] },
  { labelKey: 'today.nav.groupToday', sections: ['meet', 'reply', 'due'] }
]

interface TodaySectionState {
  section: TodaySectionId
  /** 每次点击自增 —— 让「再点同一节」也能触发读侧重新滚动。 */
  nonce: number
  setSection(next: TodaySectionId): void
}

export const useTodaySection = create<TodaySectionState>((set) => ({
  section: 'decide',
  nonce: 0,
  setSection: (next) => set((s) => ({ section: next, nonce: s.nonce + 1 }))
}))
