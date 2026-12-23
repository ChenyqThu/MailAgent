// S5 —— 报告里的「事项进展」条目（`matter_item` 块）。
//
// 和 `email_item` 是同一种行。优先级、到期色阶一律取 `matterVocab` 的单源表。
//
// 🔴 icon 纪律：报告块的既有形态里事项没有专属 icon，这里也不发明一个。
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'

import type { ReportMatterItemBlock } from '@shared/api/types'
import { ChevronRight } from '@shared/components/icons'
import { StatusText, type StatusTextTone } from '@shared/components/ui/StatusText'
import { cn } from '@shared/lib/cn'
import { enumLabel } from '@shared/lib/enumLabel'
import { formatList } from '@shared/lib/formatList'
import { formatMatterDueRelative } from '@shared/lib/matterDerive'
import { REPORT_ROW } from '../agents/blocks/reportRow'
import { useMatterNavigation } from '../matters/navigation'
import { MATTER_PRIORITY_TONES, matterDueTone, type MatterTone } from '../matters/matterVocab'

/** 未知枚举值（后端加了新状态而前端还没跟上）→ neutral，不让整块塌掉。 */
function toneOf<T extends string>(table: Record<T, MatterTone>, value: string): MatterTone {
  return (table as Record<string, MatterTone | undefined>)[value] ?? 'neutral'
}

export function MatterItemBlock({ block }: { block: ReportMatterItemBlock }): React.ReactElement {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()

  // render 期不许调 Date.now()（react-hooks/purity）—— 挂载时取一次快照（同
  // MatterList / ContactDetail 的模式；一份报告的到期色阶不需要逐秒重算）。
  const [now] = useState(() => Date.now())
  const priorityTone = toneOf(MATTER_PRIORITY_TONES, block.priority)
  const dueTone = block.due_at != null ? (matterDueTone(block.due_at, now) ?? 'neutral') : null

  // 报告页内跳转直接走 router，不经系统唤起；block.deeplink（`mailagent://matter/…`）
  // 是给外部引用的稳定形。
  const open = (): void => {
    useMatterNavigation.getState().open(block.public_id)
    void navigate({ to: '/matters' })
  }

  const healthTone: StatusTextTone =
    block.health === 'off_track' ? 'fail' : block.health === 'at_risk' ? 'warn' : 'neutral'

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={t('agents.block.matter.open', { id: block.public_id })}
      onClick={open}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        open()
      }}
      id={`matter-${block.public_id}`}
      className={cn(REPORT_ROW, 'cursor-default items-center')}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="shrink-0 font-mono text-micro text-ink-fg-2">{block.public_id}</span>
          <span className="min-w-0 flex-1 truncate text-body text-ink-fg">{block.title}</span>
          {block.due_at != null && dueTone && (
            <span
              className={cn(
                'shrink-0 text-aux tabular-nums',
                dueTone === 'critical'
                  ? 'text-crit'
                  : dueTone === 'warn'
                    ? 'text-warn'
                    : 'text-ink-fg-2'
              )}
            >
              {t('agents.block.matter.due', {
                value: formatMatterDueRelative(block.due_at, now, i18n.language || 'zh-CN')
              })}
            </span>
          )}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 text-aux text-ink-fg-2">
          <StatusText tone={block.status === 'blocked' ? 'fail' : 'neutral'} icon={null}>
            {enumLabel(t, 'matters.status', block.status, { onUnknown: 'generic' }).text}
          </StatusText>
          {block.health !== 'unknown' && (
            <StatusText tone={healthTone} icon={null}>
              {enumLabel(t, 'matters.health', block.health, { onUnknown: 'generic' }).text}
            </StatusText>
          )}
          {priorityTone !== 'neutral' && (
            <StatusText tone={priorityTone === 'critical' ? 'crit' : 'impt'} icon={null}>
              {block.priority.toUpperCase()}
            </StatusText>
          )}
          {block.progress && (
            <span className="tabular-nums">
              {t('agents.block.matter.progress', {
                done: block.progress.done,
                total: block.progress.total
              })}
            </span>
          )}
          {!!block.waiting_on?.length && (
            <span>
              {t('agents.block.matter.waitingOn', {
                names: formatList(block.waiting_on, i18n.language)
              })}
            </span>
          )}
          {block.next_action && (
            <span className="min-w-0 truncate">
              {t('agents.block.matter.nextAction', { title: block.next_action })}
            </span>
          )}
          {!!block.signal_count && (
            <span className="text-warn">
              {t('agents.block.matter.signals', { count: block.signal_count })}
            </span>
          )}
        </div>
        {block.summary && (
          <p className="mt-0.5 line-clamp-2 text-aux text-ink-fg-1">{block.summary}</p>
        )}
      </div>
      <ChevronRight size={14} aria-hidden className="mr-1.5 shrink-0 text-ink-fg-2" />
    </div>
  )
}
