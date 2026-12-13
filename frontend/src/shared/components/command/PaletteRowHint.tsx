import { Kbd } from '@shared/components/ui/Kbd'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import type { ShortcutId } from '@shared/keymap'
import { cn } from '@shared/lib/cn'

export const KBD_CLASS =
  'text-micro font-mono px-1 py-px rounded bg-ink-fg/[0.06] border border-ink-border text-ink-fg-1 leading-none'

/** 键位说明的字号：键帽恒为等宽，说明文字在中文界面换无衬线（D5）。 */
export const HINT_MONO_CLASS = 'text-micro font-mono'
export const HINT_CJK_CLASS = 'text-meta'

/** 行尾提示，只在高亮的行显示。键位从键位表取：默认是「运行这一行」的键。 */
export function RowHint({
  shortcut = 'paletteRun',
  label
}: {
  shortcut?: ShortcutId
  label: string
}): React.ReactElement {
  const textClass = useCjkMonoSwap(HINT_MONO_CLASS, HINT_CJK_CLASS)
  return (
    <span className={cn('pal-hint items-center gap-1.5 text-ink-fg-2 shrink-0', textClass)}>
      <Kbd shortcut={shortcut} className={KBD_CLASS} />
      <span>{label}</span>
    </span>
  )
}
