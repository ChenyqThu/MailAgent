// 右上角的提示（ToastContainer）给右侧浮层让位：浮层开着时登记自己占了窗口右侧多宽，
// 提示挪到它左边，不盖住浮层顶部的按钮。

import { useEffect, useId } from 'react'
import { create } from 'zustand'

interface ToastInsetStore {
  insets: Readonly<Record<string, number>>
  set(id: string, inset: number | null): void
}

export const useToastInsetStore = create<ToastInsetStore>((set) => ({
  insets: {},
  set: (id, inset) =>
    set((s) => {
      const { [id]: _previous, ...rest } = s.insets
      return { insets: inset === null ? rest : { ...rest, [id]: inset } }
    })
}))

/** 右侧浮层调用：`inset` 是浮层左缘到窗口右缘的像素数，关着时传 null。 */
export function useToastInset(inset: number | null): void {
  const id = useId()
  const set = useToastInsetStore((s) => s.set)
  useEffect(() => {
    if (inset === null) return
    set(id, inset)
    return () => set(id, null)
  }, [id, inset, set])
}

/** 提示离窗口右缘的距离；窗口窄到放不下时贴着左缘。 */
export function toastRight(insets: Readonly<Record<string, number>>): string {
  const widest = Math.max(0, ...Object.values(insets))
  return `min(${widest + 16}px, max(16px, calc(100vw - 336px)))`
}
