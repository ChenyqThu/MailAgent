// 「高级选项」这类默认收起的一组设置行。箭头和标题在最左边，展开后的行和上面的设置行左边对齐。

import * as React from 'react'

import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { cn } from '@shared/lib/cn'

import { REVEAL_ANCHOR_EVENT } from '../aiTabAnchors'

interface AdvancedDisclosureProps {
  label: React.ReactNode
  /** 标题下面的一句说明。 */
  helper?: React.ReactNode
  children: React.ReactNode
  defaultOpen?: boolean
  className?: string
}

export function AdvancedDisclosure({
  label,
  helper,
  children,
  defaultOpen = false,
  className
}: AdvancedDisclosureProps): React.ReactElement {
  const [open, setOpen] = React.useState(defaultOpen)
  const bodyId = React.useId()
  // role="region" 必须有名字，否则读屏只会多报一个没有名字的区域。
  const labelId = React.useId()
  const rootRef = React.useRef<HTMLDivElement>(null)

  // 搜索或深链要跳到里面的某一项时自动展开。
  React.useEffect(() => {
    const root = rootRef.current
    const expand = (): void => setOpen(true)
    root?.addEventListener(REVEAL_ANCHOR_EVENT, expand)
    return () => root?.removeEventListener(REVEAL_ANCHOR_EVENT, expand)
  }, [])

  return (
    <div ref={rootRef} className={className}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={bodyId}
        className={cn(
          'flex w-full items-start gap-1.5 rounded-[var(--r-ctl)] py-2.5 text-left text-aux text-ink-fg-1',
          'transition-colors duration-fast ease-standard hover:text-ink-fg',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70'
        )}
      >
        <CollapseChevron expanded={open} size={14} className="mt-[3px] text-ink-fg-2" />
        <span className="min-w-0 flex-1">
          <span id={labelId} className="block">
            {label}
          </span>
          {helper ? <span className="block text-ink-fg-2">{helper}</span> : null}
        </span>
      </button>
      <CollapsibleRegion expanded={open} id={bodyId} role="region" aria-labelledby={labelId}>
        <div className="divide-y divide-[var(--hairline)] border-t border-[var(--hairline)]">
          {children}
        </div>
      </CollapsibleRegion>
    </div>
  )
}
