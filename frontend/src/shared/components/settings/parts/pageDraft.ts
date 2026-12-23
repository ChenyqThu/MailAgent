// 填到一半、点了按钮才提交的表单。切换子页会卸载原来的页，放在组件 state 里就跟着丢了。
// 只在内存里，退出 App 就没了。密钥明文不放这里。

import * as React from 'react'
import { create } from 'zustand'

const usePageDraftStore = create<{ drafts: Readonly<Record<string, unknown>> }>()(() => ({
  drafts: {}
}))

/** 用法同 useState，离开这一页再回来内容还在；提交或取消后要自己设回 `empty`。
 *  `empty` 每次要传同一个引用。 */
export function usePageDraft<T>(key: string, empty: T): [T, (next: T) => void] {
  const draft = usePageDraftStore((s) => (key in s.drafts ? (s.drafts[key] as T) : empty))
  const setDraft = React.useCallback(
    (next: T) => usePageDraftStore.setState((s) => ({ drafts: { ...s.drafts, [key]: next } })),
    [key]
  )
  return [draft, setDraft]
}

/** 测试专用。 */
export function __resetPageDrafts(): void {
  usePageDraftStore.setState({ drafts: {} })
}
