// 例外面的取数层（L4 批次 2 设计 §4.1）。P4c 起它是**五节里三节**（decide / due / out）
// 的取数层 —— 上面一层是 `useTodaySections`，它在这份分组结果之上再拆 due、并接上另外
// 两节（meet / reply）自己的源。本文件的四条源与实时性纪律不变。
//
// 四条读端点，复用**既有 query key 族**（前三条是批次 2 就在的，第四条是批次 3 新增的
// 跨事项聚合）—— 例外面因此不新造实时通道，只在 `useEventBridge` 挂一条定向失效：
//   · `qk.agentRuns.list(null, 100)`（`GET /api/agent-runs`）：`agent.run.changed` 已失效
//     整个 `qk.agentRuns.all()` 前缀。
//   · `qk.matters.pendingUpdates()`（`GET /api/matters/updates?review_status=pending`）：
//     `matter.changed` → `refreshMatter()` 的清单里显式列了它（它跨事项，没有前缀能覆盖）。
//   · `globalAttentionKey()`（`GET /api/matters/attention?state=open`）：`matter.attention` /
//     `matter.notify` 两支都定向失效它。
//   · `qk.matters.itemDispatches()`（`GET /api/matters/item-dispatches`，L4 批次 3 第四源）：
//     `matter.item.dispatch.changed` 定向失效它；写侧另有 `refreshMatter()` 显式列了它
//     （同 pendingUpdates：跨事项、没有前缀能覆盖）。
// 四条都走既有 hook / 既有 key，改任何一条的实时性都在原处改，不在这里第二次写判据。
//
// 🔴 `state` 由后端 `derive_agent_run_state` 派生，前端恒不自行推导 —— 这一层只把三份响应
// 铺成统一行模型（`todayGroups`），不解读 outcome / approvalState。

import { useMemo } from 'react'
import { useTodayClock } from './useTodayClock'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { useReportConfig } from '@shared/components/agents/hooks'
import {
  matterLiveListOptions,
  useGlobalAttention,
  useLiveItemDispatches,
  useMattersApi,
  useMattersEnabled,
  usePendingMatterUpdates
} from '@shared/components/matters/hooks'
import { useMailApi } from '@shared/hooks/useMailApi'
import { qk } from '@shared/lib/queryKeys'
import { isJobRunItem } from '@shared/lib/agentRunItems'

import { buildTodayItems, groupTodayItems, type TodayGroup } from './todayGroups'

/** 一屏拉多少条 run。100 = 后端 `list_agent_runs` 的 limit 上限；「最近结果」组另有 24h 窗
 *  与 20 条封顶，所以再多拉也不会显示更多。 */
const TODAY_RUN_LIMIT = 100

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
  /** 四条源里还有没落地的（首屏骨架判据）。 */
  isPending: boolean
  /** 事项三条里有读失败的。 */
  isError: boolean
  /** 运行记录那条读失败。 */
  runsError: boolean
  /** 全屏统一的「此刻」基准（相对时间 + 24h 窗共用一份）。 */
  nowMs: number
  /** 决策 / triage 之后把 run 那条拉回来（事项两条各自的 mutation 已带失效）。 */
  refreshRuns(): void
  /** 只重拉四条里读失败的那几条。 */
  reloadFailed(): void
}

export function useTodayData(): TodayData {
  const { t, i18n } = useTranslation()
  const locale = i18n.language
  const api = useMailApi()
  const queryClient = useQueryClient()
  const mattersEnabled = useMattersEnabled()

  const runs = useQuery({
    queryKey: qk.agentRuns.list(null, TODAY_RUN_LIMIT),
    queryFn: () => api.report.listRuns({ limit: TODAY_RUN_LIMIT }),
    // 实时性靠 `agent.run.changed` SSE 失效（useEventBridge），短 staleTime 只是断线兜底。
    refetchInterval: 90_000,
    refetchOnWindowFocus: 'always',
    staleTime: 4_000
  })
  const proposals = usePendingMatterUpdates(mattersEnabled)
  const signals = useGlobalAttention(mattersEnabled)
  // L4 批次 3 第四源：跨事项的行动项派发（等我回答 / 挂了）。同样挂事项总闸。
  const dispatches = useLiveItemDispatches(mattersEnabled)
  // agent 显示名：run 投影里只有 agentId（`agentTitle` 是单条端点才有的）。这是既有共享
  // 缓存（Agents 区已在用），不是第四条新查询。
  const { agents } = useReportConfig()
  // 提案行要写明属于哪件事项：标题取自事项工作台的主列表缓存（启动时已预热，同一份数据）。
  const matterList = useInfiniteQuery({
    ...matterLiveListOptions(useMattersApi()),
    enabled: mattersEnabled
  })
  const matterTitles = useMemo(
    () =>
      new Map(
        (matterList.data?.pages ?? []).flatMap((page) =>
          page.items.map((matter) => [matter.public_id, matter.title] as const)
        )
      ),
    [matterList.data]
  )

  const agentTitles = useMemo(
    () => new Map(agents.map((agent) => [agent.id, agent.title])),
    [agents]
  )

  // 日界和相对时间随墙上时钟走，不依赖任何一次网络请求成功。
  const nowMs = useTodayClock()

  const groups = useMemo(
    () =>
      groupTodayItems(
        buildTodayItems(
          {
            // 08-31 — 聚合里现在还有 agent_run_log 行（报告 / 画像 / 项目周报的过程台账）。
            // 今日页的四源判据（triage / 24h 窗 / 审批）都建在 async_jobs run 行上，这里只
            // 取那一档；run_log 要不要进今日是独立一题，不在本批顺手扩。
            runs: (runs.data?.items ?? []).filter(isJobRunItem),
            proposals: proposals.data?.items ?? [],
            signals: signals.data?.items ?? [],
            dispatches: dispatches.data?.items ?? []
          },
          {
            t,
            agentTitles,
            matterTitles,
            formatDateTime: (iso) => formatFiredAt(iso, locale)
          }
        ),
        nowMs
      ),
    [
      runs.data,
      proposals.data,
      signals.data,
      dispatches.data,
      agentTitles,
      matterTitles,
      nowMs,
      t,
      locale
    ]
  )

  return {
    groups,
    isPending:
      runs.isPending ||
      (mattersEnabled && (proposals.isPending || signals.isPending || dispatches.isPending)),
    isError: mattersEnabled && (proposals.isError || signals.isError || dispatches.isError),
    runsError: runs.isError,
    nowMs,
    refreshRuns: () => {
      void queryClient.invalidateQueries({ queryKey: qk.agentRuns.all() })
    },
    reloadFailed: () => {
      for (const query of [runs, proposals, signals, dispatches]) {
        if (query.isError) void query.refetch()
      }
    }
  }
}
