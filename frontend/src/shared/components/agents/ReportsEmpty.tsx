// 报告清单为空时的说明和下一步：现在生成一份，或去团队页设置周期。

import { useRef, useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { FileText } from 'lucide-react'

import type { ReportAgentConfig } from '@shared/api/types'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { Loader2, PlusIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popmenu } from '@shared/components/ui/Popmenu'

import { useReportConfig } from './hooks'
import { useAgentsNavigation } from './navigation'
import { useAgentRunning } from './reportRuns'
import { useRunAgent } from './useRunNowWithFeedback'

export function ReportsEmpty({
  filter,
  onFilter,
  readOnly = false
}: {
  /** 当前的周期筛选；'all' 才说「还没有报告」。 */
  filter: string
  onFilter: (next: string) => void
  /** 导航速览只看一眼，不放操作。 */
  readOnly?: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { agents } = useReportConfig()
  const reportAgents = agents.filter((agent) => agent.type === 'report')
  const runnable = reportAgents.filter((agent) => agent.enabled)
  const openSettings = (): void => {
    const target = runnable[0] ?? reportAgents[0]
    if (target) useAgentsNavigation.getState().openConfig(target.id)
    void navigate({ to: '/agents' })
  }
  const icon = <FileText size={22} strokeWidth={1.75} />
  if (filter !== 'all') {
    return (
      <EmptyState
        icon={icon}
        title={t('agents.reports.noneInFilter', { cadence: t(`agents.cadence.${filter}`) })}
        action={
          <Button variant="secondary" size="sm" onClick={() => onFilter('all')}>
            {t('agents.reports.showAll')}
          </Button>
        }
      />
    )
  }
  if (readOnly) {
    return (
      <EmptyState
        icon={icon}
        title={t('agents.reports.none')}
        hint={t('agents.reports.noneHint')}
      />
    )
  }
  return (
    <EmptyState
      icon={icon}
      title={t('agents.reports.none')}
      hint={t('agents.reports.noneHint')}
      action={
        <div className="flex flex-col items-center gap-1.5">
          {runnable.length > 0 && <GenerateNow agents={runnable} />}
          <Button
            variant={runnable.length > 0 ? 'link' : 'secondary'}
            size="sm"
            onClick={openSettings}
          >
            {t('agents.reports.openTeamSettings')}
          </Button>
        </div>
      }
    />
  )
}

/** 能写报告的 Agent 有好几个时先选一个。`compact` = 清单标题行上的加号按钮。 */
export function GenerateNow({
  agents,
  compact = false
}: {
  agents: ReportAgentConfig[]
  compact?: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const { start } = useRunAgent()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const only = agents.length === 1 ? agents[0]! : null
  const busy = useAgentRunning(only)
  const name = t(compact ? 'agents.reports.generateLatest' : 'agents.reports.generateNow')
  const trigger = {
    ref: triggerRef,
    disabled: busy,
    'aria-haspopup': only ? undefined : ('menu' as const),
    'aria-expanded': only ? undefined : open,
    onClick: () => (only ? start(only) : setOpen((prev) => !prev))
  }
  return (
    <>
      {compact ? (
        <HoverTip asChild text={name} side="bottom">
          <Button {...trigger} type="button" variant="ghost" size="icon" aria-label={name}>
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <PlusIcon />}
          </Button>
        </HoverTip>
      ) : (
        <Button {...trigger} size="sm">
          {busy ? t('agents.reports.generating') : name}
        </Button>
      )}
      {only === null && (
        <Popmenu
          open={open}
          onClose={() => setOpen(false)}
          ariaLabel={name}
          items={agents.map((agent) => ({
            kind: 'action' as const,
            id: agent.id,
            label: agent.title || agent.id,
            onSelect: () => start(agent)
          }))}
          triggerRef={triggerRef}
          portal
        />
      )}
    </>
  )
}
