// 任务页的单键快捷键。弹窗、菜单或写新邮件浮窗盖在上面时全部让位，判断和事项页同一套。

import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'

import { decisionOwnsKey } from '../matters/assistant/decisionRegion'
import { TASK_ROW_ATTR } from '../matters/detail/taskFocus'
import { matterKeysYield } from '../matters/useMatterShortcuts'

/** 右边那一块：详情，或者决策卡、建议的内容 */
export const TASK_PANE_ATTR = 'data-task-pane'

export function findTaskPane(): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[${TASK_PANE_ATTR}]`)
}

export function inTaskPane(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(`[${TASK_PANE_ATTR}]`) !== null
}

export function useTaskShortcuts({
  onMove,
  onEnter,
  onAdd,
  onUndo
}: {
  onMove(offset: -1 | 1): void
  /** 没有可进的详情时返回 false，按键留给焦点所在的控件 */
  onEnter(): boolean
  onAdd(): void
  /** 没有可撤的返回 false */
  onUndo(): boolean
}): void {
  const run = (event: KeyboardEvent, action: () => boolean | void): boolean => {
    if (matterKeysYield(event.target) || decisionOwnsKey(event)) return false
    if (action() === false) return false
    event.preventDefault()
    return true
  }
  const move = (offset: -1 | 1) => (event: KeyboardEvent) =>
    // 焦点在详情里时方向键用来滚动，换任务用 J / K
    event.key.startsWith('Arrow') && inTaskPane(event.target)
      ? false
      : run(event, () => onMove(offset))
  useKeymapShortcut('tasksNext', move(1))
  useKeymapShortcut('tasksPrev', move(-1))
  useKeymapShortcut('tasksOpen', (event) => {
    const { target } = event
    const onRow = target instanceof Element && target.hasAttribute(TASK_ROW_ATTR)
    return (onRow || target === document.body) && run(event, onEnter)
  })
  useKeymapShortcut('tasksAdd', (event) => run(event, onAdd))
  useKeymapShortcut('tasksUndo', (event) => run(event, onUndo))
}
