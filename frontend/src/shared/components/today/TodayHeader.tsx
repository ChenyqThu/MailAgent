// 今日页的开头：助手在不在忙、有几件事等着、从什么时候起看了多少。「看了什么」展开后的内容
// 由调用方给，展开时才挂载。

import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { AssistantMark, MarkIndicator } from '@shared/agent-activity/AssistantMark'
import { useAssistantIdentity } from '@shared/assistant/assistantIdentity'
import { assistantAppearance } from '@shared/components/agents/agentAvatarIdentity'
import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

export function TodayHeader({
  dateText,
  title,
  subtitle,
  waiting,
  working,
  idle,
  looked
}: {
  dateText: string
  title: string
  subtitle: string
  /** 有事等我 */
  waiting: boolean
  /** 助手手上有活 */
  working: boolean
  /** 没有事等着，助手也闲着 */
  idle: boolean
  /** 不传 = 还不知道看过什么，没有「看了什么」 */
  looked?: React.ReactNode
}): React.ReactElement {
  const { t } = useTranslation()
  const smallCls = useCjkMonoSwap('text-meta')
  const [open, setOpen] = useState(false)
  const regionId = useId()
  return (
    <header className="flex items-start gap-4">
      <HeaderMark waiting={waiting} working={working} idle={idle} />
      <div className="min-w-0 flex-1 pt-0.5">
        <div data-testid="today-kicker" className={cn('text-ink-fg-3', smallCls)}>
          {dateText}
        </div>
        <h1 className="text-subj font-semibold text-ink-fg">{title}</h1>
        <p className="text-aux text-ink-fg-2">
          <span data-testid="today-subtitle" className="mr-2.5">
            {subtitle}
          </span>
          {looked !== undefined && (
            <button
              type="button"
              aria-expanded={open}
              aria-controls={regionId}
              onClick={() => setOpen(!open)}
              className="inline-flex items-center gap-0.5 rounded-[var(--r-ctl)] align-top text-ink-fg-3 transition-colors duration-fast hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
            >
              {t('today.looked.toggle')}
              <CollapseChevron expanded={open} size={14} />
            </button>
          )}
        </p>
        {looked !== undefined && (
          <CollapsibleRegion id={regionId} expanded={open} unmountOnExit>
            {looked}
          </CollapsibleRegion>
        )}
      </div>
    </header>
  )
}

function HeaderMark({
  waiting,
  working,
  idle
}: {
  waiting: boolean
  working: boolean
  idle: boolean
}): React.ReactElement {
  const { look, imageSrc } = assistantAppearance(useAssistantIdentity().avatar)
  const size = waiting ? 56 : 48
  return (
    <span className="relative shrink-0" style={{ width: size, height: size }}>
      <AssistantMark
        state={working ? 'running' : waiting ? 'waiting' : 'resting'}
        size={size}
        alive
        // 传了 look 就不画上传的图片，图片没有表情可换。
        look={idle && imageSrc === undefined ? { ...look, expression: 'sleepy' } : undefined}
      />
      {/* 忙着的时候头像自己不带「等你」的圆点。 */}
      {working && waiting && <MarkIndicator state="waiting" size={size} />}
    </span>
  )
}
