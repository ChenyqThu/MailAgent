// Sprint 5 batch selection store, extended in Sprint 12 with a `mode`
// toggle (off / on) and `enter` / `exit` helpers — the floating
// BatchActionBar gates its visibility on this mode rather than on
// `selectedIds.length > 0` (so the bar persists while the user clears
// the selection but keeps batching).
//
// `selectedIds` is exposed as `ReadonlyArray<number>` for stable
// referential equality across renders; mutations always go through the
// action methods. The Set lives at module scope so a stale React snapshot
// can never expose a mutable reference.

import { create } from 'zustand'

export type BatchMode = 'off' | 'on'

interface BatchStore {
  mode: BatchMode
  selectedIds: ReadonlyArray<number>
  enter(): void
  exit(): void
  setMode(next: BatchMode): void
  toggle(id: number): void
  toggleMany(ids: ReadonlyArray<number>): void
  isSelected(id: number): boolean
  clear(): void
  selectAll(ids: ReadonlyArray<number>): void
  /** 选中 `orderedIds` 里从 `fromId` 到 `toId` 的一段。起点与上一段相同时替换上一段，
   *  所以区间往回缩时，缩出去的会取消选中；逐封勾选的不受影响。 */
  selectRange(fromId: number, toId: number, orderedIds: ReadonlyArray<number>): void
  /** 只保留 `ids` 里的选中项 —— 批量操作不能落到看不见的邮件上。 */
  retainOnly(ids: ReadonlyArray<number>): void
  /** 区间选择的起点和当前末端。逐封勾选后两者都是那一封；清空后为 null。 */
  range: { anchorId: number; endId: number } | null
}

const inner = new Set<number>()
/** 当前区间新增的选中项；区间改变长度时先撤掉它们。 */
let rangeAdded: number[] = []
const snapshot = (): number[] => Array.from(inner.values()).sort((a, b) => a - b)

function syncBodyAttr(mode: BatchMode): void {
  if (typeof document === 'undefined') return
  if (mode === 'on') document.body.dataset.batchMode = 'true'
  else delete document.body.dataset.batchMode
}

export const useBatch = create<BatchStore>((set, get) => ({
  mode: 'off',
  selectedIds: [],
  range: null,
  enter() {
    syncBodyAttr('on')
    set({ mode: 'on' })
  },
  exit() {
    inner.clear()
    syncBodyAttr('off')
    set({ mode: 'off', selectedIds: [], range: null })
  },
  setMode(next) {
    if (next === 'off') inner.clear()
    syncBodyAttr(next)
    set({ mode: next, selectedIds: next === 'off' ? [] : snapshot(), range: null })
  },
  toggle(id) {
    if (inner.has(id)) inner.delete(id)
    else inner.add(id)
    rangeAdded = []
    set({ selectedIds: snapshot(), range: { anchorId: id, endId: id } })
  },
  toggleMany(ids) {
    for (const id of ids) {
      if (inner.has(id)) inner.delete(id)
      else inner.add(id)
    }
    set({ selectedIds: snapshot() })
  },
  isSelected(id) {
    return inner.has(id)
  },
  clear() {
    if (inner.size === 0 && get().range === null) return
    inner.clear()
    set({ selectedIds: [], range: null })
  },
  selectAll(ids) {
    inner.clear()
    for (const id of ids) inner.add(id)
    set({ selectedIds: snapshot(), range: null })
  },
  selectRange(fromId, toId, orderedIds) {
    const from = orderedIds.indexOf(fromId)
    const to = orderedIds.indexOf(toId)
    if (from === -1 || to === -1) return
    if (get().range?.anchorId === fromId) for (const id of rangeAdded) inner.delete(id)
    rangeAdded = orderedIds
      .slice(Math.min(from, to), Math.max(from, to) + 1)
      .filter((id) => !inner.has(id))
    for (const id of rangeAdded) inner.add(id)
    set({ selectedIds: snapshot(), range: { anchorId: fromId, endId: toId } })
  },
  retainOnly(ids) {
    const keep = new Set(ids)
    const gone = [...inner].filter((id) => !keep.has(id))
    if (gone.length === 0) return
    for (const id of gone) inner.delete(id)
    set({ selectedIds: snapshot() })
  }
}))
