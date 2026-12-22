import { useId } from 'react'

import { useMarkLoopClaim } from './claims'
import { LOOP_STATES } from './mark-states'
import { useSharedMotion } from './motion-env'
import type { AssistantState } from './types'

/**
 * 循环认领（契约 2.4）：返回这个标记现在是不是在循环。
 * 只有画出来的状态是查看中、执行中、写稿中才认领：休息、等我、完成、卡住、出错没有循环动画，
 * 不能让它们从正在动的标记手里把循环抢走。从别的状态进入这三个状态时认领时刻刷新。
 */
export function useMarkLoop(visual: AssistantState, still: boolean): boolean {
  const m = useSharedMotion()
  const claimKey = useId()
  const manual = m.markLoop === 'manual'
  const wantsLoop = !still && !m.reduced && LOOP_STATES.has(visual)
  const claimed = useMarkLoopClaim(claimKey, !manual && wantsLoop)
  return manual ? wantsLoop : claimed
}
