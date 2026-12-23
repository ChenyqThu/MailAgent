// Sprint 6 §2.2 — /llm dashboard: usage, the email pipeline, and knowledge-base ingest.
//
// We deliberately do NOT pull recharts / d3 — a hand-rolled SVG donut +
// horizontal bar are <30 LoC each. Karpathy simplicity wins.

import { useEffect, useRef, useState } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type { LlmSelfTestData, LlmStatsData } from '@shared/api/types'
import { OpsPage, type OpsSource } from '@shared/components/admin/OpsPage'
import {
  OpsGroup,
  OpsList,
  OpsListRow,
  OpsLoadError,
  OpsSection,
  StatGrid,
  StatSkeleton
} from '@shared/components/admin/OpsSection'
import { revealSection, useRevealRequests } from '@shared/components/admin/revealSection'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'
import { ENV_KEY_LABELS } from '@shared/components/settings/envKeyLabels'
import { UsageDashboardSection } from '@shared/components/settings/providers/UsageDashboardSection'
import { Button } from '@shared/components/ui/button'
import { Surface } from '@shared/components/ui/Surface'
import { useLlmUsage, type LlmUsageRange } from '@shared/hooks/useLlmUsage'
import { useMailApi } from '@shared/hooks/useMailApi'
import i18n from '@shared/i18n'
import { cn } from '@shared/lib/cn'
import { enumLabel, type EnumLabel } from '@shared/lib/enumLabel'
import { ownCount } from '@shared/lib/mailboxCounts'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import type { LlmDashboardFocus } from '@shared/router-instance'
import { toastError, toastSuccess } from '@shared/state/toast'

import { KosIngestSection } from './KosIngestSection'
import { StatCard } from './StatCard'
import { useKosIngestStats } from './useKosIngestStats'

const RANGES = [1, 7, 30, 90] as const
type RangeDays = (typeof RANGES)[number]

/** 用量统计后端最多给 30 天。 */
const USAGE_RANGE: Record<RangeDays, LlmUsageRange> = { 1: '24h', 7: '7d', 30: '30d', 90: '30d' }

function fmtNumber(n: number): string {
  return n.toLocaleString(i18n?.language || undefined)
}

function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(n)
}

function fmtMs(ms: number): string {
  if (ms < 1000) return `${ms.toFixed(0)}ms`
  return `${(ms / 1000).toFixed(2)}s`
}

/** 后端给的是「LLM_API_KEY is empty」这类句子；认得的键换成设置项名称，认不得的原样保留。 */
function missingConfigText(reason: string, t: TFunction): string {
  const label = ENV_KEY_LABELS[/^(\w+) is empty$/.exec(reason)?.[1] ?? '']
  return label ? t('llm.selftestMissing', { name: t(label) }) : reason
}

const UNCOLORED = 'rgb(var(--ink-fg) / 0.2)'

// SVG donut for status distribution. Passing counts={} renders an empty
// disc to keep layout stable.
function StatusDonut({ counts }: { counts: Record<string, number> }): React.ReactElement {
  const { t } = useTranslation()
  const STATUS_COLOR: Record<string, string> = {
    success: 'rgb(var(--ink-fg) / 0.4)',
    failed: 'rgb(var(--c-fail))',
    gave_up: 'rgb(var(--c-warn))',
    pending: UNCOLORED
  }
  const total = Object.values(counts).reduce((s, n) => s + n, 0)
  const radius = 56
  const stroke = 14
  const circumference = 2 * Math.PI * radius
  const order = ['success', 'failed', 'gave_up', 'pending']
  const keys = order
    .filter((k) => ownCount(counts, k) > 0)
    .concat(Object.keys(counts).filter((k) => !order.includes(k) && ownCount(counts, k) > 0))
  const statusLabel = (k: string): EnumLabel =>
    enumLabel(t, 'llm.status', k, { onUnknown: 'generic' })

  let cumulative = 0
  return (
    <div className="flex items-center gap-6">
      <svg width={140} height={140} viewBox="0 0 140 140" className="shrink-0">
        <circle
          cx="70"
          cy="70"
          r={radius}
          fill="none"
          stroke="rgb(var(--ink-3))"
          strokeWidth={stroke}
        />
        {total > 0 &&
          keys.map((k) => {
            const fraction = ownCount(counts, k) / total
            const dashLen = fraction * circumference
            const dashOffset = -cumulative * circumference
            cumulative += fraction
            return (
              <circle
                key={k}
                cx="70"
                cy="70"
                r={radius}
                fill="none"
                stroke={STATUS_COLOR[k] ?? UNCOLORED}
                strokeWidth={stroke}
                strokeDasharray={`${dashLen} ${circumference - dashLen}`}
                strokeDashoffset={dashOffset}
                transform="rotate(-90 70 70)"
              />
            )
          })}
        <text
          x="70"
          y="68"
          textAnchor="middle"
          className="fill-ink-fg"
          style={{ font: '600 18px ui-sans-serif, system-ui' }}
        >
          {fmtNumber(total)}
        </text>
        <text
          x="70"
          y="86"
          textAnchor="middle"
          className="fill-ink-fg-2"
          style={{ font: '500 12px ui-sans-serif, system-ui' }}
        >
          {t('llm.total')}
        </text>
      </svg>
      <div className="min-w-0 flex-1">
        {keys.length === 0 && <div className="text-body text-ink-fg-2">—</div>}
        <OpsList>
          {keys.map((k) => (
            <OpsListRow
              key={k}
              label={
                <>
                  <span
                    aria-hidden
                    className="size-1.5 shrink-0 rounded-full"
                    style={{ background: STATUS_COLOR[k] ?? UNCOLORED }}
                  />
                  <span className="truncate" title={statusLabel(k).title}>
                    {statusLabel(k).text}
                  </span>
                </>
              }
            >
              {fmtNumber(ownCount(counts, k))}
            </OpsListRow>
          ))}
        </OpsList>
      </div>
    </div>
  )
}

/** 按 model 的成本拆分。全表 rollup 回答「花了多少」，这张表回答「花在谁身上」——
 *  换模型 / 加 fallback 链之后，成本归属只能靠它。
 *
 *  🔴 只有 serve-api 发 `by_model`（CLI `llm stats` 那份手抄 SQL 还没有这段），
 *  所以字段缺席 = 老后端，整块不渲染，而不是画一张空表。 */
function ByModelTable({
  rows
}: {
  rows: NonNullable<LlmStatsData['by_model']>
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <OpsGroup title={t('llm.byModel')}>
      <div className="overflow-x-auto">
        <table className="w-full text-body" data-testid="llm-by-model">
          <thead>
            <tr className="text-left text-aux text-ink-fg-2 [&_th]:whitespace-nowrap [&_th]:pb-1.5 [&_th]:font-normal">
              <th>{t('llm.byModelCol.model')}</th>
              <th className="pl-4 text-right">{t('llm.byModelCol.rows')}</th>
              <th className="pl-4 text-right">{t('llm.byModelCol.tokens')}</th>
              <th className="pl-4 text-right">{t('llm.byModelCol.latency')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr
                key={r.model}
                className="border-t border-[var(--hairline)] tabular-nums text-ink-fg"
              >
                <td
                  className="max-w-[320px] truncate py-1.5 font-mono text-aux text-ink-fg-1"
                  title={r.model}
                >
                  {r.model}
                </td>
                <td className="py-1.5 pl-4 text-right">{fmtNumber(r.rows)}</td>
                <td
                  className="py-1.5 pl-4 text-right"
                  // 悬停给出入/出的拆分：一个合计数看不出是被长上下文还是长回答吃掉的。
                  title={t('llm.byModelTokensHint', {
                    input: fmtNumber(r.input_tokens),
                    output: fmtNumber(r.output_tokens),
                    cached: fmtNumber(r.cache_read_input_tokens)
                  })}
                >
                  {fmtTokens(r.input_tokens + r.output_tokens)}
                </td>
                <td className="py-1.5 pl-4 text-right">{fmtMs(r.avg_latency_ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </OpsGroup>
  )
}

/** 缓存命中率。低于 20% 才上警告色：真实命中率常在 30% 上下浮动，门槛定高了每次刷新都会变色。 */
function CacheGauge({ pct }: { pct: number }): React.ReactElement {
  const { t } = useTranslation()
  const clamped = Math.max(0, Math.min(100, pct))
  const cold = clamped < 20
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-body">
        <span className={cn('tabular-nums', cold ? 'text-warn' : 'text-ink-fg')}>
          {`${clamped.toFixed(1)}%`}
        </span>
        <span className="text-aux text-ink-fg-2">{t('llm.cacheTarget')}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-ink-fg/10">
        <div
          className={cn(
            'h-full rounded-full transition-[width,background-color] duration-fast ease-standard',
            cold ? 'bg-warn' : 'bg-ink-fg/40'
          )}
          style={{ width: `${clamped}%` }}
        />
      </div>
    </div>
  )
}

export function LlmDashboardPage({
  focus
}: { focus?: LlmDashboardFocus } = {}): React.ReactElement {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const qc = useQueryClient()
  const pageRef = useRef<HTMLDivElement>(null)
  const [days, setDays] = useState<RangeDays>(7)
  // issue #67 item 2 — the probe's diagnosis used to live only in a toast body that read an
  // undefined field, so an incomplete config showed no reason. Keep the last result
  // on screen: `reasons` is the only thing that tells the user WHICH config is missing.
  const [selftest, setSelftest] = useState<LlmSelfTestData | null>(null)

  const statsQ = useQuery({
    queryKey: qk.llm.statsDays(days),
    queryFn: () => mailApi.llm.stats(days),
    staleTime: 30_000,
    refetchInterval: 60_000,
    // 换 7d/30d/90d = 换 queryKey = 全新缓存, 没有这一行就 isLoading→整个成本区
    // 卸载回骨架再长回来（task 08-20-perf-dashboards P1）。留旧数据 + 后台刷新,
    // 数字原地更新, 版面不跳。
    placeholderData: keepPreviousData
  })

  const usage = useLlmUsage(USAGE_RANGE[days])
  const kos = useKosIngestStats(days)

  // 从运维页「KOS 需人工」进来：上方用量区落定后，等知识库入库区出现（它自己另取数据）
  // 再滚过去，只滚一次。入库没开的机器这一区不出现，等到期限就放弃。
  const statsSettled = !statsQ.isLoading
  const revealedRef = useRef(false)
  useEffect(() => {
    if (focus !== 'kos' || !statsSettled || revealedRef.current) return
    let frame = 0
    const deadline = Date.now() + 5_000
    const tick = (): void => {
      if (pageRef.current?.querySelector('[data-section="kos"]')) {
        revealedRef.current = true
        revealSection(pageRef.current, 'kos')
      } else if (Date.now() < deadline) {
        frame = requestAnimationFrame(tick)
      }
    }
    tick()
    return () => cancelAnimationFrame(frame)
  }, [focus, statsSettled])

  useRevealRequests(pageRef)

  const selftestMut = useMutation({
    mutationFn: () => mailApi.llm.selftest(),
    onSuccess: (data) => {
      setSelftest(data)
      // `reasons` is the probe's only diagnostic channel. Guard the array shape rather than
      // trusting it: on web the serve-api can be an older build that predates the field.
      const reasons = Array.isArray(data.reasons) ? data.reasons : []
      if (data.healthy) {
        toastSuccess(t('llm.selftestOk'), data.primary_model || data.api_base || undefined)
      } else {
        toastError(
          t('llm.selftestFail'),
          reasons.map((reason) => missingConfigText(reason, t)).join(' · ') || undefined
        )
      }
      void qc.invalidateQueries({ queryKey: qk.llm.stats() })
    },
    onError: (error: unknown) => {
      setSelftest(null)
      toastFailure({ title: t('llm.selftestRequestFailed'), error, t })
    }
  })

  const data: LlmStatsData | undefined = statsQ.data
  const cost = data?.cost

  const sources: OpsSource[] = [
    {
      name: t('llm.usageTitle'),
      updatedAt: usage.dataUpdatedAt,
      failed: usage.error != null,
      refetch: usage.refetch
    },
    {
      name: t('llm.emailPipelineTitle'),
      updatedAt: statsQ.dataUpdatedAt,
      failed: statsQ.isError,
      refetch: statsQ.refetch
    },
    {
      name: t('kos.ingest.title'),
      updatedAt: kos.query.dataUpdatedAt,
      failed: kos.query.isError,
      // 没开入库的机器不发这个请求，刷新也一样。
      refetch: () => (kos.gate === 'flag_off' ? Promise.resolve() : kos.query.refetch())
    }
  ]

  return (
    <OpsPage
      rootRef={pageRef}
      title={t('llm.title')}
      description={t('llm.subtitle')}
      sources={sources}
      actions={
        <>
          <div role="group" aria-label={t('settings.usageDashboard.rangeAria')} className="seg">
            {RANGES.map((range) => (
              <button
                key={range}
                type="button"
                aria-pressed={range === days}
                onClick={() => setDays(range)}
                className={cn(
                  'h-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
                  range === days && 'on'
                )}
              >
                {range === 1
                  ? t('settings.usageDashboard.range.24h')
                  : t('llm.rangeDays', { n: range })}
              </button>
            ))}
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            pending={selftestMut.isPending}
            pendingLabel={t('llm.selftestPending')}
            onClick={() => selftestMut.mutate()}
          >
            {t('llm.selftest')}
          </Button>
        </>
      }
    >
      {/* Self-test result — the probe answers "is the gateway configured", and `reasons`
          names the exact missing key. A toast alone loses it a few seconds later. */}
      {selftest && (
        <Surface className="space-y-2 text-aux">
          <div className={cn('font-medium', selftest.healthy ? 'text-ink-fg' : 'text-fail')}>
            {selftest.healthy ? t('llm.selftestOk') : t('llm.selftestFail')}
          </div>
          {!selftest.healthy && (selftest.reasons?.length ?? 0) > 0 && (
            <ul className="space-y-0.5 text-ink-fg-1">
              {selftest.reasons.map((r) => (
                <li key={r}>{missingConfigText(r, t)}</li>
              ))}
            </ul>
          )}
          <dl className="space-y-0.5 text-ink-fg-1">
            <div className="flex gap-2">
              <dt className="shrink-0 text-ink-fg-2">{t('llm.selftestModel')}</dt>
              <dd className="font-mono">{selftest.primary_model || '—'}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="shrink-0 text-ink-fg-2">{t('llm.selftestApiBase')}</dt>
              <dd className="truncate font-mono">{selftest.api_base || '—'}</dd>
            </div>
            {(selftest.fallback_chain?.length ?? 0) > 0 && (
              <div className="flex gap-2">
                <dt className="shrink-0 text-ink-fg-2">{t('llm.selftestFallback')}</dt>
                <dd className="truncate font-mono">{selftest.fallback_chain.join(', ')}</dd>
              </div>
            )}
          </dl>
        </Surface>
      )}

      <UsageDashboardSection
        range={USAGE_RANGE[days]}
        note={days === 90 ? t('llm.usageRangeCap') : undefined}
      />

      <OpsSection title={t('llm.emailPipelineTitle')} description={t('llm.emailPipelineSubtitle')}>
        {statsQ.isError && data && (
          <StaleDataNotice updatedAt={statsQ.dataUpdatedAt} onRetry={() => void statsQ.refetch()} />
        )}
        {data && cost && (
          <>
            <StatGrid>
              <StatCard
                label={t('llm.processed')}
                value={data.total}
                format={fmtNumber}
                hint={t('llm.days', { n: data.days })}
              />
              <StatCard
                label={t('llm.inputTokens')}
                value={cost.input_tokens}
                format={fmtTokens}
                hint={fmtNumber(cost.input_tokens)}
              />
              <StatCard
                label={t('llm.outputTokens')}
                value={cost.output_tokens}
                format={fmtTokens}
                hint={fmtNumber(cost.output_tokens)}
              />
              <StatCard
                label={t('llm.success')}
                value={cost.success_rows}
                format={fmtNumber}
                hint={`${t('llm.avgLatency')}: ${fmtMs(cost.avg_latency_ms)}`}
              />
            </StatGrid>

            <div className="grid grid-cols-1 gap-x-10 gap-y-5 pt-2 lg:grid-cols-2">
              <OpsGroup title={t('llm.statusDist')}>
                <StatusDonut counts={data.by_status} />
              </OpsGroup>
              <div className="space-y-5">
                <OpsGroup title={t('llm.cacheHit')}>
                  <CacheGauge pct={cost.cache_hit_rate_pct} />
                </OpsGroup>
                <OpsGroup title={t('llm.cacheTokens')}>
                  <OpsList>
                    <OpsListRow label={t('llm.cacheTokensCreation')}>
                      {fmtTokens(cost.cache_creation_input_tokens)}
                    </OpsListRow>
                    <OpsListRow label={t('llm.cacheTokensRead')}>
                      {fmtTokens(cost.cache_read_input_tokens)}
                    </OpsListRow>
                  </OpsList>
                </OpsGroup>
              </div>
            </div>

            {(data.by_model?.length ?? 0) > 0 && (
              <div className="pt-2">
                <ByModelTable rows={data.by_model ?? []} />
              </div>
            )}
          </>
        )}
        {statsQ.isLoading && <StatSkeleton />}
        {statsQ.isError && !data && (
          <OpsLoadError
            title={t('llm.error')}
            retrying={statsQ.isFetching}
            onRetry={() => void statsQ.refetch()}
          />
        )}
      </OpsSection>

      <KosIngestSection days={days} />
    </OpsPage>
  )
}
