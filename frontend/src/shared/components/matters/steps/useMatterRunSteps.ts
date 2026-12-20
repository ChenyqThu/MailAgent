// 事项页「助手正在做」的步骤快照。实时性靠 SSE `matter.run.step` 写缓存和
// `matter.item.dispatch.changed` 失效（hooks/useEventBridge.ts），不轮询。

import { useQuery, type UseQueryResult } from '@tanstack/react-query'

import i18n from '@shared/i18n'

import { fetchMatterRunSteps, matterRunStepsKey, type MatterRunStepsEntry } from './runSteps'

const STALE_TIME_MS = 30_000

export function useMatterRunSteps(
  publicId: string,
  enabled = true
): UseQueryResult<MatterRunStepsEntry[]> {
  return useQuery({
    queryKey: matterRunStepsKey(publicId),
    enabled,
    // 标题按取数时的界面语言生成，切换语言后等下一次重取才换（契约 6.6）
    queryFn: () => fetchMatterRunSteps(publicId, i18n.t),
    staleTime: STALE_TIME_MS
  })
}
