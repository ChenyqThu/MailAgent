import { Kbd } from '@shared/components/ui/Kbd'
import type { ShortcutId } from '@shared/keymap'

/** 菜单项右侧的键位。键位在列表里生效，这里只是让人知道；不进按钮的读屏名称。 */
export function MenuKbd({ shortcut }: { shortcut: ShortcutId }): React.ReactElement {
  return (
    <span aria-hidden className="ml-auto pl-2 text-micro text-ink-fg-3">
      <Kbd shortcut={shortcut} />
    </span>
  )
}
