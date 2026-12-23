// 「还有 N 项」「+N」浮层的位置。

import type { AgendaEntry } from '@shared/api/types'

export interface AgendaPopState {
  top?: number
  bottom?: number
  left: number
  /** 展开的原点：点击处的中点，相对浮层左边。 */
  originX: number
  maxHeight: number
  flip: boolean
  items: AgendaEntry[]
  label: string
}

export const AGENDA_POP_WIDTH = 256
const POP_GAP = 6
const VIEWPORT_MARGIN = 8
/** 标题行加上下内边距；一行条目加行距 (calendar.css .more-pop)。 */
const HEAD_PX = 48
const ROW_PX = 28

/** 贴着 anchor 展开；下面放不下、上面更宽裕时翻到上面。 */
export function agendaPopAt(
  anchor: HTMLElement,
  items: AgendaEntry[],
  label: string
): AgendaPopState {
  const rect = anchor.getBoundingClientRect()
  // 时间轴滚过以后 anchor 的上沿可能在窗口外面，浮层不能跟着出去。
  const below = Math.max(VIEWPORT_MARGIN, rect.bottom + POP_GAP)
  const spaceBelow = window.innerHeight - below
  const spaceAbove = rect.top - POP_GAP
  const estimatedHeight = HEAD_PX + items.length * ROW_PX
  const flip = estimatedHeight > spaceBelow && spaceAbove > spaceBelow
  const left = Math.max(
    VIEWPORT_MARGIN,
    Math.min(rect.left, window.innerWidth - AGENDA_POP_WIDTH - VIEWPORT_MARGIN)
  )
  return {
    left,
    originX: rect.left + rect.width / 2 - left,
    maxHeight: Math.max(120, Math.floor((flip ? spaceAbove : spaceBelow) - VIEWPORT_MARGIN)),
    flip,
    items,
    label,
    ...(flip ? { bottom: window.innerHeight - rect.top + POP_GAP } : { top: below })
  }
}
