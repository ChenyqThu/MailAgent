// 今日页的单键快捷键（键位表 today 作用域）。只在今日页挂载时注册；焦点在输入框里或
// 菜单、对话框等弹层里时不响应（输入框由 useShortcut 过滤，弹层在这里让路）。
//
// 「当前行」就是拿着 DOM 焦点的那一行：行的主按钮带 `data-today-row`，j/k 在这些按钮之间
// 移动焦点，Enter 靠按钮自己的原生点击打开或展开。

import { useCallback, useEffect, useRef, type RefObject } from 'react'

import type { AttentionAction } from '@shared/components/matters/hooks'
import { useKeymapPresence, useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { isInsideOverlay } from '@shared/hooks/useShortcut'
import { TODAY_SECTIONS, useTodaySection } from '@shared/state/today-section'

/** 行主按钮上的属性（TodayItemRow / TodaySectionRow 以字面量写在 JSX 里）。 */
const TODAY_ROW_ATTR = 'data-today-row'

export interface TodaySignalTarget {
  matterPublicId: string
  signalId: number
}

interface Options {
  rootRef: RefObject<HTMLElement | null>
  enabled: boolean
  /** 行 id → 它对应的关注信号；不是信号行返回 null。 */
  signalOf(rowId: string): TodaySignalTarget | null
  onSignalAction(target: TodaySignalTarget, action: AttentionAction): void
  /** 忽略要先问理由，所以这里只是请求那一行打开理由框。 */
  onRequestDismiss(rowId: string): void
}

function rowsIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(`[${TODAY_ROW_ATTR}]`))
}

function focusedRow(root: HTMLElement): HTMLElement | null {
  const el = document.activeElement
  return el instanceof HTMLElement && el.hasAttribute(TODAY_ROW_ATTR) && root.contains(el)
    ? el
    : null
}

/** 焦点所在的那一行的下标；焦点在行内其他控件（「更多」、动作钮、回答框按钮）上也算这一行。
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

/** 处理掉的行会从列表里消失，把焦点交给相邻的一行，连续处理不用重新定位。 */
export function handOffRowFocus(root: HTMLElement | null, rowId: string): void {
  if (root === null) return
  const rows = rowsIn(root)
  const at = rows.findIndex((el) => el.getAttribute(TODAY_ROW_ATTR) === rowId)
  if (at < 0) return
  const neighbourId = (rows[at + 1] ?? rows[at - 1])?.getAttribute(TODAY_ROW_ATTR)
  if (!neighbourId) return
  requestAnimationFrame(() => {
    rowsIn(root)
      .find((el) => el.getAttribute(TODAY_ROW_ATTR) === neighbourId)
      ?.focus()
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
    const index = currentIndex(root, rows)
    const next =
      index < 0
        ? rows[delta > 0 ? 0 : rows.length - 1]
        : rows[Math.min(rows.length - 1, Math.max(0, index + delta))]
    evt.preventDefault()
    next.focus()
    next.scrollIntoView({ block: 'nearest' })
    return true
  }, [])
  const onDown = useCallback((evt: KeyboardEvent) => move(evt, 1), [move])
  const onUp = useCallback((evt: KeyboardEvent) => move(evt, -1), [move])

  /** 拿着焦点的是信号行才返回它；否则返回 null，按键留给别人。 */
  const signalRowOf = useCallback(
    (evt: KeyboardEvent): { rowId: string; target: TodaySignalTarget } | null => {
      const { rootRef, signalOf } = latest.current
      const root = rootRef.current
      // 按住不放会连发：处理完焦点就到了下一行，E 会一路处理下去。
      if (root === null || evt.repeat || isInsideOverlay(evt.target)) return null
      const rowId = focusedRow(root)?.getAttribute(TODAY_ROW_ATTR)
      const target = rowId ? signalOf(rowId) : null
      return rowId && target !== null ? { rowId, target } : null
    },
    []
  )

  const act = useCallback(
    (evt: KeyboardEvent, action: AttentionAction): boolean => {
      const hit = signalRowOf(evt)
      if (hit === null) return false
      evt.preventDefault()
      latest.current.onSignalAction(hit.target, action)
      return true
    },
    [signalRowOf]
  )
  const onResolve = useCallback((evt: KeyboardEvent) => act(evt, 'resolved'), [act])
  const onSnooze = useCallback((evt: KeyboardEvent) => act(evt, 'snoozed'), [act])
  const onDismiss = useCallback(
    (evt: KeyboardEvent): boolean => {
      const hit = signalRowOf(evt)
      if (hit === null) return false
      evt.preventDefault()
      latest.current.onRequestDismiss(hit.rowId)
      return true
    },
    [signalRowOf]
  )

  const { enabled } = options
  useKeymapShortcut('todaySection', onSection, { enabled })
  useKeymapShortcut('todayNavDown', onDown, { enabled })
  useKeymapShortcut('todayNavUp', onUp, { enabled })
  useKeymapPresence(['todayOpen'], enabled)
  useKeymapShortcut('todayResolve', onResolve, { enabled })
  useKeymapShortcut('todaySnooze', onSnooze, { enabled })
  useKeymapShortcut('todayDismiss', onDismiss, { enabled })
}
