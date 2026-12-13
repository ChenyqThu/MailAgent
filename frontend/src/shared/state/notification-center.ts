// 通知中心浮层的开合。放在 store 里，铃铛、快捷键和 ⌘K 的「打开通知中心」开的是同一个浮层。

import { create } from 'zustand'

interface NotificationCenterStore {
  open: boolean
  setOpen(next: boolean | ((open: boolean) => boolean)): void
}

export const useNotificationCenter = create<NotificationCenterStore>((set) => ({
  open: false,
  setOpen(next) {
    set(({ open }) => ({ open: typeof next === 'function' ? next(open) : next }))
  }
}))

export function openNotificationCenter(): void {
  useNotificationCenter.getState().setOpen(true)
}
