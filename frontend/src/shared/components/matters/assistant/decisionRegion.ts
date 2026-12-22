// 任务里「要你决定」的那一块，和事项页单键的让路判断（阶段 1B 契约 5.3）。
//
// 事项页的 J、K、S 和决定区的 J、K、S 同键。规则：焦点在决定区里，键归决定区；
// 其余情况（包括焦点不在任何元素上）键归事项页。决定区没有的键（N、/、A、P、R 等）不受影响。

import { matchesKeymap } from '@shared/hooks/useKeymapShortcut'
import type { ShortcutId } from '@shared/keymap'

/** 值是卡片编号 */
export const DECISION_ATTR = 'data-matter-decision'

const DECISION_KEYS: readonly ShortcutId[] = [
  'decisionsNext',
  'decisionsPrev',
  'decisionsPick',
  'decisionsPrimary',
  'decisionsEdit',
  'decisionsAside',
  'decisionsUndo',
  'decisionsEscape'
]

/** 这次按键是决定区的键，并且按键目标在决定区里 */
export function decisionOwnsKey(event: KeyboardEvent): boolean {
  return (
    event.target instanceof Element &&
    event.target.closest(`[${DECISION_ATTR}]`) !== null &&
    DECISION_KEYS.some((id) => matchesKeymap(event, id))
  )
}

function regionOf(cardId: string): HTMLElement | undefined {
  return Array.from(document.querySelectorAll<HTMLElement>(`[${DECISION_ATTR}]`)).find(
    (el) => el.getAttribute(DECISION_ATTR) === cardId
  )
}

export function decisionHasFocus(cardId: string): boolean {
  return regionOf(cardId)?.contains(document.activeElement) ?? false
}

/** 把焦点移到这张卡的决定区，之后的数字键等由它接。还没画出来时返回 false。 */
export function focusDecision(cardId: string): boolean {
  const region = regionOf(cardId)
  if (!region) return false
  region.focus({ preventScroll: true })
  region.scrollIntoView?.({ block: 'nearest' })
  return true
}
