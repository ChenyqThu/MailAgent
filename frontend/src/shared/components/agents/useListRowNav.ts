// 对话、群聊、报告三张列表共用的键盘浏览。
//
// 「当前行」就是拿着 DOM 焦点的那一行：行的主按钮带 data-list-row，方向键和 J/K 在这些按钮之间
// 移动焦点，Enter 靠按钮自己的原生点击打开。整张列表在 Tab 顺序里只占一行（roving tabindex）。
// 快捷键由各列表按键位表的 id 自己注册，这里只给动作。

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'

import { contactKeysYield } from '@shared/components/contacts/useContactKeyboardNav'
import { pickNeighbor } from '@shared/hooks/useListContinuity'

const ROW_ATTR = 'data-list-row'
/** keepFocus 等这么久还没等到那一行离开，就当没发生。 */
const KEEP_FOCUS_MS = 5_000

export interface ListRowNav<T extends string | number> {
  /** 展开到行的主按钮上。 */
  rowProps(id: T): { 'data-list-row': string; tabIndex: 0 | -1 }
  /** 行里其他按钮（「…」、垃圾桶）跟着行走，不单独占 Tab 位。 */
  tabIndexOf(id: T): 0 | -1
  onFocus(): void
  onKeyDown(evt: React.KeyboardEvent): void
  moveDown(evt: KeyboardEvent): boolean
  moveUp(evt: KeyboardEvent): boolean
  /** 对拿着焦点的那一行做动作；焦点不在行上、按住不放、或有弹层盖着时不响应。 */
  actOnRow(evt: KeyboardEvent, run: (id: T) => void): boolean
  /** 这一行接下来会离开或重画：离开后焦点交给相邻的一行，还在就还给它。 */
  keepFocus(id: T): void
}

function rowsIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(`[${ROW_ATTR}]`)).filter(
    (row) => row.closest('[inert]') === null
  )
}

/** 焦点所在的行；焦点在行内其他按钮上也算这一行。不在列表里 = -1。 */
function focusedIndex(root: HTMLElement, rows: readonly HTMLElement[]): number {
  const active = document.activeElement
  if (active === null || !root.contains(active)) return -1
  return rows.reduce(
    (found, row, i) =>
      row === active || row.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING
        ? i
        : found,
    -1
  )
}

function focusRow(row: HTMLElement | undefined): void {
  row?.focus()
  row?.scrollIntoView({ block: 'nearest' })
}

export function useListRowNav<T extends string | number>({
  listRef,
  ids,
  currentId
}: {
  listRef: RefObject<HTMLElement | null>
  /** 看得见的行，按显示顺序。 */
  ids: readonly T[]
  /** 正打开着的那一条：焦点还没进列表时从它开始走。 */
  currentId: T | null
}): ListRowNav<T> {
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const alive = new Set(ids.map(String))
  const tabStop =
    focusedId !== null && alive.has(focusedId)
      ? focusedId
      : currentId !== null && alive.has(String(currentId))
        ? String(currentId)
        : String(ids[0] ?? '')

  const latest = useRef({ ids, currentId })
  const pending = useRef<{ id: T; ids: readonly T[]; until: number } | null>(null)
  useEffect(() => {
    latest.current = { ids, currentId }
    const keep = pending.current
    const root = listRef.current
    if (keep === null || root === null) return
    const lost = document.activeElement === null || document.activeElement === document.body
    const gone = !ids.includes(keep.id)
    if (!gone && !lost && Date.now() < keep.until) return
    pending.current = null
    if (!lost) return
    const target = gone ? pickNeighbor(keep.ids, ids, keep.id) : keep.id
    focusRow(rowsIn(root).find((row) => row.getAttribute(ROW_ATTR) === String(target)))
  })

  const move = useCallback(
    (evt: KeyboardEvent, delta: 1 | -1): boolean => {
      const root = listRef.current
      if (root === null || contactKeysYield(evt.target)) return false
      const active = document.activeElement
      // 焦点在别处的控件上时，方向键归那个控件。
      if (active !== null && active !== document.body && !root.contains(active)) return false
      const rows = rowsIn(root)
      if (rows.length === 0) return false
      const focused = focusedIndex(root, rows)
      const index =
        focused >= 0
          ? focused
          : rows.findIndex((r) => r.getAttribute(ROW_ATTR) === String(latest.current.currentId))
      evt.preventDefault()
      focusRow(
        index < 0
          ? rows[delta > 0 ? 0 : rows.length - 1]
          : rows[Math.min(rows.length - 1, Math.max(0, index + delta))]
      )
      return true
    },
    [listRef]
  )
  const moveDown = useCallback((evt: KeyboardEvent) => move(evt, 1), [move])
  const moveUp = useCallback((evt: KeyboardEvent) => move(evt, -1), [move])

  const actOnRow = useCallback(
    (evt: KeyboardEvent, run: (id: T) => void): boolean => {
      const root = listRef.current
      if (root === null || evt.repeat || contactKeysYield(evt.target)) return false
      const active = document.activeElement
      if (active === null || !root.contains(active)) return false
      const held = active.getAttribute(ROW_ATTR)
      const id = latest.current.ids.find((x) => String(x) === held)
      if (id === undefined) return false
      evt.preventDefault()
      run(id)
      return true
    },
    [listRef]
  )

  const keepFocus = useCallback((id: T): void => {
    pending.current = { id, ids: latest.current.ids, until: Date.now() + KEEP_FOCUS_MS }
  }, [])

  const tabIndexOf = (id: T): 0 | -1 => (String(id) === tabStop ? 0 : -1)
  return {
    rowProps: (id) => ({ [ROW_ATTR]: String(id), tabIndex: tabIndexOf(id) }),
    tabIndexOf,
    onFocus: () => {
      const root = listRef.current
      if (root === null) return
      const rows = rowsIn(root)
      setFocusedId(rows[focusedIndex(root, rows)]?.getAttribute(ROW_ATTR) ?? null)
    },
    onKeyDown: (evt) => {
      const root = listRef.current
      if (root === null || (evt.key !== 'Home' && evt.key !== 'End')) return
      if (!(evt.target instanceof Element) || !evt.target.hasAttribute(ROW_ATTR)) return
      if (evt.metaKey || evt.ctrlKey || evt.altKey || evt.shiftKey) return
      evt.preventDefault()
      const rows = rowsIn(root)
      focusRow(evt.key === 'Home' ? rows[0] : rows[rows.length - 1])
    },
    moveDown,
    moveUp,
    actOnRow,
    keepFocus
  }
}
