import { deriveAssistantState } from '@shared/agent-activity'
import type { AssistantState } from '@shared/agent-activity'
import type { MatterItemDispatch } from '@shared/api/types/matter'

import type { MatterRunStepsEntry } from '../steps/runSteps'

/**
 * 行动项行上助手标记的状态（阶段 1B 契约 7.2）。有这一轮的步骤快照时按快照取；
 * 等回答的派发在快照里是「跑完了」，但此刻在等我，所以以派发为准。没有快照时按派发状态。
 */
export function taskMarkState(
  dispatch: MatterItemDispatch,
  entry: MatterRunStepsEntry | undefined
): AssistantState {
  if (dispatch.state === 'awaiting_input') return 'waiting'
  if (entry && entry.dispatchId === dispatch.id) return deriveAssistantState(entry.run).state
  switch (dispatch.state) {
    case 'running':
      return 'running'
    case 'failed':
      return 'error'
    case 'canceled':
      return 'stuck'
    default:
      return 'resting'
  }
}
