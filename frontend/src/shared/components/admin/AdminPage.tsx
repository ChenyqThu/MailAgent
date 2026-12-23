// Sprint 6 §2.2 — /admin dashboard: is anything stuck between mail, Teams and Notion.
//
// All data is read-only via `admin:*` IPC; no auth required for reads.
// Dead-letter retry goes through write+auth and shows a toast on success.

import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type { AdminHealthData, AdminStatsData, DeadLetterItem } from '@shared/api/types'
import { DavMailHealthCard } from '@shared/components/admin/DavMailHealthCard'
import { deadLetterReasonKey } from '@shared/components/admin/deadLetterReason'
import {
  OpsGroup,
  OpsList,
  OpsListRow,
  OpsLoadError,
  OpsSection,
  StatGrid,
  StatSkeleton
} from '@shared/components/admin/OpsSection'
import { OpsPage, type OpsSource } from '@shared/components/admin/OpsPage'
import { revealSection, useRevealRequests } from '@shared/components/admin/revealSection'
import { TeamsHealthCard } from '@shared/components/admin/TeamsHealthCard'
import { useDavMailChannel, useTeamsChannel } from '@shared/components/admin/useChannelQueries'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'
import { RefreshCwIcon, Trash2 } from '@shared/components/icons'
import { StatCard } from '@shared/components/llm/StatCard'
import { Button } from '@shared/components/ui/button'
import { CollapseChevron } from '@shared/components/ui/collapsible'
import { ConfirmDialog } from '@shared/components/ui/ConfirmDialog'
import { Sparkline } from '@shared/components/ui/sparkline'
import { Surface } from '@shared/components/ui/Surface'
import { useMailApi } from '@shared/hooks/useMailApi'
import { cn } from '@shared/lib/cn'
import { enumLabel, type EnumLabel } from '@shared/lib/enumLabel'
import { formatRelative } from '@shared/lib/formatRelative'
import { ownCount } from '@shared/lib/mailboxCounts'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import type { KanbanFocus } from '@shared/router-instance'
import { toastSuccess } from '@shared/state/toast'

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const mb = bytes / 1024 / 1024
  if (mb < 1024) return `${mb.toFixed(1)} MB`
  return `${(mb / 1024).toFixed(2)} GB`
}

/** Sprint 7 Day 1 (Sprint 6 review opus LOW carry-forward) — cap native
 *  tooltip strings so a multi-MB Anthropic error blob doesn't OOM the
 *  browser's tooltip layer. The visible cell already truncates via
 *  `max-w-[...] truncate`; the title attribute was the un-bounded leak. */
function clampTitle(s: string | null | undefined, max = 500): string {
  if (!s) return ''
  return s.length <= max ? s : `${s.slice(0, max)}…`
}

function DatabaseStats({ health }: { health: AdminHealthData }): React.ReactElement {
  const { t } = useTranslation()
  const passed = (ok: boolean): string => t(ok ? 'admin.healthy' : 'admin.unhealthy')
  const unreadable = t('admin.healthRow.reason.dbUnreadable')
  const schemaProblems = [
    health.db_version !== health.db_version_expected &&
      t('admin.dbVersionExpected', { version: health.db_version_expected }),
    health.tables_missing.length > 0 &&
      t('admin.missingTables', { n: health.tables_missing.length })
  ].filter(Boolean)
  return (
    <StatGrid>
      <StatCard
        label={t('admin.dbVersion')}
        // db_version is `integer | null` in admin-health.schema.json — an unreadable DB
        // reports null, which used to render the literal "vnull".
        value={health.db_version == null ? '—' : `v${health.db_version}`}
        hint={t('admin.dbVersionExpected', { version: health.db_version_expected })}
      />
      <StatCard
        label={t('admin.tables')}
        value={health.tables_present.length}
        hint={
          health.tables_missing.length === 0
            ? t('admin.allTablesPresent')
            : t('admin.missingTables', { n: health.tables_missing.length })
        }
      />
      <StatCard
        label={t('admin.dbAccessible')}
        value={passed(health.db_accessible)}
        tone={health.db_accessible ? 'default' : 'fail'}
        hint={
          <>
            {health.db_accessible ? null : <div>{unreadable}</div>}
            <span className="break-all font-mono">{health.db_path}</span>
          </>
        }
      />
      <StatCard
        label={t('admin.schemaOk')}
        value={passed(health.schema_ok)}
        tone={health.schema_ok ? 'default' : 'fail'}
        hint={
          health.schema_ok
            ? undefined
            : health.db_accessible
              ? schemaProblems.join(t('admin.healthRow.reasonSeparator'))
              : unreadable
        }
      />
    </StatGrid>
  )
}

function StatusHistogram({ counts }: { counts: Record<string, number> }): React.ReactElement {
  const { t, i18n } = useTranslation()
  const locale = i18n?.language || undefined
  const total = Object.values(counts).reduce((s, n) => s + n, 0)
  const STATUS_COLOR: Record<string, string> = {
    synced: 'bg-ink-fg/40',
    pending: 'bg-warn',
    fetch_failed: 'bg-warn',
    failed: 'bg-fail',
    dead_letter: 'bg-fail'
  }
  const color = (key: string): string => STATUS_COLOR[key] ?? 'bg-ink-fg/20'
  const order = ['synced', 'pending', 'fetch_failed', 'failed', 'dead_letter', 'skipped', 'deleted']
  const sorted = order
    .filter((k) => ownCount(counts, k) > 0)
    .concat(Object.keys(counts).filter((k) => !order.includes(k) && ownCount(counts, k) > 0))

  // 后台服务以后新增的状态没有对应文案时，显示通用说法，原值放在悬停说明里。
  const statusLabel = (key: string): EnumLabel =>
    enumLabel(t, 'admin.syncStatus', key, { onUnknown: 'generic' })

  if (total === 0) return <div className="text-body text-ink-fg-2">—</div>
  return (
    <>
      <div className="mb-1.5 flex h-1.5 overflow-hidden rounded-full bg-ink-fg/10">
        {sorted.map((k) => (
          <div
            key={k}
            title={`${statusLabel(k).text}: ${ownCount(counts, k)}`}
            className={color(k)}
            style={{ width: `${(ownCount(counts, k) / total) * 100}%` }}
          />
        ))}
      </div>
      <OpsList>
        {sorted.map((k) => (
          <OpsListRow
            key={k}
            label={
              <>
                <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', color(k))} />
                <span className="truncate" title={statusLabel(k).title}>
                  {statusLabel(k).text}
                </span>
              </>
            }
          >
            {ownCount(counts, k).toLocaleString(locale)}
          </OpsListRow>
        ))}
      </OpsList>
    </>
  )
}

/** 回写队列。三个量分别回答不同的问题：by_status 是队列里有什么；by_target 是卡在哪一端
 *  （mailapp / notion）；age_buckets 是**还没回写的行**等了多久。 */
function OutboxSection({
  outbox
}: {
  outbox: NonNullable<AdminStatsData['outbox']>
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const locale = i18n?.language || undefined
  const byStatus = outbox.by_status ?? {}
  const byTarget = Object.entries(outbox.by_target ?? {})
  const ages = outbox.age_buckets ?? {}
  const AGE_ORDER = ['lt_1m', 'lt_5m', 'lt_30m', 'gt_30m'] as const
  const failed = ownCount(byStatus, 'failed')

  return (
    <OpsSection section="outbox" testId="admin-outbox" title={t('admin.outbox.title')}>
      {outbox._source === 'error' ? (
        // 读失败要如实说 —— 画一排 0 会被当成「队列是空的」。
        <Surface className="flex flex-wrap items-center gap-2 py-2.5 text-aux text-fail">
          {t('admin.outbox.unavailable')}
          {outbox._error ? <CopyDetailsButton details={outbox._error} /> : null}
        </Surface>
      ) : (
        <>
          <StatGrid>
            <StatCard label={t('admin.outbox.pending')} value={ownCount(byStatus, 'pending')} />
            <StatCard
              label={t('admin.outbox.processing')}
              value={ownCount(byStatus, 'processing')}
            />
            <StatCard
              label={t('admin.outbox.failed')}
              value={failed}
              hint={failed > 0 ? t('admin.failureQueueHint') : undefined}
            />
            <StatCard
              label={t('admin.outbox.deadLetter')}
              value={ownCount(byStatus, 'dead_letter')}
            />
          </StatGrid>
          <div className="grid grid-cols-1 gap-x-10 gap-y-5 pt-2 lg:grid-cols-2">
            <OpsGroup title={t('admin.outbox.ageDist')} note={t('admin.outbox.ageHint')}>
              <OpsList>
                {AGE_ORDER.map((k) => (
                  <OpsListRow key={k} label={t(`admin.outboxAge.${k}`)}>
                    {/* 半小时还没写回去，该看一眼后台的派发线程是不是停了。 */}
                    <span
                      className={k === 'gt_30m' && ownCount(ages, k) > 0 ? 'text-fail' : undefined}
                    >
                      {ownCount(ages, k).toLocaleString(locale)}
                    </span>
                  </OpsListRow>
                ))}
              </OpsList>
            </OpsGroup>
            <OpsGroup title={t('admin.outbox.byTarget')}>
              {byTarget.length === 0 ? (
                <div className="text-body text-ink-fg-2">{t('admin.outbox.byTargetEmpty')}</div>
              ) : (
                <OpsList>
                  {byTarget.map(([target, n]) => (
                    <OpsListRow
                      key={target}
                      label={
                        enumLabel(t, 'admin.dispatchTarget', target, { onUnknown: 'raw' }).text
                      }
                    >
                      {n.toLocaleString(locale)}
                    </OpsListRow>
                  ))}
                </OpsList>
              )}
            </OpsGroup>
          </div>
        </>
      )}
    </OpsSection>
  )
}

/** v4 路由趋势：两条 sparkline（p99 与回落比例）+ 各自的最新值。
 *  `p99_ms` 是每小时桶内**最大**的窗口 p99（对 p99 求平均没有意义）。 */
function V4Trend({
  trend,
  hours
}: {
  trend: NonNullable<AdminStatsData['v4_rollout']>['trend']
  hours: number
}): React.ReactElement {
  const { t } = useTranslation()
  const points = trend ?? []
  // 一个点画不出趋势（一条竖线 / 一个孤点），如实说「快照还不够」。
  if (points.length < 2) {
    return <div className="text-aux text-ink-fg-2">{t('admin.v4TrendEmpty')}</div>
  }
  const last = points[points.length - 1]
  return (
    <div data-testid="v4-trend" className="pt-2">
      <OpsGroup title={t('admin.v4Trend', { n: hours })}>
        <div className="grid grid-cols-1 gap-x-10 gap-y-4 lg:grid-cols-2">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-4 text-body">
              <span className="text-ink-fg-1">{t('admin.v4TrendP99')}</span>
              <span className="tabular-nums text-ink-fg">{last.p99_ms.toFixed(1)}ms</span>
            </div>
            <Sparkline points={points.map((p) => p.p99_ms)} className="text-ink-fg-2" width={220} />
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-4 text-body">
              <span className="text-ink-fg-1">{t('admin.v4TrendFallback')}</span>
              <span
                className={cn('tabular-nums', last.fallback_pct > 0 ? 'text-warn' : 'text-ink-fg')}
              >
                {last.fallback_pct.toFixed(1)}%
              </span>
            </div>
            <Sparkline
              points={points.map((p) => p.fallback_pct)}
              className="text-ink-fg-2"
              width={220}
            />
          </div>
        </div>
      </OpsGroup>
    </div>
  )
}

interface DeadLetterRowProps {
  item: DeadLetterItem
  onRetry: (id: number) => void
  onDelete: (item: DeadLetterItem) => void
  pending: boolean
  deleting: boolean
}

const TD = 'py-2 pr-4'
/** 窄窗口里表格要横向滚动，操作一列钉在右边，不滚也点得到。 */
const ACTION_COL = 'sticky right-0 bg-ink-1 pl-3 !pr-0'

function DeadLetterRow({
  item,
  onRetry,
  onDelete,
  pending,
  deleting
}: DeadLetterRowProps): React.ReactElement {
  const { t } = useTranslation()
  return (
    <tr className="border-t border-[var(--hairline)] text-ink-fg-1">
      <td className={cn(TD, 'text-right tabular-nums')}>{item.internal_id}</td>
      <td className={cn(TD, 'max-w-[280px] truncate text-ink-fg')} title={clampTitle(item.subject)}>
        {item.subject ?? '—'}
      </td>
      <td className={cn(TD, 'max-w-[200px] truncate')} title={clampTitle(item.sender)}>
        {item.sender ?? '—'}
      </td>
      <td className={cn(TD, 'whitespace-nowrap')}>{item.mailbox ?? '—'}</td>
      <td className={cn(TD, 'text-right tabular-nums')}>{item.retry_count}</td>
      <td className={cn(TD, 'max-w-[280px] text-fail')}>
        {item.sync_error ? (
          <span className="flex items-center gap-1">
            <span className="truncate">
              {t(`admin.deadLetterReason.${deadLetterReasonKey(item.sync_error)}`)}
            </span>
            <CopyDetailsButton details={item.sync_error} />
          </span>
        ) : (
          '—'
        )}
      </td>
      <td className={cn(TD, 'whitespace-nowrap')}>{formatRelative(item.updated_at, t)}</td>
      <td className={cn('py-2', ACTION_COL)}>
        <div className="flex items-center justify-end gap-1.5">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            pending={pending}
            disabled={deleting}
            onClick={() => onRetry(item.internal_id)}
          >
            <RefreshCwIcon />
            {t('admin.retry')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            pending={deleting}
            disabled={pending}
            onClick={() => onDelete(item)}
            className="text-fail hover:text-fail"
          >
            <Trash2 />
            {t('admin.delete')}
          </Button>
        </div>
      </td>
    </tr>
  )
}

interface AdminPageProps {
  /** 从别的页面点过来时要直达的区块。 */
  focus?: KanbanFocus
}

export function AdminPage({ focus }: AdminPageProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const locale = i18n?.language || undefined
  const mailApi = useMailApi()
  const qc = useQueryClient()
  const [retryPending, setRetryPending] = useState<Set<number>>(new Set())
  const [deletePending, setDeletePending] = useState<Set<number>>(new Set())
  const [deleteTarget, setDeleteTarget] = useState<DeadLetterItem | null>(null)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  // 死信明细默认收起（正常态 0 条，展开只为排查）。
  const [deadLetterOpen, setDeadLetterOpen] = useState(focus === 'deadLetter')
  const pageRef = useRef<HTMLDivElement>(null)

  const healthQ = useQuery({
    queryKey: qk.admin.health(),
    queryFn: () => mailApi.admin.health(),
    staleTime: 10_000,
    refetchInterval: 30_000
  })
  const statsQ = useQuery({
    queryKey: qk.admin.stats(),
    queryFn: () => mailApi.admin.stats(),
    staleTime: 10_000,
    refetchInterval: 30_000
  })
  const dlQ = useQuery({
    queryKey: qk.admin.deadLetter(),
    queryFn: () => mailApi.admin.deadLetterList({ limit: 50 }),
    staleTime: 10_000,
    refetchInterval: 30_000
  })

  const davmail = useDavMailChannel()
  const teams = useTeamsChannel()

  // 上方各块读完之前版面还会往下长，等它们落定再滚，只滚一次。
  const settled = ![healthQ, statsQ, dlQ, davmail.query, teams.statusQuery].some((q) => q.isLoading)
  const revealedRef = useRef<KanbanFocus | null>(null)
  useEffect(() => {
    if (!focus || !settled || revealedRef.current === focus) return
    revealedRef.current = focus
    revealSection(pageRef.current, focus)
  }, [focus, settled])
  useRevealRequests(pageRef, (section) => {
    if (section === 'deadLetter') flushSync(() => setDeadLetterOpen(true))
  })

  const retryMut = useMutation({
    mutationFn: (id: number) => mailApi.admin.deadLetterRetry(id),
    onMutate: (id) => {
      setRetryPending((prev) => new Set(prev).add(id))
    },
    onSuccess: (_data, id) => {
      toastSuccess(t('admin.retryOk', { id }))
      void qc.invalidateQueries({ queryKey: qk.admin.deadLetter() })
      void qc.invalidateQueries({ queryKey: qk.admin.stats() })
    },
    onError: (error: unknown, id) => {
      toastFailure({ title: t('admin.retryFail', { id }), error, t })
    },
    onSettled: (_data, _err, id) => {
      setRetryPending((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  })

  const deleteMut = useMutation({
    mutationFn: (id: number) => mailApi.admin.deadLetterDelete(id),
    onMutate: (id) => {
      setDeletePending((prev) => new Set(prev).add(id))
    },
    onSuccess: (_data, id) => {
      toastSuccess(t('admin.deleteOk', { id }))
      void qc.invalidateQueries({ queryKey: qk.admin.deadLetter() })
      void qc.invalidateQueries({ queryKey: qk.admin.stats() })
    },
    onError: (error: unknown, id) => {
      toastFailure({ title: t('admin.deleteFail', { id }), error, t })
    },
    onSettled: (_data, _err, id) => {
      setDeletePending((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  })

  const health = healthQ.data
  const stats = statsQ.data?.sync_store
  const v4 = statsQ.data?.v4_rollout
  const outbox = statsQ.data?.outbox
  const deadLetters = dlQ.data ?? []
  // 读失败且手里没有可保留的列表（从没读到过，或上次读到的就是空表）= 死信条数未知，不是 0。
  const dlUnknown = dlQ.isError && deadLetters.length === 0

  const sources: OpsSource[] = [
    {
      name: t('admin.database'),
      updatedAt: healthQ.dataUpdatedAt,
      failed: healthQ.isError,
      refetch: healthQ.refetch
    },
    {
      name: t('admin.syncStore'),
      updatedAt: statsQ.dataUpdatedAt,
      failed: statsQ.isError,
      refetch: statsQ.refetch
    },
    {
      name: t('admin.deadLetter'),
      updatedAt: dlQ.dataUpdatedAt,
      failed: dlQ.isError,
      refetch: dlQ.refetch
    },
    {
      name: t('admin.healthRow.davmailLabel'),
      updatedAt: davmail.query.dataUpdatedAt,
      failed: davmail.shown && davmail.query.isError,
      refetch: davmail.query.refetch
    },
    {
      name: t('admin.healthRow.teamsLabel'),
      updatedAt: teams.statusQuery.dataUpdatedAt,
      failed: teams.shown && teams.statusQuery.isError,
      // 按 key 重取：没启用 Teams 时这两份查询是关着的，直接 refetch 会硬发一次请求。
      refetch: () =>
        Promise.all([
          qc.refetchQueries({ queryKey: qk.teams.status() }),
          qc.refetchQueries({ queryKey: qk.teams.ipcStatus() })
        ])
    }
  ]

  return (
    <OpsPage
      rootRef={pageRef}
      title={t('admin.title')}
      description={t('admin.subtitle')}
      sources={sources}
      overall
    >
      {/* E4 diagnostic notes — crash-looped workers, an aging DavMail OAuth token. They are
          operator hints, not failures: `healthy` can still be true. */}
      {(health?.notes?.length ?? 0) > 0 && (
        <Surface>
          <h2 className="text-aux font-semibold text-warn">{t('admin.healthNotes')}</h2>
          <ul className="mt-1.5 space-y-1">
            {health?.notes?.map((note) => (
              <li key={note} className="text-aux text-ink-fg-1">
                {note}
              </li>
            ))}
          </ul>
        </Surface>
      )}

      <OpsSection
        section="deadLetter"
        title={t('admin.deadLetter')}
        count={
          <span className={deadLetters.length > 0 ? 'text-fail' : undefined}>
            {dlQ.data === undefined || dlUnknown ? '—' : deadLetters.length}
          </span>
        }
        actions={
          deadLetters.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setDeadLetterOpen((open) => !open)}
              aria-expanded={deadLetterOpen}
              data-testid="dead-letter-toggle"
            >
              {t(deadLetterOpen ? 'admin.deadLetterCollapse' : 'admin.deadLetterExpand')}
              <CollapseChevron expanded={deadLetterOpen} />
            </Button>
          ) : null
        }
      >
        {dlQ.isError && !dlUnknown && (
          <StaleDataNotice updatedAt={dlQ.dataUpdatedAt} onRetry={() => void dlQ.refetch()} />
        )}
        {dlQ.isLoading ? (
          <Skeleton rows={1} width="2/3" />
        ) : dlUnknown ? (
          <OpsLoadError
            title={t('admin.deadLetterLoadError')}
            retrying={dlQ.isFetching}
            onRetry={() => void dlQ.refetch()}
          />
        ) : deadLetters.length === 0 ? (
          <p className="text-body text-ink-fg-1">{t('admin.noDeadLetter')}</p>
        ) : !deadLetterOpen ? (
          <p className="text-aux text-ink-fg-2">
            {t('admin.col.updated')} {formatRelative(deadLetters[0].updated_at, t)}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-body">
              <thead>
                <tr className="text-left text-aux text-ink-fg-2 [&_th]:whitespace-nowrap [&_th]:pb-2 [&_th]:pr-4 [&_th]:font-normal">
                  <th className="text-right">ID</th>
                  <th>{t('admin.col.subject')}</th>
                  <th>{t('admin.col.sender')}</th>
                  <th>{t('admin.col.mailbox')}</th>
                  <th className="text-right">{t('admin.col.retries')}</th>
                  <th>{t('admin.col.error')}</th>
                  <th>{t('admin.col.updated')}</th>
                  <th className={cn('text-right', ACTION_COL)}>{t('admin.col.action')}</th>
                </tr>
              </thead>
              <tbody>
                {deadLetters.map((item) => (
                  <DeadLetterRow
                    key={item.internal_id}
                    item={item}
                    onRetry={(id) => retryMut.mutate(id)}
                    onDelete={(row) => {
                      setDeleteTarget(row)
                      setConfirmingDelete(true)
                    }}
                    pending={retryPending.has(item.internal_id)}
                    deleting={deletePending.has(item.internal_id)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </OpsSection>

      <DavMailHealthCard />
      <TeamsHealthCard />

      {/* outbox 是所有写操作的必经之路。 */}
      {outbox && <OutboxSection outbox={outbox} />}

      <OpsSection section="database" title={t('admin.database')}>
        {health ? (
          <DatabaseStats health={health} />
        ) : healthQ.isError ? (
          <OpsLoadError
            title={t('admin.healthLoadError')}
            retrying={healthQ.isFetching}
            onRetry={() => void healthQ.refetch()}
          />
        ) : (
          <StatSkeleton />
        )}
      </OpsSection>

      <OpsSection title={t('admin.syncStore')}>
        {stats ? (
          <>
            <StatGrid>
              <StatCard label={t('admin.totalEmails')} value={stats.total_emails} />
              <StatCard
                label={t('admin.failureQueue')}
                value={stats.failure_queue}
                hint={t('admin.failureQueueHint')}
              />
              <StatCard
                label={t('admin.dbSize')}
                value={formatBytes(stats.db_size_bytes)}
                hint={stats.last_sync_time ? formatRelative(stats.last_sync_time, t) : undefined}
              />
              <StatCard
                label={t('admin.lastRowId')}
                // 是编号不是数量，不加千分位。
                value={String(stats.last_max_row_id ?? '—')}
              />
            </StatGrid>
            <div className="grid grid-cols-1 gap-x-10 gap-y-5 pt-2 lg:grid-cols-2">
              <OpsGroup title={t('admin.statusDist')}>
                <StatusHistogram counts={stats.by_status} />
              </OpsGroup>
              <OpsGroup title={t('admin.byMailbox')}>
                <OpsList>
                  {Object.entries(stats.by_mailbox).map(([mb, n]) => (
                    <OpsListRow key={mb} label={<span className="truncate">{mb}</span>}>
                      {n.toLocaleString(locale)}
                    </OpsListRow>
                  ))}
                </OpsList>
              </OpsGroup>
            </div>
          </>
        ) : statsQ.isError ? (
          <OpsLoadError
            title={t('admin.statsLoadError')}
            retrying={statsQ.isFetching}
            onRetry={() => void statsQ.refetch()}
          />
        ) : (
          <StatSkeleton />
        )}
      </OpsSection>

      {/* v4 rollout — SQLite-SSoT routing performance */}
      {v4 && (v4.from_sqlite_hit > 0 || v4.fallback_miss > 0 || v4.fallback_error > 0) && (
        <OpsSection title={t('admin.v4Rollout')}>
          <StatGrid>
            <StatCard
              label={t('admin.v4FromSqliteHit')}
              techName="from_sqlite_hit"
              value={v4.from_sqlite_hit}
            />
            <StatCard
              label={t('admin.v4FallbackMiss')}
              techName="fallback_miss"
              value={v4.fallback_miss}
            />
            <StatCard
              label={t('admin.v4FallbackError')}
              techName="fallback_error"
              value={v4.fallback_error}
            />
            <StatCard
              label={t('admin.v4RouteP99')}
              techName="route_latency_p99_ms"
              value={v4.route_latency_p99_ms.toFixed(1)}
              hint={
                v4._staleness_seconds
                  ? t('admin.v4RecordedAt', {
                      time: formatRelative(statsQ.dataUpdatedAt / 1000 - v4._staleness_seconds, t)
                    })
                  : undefined
              }
            />
          </StatGrid>
          <V4Trend trend={v4.trend ?? []} hours={v4.trend_hours ?? 24} />
        </OpsSection>
      )}

      <ConfirmDialog
        open={confirmingDelete}
        onOpenChange={setConfirmingDelete}
        title={t('admin.deleteConfirm.title')}
        description={t('admin.deleteConfirm.body', {
          subject: deleteTarget?.subject || `#${deleteTarget?.internal_id}`
        })}
        confirmLabel={t('admin.deleteConfirm.confirm')}
        cancelLabel={t('admin.deleteConfirm.cancel')}
        onConfirm={() => {
          if (deleteTarget) deleteMut.mutate(deleteTarget.internal_id)
          setConfirmingDelete(false)
        }}
      />
    </OpsPage>
  )
}
