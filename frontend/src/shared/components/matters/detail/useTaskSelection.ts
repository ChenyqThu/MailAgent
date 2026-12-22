// 任务的多选。只记编号，任务在别处被删掉时自动落空。

import { useEffect, useRef, useState } from 'react'

import type { MatterItem } from '@shared/api/types/matter'
import { isEditableTarget } from '@shared/hooks/useShortcut'

export interface TaskSelection<T extends MatterItem> {
  /** 没在多选时为 null */
  ids: ReadonlySet<number> | null
  selected: T[]
  start(ids: readonly number[]): void
  /** 点一行：选中或取消；`range` 时连同上一次点的那一行到这里。 */
  select(item: T, range: boolean): void
  clear(): void
}

export function useTaskSelection<T extends MatterItem>(
  /** 能移的任务，按画出来的先后 */
  movable: readonly T[],
  onStart: () => void
): TaskSelection<T> {
  const [ids, setIds] = useState<ReadonlySet<number> | null>(null)
  const last = useRef<number | null>(null)

  const start = (next: readonly number[]): void => {
    last.current = next.at(-1) ?? null
    setIds(new Set(next))
    onStart()
  }
  const select = (item: T, range: boolean): void => {
    const to = movable.findIndex((row) => row.id === item.id)
    if (to < 0) return
    if (ids === null) {
      start([item.id])
      return
    }
    const from = movable.findIndex((row) => row.id === last.current)
    const next = new Set(ids)
    if (range && from >= 0) {
      for (const row of movable.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(row.id)
    } else if (!next.delete(item.id)) {
      next.add(item.id)
    }
    last.current = item.id
    setIds(next)
  }

  // Esc 先退出多选。浮层、菜单和输入框开着时让它们先收。
  const selecting = ids !== null
  useEffect(() => {
    if (!selecting) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.isComposing || isEditableTarget(event.target)) return
      if (document.querySelector('[data-popmenu-panel]')) return
      event.preventDefault()
      event.stopPropagation()
      setIds(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [selecting])

  return {
    ids,
    selected: ids ? movable.filter((item) => ids.has(item.id)) : [],
    start,
    select,
    clear: () => setIds(null)
  }
}
