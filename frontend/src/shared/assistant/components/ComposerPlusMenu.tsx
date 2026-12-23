// 团队对话输入框的「＋」菜单：往这轮对话里加附件。AI 对话的输入框用 ComposerToolsMenu，那里「＋」
// 还管外部连接和技能。
//
// 菜单**恒在**（哪怕只有附件一项）—— 它是「加东西进这轮对话」的固定落点。
//
// 弹层 left-0、宽 196px：「＋」是左组第一个控件，320px 窄面也不越界。

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Paperclip, Plus } from 'lucide-react'

import { cn } from '@shared/lib/cn'
import { DUR } from '@shared/lib/gsap'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useMenuKeyboard } from '@shared/hooks/useMenuKeyboard'

import { ComposerFileInput } from './ComposerFileInput'

const ICON_BTN =
  'grid h-7 w-7 place-items-center rounded-md transition-[color,background-color,transform] duration-fast'

const MENU_ITEM =
  'flex w-full items-center gap-2 px-3 py-1.5 text-left text-aux text-ink-fg-1 transition-colors duration-fast hover:bg-ink-4 hover:text-ink-fg'

// 阴影由 `.glass-pop` 自带的 `--pop-shadow` 提供 —— 这里**不能**再挂 `shadow-[…]`：
// authored 的 `.glass-pop` 排在 `@tailwind utilities` **之后**，同特异度下源码序后者胜，
// 挂了也是死类（editor-suggest.tsx:30 早把这条层叠规则写在案）。
const POPOVER_SHELL = 'absolute bottom-full z-50 mb-1.5 rounded-[var(--r-ctl)] py-1 glass-pop'

export function ComposerPlusMenu(): React.JSX.Element {
  const { t } = useTranslation()
  const [open, setOpen] = React.useState(false)
  const ref = React.useRef<HTMLDivElement>(null)
  const inputRef = React.useRef<HTMLInputElement>(null)

  // 出入场：弹层锚在 composer 上方（bottom-full 向上展开），从左下角长出来（left-0 锚定）。
  // scopeRef 挂在**弹层本体**上；外层 `ref` 仍是 outside-click 的容器（它含触发器，不能合并）。
  const { shouldRender, scopeRef: popRef } = useExitAnimation<HTMLDivElement>(open, {
    backdrop: false,
    from: { autoAlpha: 0, y: 4, scale: 0.98, transformOrigin: 'bottom left' },
    enterDuration: DUR.fast
  })
  const triggerRef = React.useRef<HTMLButtonElement>(null)
  const onMenuKeyDown = useMenuKeyboard({ open, menuRef: popRef, triggerRef })

  const close = React.useCallback((): void => {
    setOpen(false)
  }, [])

  const toggle = React.useCallback((): void => {
    if (open) {
      close()
    } else {
      setOpen(true)
    }
  }, [open, close])

  React.useEffect(() => {
    if (!open) return undefined
    const onDoc = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return (): void => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, close])

  const label = t('chat.composer.plus')

  const trigger = (
    <button
      ref={triggerRef}
      type="button"
      onClick={toggle}
      aria-label={label}
      aria-expanded={open}
      aria-haspopup="menu"
      className={cn(
        ICON_BTN,
        'relative',
        open
          ? 'bg-coral/10 text-coral active:scale-[0.96]'
          : 'text-ink-fg-2 hover:bg-ink-4 hover:text-ink-fg active:scale-[0.96]'
      )}
    >
      <Plus size={13} strokeWidth={2} />
    </button>
  )

  return (
    <div className="relative shrink-0" ref={ref}>
      <HoverTip text={label} side="top">
        {trigger}
      </HoverTip>
      {shouldRender && (
        <div
          ref={popRef}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKeyDown}
          className={cn(POPOVER_SHELL, 'left-0 w-[196px]')}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              // 先收菜单再拉文件选择器：input 挂在 wrapper 上（不在菜单里），关掉不影响它。
              close()
              inputRef.current?.click()
            }}
            className={MENU_ITEM}
          >
            <Paperclip size={13} strokeWidth={2} className="shrink-0 text-ink-fg-3" />
            <span className="truncate">{t('chat.attachment.add')}</span>
          </button>
        </div>
      )}
      <ComposerFileInput inputRef={inputRef} />
    </div>
  )
}
