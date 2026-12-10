// 资料库单键快捷键的生效范围（键位在 keymap.ts 的 library 作用域）。

import { isInsideOverlay } from '@shared/hooks/useShortcut'

/** 内容区的根节点标记，由 LibraryWorkspace 挂上。 */
export const LIBRARY_CONTENT_ATTR = 'data-library-content'

/** 焦点在内容区里，或者哪儿都不在：E 和 Esc 归资料库。树、对话面板和弹层里的按键各归各的。 */
export function isLibraryContentKey(event: KeyboardEvent): boolean {
  const { target } = event
  if (target === document.body) return true
  return (
    target instanceof Element &&
    target.closest(`[${LIBRARY_CONTENT_ATTR}]`) !== null &&
    !isInsideOverlay(target)
  )
}
