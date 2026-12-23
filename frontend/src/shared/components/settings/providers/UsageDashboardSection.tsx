// AI 用量页的「用量」小节：token 和花费、趋势、按功能和按模型的拆分，以及探测日志。

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'

import {
  OpsGroup,
  OpsList,
  OpsListRow,
  OpsLoadError,
  OpsSection,
  StatGrid,
  StatSkeleton
} from '@shared/components/admin/OpsSection'
import { Trash2 } from '@shared/components/icons'
import { ProviderBrandIcon } from '@shared/components/icons/providers'
import { StatCard } from '@shared/components/llm/StatCard'
import { useElementWidth } from '@shared/components/today/useElementWidth'
import { Button } from '@shared/components/ui/button'
import {
  clearLlmProbeLogs,
  useLlmUsage,
  type LlmProbeLogEntry,
  type LlmUsageBucket,
  type LlmUsageRange
} from '@shared/hooks/useLlmUsage'
import { cn } from '@shared/lib/cn'
import { toastFailure } from '@shared/lib/toastFailure'
import { lookupModelMeta } from '@shared/modelCatalog/lookup'
import { useLlmProviders } from '@shared/hooks/useLlmProviders'
import { caps } from '@shared/lib/caps'
import { deferCommit, useDeferredHidden } from '@shared/lib/deferredCommit'
import { enumLabel } from '@shared/lib/enumLabel'

import { ProviderErrorNote } from './ProviderError'

/** 清空诊断日志的撤销窗口里，从列表里先隐藏的条目。 */
const PROBELOG_HIDE_SCOPE = 'llm-probelog'

function formatCompactTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(Math.round(n))
}

function formatUsd(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '$0.00'
  if (n < 0.01) return `$${n.toFixed(4)}`
  return `$${n.toFixed(2)}`
}

function formatIsoTimeAscii(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '--'
  const d = new Date(ms)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return `${mm}-${dd} ${hh}:${mi}`
}

function UsageTrendChart({
  series,
  ariaLabel
}: {
  series: readonly LlmUsageBucket[]
  ariaLabel: string
}): React.JSX.Element {
  const { t } = useTranslation()
  const frameRef = React.useRef<HTMLDivElement>(null)
  const width = useElementWidth(frameRef) ?? 640
  const height = 136
  const padTop = 14
  const padBottom = 22
  const plotH = height - padTop - padBottom

  const maxTokens = Math.max(1, ...series.map((b) => b.inputTokens + b.outputTokens))
  const n = Math.max(1, series.length)
  const slotW = width / n
  const barW = Math.max(3, Math.min(20, slotW * 0.62))

  const hitPoints = series
    .map((b, i) => {
      const cx = slotW * i + slotW / 2
      const pct = Math.max(0, Math.min(100, b.tokenCacheHitRatePct))
      const cy = padTop + plotH - (pct / 100) * plotH
      return `${cx.toFixed(1)},${cy.toFixed(1)}`
    })
    .join(' ')

  const labelStep = series.length > 14 ? 5 : series.length > 8 ? 3 : 1

  return (
    <div ref={frameRef}>
      <svg
        role="img"
        aria-label={ariaLabel}
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className="block overflow-visible"
      >
        {/* 50% & 100% baseline hairlines */}
        <line
          x1={0}
          y1={padTop}
          x2={width}
          y2={padTop}
          stroke="rgb(var(--ink-border-soft))"
          strokeDasharray="3 3"
          strokeWidth="1"
        />
        <line
          x1={0}
          y1={padTop + plotH / 2}
          x2={width}
          y2={padTop + plotH / 2}
          stroke="rgb(var(--ink-border-soft))"
          strokeDasharray="3 3"
          strokeWidth="1"
        />
        <line
          x1={0}
          y1={padTop + plotH}
          x2={width}
          y2={padTop + plotH}
          stroke="rgb(var(--ink-border))"
          strokeWidth="1"
        />

        {series.map((b, i) => {
          const total = b.inputTokens + b.outputTokens
          const totalH = (total / maxTokens) * plotH
          const cacheH = (Math.min(total, b.cacheReadTokens) / maxTokens) * plotH
          const otherH = Math.max(0, totalH - cacheH)
          const x = slotW * i + (slotW - barW) / 2
          const yCache = padTop + plotH - cacheH
          const yOther = yCache - otherH

          return (
            <g key={b.bucket}>
              <title>
                {t('settings.usageDashboard.chartPoint', {
                  label: b.label,
                  tokens: formatCompactTokens(total),
                  rate: b.tokenCacheHitRatePct.toFixed(1),
                  cost: formatUsd(b.costUsd)
                })}
              </title>
              {otherH > 0 && (
                <rect
                  x={x}
                  y={yOther}
                  width={barW}
                  height={otherH}
                  rx={1.5}
                  fill="rgb(var(--ink-fg) / 0.15)"
                />
              )}
              {cacheH > 0 && (
                <rect
                  x={x}
                  y={yCache}
                  width={barW}
                  height={cacheH}
                  rx={1.5}
                  fill="rgb(var(--ink-fg) / 0.4)"
                />
              )}
              {(i % labelStep === 0 || i === series.length - 1) && (
                <text
                  x={x + barW / 2}
                  y={height - 4}
                  textAnchor="middle"
                  fill="rgb(var(--ink-fg-2))"
                  fontSize="11"
                  className="tabular-nums"
                >
                  {b.label}
                </text>
              )}
            </g>
          )
        })}

        {series.length > 1 && (
          <polyline
            fill="none"
            stroke="rgb(var(--c-accent))"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={hitPoints}
          />
        )}
      </svg>
    </div>
  )
}

/** 按功能、按模型两张表共用的右侧三个数：次数、缓存命中率、估算花费。 */
function BreakdownValues({
  row
}: {
  row: { calls: number; tokenCacheHitRatePct: number; costUsd: number }
}): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <span className="grid grid-cols-[minmax(4rem,auto)_2.75rem_3.75rem] gap-x-2 text-right text-ink-fg-2">
      <span>{t('settings.usageDashboard.callsCount', { count: row.calls })}</span>
      <span>{`${row.tokenCacheHitRatePct.toFixed(0)}%`}</span>
      <span className="text-ink-fg">{formatUsd(row.costUsd)}</span>
    </span>
  )
}

export interface UsageDashboardSectionProps {
  range: LlmUsageRange
  /** 标题旁的补充，比如这一节最多能看多久。 */
  note?: string
}

export function UsageDashboardSection({
  range,
  note
}: UsageDashboardSectionProps): React.JSX.Element {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const isWeb = !caps.envWrite
  const [probeFilter, setProbeFilter] = React.useState<'all' | 'errors'>('all')
  const clearingLogs = useDeferredHidden(PROBELOG_HIDE_SCOPE)
  const { providers } = useLlmProviders(true)
  const providerName = (id: string): string => providers.find((p) => p.id === id)?.displayName || id

  const { data, isLoading, isFetching, error, refetch } = useLlmUsage(range, true)

  const summary = data?.summary
  const series = React.useMemo(() => data?.series ?? [], [data?.series])
  const bySurface = React.useMemo(() => data?.bySurface ?? [], [data?.bySurface])
  const byModel = React.useMemo(() => data?.byModel ?? [], [data?.byModel])
  const visibleLogs = React.useMemo(
    () => (data?.probeLogs ?? []).filter((item) => !clearingLogs.has(String(item.id))),
    [data?.probeLogs, clearingLogs]
  )
  const probeLogs = React.useMemo(
    () => (probeFilter === 'errors' ? visibleLogs.filter((item) => !item.ok) : visibleLogs),
    [visibleLogs, probeFilter]
  )

  const handleClearProbeLogs = (): void => {
    if (isWeb || visibleLogs.length === 0) return
    deferCommit({
      title: t('settings.usageDashboard.probelog.cleared'),
      hide: { scope: PROBELOG_HIDE_SCOPE, ids: visibleLogs.map((item) => item.id) },
      commit: async () => {
        await clearLlmProbeLogs()
        await qc.invalidateQueries({ queryKey: ['llm', 'providers', 'usage'] })
      },
      onError: (error) =>
        toastFailure({ title: t('settings.usageDashboard.probelog.clearFail'), error, t })
    })
  }

  const totalCombinedTokens = (summary?.totalInputTokens ?? 0) + (summary?.outputTokens ?? 0)

  const kpi = 'settings.usageDashboard.kpi'
  const emptyBreakdown = (
    <p className="text-body text-ink-fg-2">{t('settings.usageDashboard.emptyBreakdown')}</p>
  )

  return (
    <OpsSection
      title={t('llm.usageTitle')}
      meta={note}
      description={t('settings.usageDashboard.helper')}
    >
      {isLoading && !summary && <StatSkeleton />}

      {error != null && !summary && (
        <OpsLoadError
          title={t('settings.usageDashboard.loadError')}
          error={error}
          retrying={isFetching}
          onRetry={() => void refetch()}
        />
      )}

      {summary && (
        <>
          <StatGrid>
            <StatCard
              label={t(`${kpi}.totalTokens`)}
              value={formatCompactTokens(totalCombinedTokens)}
              hint={t(`${kpi}.inOut`, {
                input: formatCompactTokens(summary.totalInputTokens),
                output: formatCompactTokens(summary.outputTokens)
              })}
            />
            <StatCard
              label={t(`${kpi}.cacheHitRate`)}
              value={`${summary.tokenCacheHitRatePct.toFixed(1)}%`}
              hint={t(`${kpi}.cached`, { tokens: formatCompactTokens(summary.cacheReadTokens) })}
            />
            <StatCard
              label={t(`${kpi}.estimatedCost`)}
              value={formatUsd(summary.estimatedCostUsd)}
              hint={t(`${kpi}.calls`, { count: summary.totalCalls })}
            />
            <StatCard
              label={t(`${kpi}.cacheSaved`)}
              value={formatUsd(summary.cacheSavedUsd)}
              hint={t(`${kpi}.cacheWrite`, {
                tokens: formatCompactTokens(summary.cacheWriteTokens)
              })}
            />
          </StatGrid>

          <div className="space-y-5 pt-2">
            <OpsGroup
              title={t('settings.usageDashboard.chartTitle')}
              note={
                <span className="flex items-center gap-4">
                  <span className="inline-flex items-center gap-1.5">
                    <span aria-hidden className="size-1.5 rounded-full bg-ink-fg/40" />
                    {t('settings.usageDashboard.legendCacheRead')}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span aria-hidden className="h-0.5 w-3 rounded-full bg-coral/100" />
                    {t('settings.usageDashboard.legendHitRate')}
                  </span>
                </span>
              }
            >
              {summary.totalCalls === 0 ? (
                <p className="text-body text-ink-fg-2">{t('settings.usageDashboard.emptyRange')}</p>
              ) : (
                <UsageTrendChart
                  series={series}
                  ariaLabel={t('settings.usageDashboard.chartTitle')}
                />
              )}
            </OpsGroup>

            <div className="grid grid-cols-1 gap-x-10 gap-y-5 lg:grid-cols-2">
              <OpsGroup title={t('settings.usageDashboard.bySurfaceTitle')}>
                {bySurface.length === 0 ? (
                  emptyBreakdown
                ) : (
                  <OpsList>
                    {bySurface.map((row) => (
                      <OpsListRow
                        key={row.surface}
                        label={
                          <span className="truncate">
                            {
                              enumLabel(t, 'settings.usageDashboard.surfaces', row.surface, {
                                onUnknown: 'generic'
                              }).text
                            }
                          </span>
                        }
                      >
                        <BreakdownValues row={row} />
                      </OpsListRow>
                    ))}
                  </OpsList>
                )}
              </OpsGroup>

              <OpsGroup title={t('settings.usageDashboard.byModelTitle')}>
                {byModel.length === 0 ? (
                  emptyBreakdown
                ) : (
                  <OpsList>
                    {byModel.map((row) => (
                      <OpsListRow
                        key={`${row.providerId ?? 'none'}:${row.model}`}
                        label={
                          <>
                            <ProviderBrandIcon
                              providerId={row.providerId}
                              catalogProviderId={
                                lookupModelMeta(row.model, null)?.catalogProviderId
                              }
                              className="size-4 shrink-0"
                            />
                            <span className="truncate font-mono text-aux">{row.model}</span>
                          </>
                        }
                      >
                        <BreakdownValues row={row} />
                      </OpsListRow>
                    ))}
                  </OpsList>
                )}
              </OpsGroup>
            </div>
          </div>
        </>
      )}

      <div className="pt-2">
        <OpsGroup
          title={t('settings.usageDashboard.probelog.title')}
          note={
            <span className="flex items-center gap-1.5">
              <span className="seg">
                {(['all', 'errors'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    aria-pressed={probeFilter === f}
                    onClick={(): void => setProbeFilter(f)}
                    className={cn(
                      'h-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
                      probeFilter === f && 'on'
                    )}
                  >
                    {t(`settings.usageDashboard.probelog.filter.${f}`)}
                  </button>
                ))}
              </span>
              {!isWeb && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={visibleLogs.length === 0}
                  onClick={handleClearProbeLogs}
                >
                  <Trash2 aria-hidden="true" />
                  {t('settings.usageDashboard.probelog.clear')}
                </Button>
              )}
            </span>
          }
        >
          {data == null ? (
            <p className="text-body text-ink-fg-2">
              {error != null
                ? t('settings.usageDashboard.probelog.loadError')
                : t('settings.usageDashboard.probelog.loading')}
            </p>
          ) : probeLogs.length === 0 ? (
            <p className="text-body text-ink-fg-2">{t('settings.usageDashboard.probelog.empty')}</p>
          ) : (
            <ul className="max-h-72 divide-y divide-[var(--hairline)] overflow-y-auto pr-1 scrollbar-thin">
              {probeLogs.map((entry: LlmProbeLogEntry) => (
                <li key={entry.id} className="space-y-1 py-2">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex min-w-0 items-center gap-2 text-body">
                      <span
                        aria-hidden="true"
                        className={cn(
                          'size-1.5 shrink-0 rounded-full',
                          entry.ok ? 'bg-ink-fg/40' : 'bg-fail'
                        )}
                      />
                      <span className="shrink-0 text-ink-fg">
                        {
                          enumLabel(t, 'settings.usageDashboard.probelog.kind', entry.kind, {
                            onUnknown: 'generic'
                          }).text
                        }
                      </span>
                      {entry.providerId && (
                        <span className="truncate text-aux text-ink-fg-2">
                          {providerName(entry.providerId)}
                        </span>
                      )}
                      {entry.model && (
                        <span className="truncate font-mono text-aux text-ink-fg-2">
                          {entry.model}
                        </span>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-3 text-aux tabular-nums text-ink-fg-2">
                      {entry.latencyMs != null && <span>{`${entry.latencyMs}ms`}</span>}
                      <span>{formatIsoTimeAscii(entry.createdAt)}</span>
                    </div>
                  </div>
                  {entry.message && (
                    <ProviderErrorNote
                      error={entry.message}
                      className="rounded-none bg-transparent p-0 pl-3.5"
                    />
                  )}
                </li>
              ))}
            </ul>
          )}
        </OpsGroup>
      </div>
    </OpsSection>
  )
}
