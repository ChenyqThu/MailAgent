// 今日页的单键快捷键（键位表 today 作用域）。只在今日页挂载时注册；焦点在输入框里或
// 菜单、对话框等弹层里时不响应（输入框由 useShortcut 过滤，弹层在这里让路）。
//
// 「当前行」就是拿着 DOM 焦点的那一行：行的主按钮带 `data-today-row`，j/k 在这些按钮之间
// 移动焦点，Enter 靠按钮自己的原生点击打开。
//
// 和牌堆分流（阶段 1B 契约 4.7）：1-5、J、K、E 在牌堆里另有意思（选项、换卡）。这里不用再判断：
// 牌堆的实例在 effect 里才创建，它一定比这里晚注册，总线先问它；它按区域限定（焦点在牌堆里，
// 或不在任何元素上而牌堆是最近用过的区域），并且只在有卡时处理这些键。牌堆不认的键才轮到这里。

import { useCallback, useEffect, useRef, type RefObject } from 'react'

import { useKeymapPresence, useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { isInsideOverlay } from '@shared/hooks/useShortcut'
import { TODAY_SECTIONS, useTodaySection } from '@shared/state/today-section'

/** 行主按钮上的属性（各行组件以字面量写在 JSX 里）。 */
const TODAY_ROW_ATTR = 'data-today-row'

interface Options {
  rootRef: RefObject<HTMLElement | null>
  /** 行 id 是不是待回邮件行。 */
  isReplyRow(rowId: string): boolean
  /** 待回邮件行（整条线程）标记完成。 */
  onReplyDone(rowId: string): void
  /** 侧边正开着哪一行；没开是 null。 */
  openRowId: string | null
  /** 侧边里正在写回复：换行和标完成都先停用。 */
  isWriting(): boolean
  /** 焦点移到了这一行。 */
  onMove(rowId: string): void
}

function rowsIn(root: HTMLElement): HTMLElement[] {
  // 正在收起的行和节还在 DOM 里，不算。
  return Array.from(root.querySelectorAll<HTMLElement>(`[${TODAY_ROW_ATTR}]`)).filter(
    (row) => row.closest('[inert]') === null
  )
}

function focusedRow(root: HTMLElement): HTMLElement | null {
  const el = document.activeElement
  return el instanceof HTMLElement && el.hasAttribute(TODAY_ROW_ATTR) && root.contains(el)
    ? el
    : null
}

/** 焦点所在的那一行的下标；焦点在行内其他控件（动作钮、「无需回复」）上也算这一行。
 *  焦点在第一行之前或不在今日页里 = -1。 */
function currentIndex(root: HTMLElement, rows: readonly HTMLElement[]): number {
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

export function findTodayRow(root: HTMLElement | null, rowId: string): HTMLElement | undefined {
  if (root === null) return undefined
  return rowsIn(root).find((el) => el.getAttribute(TODAY_ROW_ATTR) === rowId)
}

/** 处理掉的行会从列表里消失，把焦点交给相邻的一行，连续处理不用重新定位。一行都不剩时交给页面。 */
export function handOffRowFocus(root: HTMLElement | null, rowId: string): void {
  if (root === null) return
  const rows = rowsIn(root)
  const at = rows.findIndex((el) => el.getAttribute(TODAY_ROW_ATTR) === rowId)
  const neighbour = at < 0 ? undefined : (rows[at + 1] ?? rows[at - 1])
  const neighbourId = neighbour?.getAttribute(TODAY_ROW_ATTR) ?? ''
  requestAnimationFrame(() => {
    ;(findTodayRow(root, neighbourId) ?? root).focus()
  })
}

export function useTodayShortcuts(options: Options): void {
  const latest = useRef(options)
  useEffect(() => {
    latest.current = options
  })

  const onSection = useCallback((evt: KeyboardEvent): boolean => {
    if (isInsideOverlay(evt.target)) return false
    const section = TODAY_SECTIONS[Number(evt.key) - 1]
    if (section === undefined) return false
    evt.preventDefault()
    useTodaySection.getState().setSection(section)
    // 焦点也落到那一节的第一行，接着按 j 从这一节往下走；滚动由 TodaySurface 负责。
    latest.current.rootRef.current
      ?.querySelector<HTMLElement>(`[data-section="${section}"] [${TODAY_ROW_ATTR}]`)
      ?.focus({ preventScroll: true })
    return true
  }, [])

  const move = useCallback((evt: KeyboardEvent, delta: 1 | -1): boolean => {
    const root = latest.current.rootRef.current
    if (root === null || isInsideOverlay(evt.target)) return false
    const rows = rowsIn(root)
    if (rows.length === 0) return false
    const { openRowId, isWriting, onMove } = latest.current
    if (isWriting()) return false
    let index = currentIndex(root, rows)
    if (index < 0 && openRowId !== null) {
      // 焦点在侧边里：方向键留给正文滚动，J / K 从正开着的那一行接着走。
      if (evt.key.startsWith('Arrow') && document.activeElement !== document.body) return false
      index = rows.findIndex((row) => row.getAttribute(TODAY_ROW_ATTR) === openRowId)
    }
    const next =
      index < 0
        ? rows[delta > 0 ? 0 : rows.length - 1]
        : rows[Math.min(rows.length - 1, Math.max(0, index + delta))]
    evt.preventDefault()
    next.focus()
    next.scrollIntoView({ block: 'nearest' })
    onMove(next.getAttribute(TODAY_ROW_ATTR) ?? '')
    return true
  }, [])
  const onDown = useCallback((evt: KeyboardEvent) => move(evt, 1), [move])
  const onUp = useCallback((evt: KeyboardEvent) => move(evt, -1), [move])

  /** E 只作用于待回邮件行：标记完成，和邮件页一样。焦点不在哪一行上时，作用于侧边里那封。别的
   *  行按键留给别人。 */
  const onResolve = useCallback((evt: KeyboardEvent): boolean => {
    const { rootRef, isReplyRow, onReplyDone, openRowId, isWriting } = latest.current
    const root = rootRef.current
    // 按住不放会连发：处理完焦点就到了下一行，E 会一路处理下去。
    if (root === null || evt.repeat || isInsideOverlay(evt.target) || isWriting()) return false
    const rowId = focusedRow(root)?.getAttribute(TODAY_ROW_ATTR) ?? openRowId
    if (!rowId || !isReplyRow(rowId)) return false
    evt.preventDefault()
    onReplyDone(rowId)
    return true
  }, [])

  useKeymapShortcut('todaySection', onSection)
  useKeymapShortcut('todayNavDown', onDown)
  useKeymapShortcut('todayNavUp', onUp)
  useKeymapPresence(['todayOpen'])
  useKeymapShortcut('todayResolve', onResolve)
}
