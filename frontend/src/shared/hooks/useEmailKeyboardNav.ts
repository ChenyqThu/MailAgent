// J/K row navigation per DESIGN.md §9.5 keyboard shortcuts. Works whether or not
// EmailList currently has focus — that's the mockup contract (Mimestream / Linear
// style). ⇧J / ⇧K extend the batch selection, see useBatchSelectionShortcuts.
//
// Caller wires the live ordered id list (post-filter, post-sort), so J/K
// always walks the *currently displayed* rows, not a stale snapshot.

import { useCallback } from 'react'

import { useKeymapShortcut } from './useKeymapShortcut'
import { isInsideOverlay } from './useShortcut'
import { pickNext, pickPrev, useActiveEmail } from '../state/active-email'
import { isComposerActive } from '../state/compose'

export function useEmailKeyboardNav(orderedIds: ReadonlyArray<number>): void {
  const step = useCallback(
    (evt: KeyboardEvent, pick: typeof pickNext): boolean => {
      if (isComposerActive({ walking: true }) || isInsideOverlay(evt.target)) return false
      const current = useActiveEmail.getState().activeInternalId
      const next = pick(orderedIds, current)
      if (next === null || next === current) return false
      evt.preventDefault()
      // 08-27 标签工作区：J/K 在当前激活的邮件标签里**原位换目标**（replaceActiveTab），
      // 连按十次 J 不能开十个标签。锁定 / 已开在他处的分支由 store 兜住。
      useActiveEmail.getState().setActive(next, { mode: 'replace' })
      return true
    },
    [orderedIds]
  )
  const goNext = useCallback((evt: KeyboardEvent) => step(evt, pickNext), [step])
  const goPrev = useCallback((evt: KeyboardEvent) => step(evt, pickPrev), [step])
  useKeymapShortcut('nextEmail', goNext)
  useKeymapShortcut('prevEmail', goPrev)
}
