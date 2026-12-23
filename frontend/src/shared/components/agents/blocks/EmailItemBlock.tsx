// 报告里的一封邮件：点行在旁边打开原文。

import type React from 'react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ReportEmailItemBlock } from '@shared/api/types'
import { type RenderCtx, priorityTone } from '../lib'
import { reportFullTime, reportTimeText } from '../reportName'
import { REPORT_ROW } from './reportRow'
import { ChevronRight, Sparkles } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { StatusText, type StatusTextTone } from '@shared/components/ui/StatusText'
import { cn } from '@shared/lib/cn'
import {
  actionTypeLabel,
  categoryLabel,
  reportBadgeLabel,
  reportPriorityLabel
} from '@shared/lib/ai_labels'

/** priorityTone 只分紧急、重要和其他。 */
const PRIORITY_TEXT: Record<string, StatusTextTone> = {
  critical: 'crit',
  warn: 'impt',
  neutral: 'neutral'
}

// ─── email_item ──────────────────────────────────────────────────────────────
export function EmailItemBlock({
  block,
  ctx
}: {
  block: ReportEmailItemBlock
  ctx: RenderCtx
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const [hover, setHover] = useState(false)
  const [focused, setFocused] = useState(false)
  const tone = priorityTone(block.priority)
  const showSummary = ctx.aiSummary === 'inline' || hover || focused
  // 新报告给键，老报告只有中文；两种都按界面语言显示。
  const badges = (block.badge_keys ?? block.badges ?? []).map((b) => reportBadgeLabel(b, t))
  const action = actionTypeLabel(block.ai_action, t)

  const keyboardProps = {
    onKeyDown: (e: React.KeyboardEvent): void => {
      // 行内「溯源」按钮自己会把回车和空格变成点击。
      if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
      e.preventDefault()
      ctx.onOpenEmail(block)
    },
    onFocus: () => setFocused(true),
    onBlur: (e: React.FocusEvent): void => {
      if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false)
    }
  }

  const meta = [
    block.priority && (
      <StatusText key="priority" tone={PRIORITY_TEXT[tone]} icon={null}>
        {reportPriorityLabel(block.priority, t)}
      </StatusText>
    ),
    block.category && <span key="category">{categoryLabel(block.category, t)}</span>,
    action && <span key="action">{action}</span>,
    ...badges.map((b) => <span key={b}>{b}</span>)
  ].filter(Boolean)
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => ctx.onOpenEmail(block)}
      {...keyboardProps}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      id={`email-${block.internal_id}`}
      className={cn(REPORT_ROW, 'cursor-default items-center')}
    >
      <div className="min-w-0 flex-1">
        <div className="truncate text-body text-ink-fg">{block.subject}</div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 text-aux text-ink-fg-2">
          <span className="min-w-0 truncate">{block.sender_name}</span>
          <HoverTip asChild text={reportFullTime(block.time, i18n.language)}>
            <span className="tabular-nums">{reportTimeText(block.time, t)}</span>
          </HoverTip>
          {meta}
        </div>
        {showSummary && block.ai_summary && (
          <p className="mt-1 flex gap-1.5 text-aux text-ink-fg-1">
            <Sparkles size={13} aria-hidden className="mt-[3.5px] shrink-0 text-ink-fg-2" />
            <span>{block.ai_summary}</span>
          </p>
        )}
      </div>
      <SourceLink onClick={(e) => openSource(e, block, ctx)} />
    </div>
  )
}

function openSource(e: React.MouseEvent, block: ReportEmailItemBlock, ctx: RenderCtx): void {
  e.stopPropagation()
  ctx.onOpenEmail(block)
}

function SourceLink({ onClick }: { onClick: (e: React.MouseEvent) => void }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <HoverTip asChild text={t('agents.source.title')} side="left">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={onClick}
        aria-label={t('agents.block.source')}
        className="size-7 shrink-0 text-ink-fg-2"
      >
        <ChevronRight size={14} aria-hidden />
      </Button>
    </HoverTip>
  )
}
