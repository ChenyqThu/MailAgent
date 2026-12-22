import { LOOP_STATES } from './mark-states'
import { useSharedMotion } from './motion-env'
import type { AssistantState } from './types'

/** 这个标记现在是不是在循环：查看中、执行中、写稿中在动，其余状态没有循环动画；still 和减少动效时不动。 */
export function useMarkLoop(visual: AssistantState, still: boolean): boolean {
  const { reduced } = useSharedMotion()
  return !still && !reduced && LOOP_STATES.has(visual)
}
