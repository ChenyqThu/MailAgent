// 列表连续性：当前条目被处理、删除或筛掉后自动选中相邻的一条，并保证选中项看得见。

import { useEffect, useRef } from 'react'

/** `id` 从 `before` 里消失后接替它的条目：先往后找第一个还在的，没有再往前找最近的。 */
export function pickNeighbor<T>(before: readonly T[], after: readonly T[], id: T): T | null {
  const index = before.indexOf(id)
  if (index < 0) return null
  const alive = new Set(after)
  return (
    before.slice(index + 1).find((x) => alive.has(x)) ??
    before
      .slice(0, index)
      .reverse()
      .find((x) => alive.has(x)) ??
    null
  )
}

interface ListContinuityOpts<T> {
  /** 当前显示的条目 id，按显示顺序。用 useMemo 保持引用稳定，内容变了才换。 */
  ids: readonly T[]
  selectedId: T | null
  /** 选中的条目消失时调用；列表空了给 null。 */
  onSelect: (id: T | null) => void
  /** 把某一条滚进视口。每次换选中项只调一次，列表刷新不会把用户滚回去。 */
  scrollTo?: (id: T) => void
  /** 视图的身份（邮箱 + 筛选条件等）。它变了说明换了一份列表，不算条目消失，不自动改选。 */
  resetKey?: string
  /** 列表还在加载或加载失败时传 false，免得把空列表当成「全没了」。 */
  enabled?: boolean
}

export function useListContinuity<T extends string | number>({
  ids,
  selectedId,
  onSelect,
  scrollTo,
  resetKey = '',
  enabled = true
}: ListContinuityOpts<T>): void {
  const snapshotRef = useRef({ ids, resetKey })
  useEffect(() => {
    if (!enabled) return
    const before = snapshotRef.current
    // 列表内容没换就不动快照：换视图后先留着旧列表（keepPreviousData）时，resetKey 比 ids
    // 早变，提前记下它会把随后到达的新列表当成「条目消失」。
    if (before.ids === ids) return
    snapshotRef.current = { ids, resetKey }
    if (selectedId === null || before.resetKey !== resetKey) return
    if (ids.includes(selectedId) || !before.ids.includes(selectedId)) return
    onSelect(pickNeighbor(before.ids, ids, selectedId))
  }, [ids, selectedId, onSelect, resetKey, enabled])

  const scrolledRef = useRef<T | null>(null)
  useEffect(() => {
    if (selectedId === null) {
      scrolledRef.current = null
      return
    }
    // 选中项还没出现在列表里时先不滚，等 ids 变了再试。
    if (!scrollTo || scrolledRef.current === selectedId || !ids.includes(selectedId)) return
    scrolledRef.current = selectedId
    scrollTo(selectedId)
  }, [ids, selectedId, scrollTo])
}
