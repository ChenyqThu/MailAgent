// 「自定义文件夹同步」没保存的勾选和排序。放在 store 里，切到别的分节或离开设置页都还在；
// 二级栏和导轨据此显示「有未保存的更改」圆点。只在内存里，退出 App 就没了。

import { create } from 'zustand'

import { useEnvStore } from '@shared/state/env'

export interface FolderDraft {
  /** 开始编辑时已保存的列表，用来分辨哪些是自己改的、哪些是后来别处改的。 */
  base: readonly string[]
  order: readonly string[]
}

interface FolderDraftStore {
  draft: FolderDraft | null
  setDraft(draft: FolderDraft | null): void
}

export const useFolderDraftStore = create<FolderDraftStore>()((set) => ({
  draft: null,
  setDraft: (draft) => set({ draft })
}))

/**
 * 已保存的列表在别处变过（改名、删除、清理本地副本）时，把那些变化并进草稿，只留下自己改的部分。
 * `existing` 是邮箱里现有的文件夹：刚勾选、还没保存的文件夹改名或删除后，不能再按旧名字存下去。
 */
export function rebaseFolderDraft(
  { base, order }: FolderDraft,
  saved: readonly string[],
  existing: ReadonlySet<string>
): readonly string[] {
  const kept = order.filter(
    (name) => saved.includes(name) || (!base.includes(name) && existing.has(name))
  )
  const added = saved.filter((name) => !base.includes(name) && !order.includes(name))
  return [...kept, ...added]
}

/** 邮件源要是 DavMail 才能选文件夹；空值按未知处理，由后端决定。 */
export function useFolderSyncGated(): boolean {
  return useEnvStore((s) => {
    if (s.state.status !== 'ready') return false
    const backend = (s.state.snapshot.values.MAILAGENT_BACKEND ?? '').trim().toLowerCase()
    return backend !== '' && backend !== 'davmail'
  })
}

/** 有没有没保存的文件夹改动。换了邮件源后那一节不能编辑，也就不再提示。 */
export function useHasFolderDraft(): boolean {
  const hasDraft = useFolderDraftStore((s) => s.draft !== null)
  const gated = useFolderSyncGated()
  return hasDraft && !gated
}
