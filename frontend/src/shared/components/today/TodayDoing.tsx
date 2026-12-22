// 「正在做」：在做和排队的在前，没做成的收在「需要留意」下面。

import { useTranslation } from 'react-i18next'

import { useReportConfig } from '@shared/components/agents/hooks'
import { LeavingRow } from '@shared/components/ui/LeavingRow'
import { useExitingRows } from '@shared/hooks/useExitingRows'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

import { TodayItemRow, type TodayRowHandlers } from './TodayItemRow'
import type { TodayGroup } from './todayGroups'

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
  const rows = useExitingRows(group.items, (item) => item.id)
  return (
    <div data-testid="today-group" data-group={group.id}>
      {group.id === 'attention' && (
        <h3 className={cn('pb-0.5 pt-1.5 text-ink-fg-3', smallCls)}>
          {t('today.group.attention')}
        </h3>
      )}
      {rows.map(({ key, item, leaving }) => {
        const row = (
          <TodayItemRow
            key={key}
            item={item}
            nowMs={nowMs}
            avatarOf={(id) => agents.find((agent) => agent.id === id)?.avatar ?? null}
            handlers={handlers}
          />
        )
        return leaving ? <LeavingRow key={key}>{row}</LeavingRow> : row
      })}
    </div>
  )
}
