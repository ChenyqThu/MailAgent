// 批量选择的键盘路径和 ⇧ 点击：X 勾选高亮的那封，⇧J / ⇧K 把区间往下 / 往上延伸一封，
// ⇧ 点击从区间起点选到点的那一封。还没进入批量模式时，这些操作会先进入。

import { useCallback, useLayoutEffect, useRef } from 'react'

import { useActiveEmail } from '../state/active-email'
import { useBatch } from '../state/batch'
import { isComposerActive } from '../state/compose'
import { useKeymapShortcut } from './useKeymapShortcut'
import { isInsideOverlay } from './useShortcut'

/**
 * @param ids 列表里此刻显示的邮件，按显示顺序。
 * @param cursorId 高亮的那一行。折叠的线程由母行代表，不一定等于正在看的邮件。
 * @returns ⇧ 点击某一行时调用；引用稳定。
 */
export function useBatchSelectionShortcuts(
  ids: ReadonlyArray<number>,
  cursorId: number | null
): (id: number) => void {
  const toggleCursor = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (evt.repeat || cursorId === null) return false
      if (isComposerActive() || isInsideOverlay(evt.target)) return false
      evt.preventDefault()
      const batch = useBatch.getState()
      if (batch.mode === 'off') batch.enter()
      batch.toggle(cursorId)
      return true
    },
    [cursorId]
  )

  const extend = useCallback(
    (evt: KeyboardEvent, step: 1 | -1): boolean => {
      if (cursorId === null || isComposerActive() || isInsideOverlay(evt.target)) return false
      evt.preventDefault()
      const batch = useBatch.getState()
      if (batch.mode === 'off') batch.enter()
      const target = ids[ids.indexOf(cursorId) + step] ?? cursorId
      // 高亮还停在上次的区间末端就接着延伸；中途移开过，就从现在的位置重新开始。
      const { range } = batch
      const from =
        range?.endId === cursorId && ids.includes(range.anchorId) ? range.anchorId : cursorId
      batch.selectRange(from, target, ids)
      if (target !== cursorId) {
        useActiveEmail.getState().setActive(target, { mode: 'replace' })
      }
      return true
    },
    [ids, cursorId]
  )
  const extendDown = useCallback((evt: KeyboardEvent) => extend(evt, 1), [extend])
  const extendUp = useCallback((evt: KeyboardEvent) => extend(evt, -1), [extend])

  useKeymapShortcut('toggleBatchSelect', toggleCursor)
  useKeymapShortcut('batchExtendDown', extendDown)
  useKeymapShortcut('batchExtendUp', extendUp)

  const latest = useRef({ ids, cursorId })
  useLayoutEffect(() => {
    latest.current = { ids, cursorId }
  }, [ids, cursorId])
  return useCallback((id: number): void => {
    const { ids: shown, cursorId: cursor } = latest.current
    const batch = useBatch.getState()
    if (batch.mode === 'off') batch.enter()
    const anchor = batch.range?.anchorId ?? cursor
    batch.selectRange(anchor !== null && shown.includes(anchor) ? anchor : id, id, shown)
  }, [])
}
