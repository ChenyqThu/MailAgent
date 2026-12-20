// 事项页「需要我」牌堆的区域，和事项页单键的让路判断（阶段 1B 契约 5.3）。
//
// 事项页的 J、K、S 和牌堆的 J、K、S 同键。事项页的规则：焦点在牌堆里，键归牌堆；
// 其余情况（包括焦点不在任何元素上）键归事项页。和「今天」页不同，那里牌堆是页面的主角。
// 牌堆没有的键（N、/、A、P、R 等）不受影响。

import { createRef } from 'react'

import { matchesKeymap } from '@shared/hooks/useKeymapShortcut'
import type { ShortcutId } from '@shared/keymap'

/** 同一时刻只有一份事项详情，所以区域登记成模块级 */
export const matterDeckRoot = createRef<HTMLDivElement>()

const DECK_KEYS: readonly ShortcutId[] = [
  'decisionsNext',
  'decisionsPrev',
  'decisionsPick',
  'decisionsPrimary',
  'decisionsEdit',
  'decisionsAside',
  'decisionsUndo',
  'decisionsEscape'
]

/** 这次按键是牌堆的键，并且按键目标在牌堆区域里 */
export function deckOwnsKey(event: KeyboardEvent): boolean {
  const root = matterDeckRoot.current
  return (
    root !== null &&
    event.target instanceof Node &&
    root.contains(event.target) &&
    DECK_KEYS.some((id) => matchesKeymap(event, id))
  )
}

/** 把焦点移到牌堆，之后的 J、K、数字键由牌堆接 */
export function focusMatterDeck(): void {
  const root = matterDeckRoot.current
  root?.querySelector<HTMLElement>('[data-deck]')?.focus({ preventScroll: true })
  root?.scrollIntoView?.({ block: 'nearest' })
}
