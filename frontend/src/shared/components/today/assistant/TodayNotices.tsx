// 今日页开头下面的提示行：补课、助手主动功能已暂停、预算用完、分诊失败。有才显示。
//
// 数据到达时不移动焦点、不滚动页面；只有点「逐张看」才把焦点移进牌堆。

import type { RefObject } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { getProactiveStatus, type ProactiveStatusData } from '@shared/api/assistant'
import { Button } from '@shared/components/ui/button'
import { qk } from '@shared/lib/queryKeys'

import { CatchUpNote } from './CatchUpNote'
import { focusDeck } from './focusDeck'

const STATUS_STALE_MS = 30_000
const STATUS_POLL_MS = 60_000

export function TodayNotices({
  deckRootRef,
  onOpenSettings
}: {
  deckRootRef: RefObject<HTMLDivElement | null>
  onOpenSettings: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  // query-optional: 提示是附加信息，读不出来就不显示
  const { data: status } = useQuery({
    queryKey: qk.assistant.status(),
    queryFn: getProactiveStatus,
    staleTime: STATUS_STALE_MS,
    refetchInterval: STATUS_POLL_MS,
    refetchOnWindowFocus: true
  })
  const show =
    status !== undefined &&
    (status.paused || status.budget.blocked || status.triage.failed_today > 0)
  return (
    <>
      <CatchUpNote className="mt-5" onReview={() => focusDeck(deckRootRef.current)} />
      {show && (
        <div
          data-testid="today-status-notice"
          className="mt-5 flex items-start gap-2 rounded-[var(--r-ctl)] border border-ink-border bg-ink-1 px-3 py-2"
        >
          <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-0.5 text-aux text-ink-fg-2">
            {status.paused ? <p>{t('today.brief.paused')}</p> : <StatusIssues status={status} />}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 shrink-0 px-2"
            onClick={onOpenSettings}
          >
            {t('today.brief.openSettings')}
          </Button>
        </div>
      )}
    </>
  )
}

/** 状态问题的说明，文字按契约 6.7；错误码按纯文本、等宽小字 */
function StatusIssues({ status }: { status: ProactiveStatusData }): React.ReactElement {
  const { t } = useTranslation()
  const code = status.triage.last_status === 'failed' ? status.triage.last_error_code : null
  return (
    <>
      {status.budget.blocked && (
        <p>
          {t('today.brief.issue.budget', {
            limit: `$${status.budget.limit_usd.toFixed(2)}`,
            count: status.triage.queued
          })}
        </p>
      )}
      {status.triage.failed_today > 0 && (
        <p>
          {t('today.brief.issue.failed', { count: status.triage.failed_today })}
          {code !== null && (
            <>
              {' '}
              <code className="font-mono text-micro text-ink-fg-3">{code}</code>
            </>
          )}
        </p>
      )}
    </>
  )
}
