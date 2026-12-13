// 没保存的编辑草稿，按键暂存。编辑框卸载（切到别的对象、别的标签页）再回来时从这里恢复，保存或放弃时清掉。
// - memory（默认）：只在本次运行内保留，不落盘。
// - local：同时写进 localStorage，应用崩溃或误关后还能找回。草稿要能 JSON 序列化。

import { useCallback, useState } from 'react'

export type DraftScope = 'memory' | 'local'

const LOCAL_PREFIX = 'mailagent.draft.v1.'
const stores: Record<DraftScope, Map<string, unknown>> = { memory: new Map(), local: new Map() }

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

export function readDraft<T>(key: string, scope: DraftScope = 'memory'): T | undefined {
  const store = stores[scope]
  if (store.has(key) || scope === 'memory') return store.get(key) as T | undefined
  try {
    const raw = storage()?.getItem(LOCAL_PREFIX + key)
    if (raw === null || raw === undefined) return undefined
    const value = JSON.parse(raw) as T
    store.set(key, value)
    return value
  } catch {
    return undefined
  }
}

export function writeDraft(key: string, value: unknown, scope: DraftScope = 'memory'): void {
  stores[scope].set(key, value)
  if (scope !== 'local') return
  try {
    storage()?.setItem(LOCAL_PREFIX + key, JSON.stringify(value))
  } catch {
    /* 超出配额：内存里那份还在，本次运行内不会丢。 */
  }
}

export function clearDraft(key: string, scope: DraftScope = 'memory'): void {
  stores[scope].delete(key)
  if (scope !== 'local') return
  try {
    storage()?.removeItem(LOCAL_PREFIX + key)
  } catch {
    /* localStorage 不可用时只有内存那份。 */
  }
}

export interface DraftHandle<T> {
  /** 换到这个键时已经存着的草稿；没有就是 undefined。用来初始化编辑框，之后不随 save 变化。 */
  draft: T | undefined
  save(value: T): void
  clear(): void
  /** draft 是不是恢复出来的（换到这个键时已经有草稿）。 */
  restored: boolean
}

/** key 为 null 时什么都不存。key 变了重新读一次。 */
export function useDraft<T>(key: string | null, opts?: { scope?: DraftScope }): DraftHandle<T> {
  const scope = opts?.scope ?? 'memory'
  const read = (): { key: string | null; scope: DraftScope; value: T | undefined } => ({
    key,
    scope,
    value: key === null ? undefined : readDraft<T>(key, scope)
  })
  const [snapshot, setSnapshot] = useState(read)
  let current = snapshot
  if (snapshot.key !== key || snapshot.scope !== scope) {
    current = read()
    setSnapshot(current)
  }

  const save = useCallback(
    (value: T) => {
      if (key !== null) writeDraft(key, value, scope)
    },
    [key, scope]
  )
  const clear = useCallback(() => {
    if (key !== null) clearDraft(key, scope)
  }, [key, scope])

  return { draft: current.value, save, clear, restored: current.value !== undefined }
}
