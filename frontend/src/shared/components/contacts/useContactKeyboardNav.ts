// 通讯录的单键快捷键：j/k + ↑/↓ 换人，以及各单键共用的让位判断。选中态由 workspace
// 持有，经回调驱动。

import { useCallback, useEffect, useRef } from 'react'

import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { isInsideOverlay } from '@shared/hooks/useShortcut'
import { useComposeNewStore } from '@shared/state/compose-new'

// 停靠在右侧的助手对话也是 role="dialog"，常开着，所以对话框只认 Radix 弹窗（带 data-state）
// 和 aria-modal；焦点在助手对话里时由 isInsideOverlay 挡住。
const OPEN_OVERLAY =
  '[aria-modal="true"], [role="dialog"][data-state="open"], [role="menu"], [role="listbox"]'

/** 通讯录的单键现在要不要让位：有弹窗、抽屉、菜单或写新邮件浮窗盖在上面，或焦点在下拉框上
 *  （下拉框收起时，字母键会直接改选项）。 */
export function contactKeysYield(target: EventTarget | null): boolean {
  return (
    document.querySelector(OPEN_OVERLAY) !== null ||
    // 不用 isComposerActive()：邮件页写了一半的回复离开后仍算「打开」，这里的键会一直失效。
    useComposeNewStore.getState().open ||
    isInsideOverlay(target) ||
    (target instanceof Element && target.closest('[role="combobox"]') !== null)
  )
}

/** `selectedId` 的下一位 / 上一位，到头返回 null。它刚被隐藏或改判、已经不在列表里时，从它
 *  原来的位置接着走，不跳回第一位。 */
function adjacentContactId(
  ids: readonly number[],
  selectedId: number | null,
  offset: -1 | 1,
  lastSeen: readonly number[]
): number | null {
  const index = selectedId === null ? -1 : ids.indexOf(selectedId)
  if (index >= 0) return ids[index + offset] ?? null
  const seenAt = selectedId === null ? -1 : lastSeen.indexOf(selectedId)
  if (seenAt < 0) return ids[0] ?? null
  const alive = new Set(ids)
  const ahead = offset === 1 ? lastSeen.slice(seenAt + 1) : lastSeen.slice(0, seenAt).reverse()
  return ahead.find((id) => alive.has(id)) ?? null
}

export function useContactKeyboardNav(
  orderedIds: ReadonlyArray<number>,
  selectedId: number | null,
  onSelect: (id: number) => void
): void {
  /** 最近一份还包含选中项的列表。 */
  const lastSeenRef = useRef(orderedIds)
  useEffect(() => {
    if (selectedId !== null && orderedIds.includes(selectedId)) lastSeenRef.current = orderedIds
  }, [orderedIds, selectedId])

  const move = useCallback(
    (evt: KeyboardEvent, offset: -1 | 1): boolean => {
      if (contactKeysYield(evt.target)) return false
      const next = adjacentContactId(orderedIds, selectedId, offset, lastSeenRef.current)
      if (next === null) return false
      evt.preventDefault()
      onSelect(next)
      return true
    },
    [orderedIds, selectedId, onSelect]
  )
  const down = useCallback((evt: KeyboardEvent) => move(evt, 1), [move])
  const up = useCallback((evt: KeyboardEvent) => move(evt, -1), [move])
  useKeymapShortcut('contactsNavDown', down)
  useKeymapShortcut('contactsNavUp', up)
}
