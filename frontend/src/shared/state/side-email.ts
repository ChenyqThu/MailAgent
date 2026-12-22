// 不在邮件页也能看信的地方（今日页的侧边）正显示着哪一封。AI 对话默认带「当前这封」：侧边开着时
// 是侧边里那封，邮件页上次选中的那封用户此刻看不见。

import { useLayoutEffect } from 'react'
import { create } from 'zustand'

import { useActiveEmail } from './active-email'

const useSideEmail = create<{ internalId: number | null }>(() => ({ internalId: null }))

/** 由显示这封信的组件调用：换信时跟着换，传 null 或组件卸载时清空。 */
export function useShowSideEmail(internalId: number | null): void {
  useLayoutEffect(() => {
    useSideEmail.setState({ internalId })
    return () => useSideEmail.setState({ internalId: null })
  }, [internalId])
}

/** 用户此刻看着的那封：侧边开着时是侧边里那封，否则是邮件页选中的那封。 */
export function useCurrentEmailId(): number | null {
  const side = useSideEmail((s) => s.internalId)
  const active = useActiveEmail((s) => s.activeInternalId)
  return side ?? active
}
