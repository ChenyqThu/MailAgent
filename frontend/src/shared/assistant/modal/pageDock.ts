// 当前页面自己有没有挂对话栏（AssistantChatDock）。没有的页面由外壳补一份（ShellChatDock）。

import { useLayoutEffect } from 'react'
import { create } from 'zustand'

const usePageDocks = create<{ count: number }>(() => ({ count: 0 }))

/** layout effect 里登记：换页时一减一加落在同一次绘制之前，外壳那份不会闪一下。 */
export function useRegisterPageDock(isPageDock: boolean): void {
  useLayoutEffect(() => {
    if (!isPageDock) return
    usePageDocks.setState((s) => ({ count: s.count + 1 }))
    return () => usePageDocks.setState((s) => ({ count: s.count - 1 }))
  }, [isPageDock])
}

export function usePageHasDock(): boolean {
  return usePageDocks((s) => s.count > 0)
}
