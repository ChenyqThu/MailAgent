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

/** 哪些状态画环：执行中是缺一段的实线环，卡住是虚线环。尺寸太小或头像是图片时改用角标 */
export const RING_STATES: ReadonlySet<AssistantState> = new Set(['running', 'stuck'])

/** 参与循环认领的状态：查看中（三个点依次变淡）、执行中（转动）、写稿中（摆动）；其余状态按静帧渲染 */
export const LOOP_STATES: ReadonlySet<AssistantState> = new Set(['checking', 'running', 'drafting'])
