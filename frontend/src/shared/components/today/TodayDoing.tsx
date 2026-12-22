// 「正在做」：在做和排队的在前，没做成的收在「需要留意」下面。

import { useTranslation } from 'react-i18next'

import { canRunNow } from '@shared/components/agents/agentRun'
import { useReportConfig } from '@shared/components/agents/hooks'
import { useRunAgent } from '@shared/components/agents/useRunNowWithFeedback'
import { Button } from '@shared/components/ui/button'
import { LeavingRow } from '@shared/components/ui/LeavingRow'
import { useExitingRows } from '@shared/hooks/useExitingRows'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

import { TodayItemRow, type TodayRowHandlers } from './TodayItemRow'
import type { TodayGroup } from './todayGroups'
import { useFailureDismiss } from './useFailureDismiss'

interface Props {
  groups: readonly TodayGroup[]
  nowMs: number
  handlers: TodayRowHandlers
}

export function TodayDoing({ groups, ...props }: Props): React.ReactElement {
  return (
    <>
      {groups.map((group) => (
        <Group key={group.id} group={group} {...props} />
      ))}
    </>
  )
}

function Group({
  group,
  nowMs,
  handlers
}: Omit<Props, 'groups'> & { group: TodayGroup }): React.ReactElement {
  const { t } = useTranslation()
  const smallCls = useCjkMonoSwap('text-micro')
  const { agents } = useReportConfig()
  const { start: runAgent } = useRunAgent()
  const { mutate: dismiss } = useFailureDismiss()
  const rows = useExitingRows(group.items, (item) => item.id)
  return (
    <div data-testid="today-group" data-group={group.id}>
      {group.id === 'attention' && (
        <h3 className={cn('pb-0.5 pt-1.5 text-ink-fg-3', smallCls)}>
          {t('today.group.attention')}
        </h3>
      )}
      {rows.map(({ key, item, leaving }) => {
        const agent = agents.find((row) => row.id === item.agentId)
        const row = (
          <TodayItemRow
            key={key}
            item={item}
            nowMs={nowMs}
            avatarOf={(id) => agents.find((agent) => agent.id === id)?.avatar ?? null}
            handlers={handlers}
            actions={
              item.state === 'failed' ? (
                <>
                  {item.source === 'run' && agent && canRunNow(agent) ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="px-2"
                      aria-label={t('today.attention.runAgainLabel', { title: item.title })}
                      onClick={() => runAgent(agent)}
                    >
                      {t('team.record.runAgain')}
                    </Button>
                  ) : null}
                  <Button
                    variant="ghost"
                    size="sm"
                    className="px-2 font-normal text-ink-fg-2"
                    aria-label={t('today.attention.dismissLabel', { title: item.title })}
                    onClick={() => dismiss(item)}
                  >
                    {t('today.attention.dismiss')}
                  </Button>
                </>
              ) : null
            }
          />
        )
        return leaving ? <LeavingRow key={key}>{row}</LeavingRow> : row
      })}
    </div>
  )
}
