// 「待回复」的一行：邮件或 Teams。点行打开原文，行尾是「去回复」，邮件线程另有菜单。

import { useTranslation } from 'react-i18next'
import { Mail, MessageSquare, type LucideIcon } from 'lucide-react'

import { Button } from '@shared/components/ui/button'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

import type { TodaySectionItem } from './todaySections'

const SOURCE_ICONS: Record<TodaySectionItem['source'], LucideIcon> = {
  mail: Mail,
  teams: MessageSquare
}

export function TodaySectionRow({
  item,
  onOpen,
  onAction = onOpen,
  trailing
}: {
  item: TodaySectionItem
  onOpen(item: TodaySectionItem): void
  /** 右侧动作钮。不传 = 与点行相同。 */
  onAction?(item: TodaySectionItem): void
  /** 动作钮后面的东西（线程菜单）。 */
  trailing?: React.ReactNode
}): React.ReactElement {
  const { t } = useTranslation()
  const smallCls = useCjkMonoSwap('text-meta')
  const Icon = SOURCE_ICONS[item.source]

  return (
    <div
      data-testid="today-section-item"
      data-source={item.source}
      className="-mx-2.5 flex items-center gap-1 rounded-[var(--r-card)] pr-2.5 transition-colors duration-fast hover:bg-ink-fg/[0.04]"
    >
      <button
        type="button"
        data-today-row={item.id}
        onClick={() => onOpen(item)}
        className="flex min-w-0 flex-1 items-start gap-3 rounded-[var(--r-card)] py-[7px] pl-2.5 pr-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70"
      >
        <span className="mt-px grid size-5 shrink-0 place-items-center text-ink-fg-3">
          <Icon size={16} strokeWidth={1.75} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-baseline gap-3">
            <span className="min-w-0 flex-1 truncate text-body text-ink-fg">{item.title}</span>
            {item.meta.length > 0 && (
              <span className={cn('max-w-[40%] shrink-0 truncate text-ink-fg-3', smallCls)}>
                {item.meta}
              </span>
            )}
          </span>
          {/* 「为什么是今天」行上直读。空串 = 组装不出 → 按缺席渲染，不兜底成一句套话
              （那样每行都有话说，等于每行都没说）。 */}
          {item.why.length > 0 && (
            <span className={cn('line-clamp-2 text-ink-fg-3', smallCls)}>{item.why}</span>
          )}
        </span>
      </button>
      {item.actionable && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 shrink-0 px-2"
          onClick={() => onAction(item)}
        >
          {t('today.action.reply')}
        </Button>
      )}
      {trailing}
    </div>
  )
}
