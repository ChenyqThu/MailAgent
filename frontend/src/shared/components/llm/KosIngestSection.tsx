// issue #59 R7 —「知识库入库」区（/llm dashboard 底部）。
//
// 数据面 = `mailagent kos stats` 的台账聚合（桌面 IPC kos:stats / 远程 web
// GET /api/kos/stats，两端同一个 src/kos/stats.py）。
//
// 🔴 门控照 DavMailHealthCard 先例：
//   ① 返回类型 `React.ReactElement | null`，gate 封在组件和 useKosIngestStats 里，父组件无条件挂一行；
//   ② 先判「有没有数据」再判 gate —— 门控没到手时不渲染内容，不闪空壳。唯一例外是
//      上一轮已知 gate=active 的机器（换 range 那一下），给占位骨架保住高度；
//   ③ **判据在后端算**，前端只读 `data.gate` 这一个三态值，不自己拼（不去数缺了哪个键）。
//
// 🔴 issue #64：gate 不满足**不再一律隐藏**。原本 `if (!data.enabled) return null` 让
// 每个从 ≤v1.19.0 升上来的 KOS 用户整区凭空消失（v1.19.1 新引入的两个 bulk 凭据键不会
// 随 .env.example 进已有 .env），且零线索。现在分两支：
//   - `flag_off`（用户没开入库，默认关 = 绝大多数机器）→ 仍整区不渲染。给不用 KOS 的人
//     挂一块「未启用」只是噪音。
//   - `missing_credentials`（开关开着但凭据缺）→ **显因**：区块保留，列出缺的键名 + 怎么配。
//     与 v1.16.1 为 issue #54 给 consumer 面做的 gate 显因同款
//     （IntegrationsTab.tsx 的 kosGate.consumerEnabled && !kosGate.configured）。
//
// ⚠️ 有意不用 `useKosGate()` / `kosConfigured`：那判的是 **consumer 面**凭据
// （chat 读 KOS 的 `KOS_OAUTH_CLIENT_*`）。本区是 **producer 面**（入库），真实
// 判据是 `MAILAGENT_KOS_INGEST_ENABLED` + `make_bulk_kos_client()` 读的那三个
// 键。两套凭据独立 —— 用 consumer 判据 gate 这里，会让「chat 能读 KOS 但从没推过」
// 的机器显示一个恒空的监控区，反向也会漏显示。
//
// 🔴 gate 与数据走**同一个** /api/kos/stats 响应，不为 gate 另开 fetch
// （同仓纪律：useLlmModels.ts:52-55 批2 review LOW-7；AccountsTab.tsx:84-86）。
//
// 图表沿用本页既有纪律：手搓 SVG，不引 recharts / d3。

import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'

import type { KosIngestGate } from '@shared/api/types'
import {
  OpsGroup,
  OpsList,
  OpsListRow,
  OpsLoadError,
  OpsSection,
  StatGrid
} from '@shared/components/admin/OpsSection'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import { Sparkline } from '@shared/components/ui/sparkline'
import { Surface } from '@shared/components/ui/Surface'
import i18n from '@shared/i18n'
import { enumLabel } from '@shared/lib/enumLabel'
import { formatRelative } from '@shared/lib/formatRelative'

import { StatCard } from './StatCard'
import { resolveGate, useKosIngestStats } from './useKosIngestStats'

function fmtNumber(n: number): string {
  return n.toLocaleString(i18n?.language || undefined)
}

/** epoch 秒 → 本地时间短串；null / 0 / 非数值 → null（调用侧决定占位文案）。 */
function fmtTs(ts: number | null | undefined): string | null {
  if (ts == null || !Number.isFinite(ts) || ts <= 0) return null
  return new Date(ts * 1000).toLocaleString()
}

/** gate = `missing_credentials` 时替代整个看板的显因块（issue #64）。
 *
 *  缺哪些键**来自后端**（`missing_keys`），前端不去数「哪个 env 没配」—— 判据只有
 *  一份，在 `src/kos/stats.py`。🔴 只渲染键名；键值从来没到过 renderer。 */
function GateMissingNotice({ missingKeys }: { missingKeys: string[] }): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  return (
    <OpsSection section="kos" testId="kos-ingest-section" title={t('kos.ingest.title')}>
      <Surface className="space-y-2 text-aux" data-testid="kos-gate-missing">
        <p className="text-warn">{t('kos.ingest.gateMissing')}</p>
        {missingKeys.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {missingKeys.map((key) => (
              <code
                key={key}
                className="rounded-[var(--r-tag)] bg-ink-3 px-1.5 py-0.5 font-mono text-micro text-ink-fg-1"
              >
                {key}
              </code>
            ))}
          </div>
        )}
        <p className="text-ink-fg-2">{t('kos.ingest.gateMissingHow')}</p>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void navigate({ to: '/settings', search: { tab: 'integrations' } })}
        >
          {t('kos.ingest.gateMissingAction')}
        </Button>
      </Surface>
    </OpsSection>
  )
}

/** 已知这台机器有入库区、但当前 range 的数据还没到手时的占位。
 *  不画标题也不给 `kos-ingest-section` testid —— 它不是「区渲染出来了」。 */
function IngestSkeleton(): React.ReactElement {
  return (
    <div aria-hidden data-testid="kos-ingest-skeleton">
      <StatGrid>
        {['pushed', 'failed', 'skipped', 'dead'].map((key) => (
          <Skeleton key={key} rows={2} width="1/2" />
        ))}
      </StatGrid>
    </div>
  )
}

export function KosIngestSection({ days }: { days: number }): React.ReactElement | null {
  const { t } = useTranslation()
  const { query: statsQ, gate: knownGate } = useKosIngestStats(days)

  // ① 还没有数据（真·冷启 / 取数失败）→ 判据是「这台机器到底有没有这块区」：
  //    - 上一轮已知 active（换 range、5 分钟内重进）→ 在取就给占位骨架保住高度，
  //      取失败就说没读到并给「重新加载」，不能一直停在骨架上；
  //    - 一无所知（首次进入）→ 在取时不渲染：入库默认关 = 绝大多数机器，给它们
  //      先闪一块骨架再抹掉，比什么都不显示更糟。取失败则只给失败说明，
  //      不能无声消失（不知道入库开没开，所以不画区标题）。
  if (!statsQ.data) {
    if (knownGate !== 'active') {
      if (!statsQ.isError) return null
      return (
        <div className="scroll-mt-14" data-testid="kos-ingest-error" data-section="kos">
          <OpsLoadError
            title={t('kos.ingest.statusLoadError')}
            error={statsQ.error}
            retrying={statsQ.isFetching}
            onRetry={() => void statsQ.refetch()}
          />
        </div>
      )
    }
    if (!statsQ.isError) return <IngestSkeleton />
    return (
      <OpsSection section="kos" testId="kos-ingest-error" title={t('kos.ingest.title')}>
        <OpsLoadError
          title={t('kos.ingest.loadError')}
          error={statsQ.error}
          retrying={statsQ.isFetching}
          onRetry={() => void statsQ.refetch()}
        />
      </OpsSection>
    )
  }
  const data = statsQ.data
  // ② 门控三态（解析见 resolveGate）。
  const gate: KosIngestGate = resolveGate(data)
  // ③ 用户没开入库 → 整区一行 DOM 都不渲染（默认关的机器不该多出一块东西）。
  if (gate === 'flag_off') return null
  // ④ 开着但凭据缺 → 显因，不再静默消失（issue #64）。
  if (gate === 'missing_credentials') {
    return <GateMissingNotice missingKeys={data.missing_keys ?? []} />
  }

  const pushed = data.by_status?.['pushed'] ?? 0
  // 🔴 与上面那个窗口计数是**两个量纲**：窗口数会因一次 bulk 滚出窗口而凭空掉一个
  // 量级（看起来像知识库被清空），累计数不会。两个必须并排出现，只给窗口数就是
  // issue #64 里 owner 把 7d 的 1670 读成「知识库总量」的那条路。
  const pushedAll = data.by_status_all?.['pushed'] ?? null
  const failed = data.by_status?.['failed'] ?? 0
  const skipped = data.by_status?.['skipped'] ?? 0
  // dead_count / pending_retry 恒全量（后端 collect_kos_stats 明确不按窗口裁），
  // 与上面三个窗口内计数不同量纲 —— hint 文案里标出来，别让人当成同一口径。
  const dead = data.dead_count ?? 0
  const pending = data.pending_retry ?? 0
  // issue #80 — 台账外的丢失（推送从未发起）。只有非 0 才出现，跟在「待重试」后面。
  const unledgered = data.unledgered_recent ?? 0
  const errorCodes = Object.entries(data.by_error_code ?? {})
  // 错误码是给排查用的，正文按人话归类合并计数；原始分布只进「复制详情」。
  const errorReasons = [
    ...errorCodes
      .reduce((acc, [code, n]) => {
        const label = enumLabel(t, 'admin.kosErrorCode', code, {
          onUnknown: 'generic',
          genericKey: 'admin.kosErrorCode.other'
        }).text
        return acc.set(label, (acc.get(label) ?? 0) + n)
      }, new Map<string, number>())
      .entries()
  ].sort((a, b) => b[1] - a[1])
  const daily = data.daily ?? []
  // 🔴 健康三态判定：null = 从未探测（≠ 异常）/ true = 可达 / false = 不可达。
  //
  // 判据**不能**只写 `data.health == null` —— 上游可能返回「对象存在但 ok 不是
  // boolean」的形状（实测有过 `{status:null, checked_at:null, detail:null,
  // consecutive_failed_rounds:0}` 这种字段全 null 的对象）。那样 `health.ok` 是
  // undefined → falsy → 渲染成「不可达」，于是**刚升级、从未探活过的机器全都会
  // 看到 KOS 异常**。这里按 `typeof === 'boolean'` 收敛：只要拿不到真正的 boolean
  // 就退到「未探测」，宁可少报也不误报。类型上 ok 声明为 boolean，这道 guard 是
  // 有意的运行时防御 —— 不赌上游守约。
  const healthOk = typeof data.health?.ok === 'boolean' ? data.health.ok : null
  const lastSuccess = fmtTs(data.last_success_ts)
  // checked_at 同样可能是 null（上同）→ fmtTs 返 null，相对时间那段不渲染。
  const healthCheckedAt = fmtTs(data.health?.checked_at)
  // detail 是后端的契约外附加字段（探活失败原因）。不可达时它才是有用信息，
  // 挂在 tooltip 上：绝对时间 + 失败原因，不占行内空间。可选链 —— 可能整个字段不在。
  const healthTitle =
    [healthCheckedAt, data.health?.detail].filter((s) => s != null && s !== '').join(' · ') ||
    undefined
  // schema_stale = 装了新版但后端还没重启跑迁移的窗口：其余数字都是真的，
  // 只有 by_error_code 取不到 —— 此时说「窗口内无失败」是撒谎。
  const errorCodesUnavailable = data._source === 'schema_stale'

  return (
    <OpsSection
      section="kos"
      testId="kos-ingest-section"
      title={t('kos.ingest.title')}
      // 🔴「最近成功」放在标题行：它是唯一能证明「入库还在跑」的信号。没有记录时给「暂无记录」
      // 而不是渲染一个假装新鲜的时间戳；有记录时给「多久以前」（绝对时间进 tooltip）—— 只给
      // 绝对时间容易被扫读成刚推过，而这个值可能是很久以前的一次成功。
      meta={
        <span className="inline-flex items-center gap-1.5" data-testid="kos-last-success">
          <span>{t('kos.ingest.lastSuccess')}</span>
          {lastSuccess == null ? (
            <span>{t('kos.ingest.lastSuccessNone')}</span>
          ) : (
            <span className="tabular-nums" title={lastSuccess}>
              {formatRelative(data.last_success_ts, t)}
            </span>
          )}
        </span>
      }
    >
      <StatGrid>
        {/* 窗口数 + 累计数并排：单给窗口数会被读成「知识库总量」，而它会在一次 bulk
            滚出窗口时凭空掉一个量级（issue #64 B1）。 */}
        <StatCard
          label={t('kos.ingest.pushed')}
          value={pushed}
          hint={
            pushedAll == null
              ? t('llm.days', { n: data.days })
              : `${t('llm.days', { n: data.days })} · ${t('kos.ingest.cumulative', {
                  n: fmtNumber(pushedAll)
                })}`
          }
        />
        <StatCard
          label={t('kos.ingest.failed')}
          value={failed}
          hint={
            unledgered > 0 ? (
              <span data-testid="kos-unledgered">
                {t('kos.ingest.pendingRetry', { n: pending })} ·{' '}
                {t('kos.ingest.unledgered', { n: unledgered })}
              </span>
            ) : (
              t('kos.ingest.pendingRetry', { n: pending })
            )
          }
        />
        <StatCard
          label={t('kos.ingest.skipped')}
          value={skipped}
          hint={t('kos.ingest.skippedHint')}
        />
        {/* dead = 自动重试已放弃、需人工介入 —— 不能和普通计数长一样。 */}
        <StatCard
          label={t('kos.ingest.dead')}
          value={dead}
          tone={dead > 0 ? 'warn' : 'default'}
          hint={
            dead > 0 ? (
              <span className="text-warn" data-testid="kos-dead-warning">
                {t('kos.ingest.deadHint')}
              </span>
            ) : (
              t('kos.ingest.deadNone')
            )
          }
        />
      </StatGrid>

      <div className="grid grid-cols-1 gap-x-10 gap-y-5 pt-2 lg:grid-cols-2">
        <OpsGroup title={t('kos.ingest.errorDist')}>
          {errorCodes.length === 0 ? (
            <p className="text-body text-ink-fg-2">
              {errorCodesUnavailable ? t('kos.ingest.errorUnavailable') : t('kos.ingest.errorNone')}
            </p>
          ) : (
            <>
              <OpsList>
                {errorReasons.map(([label, n]) => (
                  <OpsListRow key={label} label={label}>
                    {fmtNumber(n)}
                  </OpsListRow>
                ))}
              </OpsList>
              <div className="-ml-2.5">
                <CopyDetailsButton
                  details={errorCodes.map(([code, n]) => `${code}: ${n}`).join('\n')}
                />
              </div>
            </>
          )}
        </OpsGroup>

        <div className="space-y-5">
          <OpsGroup title={t('kos.ingest.trend')}>
            <Sparkline points={daily.map((d) => d.pushed)} className="text-ink-fg-2" width={220} />
          </OpsGroup>
          {/* 🔴 两点都不是实时状态：① health === null = 从未探测（中性色，不是异常）；
              ② 后端无积压时不探活，所以非 null 的 health 也可能是很旧的快照。故标题用
              「上次检查」而非「健康状态」，值里带相对时间 —— 「可达 · 3d 前」一眼能看出
              这是历史快照，「可达 · 2026-07-22 14:03」则会被当成刚测过。 */}
          <OpsList>
            <OpsListRow label={t('kos.ingest.healthLastCheck')}>
              {healthOk == null ? (
                <span className="text-ink-fg-2">{t('kos.ingest.healthUnknown')}</span>
              ) : (
                <span title={healthTitle}>
                  <span className={healthOk ? undefined : 'text-fail'}>
                    {healthOk ? t('kos.ingest.healthOk') : t('kos.ingest.healthDown')}
                  </span>
                  {healthCheckedAt != null && (
                    <span className="text-ink-fg-2">
                      {` · ${formatRelative(data.health?.checked_at, t)}`}
                    </span>
                  )}
                </span>
              )}
            </OpsListRow>
          </OpsList>
        </div>
      </div>
    </OpsSection>
  )
}
