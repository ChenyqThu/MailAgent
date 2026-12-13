// Sprint 6 §2.2 — /llm dashboard.
//
// Three blocks:
//   1. Cost summary cards (input/output tokens, cache hit rate, avg latency)
//   2. Status distribution (success / failed / gave_up / pending) — same
//      mini-histogram pattern as AdminPage so the visual language is
//      consistent
//   3. Selftest button (checks the config is filled in, sends nothing to the gateway, via `mailagent llm selftest`)
//   4. issue #59 —「知识库入库」区 (KosIngestSection; producer 面未启用整区不渲染)
//
// We deliberately do NOT pull recharts / d3 — a hand-rolled SVG donut +
// horizontal bar are <30 LoC each and stay aligned with DESIGN.md's mono
// numeric tone. Karpathy simplicity wins.

import { useEffect, useRef, useState } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { qk } from '@shared/lib/queryKeys'
import { Activity, Sparkles, Zap } from 'lucide-react'

import type { LlmSelfTestData, LlmStatsData } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import i18n from '@shared/i18n'
import { cn } from '@shared/lib/cn'
import { enumLabel, type EnumLabel } from '@shared/lib/enumLabel'
import { ownCount } from '@shared/lib/mailboxCounts'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { SkeletonCard } from '@shared/components/feedback/LoadingSkeleton'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'
import { revealSection } from '@shared/components/admin/revealSection'
import { SystemHealthRow, type HealthCellTarget } from '@shared/components/admin/SystemHealthRow'
import { NumberTicker } from '@shared/components/ui/number-ticker'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastError, toastSuccess } from '@shared/state/toast'

import { ENV_KEY_LABELS } from '@shared/components/settings/envKeyLabels'
import { UsageDashboardSection } from '@shared/components/settings/providers/UsageDashboardSection'

import { KosIngestSection } from './KosIngestSection'
import { StatCard } from './StatCard'
import { useStatLabelClass } from './statLabel'

const RANGES = [7, 30, 90]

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

// SVG donut for status distribution. Sized to fit a 240px card; passing
// counts={} renders an empty disc to keep layout stable.
function StatusDonut({ counts }: { counts: Record<string, number> }): React.ReactElement {
  const { t } = useTranslation()
  const STATUS_COLOR: Record<string, string> = {
    success: 'rgb(var(--c-ok))',
    failed: 'rgb(var(--c-fail))',
    gave_up: 'rgb(var(--c-warn))',
    pending: 'rgb(var(--c-info))'
  }
  const total = Object.values(counts).reduce((s, n) => s + n, 0)
  const radius = 56
  const stroke = 14
  const circumference = 2 * Math.PI * radius
  const order = ['success', 'failed', 'gave_up', 'pending']
  const keys = order
    .filter((k) => ownCount(counts, k) > 0)
    .concat(Object.keys(counts).filter((k) => !order.includes(k) && ownCount(counts, k) > 0))
  const statusLabel = (k: string): EnumLabel => enumLabel(t, 'llm.status', k, { onUnknown: 'generic' })

  let cumulative = 0
  return (
    <div className="flex items-center gap-4">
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
                stroke={STATUS_COLOR[k] ?? 'rgb(var(--ink-fg-3))'}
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
      <div className="flex-1 space-y-1 text-aux">
        {keys.length === 0 && <div className="text-ink-fg-3">—</div>}
        {keys.map((k) => (
          <div key={k} className="flex items-center justify-between">
            <span className="flex items-center gap-2">
              <span
                className="w-2 h-2 rounded-sm"
                style={{ background: STATUS_COLOR[k] ?? 'rgb(var(--ink-fg-3))' }}
              />
              <span className="text-ink-fg-1" title={statusLabel(k).title}>
                {statusLabel(k).text}
              </span>
            </span>
            <span className="font-mono tabular-nums text-ink-fg">
              {fmtNumber(ownCount(counts, k))}
            </span>
          </div>
        ))}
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
  const labelClass = useStatLabelClass()
  return (
    <div className="rounded-lg border border-ink-border-soft bg-ink-2/50 p-3.5 space-y-2">
      <div className="text-aux font-medium text-ink-fg">{t('llm.byModel')}</div>
      <table className="w-full text-aux" data-testid="llm-by-model">
        <thead>
          <tr className={cn(labelClass, 'text-ink-fg-3 text-left')}>
            <th className="font-normal py-1">{t('llm.byModelCol.model')}</th>
            <th className="font-normal py-1 text-right">{t('llm.byModelCol.rows')}</th>
            <th className="font-normal py-1 text-right">{t('llm.byModelCol.tokens')}</th>
            <th className="font-normal py-1 text-right">{t('llm.byModelCol.latency')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.model} className="border-t border-ink-border-soft">
              <td className="py-1 pr-2 text-ink-fg truncate max-w-[220px]" title={r.model}>
                {r.model}
              </td>
              <td className="py-1 text-right font-mono tabular-nums text-ink-fg-1">
                {fmtNumber(r.rows)}
              </td>
              <td
                className="py-1 text-right font-mono tabular-nums text-ink-fg-1"
                // 悬停给出入/出的拆分：一个合计数看不出是被长上下文还是长回答吃掉的。
                title={t('llm.byModelTokensHint', {
                  input: fmtNumber(r.input_tokens),
                  output: fmtNumber(r.output_tokens),
                  cached: fmtNumber(r.cache_read_input_tokens)
                })}
              >
                {fmtTokens(r.input_tokens + r.output_tokens)}
              </td>
              <td className="py-1 text-right font-mono tabular-nums text-ink-fg-1">
                {fmtMs(r.avg_latency_ms)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// Simple gauge (0..100) for cache hit rate.
//
// Sprint 7 Day 1 (Sprint 6 review opus LOW carry-forward) — widen the
// info band so a real cache miss-rate that hovers around 30% doesn't
// flicker between warn/info on every refetch. New thresholds:
//   - >= 70%  → ok (target met)
//   - >= 20%  → info (working, not yet hot)
//   - <  20%  → warn (cold cache; system likely cold-started)
// 20% is loose enough that a single retry-storm minute doesn't flip it,
// and tight enough that a sustained miss rate still surfaces yellow.
function CacheGauge({ pct }: { pct: number }): React.ReactElement {
  const { t } = useTranslation()
  const clamped = Math.max(0, Math.min(100, pct))
  const color = clamped >= 70 ? 'bg-ok' : clamped >= 20 ? 'bg-info' : 'bg-warn'
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-aux">
        <span className="text-ink-fg-1">{`${clamped.toFixed(1)}%`}</span>
        <span className="text-ink-fg-3">{t('llm.cacheTarget')}</span>
      </div>
      <div className="h-2 rounded bg-ink-fg/10 overflow-hidden">
        <div
          className={cn(
            'h-full transition-[width,background-color] duration-fast ease-standard',
            color
          )}
          style={{ width: `${clamped}%` }}
        />
      </div>
    </div>
  )
}

export function LlmDashboardPage({ focus }: { focus?: 'kos' } = {}): React.ReactElement {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const pageRef = useRef<HTMLDivElement>(null)
  const [days, setDays] = useState<number>(7)
  const [selftestPending, setSelftestPending] = useState(false)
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

  const selftestMut = useMutation({
    mutationFn: () => mailApi.llm.selftest(),
    onMutate: () => setSelftestPending(true),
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
    },
    onSettled: () => setSelftestPending(false)
  })

  function handleCellAction(target: HealthCellTarget): void {
    if (target === 'kos-dead') revealSection(pageRef.current, 'kos')
    else if (target === 'agent-pending') void navigate({ to: '/today' })
    else {
      void navigate({
        to: '/admin/kanban',
        search: {
          focus:
            target === 'dead-letter' ? 'deadLetter' : target === 'outbox' ? 'outbox' : 'davmail'
        }
      })
    }
  }

  const data: LlmStatsData | undefined = statsQ.data
  const cost = data?.cost

  return (
    <div ref={pageRef} className="mx-auto w-full max-w-[1160px] px-6 py-5 pb-16 space-y-6">
      <header className="flex items-start justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-subj text-ink-fg font-semibold flex items-center gap-2">
            <Sparkles size={20} strokeWidth={1.75} className="text-coral" />
            {t('llm.title')}
          </h1>
          <p className="mt-1 text-aux text-ink-fg-2">{t('llm.subtitle')}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => selftestMut.mutate()}
            disabled={selftestPending}
            className={cn(
              'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-aux',
              'bg-coral/100 text-accent-fg font-medium hover:bg-coral-hover',
              'transition-colors duration-fast',
              'disabled:opacity-60 disabled:cursor-not-allowed'
            )}
          >
            <Zap
              size={13}
              strokeWidth={2}
              className={selftestPending ? 'animate-spin' : undefined}
            />
            {selftestPending ? t('llm.selftestPending') : t('llm.selftest')}
          </button>
        </div>
      </header>

      {/* 「健康一眼看」状态行 —— 与 /admin/kanban 同一个组件同一份数据源。
          放在最上面：来看成本之前先知道「系统现在要不要动手」。 */}
      <SystemHealthRow onCellAction={handleCellAction} />

      {/* Self-test result — the probe answers "is the gateway configured", and `reasons`
          names the exact missing key. A toast alone loses it a few seconds later. */}
      {selftest && (
        <section
          className={cn(
            'rounded-md border p-3 space-y-2',
            selftest.healthy ? 'border-ok/30 bg-ok/5' : 'border-fail/30 bg-fail/10'
          )}
        >
          <div className={cn('text-aux font-medium', selftest.healthy ? 'text-ok' : 'text-fail')}>
            {selftest.healthy ? t('llm.selftestOk') : t('llm.selftestFail')}
          </div>
          {!selftest.healthy && (selftest.reasons?.length ?? 0) > 0 && (
            <ul className="text-meta text-ink-fg-1 space-y-0.5">
              {selftest.reasons.map((r) => (
                <li key={r}>{missingConfigText(r, t)}</li>
              ))}
            </ul>
          )}
          <dl className="text-meta text-ink-fg-3 space-y-0.5">
            <div className="flex gap-2">
              <dt className="text-ink-fg-2">{t('llm.selftestModel')}</dt>
              <dd className="font-mono">{selftest.primary_model || '—'}</dd>
            </div>
            <div className="flex gap-2">
              <dt className="text-ink-fg-2">{t('llm.selftestApiBase')}</dt>
              <dd className="font-mono truncate">{selftest.api_base || '—'}</dd>
            </div>
            {(selftest.fallback_chain?.length ?? 0) > 0 && (
              <div className="flex gap-2">
                <dt className="text-ink-fg-2">{t('llm.selftestFallback')}</dt>
                <dd className="font-mono truncate">{selftest.fallback_chain.join(', ')}</dd>
              </div>
            )}
          </dl>
        </section>
      )}

      {/* 统一 AI 网关用量、Token 缓存命中率趋势与最近 50 条探测诊断日志 */}
      <UsageDashboardSection variant="dashboard" />

      {/* 邮件 AI 预处理流水线 + KOS 入库（同用 days 时间窗口） */}
      <section className="rounded-xl border border-ink-border-soft bg-ink-1 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-ink-border-soft pb-4">
          <div className="min-w-0 flex-1">
            <h2 className="text-body font-semibold text-ink-fg">{t('llm.emailPipelineTitle')}</h2>
            <p className="mt-1 text-aux text-ink-fg-2">{t('llm.emailPipelineSubtitle')}</p>
          </div>
          {/* Range chips — segmented control */}
          <div className="inline-flex rounded-md border border-ink-border-soft bg-ink-2 p-0.5">
            {RANGES.map((range) => (
              <button
                key={range}
                type="button"
                aria-pressed={range === days}
                onClick={() => setDays(range)}
                className={cn(
                  'rounded px-2.5 py-0.5 text-aux transition-colors duration-fast',
                  range === days
                    ? 'bg-ink-4 text-ink-fg font-medium'
                    : 'text-ink-fg-2 hover:text-ink-fg'
                )}
              >
                {t('llm.rangeDays', { n: range })}
              </button>
            ))}
          </div>
        </div>

        {/* Cost summary */}
        {data && cost && (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <StatCard
                label={t('llm.processed')}
                value={<NumberTicker value={data.total} format={fmtNumber} />}
                hint={t('llm.days', { n: data.days })}
                accent
              />
              <StatCard
                label={t('llm.inputTokens')}
                value={<NumberTicker value={cost.input_tokens} format={fmtTokens} />}
                hint={fmtNumber(cost.input_tokens)}
              />
              <StatCard
                label={t('llm.outputTokens')}
                value={<NumberTicker value={cost.output_tokens} format={fmtTokens} />}
                hint={fmtNumber(cost.output_tokens)}
              />
              <StatCard
                label={t('llm.success')}
                value={<NumberTicker value={cost.success_rows} format={fmtNumber} />}
                hint={`${t('llm.avgLatency')}: ${fmtMs(cost.avg_latency_ms)}`}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="rounded-lg border border-ink-border-soft bg-ink-2/50 p-3.5">
                <div className="text-aux font-medium text-ink-fg mb-3">{t('llm.statusDist')}</div>
                <StatusDonut counts={data.by_status} />
              </div>
              <div className="rounded-lg border border-ink-border-soft bg-ink-2/50 p-3.5 space-y-3">
                <div>
                  <div className="text-aux font-medium text-ink-fg mb-2">{t('llm.cacheHit')}</div>
                  <CacheGauge pct={cost.cache_hit_rate_pct} />
                </div>
                <div className="border-t border-ink-border-soft pt-3">
                  <div className="text-aux font-medium text-ink-fg mb-2">
                    {t('llm.cacheTokens')}
                  </div>
                  <div className="grid grid-cols-2 gap-3 text-aux">
                    <div>
                      <div className="text-aux text-ink-fg-3 mb-0.5">
                        {t('llm.cacheTokensCreation')}
                      </div>
                      <div className="font-mono tabular-nums text-ink-fg">
                        {fmtTokens(cost.cache_creation_input_tokens)}
                      </div>
                    </div>
                    <div>
                      <div className="text-aux text-ink-fg-3 mb-0.5">{t('llm.cacheTokensRead')}</div>
                      <div className="font-mono tabular-nums text-ink-fg">
                        {fmtTokens(cost.cache_read_input_tokens)}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {(data.by_model?.length ?? 0) > 0 && <ByModelTable rows={data.by_model ?? []} />}
          </>
        )}

        {statsQ.isLoading && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
            <SkeletonCard />
          </div>
        )}
        {statsQ.isError && data && (
          <StaleDataNotice updatedAt={statsQ.dataUpdatedAt} onRetry={() => void statsQ.refetch()} />
        )}
        {statsQ.isError && !data && (
          <EmptyState
            icon={<Activity size={20} strokeWidth={1.75} className="text-fail" />}
            title={t('llm.error')}
            hint={t('llm.errorHint')}
            action={
              <button
                type="button"
                onClick={() => void statsQ.refetch()}
                className={cn(
                  'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-aux',
                  'text-coral border border-coral/30 hover:bg-coral/10 transition-colors duration-fast'
                )}
              >
                {t('common.reload')}
              </button>
            }
          />
        )}
      </section>

      {/* issue #59 R7 —「知识库入库」区。挂载无条件：gate 封在组件内部
          （后端下发的 data.enabled，照 DavMailHealthCard 先例）。
          days 与上方邮件预处理区共用同一个 range chips state。 */}
      <KosIngestSection days={days} />
    </div>
  )
}
