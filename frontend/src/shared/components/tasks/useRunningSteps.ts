// 正在做的任务各自走到哪一步。只读有任务在排队或在做的那几件事项，之后由事件直接写进同一份缓存。

import { useMemo } from 'react'
import { useQueries } from '@tanstack/react-query'

import type { MatterTask } from '@shared/api/matters'
import i18n from '@shared/i18n'

import {
  fetchMatterRunSteps,
  matterRunStepsKey,
  type MatterRunStepsEntry
} from '../matters/steps/runSteps'

export function useRunningSteps(
  tasks: readonly MatterTask[],
  enabled: boolean
): ReadonlyMap<number, MatterRunStepsEntry> {
  const matterIds = [
    ...new Set(
      tasks.flatMap(({ latest_dispatch: latest, matter_public_id: id }) =>
        latest?.state === 'running' || latest?.state === 'queued' ? [id] : []
      )
    )
  ]
  const entries = useQueries({
    // query-optional: 读不到就不写到了哪一步，行上仍有「助手在做」
    queries: matterIds.map((publicId) => ({
      queryKey: matterRunStepsKey(publicId),
      queryFn: () => fetchMatterRunSteps(publicId, i18n.t),
      staleTime: 30_000,
      enabled
    })),
    combine: flatten
  })
  return useMemo(() => new Map(entries.map((entry) => [entry.dispatchId, entry])), [entries])
}

function flatten(results: { data?: MatterRunStepsEntry[] }[]): MatterRunStepsEntry[] {
  return results.flatMap(({ data }) => data ?? [])
}
