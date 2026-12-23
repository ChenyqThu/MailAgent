// 「更多」按钮 + Popmenu：工具栏和行上只露出最常用的几个操作，其余收进这里。

import { useRef, useState, type RefObject } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { cn } from '@shared/lib/cn'
import { HoverTip } from './HoverTip'

import { Popmenu, type PopmenuItem } from './Popmenu'

interface OverflowMenuProps {
  /** 空数组时整个按钮不渲染。有快捷键的项写 `shortcutId: '<id>'`。 */
  items: readonly PopmenuItem[]
  /** 按钮的名称和悬停提示，默认「更多」。 */
  label?: string
  align?: 'start' | 'end'
  width?: number
  /** 同 Popmenu 的 maxHeight：超过默认的 288px 会在菜单里滚动，常用项多时放高。 */
  maxHeight?: number
  /** 默认 portal 到 body，免得被滚动容器裁掉。放在弹窗或抽屉里时传 false：portal 档的层级比它们低。 */
  portal?: boolean
  /** 加在按钮上。 */
  className?: string
  /** 菜单项打开弹窗时，弹窗关闭后要把焦点还给这个按钮，传 ref 取得它。 */
  triggerRef?: RefObject<HTMLButtonElement | null>
}

export function OverflowMenu({
  items,
  label,
  align = 'end',
  width = 220,
  maxHeight,
  portal = true,
  className,
  triggerRef: externalRef
}: OverflowMenuProps): React.ReactElement | null {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const ownRef = useRef<HTMLButtonElement>(null)
  const triggerRef = externalRef ?? ownRef
  const name = label ?? t('common.more')

  if (items.length === 0) return null

  return (
    // 菜单常放在可点的行里：点击和回车到此为止，不冒泡成「打开这一行」。
    <span
      className="relative inline-flex"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
      }}
    >
      <HoverTip asChild text={name}>
        <button
          ref={triggerRef}
          type="button"
          aria-label={name}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className={cn(
            'inline-flex h-7 w-7 items-center justify-center rounded-[var(--r-ctl)] text-ink-fg-2',
            'transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/60',
            open && 'bg-ink-3 text-ink-fg',
            className
          )}
        >
          <MoreHorizontal size={15} strokeWidth={2} aria-hidden />
        </button>
      </HoverTip>
      <Popmenu
        open={open}
        onClose={() => setOpen(false)}
        ariaLabel={name}
        items={items}
        triggerRef={triggerRef}
        align={align}
        width={width}
        maxHeight={maxHeight}
        portal={portal}
      />
    </span>
  )
}
