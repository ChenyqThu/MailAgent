// 快速添加面板的开合（阶段 2 契约 10.6）。按钮在「需要我」的节头，面板在牌堆上方，
// 两处不在同一个组件里，开合状态放这里（同 state/today-section.ts 的写法）。

import { create } from 'zustand'

export const QUICK_ADD_PANEL_ID = 'today-quick-add-panel'

/** 按钮（QuickAddButton 以字面量写在 JSX 里）：面板收起后把焦点还给它 */
export const QUICK_ADD_TOGGLE_SELECTOR = '[data-quick-add-toggle]'

interface QuickAddState {
  open: boolean
  /** 用户刚点了按钮：面板挂上后把焦点放进输入框，只放一次。离开「今天」页再回来时面板还开着，
   *  但那不是用户这一刻的动作，不抢焦点 */
  focusInput: boolean
  openPanel(): void
  close(): void
  /** 取走「把焦点放进输入框」的请求，返回有没有 */
  takeFocusRequest(): boolean
}

export const useQuickAdd = create<QuickAddState>((set, get) => ({
  open: false,
  focusInput: false,
  openPanel: () => set({ open: true, focusInput: true }),
  close: () => set({ open: false, focusInput: false }),
  takeFocusRequest: () => {
    const pending = get().focusInput
    if (pending) set({ focusInput: false })
    return pending
  }
}))
