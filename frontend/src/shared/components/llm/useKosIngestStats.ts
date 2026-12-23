// 知识库入库的统计，以及「这台机器有没有开入库」。小节和 AI 用量页顶部的「更新于」「刷新」共用。

import {
  keepPreviousData,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult
} from '@tanstack/react-query'

import type { KosIngestGate, KosStatsData } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { qk } from '@shared/lib/queryKeys'

/** 三态门控的唯一解析处。后端不守约（`gate` 字段缺席）时退回 `enabled` 的老语义 ——
 *  宁可少说也不误报（同 KosIngestSection 里 healthOk 的 typeof guard 纪律）。 */
export function resolveGate(data: KosStatsData): KosIngestGate {
  return data.gate ?? (data.enabled ? 'active' : 'flag_off')
}

/** 这台机器**上一轮**（任意 range）拿到的 gate，直接读缓存不发请求。
 *
 *  两个用途（task 08-20-perf-dashboards）：
 *   - `flag_off` → 换 range / 重挂载都不再发请求、不再轮询。入库默认关 = 绝大多数
 *     机器，它们此前每 60s 白烧一次取数，而整区一行 DOM 都不渲染。
 *   - `active`  → 冷启那一下渲染占位骨架而不是整区消失（KosIngestSection §① 的判据）。 */
function cachedGate(qc: QueryClient): KosIngestGate | null {
  for (const [, data] of qc.getQueriesData<KosStatsData>({ queryKey: qk.kos.stats() })) {
    if (data) return resolveGate(data)
  }
  return null
}

export function useKosIngestStats(days: number): {
  query: UseQueryResult<KosStatsData, Error>
  /** 任意时间范围最近一次读到的 gate，还没读到过是 null。 */
  gate: KosIngestGate | null
} {
  const mailApi = useMailApi()
  const qc = useQueryClient()
  // 已知这台机器没开入库 → 连请求都不发（enabled=false 会让新 range 的 key 保持无
  // 数据，小节照旧整块不渲染）。第一轮响应回来后 useQuery 的订阅会触发重渲染，
  // 这里就读得到缓存里的 gate 了。
  const ingestOff = cachedGate(qc) === 'flag_off'
  const query = useQuery({
    queryKey: qk.kos.statsDays(days),
    queryFn: () => mailApi.kos.stats(days),
    staleTime: 30_000,
    enabled: !ingestOff,
    refetchInterval: ingestOff ? false : 60_000,
    // 换 range 时留旧数据 + 后台刷新，整区不再卸载重来（同 LlmDashboardPage）。
    placeholderData: keepPreviousData
  })
  return { query, gate: cachedGate(qc) }
}
