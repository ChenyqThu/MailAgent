// 助手标记的状态表。无 React，无动效。

import type { TurnStage } from '@shared/assistant/runtime/useTurnStage'

import type { AssistantState } from './types'

const TURN_STAGE_TO_ASSISTANT: Record<TurnStage, AssistantState> = {
  idle: 'resting',
  connecting: 'checking',
  thinking: 'checking',
  'calling-tool': 'running',
  writing: 'drafting',
  'awaiting-approval': 'waiting',
  stalled: 'stuck',
  error: 'error'
}

/**
 * 聊天的回合阶段 → 助手状态（契约 2.6）。回合没有「完成」这个阶段：
 * 真完成时由调用方（TurnPresence 的庆祝）自己给 done。
 */
export function turnStageToAssistantState(stage: TurnStage): AssistantState {
  return TURN_STAGE_TO_ASSISTANT[stage]
}

/** 参与循环认领的状态。其余状态没有循环动画 */
export const LOOP_STATES: ReadonlySet<AssistantState> = new Set(['checking', 'running', 'drafting'])
