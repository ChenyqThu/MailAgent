// 填到一半、点了按钮才提交的表单。切换子页会卸载原来的页，放在组件 state 里就跟着丢了。
// 两种都只在内存里：`usePageDraft` 留到退出 App，`useSettingsDraft` 离开设置就清掉。
// 带密钥明文的表单只能用后者。

import * as React from 'react'
import { create, type StoreApi, type UseBoundStore } from 'zustand'

type DraftStore = UseBoundStore<StoreApi<{ drafts: Readonly<Record<string, unknown>> }>>

const createDraftStore = (): DraftStore => create(() => ({ drafts: {} }))

const usePageDraftStore = createDraftStore()
const useSettingsDraftStore = createDraftStore()

function useDraft<T>(
  useStore: DraftStore,
  key: string,
  empty: T
): [T, (next: React.SetStateAction<T>) => void] {
  const draft = useStore((s) => (key in s.drafts ? (s.drafts[key] as T) : empty))
  const setDraft = React.useCallback(
    (next: React.SetStateAction<T>) =>
      useStore.setState(({ drafts }) => {
        const current = key in drafts ? (drafts[key] as T) : empty
        const value = typeof next === 'function' ? (next as (prev: T) => T)(current) : next
        return { drafts: { ...drafts, [key]: value } }
      }),
    [useStore, key, empty]
  )
  return [draft, setDraft]
}

/** 用法同 useState，离开这一页再回来内容还在；提交或取消后要自己设回 `empty`。
 *  `empty` 每次要传同一个引用。 */
export function usePageDraft<T>(
  key: string,
  empty: T
): [T, (next: React.SetStateAction<T>) => void] {
  return useDraft(usePageDraftStore, key, empty)
}

/** 同上，但离开设置时一起清掉。 */
export function useSettingsDraft<T>(
  key: string,
  empty: T
): [T, (next: React.SetStateAction<T>) => void] {
  return useDraft(useSettingsDraftStore, key, empty)
}

/** 离开设置时调用。 */
export function clearSettingsDrafts(): void {
  useSettingsDraftStore.setState({ drafts: {} })
}

/** 测试专用。 */
export function __resetPageDrafts(): void {
  usePageDraftStore.setState({ drafts: {} })
  clearSettingsDrafts()
}
