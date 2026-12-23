// 「高级选项」「技术详情」这类次要内容的折叠区，默认收起。设置页里带边框的整块高级区用
// settings/parts/AdvancedDisclosure。

import { useId, useState, type ReactNode } from 'react'

import { cn } from '@shared/lib/cn'

import { CollapseChevron, CollapsibleRegion } from './collapsible'

interface DisclosureProps {
  title: ReactNode
  /** 标题后面的一句弱化说明。 */
  hint?: ReactNode
  children: ReactNode
  defaultOpen?: boolean
  /** 变成 true 时自动展开（搜索命中了里面的内容），之后用户仍可以收起。 */
  forceOpen?: boolean
  /** 展开状态由外面管时一起传（例如展开了才去读内容），这时不看 `defaultOpen` 和 `forceOpen`。 */
  open?: boolean
  onOpenChange?(open: boolean): void
  className?: string
}

export function Disclosure({
  title,
  hint,
  children,
  defaultOpen = false,
  forceOpen = false,
  open: controlled,
  onOpenChange,
  className
}: DisclosureProps): React.ReactElement {
  const [ownOpen, setOwnOpen] = useState(defaultOpen || forceOpen)
  const [lastForceOpen, setLastForceOpen] = useState(forceOpen)
  if (lastForceOpen !== forceOpen) {
    setLastForceOpen(forceOpen)
    if (forceOpen) setOwnOpen(true)
  }
  const open = controlled ?? ownOpen
  const bodyId = useId()

  return (
    <div className={className}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => {
          setOwnOpen(!open)
          onOpenChange?.(!open)
        }}
        className={cn(
          'flex items-center gap-1.5 rounded text-left text-aux text-ink-fg-1',
          'transition-colors duration-fast hover:text-ink-fg',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/60'
        )}
      >
        <CollapseChevron expanded={open} />
        <span>{title}</span>
        {hint !== undefined && <span className="text-meta text-ink-fg-2">{hint}</span>}
      </button>
      <CollapsibleRegion expanded={open} id={bodyId} bodyClassName="pt-2">
        {children}
      </CollapsibleRegion>
    </div>
  )
}
