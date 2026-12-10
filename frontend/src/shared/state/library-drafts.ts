// 资料库里没保存的 Markdown 草稿，按文件 id 存。编辑器随时会卸载（换文件、返回、点文件夹、
// 搜索、切页），草稿放在这里才不会跟着丢；同时写进 localStorage，应用崩溃或误关后还能接着改。
//
// 每个文件一把 localStorage key：一份草稿可能有上百 KB，输入时只重写正在改的那一份。

import { create } from 'zustand'

const KEY_PREFIX = 'mailagent.library.draft.v1.'
const PERSIST_DELAY_MS = 400

export interface LibraryDraft {
  text: string
  /** 变更说明。 */
  note: string
  /** 起草时磁盘正文的 `content_hash`。与文件当前的不一致 = 文件在这期间被改过。 */
  baseHash: string | null
}

interface LibraryDraftsStore {
  drafts: Readonly<Record<number, LibraryDraft>>
  set(fileId: number, draft: LibraryDraft): void
  /** 保存成功、放弃修改、文件被永久删除时调用。 */
  clear(fileId: number): void
}

function parseDraft(raw: string | null): LibraryDraft | null {
  try {
    const value = JSON.parse(raw ?? 'null') as Partial<LibraryDraft> | null
    if (typeof value?.text !== 'string') return null
    return {
      text: value.text,
      note: typeof value.note === 'string' ? value.note : '',
      baseHash: typeof value.baseHash === 'string' ? value.baseHash : null
    }
  } catch {
    return null
  }
}

function readPersisted(): Record<number, LibraryDraft> {
  const drafts: Record<number, LibraryDraft> = {}
  if (typeof window === 'undefined') return drafts
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i)
      if (!key?.startsWith(KEY_PREFIX)) continue
      const draft = parseDraft(window.localStorage.getItem(key))
      if (draft) drafts[Number(key.slice(KEY_PREFIX.length))] = draft
    }
  } catch {
    /* localStorage 不可用：只在本次运行内保留。 */
  }
  return drafts
}

const dirty = new Set<number>()
let timer: ReturnType<typeof setTimeout> | null = null

/** 把还没落盘的草稿立即写进 localStorage。 */
export function flushLibraryDrafts(): void {
  if (timer !== null) clearTimeout(timer)
  timer = null
  const { drafts } = useLibraryDrafts.getState()
  for (const id of dirty) {
    try {
      const draft = drafts[id]
      if (draft) window.localStorage.setItem(`${KEY_PREFIX}${id}`, JSON.stringify(draft))
      else window.localStorage.removeItem(`${KEY_PREFIX}${id}`)
    } catch {
      /* 超出配额：内存里那份还在，本次运行内不会丢。 */
    }
  }
  dirty.clear()
}

export const useLibraryDrafts = create<LibraryDraftsStore>((set) => ({
  drafts: readPersisted(),
  set(fileId, draft) {
    set((s) => ({ drafts: { ...s.drafts, [fileId]: draft } }))
    dirty.add(fileId)
    timer ??= setTimeout(flushLibraryDrafts, PERSIST_DELAY_MS)
  },
  clear(fileId) {
    set((s) => {
      const drafts = { ...s.drafts }
      delete drafts[fileId]
      return { drafts }
    })
    dirty.add(fileId)
    flushLibraryDrafts()
  }
}))

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushLibraryDrafts)
  window.addEventListener('beforeunload', flushLibraryDrafts)
}

/** 这个文件没保存的草稿；没有时是 `undefined`。投影行（id 为 null）没有草稿。 */
export function useLibraryDraft(fileId: number | null): LibraryDraft | undefined {
  return useLibraryDrafts((s) => (fileId === null ? undefined : s.drafts[fileId]))
}
