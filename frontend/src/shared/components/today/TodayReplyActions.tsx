// 待回复一行右侧的按钮。宽度不够时只留图标，文字进悬停提示。

import { useTranslation } from 'react-i18next'

import { CircleCheckIcon, CornerUpLeftIcon, MessageCircleXIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'

function RowAction({
  icon,
  label,
  compact,
  strong = false,
  resolves = false,
  onClick
}: {
  icon: React.ReactNode
  label: string
  compact: boolean
  strong?: boolean
  /** 和 E 键是同一个动作，提示里带上键位。 */
  resolves?: boolean
  onClick?(): void
}): React.ReactElement {
  const button = (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label={label}
      onClick={onClick}
      className={cn(
        'shrink-0',
        compact ? 'w-7 px-0' : 'px-2',
        strong ? 'text-ink-fg' : 'font-normal text-ink-fg-2'
      )}
    >
      {compact ? icon : label}
    </Button>
  )
  if (compact) {
    return (
      <HoverTip asChild text={label} shortcut={resolves ? 'todayResolve' : undefined}>
        {button}
      </HoverTip>
    )
  }
  if (!resolves) return button
  return (
    <HoverTip asChild shortcut="todayResolve">
      {button}
    </HoverTip>
  )
}

export function TodayReplyActions({
  compact,
  onReply,
  onDone,
  onDismiss
}: {
  compact: boolean
  onReply(): void
  /** Teams 行只能去回复，不传这两个：位置留着，各行的发件人和「去回复」才能对齐。 */
  onDone?(): void
  onDismiss?(): void
}): React.ReactElement {
  const { t } = useTranslation()
  const mailOnly = (
    <>
      <RowAction
        icon={<CircleCheckIcon />}
        label={t('today.replyDone')}
        compact={compact}
        resolves
        onClick={onDone}
      />
      <RowAction
        icon={<MessageCircleXIcon />}
        label={t('today.replyDismissOne')}
        compact={compact}
        onClick={onDismiss}
      />
    </>
  )
  return (
    <div className="flex shrink-0 items-center">
      <RowAction
        icon={<CornerUpLeftIcon />}
        label={t('today.action.reply')}
        compact={compact}
        strong
        onClick={onReply}
      />
      {onDone === undefined ? (
        <span aria-hidden inert className="invisible flex items-center">
          {mailOnly}
        </span>
      ) : (
        mailOnly
      )}
    </div>
  )
}
