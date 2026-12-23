// 运维两页的小节，以及小节里反复出现的几种排法。小节不画框、不铺底，靠标题和间距分开。

import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { Check, CircleAlert, RefreshCwIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { StatusText, type StatusTextTone } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'
import { cn } from '@shared/lib/cn'
import { describeError } from '@shared/lib/describeError'

import type { ChannelHealth, HealthTone } from './channelHealth'

const STATUS: Record<HealthTone, { tone: StatusTextTone; icon?: ReactNode }> = {
  ok: { tone: 'neutral', icon: <Check /> },
  warn: { tone: 'warn' },
  fail: { tone: 'fail' },
  unknown: { tone: 'neutral', icon: <CircleAlert /> }
}

export interface OpsSectionProps {
  /** `revealSection` 用它找到这一节。 */
  section?: string
  title: string
  /** 标题右边的数量。 */
  count?: ReactNode
  /** 标题右边的状态，原因跟在后面。 */
  status?: ChannelHealth
  /** 状态后面的补充，比如多久前检测过。 */
  meta?: ReactNode
  /** 标题下面一行说明。 */
  description?: ReactNode
  /** 最右边的操作。 */
  actions?: ReactNode
  testId?: string
  children?: ReactNode
}

export function OpsSection({
  section,
  title,
  count,
  status,
  meta,
  description,
  actions,
  testId,
  children
}: OpsSectionProps): React.ReactElement {
  return (
    // 上方留出固定条的高度，滚到这一节时标题不会被盖住。
    <section data-section={section} data-testid={testId} className="scroll-mt-14 space-y-3">
      <div>
        <div className="flex min-h-7 items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-aux text-ink-fg-2">
            <h2
              tabIndex={-1}
              className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 font-semibold outline-none"
            >
              {title}
              {count != null ? <span className="tabular-nums">{count}</span> : null}
              {status ? <StatusText {...STATUS[status.tone]}>{status.label}</StatusText> : null}
              {status?.detail ? <span className="font-normal">{status.detail}</span> : null}
            </h2>
            {meta != null ? <span>{meta}</span> : null}
          </div>
          {actions != null ? (
            <div className="flex shrink-0 items-center gap-1.5">{actions}</div>
          ) : null}
        </div>
        {description != null ? <p className="text-aux text-ink-fg-2">{description}</p> : null}
      </div>
      {children}
    </section>
  )
}

/** 小节里的一组内容，上面一个小标题。 */
export function OpsGroup({
  title,
  note,
  children
}: {
  title: string
  note?: ReactNode
  children: ReactNode
}): React.ReactElement {
  return (
    <div className="min-w-0">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-aux text-ink-fg-2">
        <span>{title}</span>
        {note}
      </div>
      {children}
    </div>
  )
}

export function StatGrid({ children }: { children: ReactNode }): React.ReactElement {
  return <div className="grid grid-cols-2 gap-x-6 gap-y-5 lg:grid-cols-4">{children}</div>
}

/** 一排数字还没读到时的占位。 */
export function StatSkeleton(): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div role="status" aria-label={t('admin.loading')}>
      <StatGrid>
        {['a', 'b', 'c', 'd'].map((key) => (
          <Skeleton key={key} rows={2} width="1/2" />
        ))}
      </StatGrid>
    </div>
  )
}

/** 名称、值、操作三列，各行的值右边对齐。值太长时自己换行，不把名称挤成一条。 */
export function OpsRows({ children }: { children: ReactNode }): React.ReactElement {
  return <div className="grid grid-cols-[minmax(0,1fr)_fit-content(45%)_auto]">{children}</div>
}

export function OpsRow({
  label,
  notes,
  value,
  action
}: {
  label: ReactNode
  notes?: ReactNode
  value: ReactNode
  action?: ReactNode
}): React.ReactElement {
  return (
    <div className="col-span-3 grid grid-cols-subgrid items-center border-t border-[var(--hairline)] py-2.5 first:border-t-0">
      <div className="min-w-0 pr-4">
        <div className="text-body text-ink-fg">{label}</div>
        {notes != null ? <div className="space-y-0.5 text-aux text-ink-fg-2">{notes}</div> : null}
      </div>
      <div className="text-right text-body tabular-nums text-ink-fg">{value}</div>
      <div className={cn('flex justify-end', action != null && 'pl-3')}>{action}</div>
    </div>
  )
}

/** 左名称右数字的一列。 */
export function OpsList({ children }: { children: ReactNode }): React.ReactElement {
  return <ul className="divide-y divide-[var(--hairline)]">{children}</ul>
}

export function OpsListRow({
  label,
  children
}: {
  label: ReactNode
  children: ReactNode
}): React.ReactElement {
  return (
    <li className="flex items-center justify-between gap-4 py-1.5 text-body">
      <span className="flex min-w-0 items-center gap-2 text-ink-fg-1">{label}</span>
      <span className="shrink-0 tabular-nums text-ink-fg">{children}</span>
    </li>
  )
}

/** 技术名只给要排查的人看：悬停或键盘聚焦才出现。 */
export function TechTip({
  tip,
  children
}: {
  tip: string
  children: ReactNode
}): React.ReactElement {
  return (
    <HoverTip asChild text={tip}>
      <span
        tabIndex={0}
        className="rounded-[var(--r-tag)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
      >
        {children}
      </span>
    </HoverTip>
  )
}

/** 某一块没读出来：说清是哪一块，给「重新加载」。 */
export function OpsLoadError({
  title,
  error,
  retrying,
  onRetry
}: {
  title: string
  /** 传了就用它给出原因，并多一个「复制详情」。不传时说后台服务没有响应。 */
  error?: unknown
  retrying: boolean
  onRetry: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const described = error != null ? describeError(error, t) : null
  return (
    <Surface role="alert" className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0 text-aux">
        <div className="font-medium text-fail">{title}</div>
        <div className="mt-1 text-ink-fg-2">{described?.message ?? t('admin.loadErrorHint')}</div>
      </div>
      <div className="flex items-center gap-1.5">
        <Button variant="secondary" size="sm" pending={retrying} onClick={onRetry}>
          <RefreshCwIcon />
          {t('common.reload')}
        </Button>
        {described?.details ? <CopyDetailsButton details={described.details} /> : null}
      </div>
    </Surface>
  )
}
