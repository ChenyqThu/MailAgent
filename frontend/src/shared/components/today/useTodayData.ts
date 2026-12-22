// 运行和派发的取数层，供「正在做」和「已替你做的」。上面一层是 `useTodaySections`，它接上另外几节自己的源。
// 四类待办（提案、提醒、等回答的派发、等批准的运行）都由「需要我」的牌堆读决策读模型，
// 这里不再读待审提案和关注信号。
//
// 三条读端点，复用**既有 query key 族**，不新造实时通道：
//   · `qk.agentRuns.list(null, 100)`（`GET /api/agent-runs`）：`agent.run.changed` 已失效
//     整个 `qk.agentRuns.all()` 前缀。
//   · `qk.matters.itemDispatches()` 前缀下的两条（`GET /api/matters/item-dispatches`）：
//     服务端缺省态那条取挂了的派发，`runningItemDispatchesKey()` 那条取排队中 / 执行中的。
//     `matter.item.dispatch.changed` 定向失效整个前缀；写侧另有 `refreshMatter()` 显式列了它。
// 都走既有 hook / 既有 key，改任何一条的实时性都在原处改，不在这里第二次写判据。
//
// 🔴 `state` 由后端 `derive_agent_run_state` 派生，前端恒不自行推导 —— 这一层只把响应
// 铺成统一行模型（`todayGroups`），不解读 outcome / approvalState。

import { useMemo } from 'react'
import { useTodayClock } from './useTodayClock'
import { useQuery, type QueryKey } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { useReportConfig } from '@shared/components/agents/hooks'
import {
  useLiveItemDispatches,
  useMattersEnabled,
  useRunningItemDispatches
} from '@shared/components/matters/hooks'
import { useMailApi } from '@shared/hooks/useMailApi'
import { qk } from '@shared/lib/queryKeys'
import { isJobRunItem } from '@shared/lib/agentRunItems'

import { buildTodayItems, groupTodayItems, localDayWindow, type TodayGroup } from './todayGroups'

/** 一次拉多少条 run。100 = 后端 `list_agent_runs` 的 limit 上限。 */
const TODAY_RUN_LIMIT = 100

/** 今日页那份运行列表的缓存键。 */
export function todayRunsKey(): QueryKey {
  return qk.agentRuns.list(null, TODAY_RUN_LIMIT)
}

/** ISO → 「M/D HH:MM」（按应用语言）。认不出的 ISO 返空串（调用方按缺席处理，不渲染 Invalid Date）。 */
function formatFiredAt(iso: string, locale: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString(locale, {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

export interface TodayData {
  groups: TodayGroup[]
  /** 几条源里还有没落地的（首屏骨架判据）。 */
  isPending: boolean
  /** 派发那两条里有读失败的。 */
  isError: boolean
  /** 运行记录那条读失败。 */
  runsError: boolean
  /** 全屏统一的「此刻」基准（相对时间和日界共用一份）。 */
  nowMs: number
  /** 本地日界（`[今天 00:00, 明天 00:00)`）。 */
  day: { startMs: number; endMs: number }
  /** 只重拉读失败的那几条。 */
  reloadFailed(): void
}

export function useTodayData(): TodayData {
  const { t, i18n } = useTranslation()
  const locale = i18n.language
  const api = useMailApi()
  const mattersEnabled = useMattersEnabled()

  const runs = useQuery({
    queryKey: todayRunsKey(),
    queryFn: () => api.report.listRuns({ limit: TODAY_RUN_LIMIT }),
    // 实时性靠 `agent.run.changed` SSE 失效（useEventBridge），短 staleTime 只是断线兜底。
    refetchInterval: 90_000,
    refetchOnWindowFocus: 'always',
    staleTime: 4_000
  })
  // 跨事项的行动项派发：挂了的走服务端缺省态那条，排队中 / 执行中的走侧栏圆点那条。
  // 同样挂事项总闸。
  const dispatches = useLiveItemDispatches(mattersEnabled)
  const running = useRunningItemDispatches(mattersEnabled)
  // agent 显示名：run 投影里只有 agentId（`agentTitle` 是单条端点才有的）。这是既有共享
  // 缓存（Agents 区已在用），不是新查询。
  const { agents, isLoading: agentsLoading, isError: agentsFailed } = useReportConfig()

  const agentTitles = useMemo(
    () =>
      agentsLoading || agentsFailed
        ? null
        : new Map(agents.map((agent) => [agent.id, agent.title])),
    [agents, agentsLoading, agentsFailed]
  )

  // 日界和相对时间随墙上时钟走，不依赖任何一次网络请求成功。
  const nowMs = useTodayClock()
  const { startMs, endMs } = localDayWindow(nowMs)
  const day = useMemo(() => ({ startMs, endMs }), [startMs, endMs])

  const groups = useMemo(
    () =>
      groupTodayItems(
        buildTodayItems(
          {
            // 08-31 — 聚合里现在还有 agent_run_log 行（报告 / 画像 / 项目周报的过程台账）。
            // 今日页的判据（触发方式 / 日界 / 审批）都建在 async_jobs run 行上，这里只
            // 取那一档；run_log 要不要进今日是独立一题，不在本批顺手扩。
            runs: (runs.data?.items ?? []).filter(isJobRunItem),
            // 两条读面的态集合不相交；按 id 去重只防两次响应之间态刚好推进。
            dispatches: [
              ...new Map(
                [...(dispatches.data?.items ?? []), ...(running.data?.items ?? [])].map(
                  (dispatch) => [dispatch.id, dispatch] as const
                )
              ).values()
            ]
          },
          {
            t,
            agentTitles,
            formatDateTime: (iso) => formatFiredAt(iso, locale)
          }
        ),
        startMs
      ),
    [runs.data, dispatches.data, running.data, agentTitles, startMs, t, locale]
  )

  return {
    groups,
    isPending:
      runs.isPending || agentsLoading || (mattersEnabled && (dispatches.isPending || running.isPending)),
    isError: mattersEnabled && (dispatches.isError || running.isError),
    runsError: runs.isError,
    nowMs,
    day,
    reloadFailed: () => {
      for (const query of [runs, dispatches, running]) {
        if (query.isError) void query.refetch()
      }
    }
  }
}
