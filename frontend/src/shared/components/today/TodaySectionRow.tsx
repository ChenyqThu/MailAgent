// 「待回复」的一行：邮件或 Teams。图标、标题和理由、发件人、按钮四块各自相对整行垂直居中。
// 点行打开原文；按钮在行按钮外面。

import { MailIcon, MessageSquareIcon } from '@shared/components/icons'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

import type { TodaySectionItem } from './todaySections'

const SOURCE_ICONS = { mail: MailIcon, teams: MessageSquareIcon }

export function TodaySectionRow({
  item,
  compact = false,
  selected = false,
  onOpen,
  actions
}: {
  item: TodaySectionItem
  compact?: boolean
  /** 侧边正开着这一条。 */
  selected?: boolean
  onOpen(item: TodaySectionItem): void
  actions?: React.ReactNode
}): React.ReactElement {
  const smallCls = useCjkMonoSwap('text-meta')
  const Icon = SOURCE_ICONS[item.source]

  return (
    <div
      data-testid="today-section-item"
      data-source={item.source}
      className={cn(
        'relative -mx-2.5 flex items-center gap-1 rounded-[var(--r-card)] pr-1 transition-colors duration-fast hover:bg-ink-fg/[0.04]',
        selected &&
          '[background-image:var(--sel-wash)] before:absolute before:inset-y-2 before:left-0 before:w-[var(--sel-bar-w)] before:rounded-full before:bg-coral/100'
      )}
    >
      <button
        type="button"
        data-today-row={item.id}
        aria-current={selected ? 'true' : undefined}
        onClick={() => onOpen(item)}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-[var(--r-card)] py-[7px] pl-2.5 pr-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70"
      >
        <span className="grid size-5 shrink-0 place-items-center text-ink-fg-3">
          <Icon size={16} active={false} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-body text-ink-fg">{item.title}</span>
          {/* 「为什么是今天」行上直读。空串 = 组装不出 → 按缺席渲染，不兜底成一句套话
              （那样每行都有话说，等于每行都没说）。 */}
          {item.why.length > 0 && (
            <span className={cn('line-clamp-2 text-ink-fg-3', smallCls)}>{item.why}</span>
          )}
        </span>
        {item.meta.length > 0 && (
          <span
            data-testid="today-row-sender"
            className={cn(
              'shrink-0 truncate text-right text-ink-fg-3',
              compact ? 'max-w-[96px]' : 'max-w-[136px]',
              smallCls
            )}
          >
            {item.meta}
          </span>
        )}
      </button>
      {actions}
    </div>
  )
}
