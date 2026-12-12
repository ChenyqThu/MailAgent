// J/K row navigation per DESIGN.md §9.5 keyboard shortcuts. Works whether or not
// EmailList currently has focus — that's the mockup contract (Mimestream / Linear
// style). ⇧J / ⇧K extend the batch selection, see useBatchSelectionShortcuts.
//
// J/K 一次走一行：折叠的线程整条算一行，折叠的日期组整组跳过（pickRow）。想在线程里逐封看，
// 先展开它。

import { useCallback } from 'react'

import { useKeymapShortcut } from './useKeymapShortcut'
import { isInsideOverlay } from './useShortcut'
import { pickRow, useActiveEmail } from '../state/active-email'
import { isComposerActive } from '../state/compose'

/**
 * @param rowIds 列表里有自己一行的邮件，按显示顺序。
 * @param cursorId 高亮的那一行；正在看的邮件在折叠的日期组里、没有行高亮时为 null。
 */
export function useEmailKeyboardNav(rowIds: ReadonlyArray<number>, cursorId: number | null): void {
  const step = useCallback(
    (evt: KeyboardEvent, dir: 1 | -1): boolean => {
      if (isComposerActive({ walking: true }) || isInsideOverlay(evt.target)) return false
      const { activeInternalId: current, orderedIds } = useActiveEmail.getState()
      const next = pickRow(rowIds, orderedIds, current, dir, cursorId)
      if (next === null || next === current) return false
      evt.preventDefault()
      // 08-27 标签工作区：J/K 在当前激活的邮件标签里**原位换目标**（replaceActiveTab），
      // 连按十次 J 不能开十个标签。锁定 / 已开在他处的分支由 store 兜住。
      useActiveEmail.getState().setActive(next, { mode: 'replace' })
      return true
    },
    [rowIds, cursorId]
  )
  const goNext = useCallback((evt: KeyboardEvent) => step(evt, 1), [step])
  const goPrev = useCallback((evt: KeyboardEvent) => step(evt, -1), [step])
  useKeymapShortcut('nextEmail', goNext)
  useKeymapShortcut('prevEmail', goPrev)
}
