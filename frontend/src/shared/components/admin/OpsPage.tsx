// 运维两页共用的外壳：固定的操作条、页头和正文容器。

import { useState, type ReactNode, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'

import { Check, RefreshCwIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { PageHeader } from '@shared/components/ui/PageHeader'
import { StatusText } from '@shared/components/ui/StatusText'
import { expandNavList, useNavSecondCollapsed } from '@shared/state/nav-shell'

import { PageBar } from '../layout/PageBar'
import { needsAttention, useSystemHealth } from './useSystemHealth'

/** 这一页用到的一份数据。 */
export interface OpsSource {
  /** 没读到时操作条上怎么称呼它。 */
  name: string
  /** 最近一次成功的时间，epoch 毫秒；还没成功过是 0。 */
  updatedAt: number
  failed: boolean
  refetch: () => Promise<unknown>
}

export interface OpsPageProps {
  title: string
  description: string
  /** 标题右边一直写着总状态。不传时只在左列收起、又有项需要处理时才写。 */
  overall?: boolean
  sources: readonly OpsSource[]
  /** 操作条上「刷新」左边的操作。 */
  actions?: ReactNode
  rootRef: RefObject<HTMLDivElement | null>
  children: ReactNode
}

export function OpsPage({
  title,
  description,
  overall = false,
  sources,
  actions,
  rootRef,
  children
}: OpsPageProps): React.ReactElement {
  const { t } = useTranslation()
  const [refreshing, setRefreshing] = useState(false)

  const refresh = async (): Promise<void> => {
    setRefreshing(true)
    await Promise.allSettled(sources.map((source) => source.refetch()))
    setRefreshing(false)
  }

  return (
    <div ref={rootRef} className="h-full min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-thin">
      <div className="sticky top-0 z-20 bg-ink-1">
        <PageBar
          title={title}
          page={title}
          scrollRef={rootRef}
          meta={<UpdatedAt sources={sources} />}
          actions={
            <>
              {actions}
              <HoverTip asChild side="bottom" text={t('admin.bar.refresh')}>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-7 px-0"
                  aria-label={t('admin.bar.refresh')}
                  pending={refreshing}
                  onClick={() => void refresh()}
                >
                  <RefreshCwIcon />
                </Button>
              </HoverTip>
            </>
          }
        />
      </div>
      <PageHeader
        width="wide"
        title={title}
        description={description}
        actions={<OverallStatus always={overall} sources={sources} />}
      />
      <div className="mx-auto max-w-[var(--page-w-wide)] space-y-8 px-8 pb-16 pt-2">{children}</div>
    </div>
  )
}

function UpdatedAt({ sources }: { sources: readonly OpsSource[] }): React.ReactElement {
  const { t, i18n } = useTranslation()
  const updatedAt = Math.max(0, ...sources.map((source) => source.updatedAt))
  const failed = sources.filter((source) => source.failed).map((source) => source.name)
  const time =
    updatedAt > 0
      ? t('admin.bar.updatedAt', {
          time: new Date(updatedAt).toLocaleTimeString(i18n.language, {
            hour: '2-digit',
            minute: '2-digit'
          })
        })
      : null
  const failure =
    failed.length > 0
      ? t('admin.bar.failed', { names: failed.join(t('admin.healthRow.reasonSeparator')) })
      : null
  return (
    <span className="min-w-0 truncate text-aux tabular-nums text-ink-fg-2">
      {time}
      {time && failure ? ' · ' : null}
      {failure ? <span className="text-fail">{failure}</span> : null}
      {time || failure ? null : t('admin.loading')}
    </span>
  )
}

/** 和左列的系统健康同一份判断。左列收起时看不到是哪几项，这时它是展开左列的按钮。 */
function OverallStatus({
  always,
  sources
}: {
  always: boolean
  sources: readonly OpsSource[]
}): React.ReactElement | null {
  const { t } = useTranslation()
  const listCollapsed = useNavSecondCollapsed()
  const items = useSystemHealth()
  const issues = items.filter(needsAttention)

  if (issues.length === 0) {
    // 左列或本页还有没读到的数据时不能说「正常」。
    const unread =
      items.some((item) => item.tone === 'unknown') || sources.some((source) => source.failed)
    if (!always || unread) return null
    return (
      <StatusText className="leading-8" icon={<Check />}>
        {t('admin.healthy')}
      </StatusText>
    )
  }

  if (!always && !listCollapsed) return null
  const status = (
    <StatusText
      className="leading-8"
      tone={issues.some((item) => item.tone === 'fail') ? 'fail' : 'warn'}
    >
      {t('admin.healthRow.attentionCount', { count: issues.length })}
    </StatusText>
  )
  if (!listCollapsed) return status
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="-mr-2.5 h-8 font-normal"
      onClick={expandNavList}
    >
      {status}
    </Button>
  )
}
