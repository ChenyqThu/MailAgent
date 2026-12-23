import { useRef, useState } from 'react'

import type { NewEventRange } from '../lib/newEventDefaults'

import { usePointerDrag, type PointerDragMove } from './usePointerDrag'

/** 在格子里圈出来、还没建的一段。 */
export interface NewEventDraft {
  /** 每圈一次换一个，同一段圈两次也是两份草稿。 */
  id: number
  range: NewEventRange
  /** 还按着没松手：只画草稿块，不弹小卡片。 */
  drawing: boolean
}

const sameRange = (a: NewEventRange | null, b: NewEventRange | null): boolean =>
  a?.start.getTime() === b?.start.getTime() && a?.end.getTime() === b?.end.getTime()

export function useNewEventDraft(): {
  draft: NewEventDraft | null
  /** 按下时调用。`rangeAt` 把指针位置换成一段；返回 null = 还不算一段。 */
  draw: (
    e: React.PointerEvent,
    scrollHost: HTMLElement | null,
    rangeAt: (move: PointerDragMove) => NewEventRange | null
  ) => void
  /** 直接定下一段（双击）。 */
  place: (range: NewEventRange) => void
  /** 这份草稿用完了。之后又圈了新的一段时，不动新的。 */
  discard: (id: number) => void
} {
  const [draft, setDraft] = useState<NewEventDraft | null>(null)
  const { start } = usePointerDrag()
  const lastIdRef = useRef(0)

  const draw = (
    e: React.PointerEvent,
    scrollHost: HTMLElement | null,
    rangeAt: (move: PointerDragMove) => NewEventRange | null
  ): void => {
    // 触屏上按住拖动是滚动。
    if (e.pointerType === 'touch') return
    const id = ++lastIdRef.current
    let range: NewEventRange | null = null
    const clear = (): void => setDraft(null)
    start(e, scrollHost, {
      onMove: (move) => {
        const next = rangeAt(move)
        if (sameRange(next, range)) return
        range = next
        setDraft(next && { id, range: next, drawing: true })
      },
      onCancel: clear,
      onAbort: clear,
      onDrop: () => setDraft(range && { id, range, drawing: false })
    })
  }

  return {
    draft,
    draw,
    place: (range) => setDraft({ id: ++lastIdRef.current, range, drawing: false }),
    discard: (id) => setDraft((cur) => (cur?.id === id ? null : cur))
  }
}
