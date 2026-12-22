// 清单行右边的两个标记：助手正在做这件事，和这件事里有几件等着用户决定。

import { useMemo } from 'react'

import { useDecisionQueue } from '@shared/decisions/useDecisionQueue'

import { useRunningItemDispatches } from './hooks'

export interface MatterMark {
  working: boolean
  needs: number
}

export type MatterMarks = ReadonlyMap<string, MatterMark>

/** 和「今天」页、外壳上的助手标记同一个查询键，共用缓存。 */
const ALL_DECISIONS = {}

/** 还没读到、读失败或功能关着时返回 undefined：清单退回按提案和关注信号数，不说成「没有」。 */
export function useMatterMarks(enabled: boolean): MatterMarks | undefined {
  const { data } = useDecisionQueue(ALL_DECISIONS)
  // query-optional: 只决定行上画不画「助手在做」
  const running = useRunningItemDispatches(enabled).data
  return useMemo(() => {
    if (!data || data.disabled) return undefined
    const marks = new Map<string, MatterMark>()
    const add = (id: string, patch: (mark: MatterMark) => MatterMark): void => {
      marks.set(id, patch(marks.get(id) ?? { working: false, needs: 0 }))
    }
    for (const decision of data.items) {
      if (decision.bucket !== 'waiting' || !decision.matter) continue
      add(decision.matter.public_id, (mark) => ({ ...mark, needs: mark.needs + 1 }))
    }
    for (const dispatch of running?.items ?? []) {
      if (!dispatch.matter_public_id) continue
      add(dispatch.matter_public_id, (mark) => ({ ...mark, working: true }))
    }
    return marks
  }, [data, running])
}
