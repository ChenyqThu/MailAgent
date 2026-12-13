// 事项详情里编辑器和弹层共用的按键判断。输入法上屏也会发 Enter / Esc，一律排除。

import type { KeyboardEvent } from 'react'

import { matchesKeymap } from '@shared/hooks/useKeymapShortcut'

/** 键位表里的「提交当前表单」（⌘↩，Windows 上是 Ctrl+Enter）：提交当前编辑器。 */
export function isSubmitKey(event: KeyboardEvent): boolean {
  return matchesKeymap(event, 'mattersSubmit')
}

/** 单行输入框里的 Enter。 */
export function isEnterKey(event: KeyboardEvent): boolean {
  return event.key === 'Enter' && !event.nativeEvent.isComposing
}

export function isEscapeKey(event: KeyboardEvent): boolean {
  return event.key === 'Escape' && !event.nativeEvent.isComposing
}

/** 弹层收到的 Esc 是不是该由弹层处理：里面展开着的菜单、日期面板先收它们自己。 */
export function isDialogEscape(event: KeyboardEvent<HTMLElement>): boolean {
  return (
    isEscapeKey(event) &&
    !event.defaultPrevented &&
    event.currentTarget.querySelector('[aria-haspopup][aria-expanded="true"]') === null
  )
}
