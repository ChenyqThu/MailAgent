// 一枚键位标签。底色和边框来自 surfaces.css 的 `kbd` 规则，文字按平台换写法。

import { formatShortcut, shortcutDisplay } from '@shared/lib/formatShortcut'
import type { ShortcutId } from '@shared/keymap'

interface KbdProps {
  /** 键位表的 id；还没接线的条目不渲染。 */
  shortcut?: ShortcutId
  /** 键位表之外的键（如弹层里的 Esc）直接给 macOS 形，例如 `⌘↩`。 */
  keys?: string
  className?: string
}

export function Kbd({ shortcut, keys, className }: KbdProps): React.ReactElement | null {
  const text = shortcut !== undefined ? shortcutDisplay(shortcut) : keys && formatShortcut(keys)
  if (!text) return null
  return <kbd className={className}>{text}</kbd>
}
