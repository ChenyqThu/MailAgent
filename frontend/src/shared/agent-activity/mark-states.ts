// 助手标记的状态与 BotAvatar 的对应。无 React，无动效。

import { type BotState, turnStageToBotState } from '@shared/bot-avatar/states'

import type { AssistantState } from './types'

/**
 * 八种状态 → BotAvatar 的 state。能对上聊天侧 TurnStage 的走 turnStageToBotState，
 * 与聊天里的形象保持一致；「完成」没有对应阶段，用 happy。
 */
export const ASSISTANT_TO_BOT: Record<AssistantState, BotState> = {
  resting: turnStageToBotState('idle'),
  checking: turnStageToBotState('thinking'),
  running: turnStageToBotState('calling-tool'),
  drafting: turnStageToBotState('writing'),
  waiting: turnStageToBotState('awaiting-approval'),
  done: 'happy',
  stuck: turnStageToBotState('stalled'),
  error: turnStageToBotState('error')
}

/** 哪些状态有环（查看中、执行中、卡住）；其余状态环收起 */
export const RING_STATES: ReadonlySet<AssistantState> = new Set(['checking', 'running', 'stuck'])

/** 参与循环认领的状态：查看中（呼吸）、执行中（转动）、写稿中（摆动）；其余状态按静帧渲染 */
export const LOOP_STATES: ReadonlySet<AssistantState> = new Set(['checking', 'running', 'drafting'])

/** 角标位置（右上）上画什么：等我 = 圆点，完成 = 勾，出错 = 警示三角，写稿中 = 笔 */
export type BadgeKind = 'dot' | 'check' | 'warn' | 'pen'

export const BADGE_OF: Partial<Record<AssistantState, BadgeKind>> = {
  waiting: 'dot',
  done: 'check',
  error: 'warn',
  drafting: 'pen'
}
