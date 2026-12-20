// 「助手主动」下面的「最近 7 天」小表（阶段 2 契约 10.5、11）：验收门的两个数在这里看——
// 建议采纳率（表上方一行）和每天的主动通知条数（超过上限的那一格用警示色）。

import * as React from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { getProactiveMetrics, type ProactiveMetricsData } from '@shared/api/assistant'
import { QueryBoundary } from '@shared/components/feedback/QueryBoundary'
import { useQueryView } from '@shared/hooks/useQueryView'
import { cn } from '@shared/lib/cn'
import { qk } from '@shared/lib/queryKeys'

import { Section } from '../parts/Section'
import { formatUsd } from './formatUsd'

const WINDOW_DAYS = 7
const STALE_MS = 30_000

export function ProactiveMetricsTable(): React.ReactElement {
  const { t } = useTranslation()
  const query = useQuery({
    queryKey: qk.assistant.metrics(WINDOW_DAYS),
    queryFn: () => getProactiveMetrics(WINDOW_DAYS),
    staleTime: STALE_MS
  })
  const view = useQueryView(query)
  return (
    <Section title={t('settings.proactive.metrics.title')}>
      <QueryBoundary
        view={view}
        errorTitle={t('settings.proactive.metrics.loadFailed')}
        empty={null}
      >
        {(data) => <MetricsBody data={data} />}
      </QueryBoundary>
    </Section>
  )
}

function MetricsBody({ data }: { data: ProactiveMetricsData }): React.ReactElement {
  const { t } = useTranslation()
  const { window: summary } = data
  const headers = [
    'day',
    'notifications',
    'cost',
    'quickAddCost',
    'created',
    'started',
    'declined',
    'skipped'
  ] as const
  return (
    <div className="px-[var(--settings-tile-px,1rem)] py-3">
      <p className="mb-2 text-aux text-ink-fg" data-testid="proactive-adoption">
        {summary.adoption_rate === null
          ? t('settings.proactive.metrics.adoptionEmpty')
          : t('settings.proactive.metrics.adoption', {
              rate: Math.round(summary.adoption_rate * 100),
              started: summary.started,
              declined: summary.declined
            })}
      </p>
      <div className="overflow-x-auto scrollbar-thin">
        <table className="w-full text-aux tabular-nums">
          <thead>
            <tr className="text-left text-ink-fg-3">
              {headers.map((key) => (
                <th key={key} scope="col" className="whitespace-nowrap py-1 pr-4 font-medium">
                  {t(`settings.proactive.metrics.col.${key}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.days.map((day) => {
              const overLimit = day.notifications_sent > day.notification_limit
              return (
                <tr
                  key={day.local_day}
                  data-testid="proactive-metrics-row"
                  className="text-ink-fg-2"
                >
                  <td className="whitespace-nowrap py-1 pr-4 text-ink-fg">{day.local_day}</td>
                  <td
                    data-over-limit={overLimit ? '' : undefined}
                    className={cn(
                      'whitespace-nowrap py-1 pr-4',
                      overLimit && 'font-medium text-warn'
                    )}
                  >
                    {day.notifications_sent}/{day.notification_limit}
                  </td>
                  <td className="whitespace-nowrap py-1 pr-4">
                    {formatUsd(day.proactive_cost_usd)}/{formatUsd(day.budget_usd)}
                    {day.fallback_charged_calls > 0 && (
                      <span className="ml-1 text-ink-fg-3">
                        {t('settings.proactive.metrics.estimated')}
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap py-1 pr-4">
                    {formatUsd(day.quick_add_cost_usd)}
                  </td>
                  <td className="py-1 pr-4">{day.suggestions_created}</td>
                  <td className="py-1 pr-4">{day.suggestions_started}</td>
                  <td className="py-1 pr-4">{day.suggestions_declined}</td>
                  <td className="whitespace-nowrap py-1 pr-4">
                    {day.check_ins_skipped_no_change}/{day.check_ins}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
