// 助手标记的状态、文案和与 BotAvatar 的对应。无 React，无动效。

import { type BotState, turnStageToBotState } from '@shared/bot-avatar/states'

/** spec §8.2 的八种状态 */
export type AssistantState =
  | 'resting' // 休息：没有运行，没有待决
  | 'checking' // 查看中：简报、查看、分诊在跑
  | 'running' // 执行中：有步骤在跑
  | 'drafting' // 写稿中：在生成草稿或总结
  | 'waiting' // 等我：有未答的决策卡
  | 'done' // 完成：刚完成一个任务
  | 'stuck' // 卡住：步骤超时没有进展
  | 'error' // 出错：运行失败

export const ASSISTANT_STATES: readonly AssistantState[] = [
  'resting',
  'checking',
  'running',
  'drafting',
  'waiting',
  'done',
  'stuck',
  'error'
]

/** 状态的中文名（给图例、调试面板用；不是配套文案） */
export const ASSISTANT_STATE_NAME: Record<AssistantState, string> = {
  resting: '休息',
  checking: '查看中',
  running: '执行中',
  drafting: '写稿中',
  waiting: '等我',
  done: '完成',
  stuck: '卡住',
  error: '出错'
}

export type AssistantMarkSize = 16 | 22 | 32 | 48

/**
 * 状态 → 默认配套文案（spec §8.2 表的「配套文案」一列）。
 * - resting 没有文案（null）。
 * - running、done、error 的文案本来就由场景决定（当前步骤的工作说明、产出数量、失败原因），
 *   这里给的是没有更具体信息时的兜底句；调用方有更具体的就自己传 label。
 */
export const ASSISTANT_STATE_LABEL: Record<AssistantState, string | null> = {
  resting: null,
  checking: '正在查看邮件和消息',
  running: '正在处理当前步骤',
  drafting: '正在写草稿',
  waiting: '有事需要我',
  done: '已完成',
  stuck: '这一步比预期久',
  error: '这次运行没有完成'
}

/**
 * 取某个状态的默认文案。waiting 带数量时写成「2 件事需要我」。
 * `detail` 是更具体的说明（当前步骤、「3 份产出」、失败原因），给了就优先用：
 * done 写成「已完成 · 3 份产出」，running、error 直接用 detail。
 */
export function assistantLabel(
  state: AssistantState,
  opts: { count?: number; detail?: string } = {}
): string | undefined {
  const { count, detail } = opts
  if (state === 'waiting' && count !== undefined && count > 0) return `${count} 件事需要我`
  if (state === 'done' && detail) return `已完成 · ${detail}`
  if ((state === 'running' || state === 'error') && detail) return detail
  return ASSISTANT_STATE_LABEL[state] ?? undefined
}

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

/** 角标位置（右上）上画什么：等我 = 圆点，完成 = 勾，出错 = 警示三角，写稿中 = 笔 */
export type BadgeKind = 'dot' | 'check' | 'warn' | 'pen'

export const BADGE_OF: Partial<Record<AssistantState, BadgeKind>> = {
  waiting: 'dot',
  done: 'check',
  error: 'warn',
  drafting: 'pen'
}
