// 「这个 Agent 现在是不是正在生成」的唯一判断：报告页、轻窗、设置页、⌘K 共用，避免重复生成。
// 两个来源合起来看：本窗口发出、还没回来的运行请求（挂在 mutation 缓存里，切走页面也还在），
// 和后端报告行的 generating 状态（定时任务或别的窗口触发的）。

import {
  useMutationState,
  useQuery,
  type QueryClient,
  type UseQueryResult
} from '@tanstack/react-query'

import type { MailApi, ReportAgentConfig, ReportCadence, ReportListItem } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useNowTick } from '@shared/hooks/useNowTick'
import { qk } from '@shared/lib/queryKeys'

/** `useRunNow` 的 mutationKey。 */
export const RUN_NOW_KEY = ['report', 'run-now'] as const

/** 生成中的报告多久重拉一次。 */
export const GENERATING_POLL_MS = 5_000

/** 超过这么久还没写完，后端判为生成途中退出（reports/store.py reclaim_stale_generating）。没有
 *  启用任何报告 Agent 时后端不做这个回收，所以前端也按同一个界限判断，否则会一直转圈。 */
const STALE_GENERATING_MS = 15 * 60_000

type RunVariables = { agentId: string }

export function isReportGenerating(
  report: Pick<ReportListItem, 'status' | 'created_at'> | null | undefined,
  now = Date.now()
): boolean {
  if (report?.status !== 'generating') return false
  return report.created_at == null || now - report.created_at * 1000 < STALE_GENERATING_MS
}

export async function fetchLatestReport(
  api: MailApi,
  agentId: string
): Promise<ReportListItem | null> {
  const { items } = await api.report.list({ agentId, limit: 1 })
  return items[0] ?? null
}

export function useLatestReportQuery(
  agentId: string,
  enabled = true
): UseQueryResult<ReportListItem | null> {
  const api = useMailApi()
  return useQuery({
    queryKey: qk.report.latest(agentId),
    queryFn: () => fetchLatestReport(api, agentId),
    refetchInterval: (q) => (isReportGenerating(q.state.data) ? GENERATING_POLL_MS : false),
    enabled
  })
}

/** 本窗口有没有还没回来的运行请求。点击那一刻用；渲染时用 `useAgentRunning`。 */
export function isRunPending(qc: QueryClient, agentId: string): boolean {
  return qc
    .getMutationCache()
    .findAll({ mutationKey: RUN_NOW_KEY, status: 'pending' })
    .some((m) => (m.state.variables as RunVariables).agentId === agentId)
}

/** 这个 Agent 是不是正在运行。报告类还看最新一份报告的状态；自定义 Agent 入队即返回，只看请求。 */
export function useAgentRunning(agent: Pick<ReportAgentConfig, 'id' | 'type'> | null): boolean {
  const now = useNowTick()
  // select 只取 id、比较放在渲染里：agent 换了不会触发 mutation 缓存事件，写进 filters 会读到旧结果。
  const running = useMutationState({
    filters: { mutationKey: RUN_NOW_KEY, status: 'pending' },
    select: (m) => (m.state.variables as RunVariables).agentId
  })
  const isReport = agent?.type === 'report'
  const latest = useLatestReportQuery(agent?.id ?? '', isReport)
  if (agent === null) return false
  return running.includes(agent.id) || (isReport && isReportGenerating(latest.data, now))
}

/** 现在运行的话会写成哪一天的报告（YYYY-MM-DD），同 reports/worker.py 的 _daily_window 和
 *  _period_bounds：日报是今天（自然日模式是昨天），周报是 7 天前，月报是上月 1 日。 */
export function currentIssueDate(
  cadence: ReportCadence,
  cfg: Pick<ReportAgentConfig, 'trigger_mode' | 'timezone'> | null,
  now: number
): string {
  const day = localDay(now, cfg?.timezone || undefined)
  if (cadence === 'weekly') day.setUTCDate(day.getUTCDate() - 7)
  else if (cadence === 'monthly') day.setUTCMonth(day.getUTCMonth() - 1, 1)
  else if (cfg?.trigger_mode === 'natural_day') day.setUTCDate(day.getUTCDate() - 1)
  return day.toISOString().slice(0, 10)
}

/** 某时区的当天日期，放在 UTC 零点上，加减天数不受夏令时影响。时区不认识时按本机算。 */
function localDay(now: number, timeZone: string | undefined): Date {
  const iso = (tz: string | undefined): string =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).format(now)
  try {
    return new Date(`${iso(timeZone)}T00:00:00Z`)
  } catch {
    return new Date(`${iso(undefined)}T00:00:00Z`)
  }
}
