// 助手标记在原型里的状态列表和中文文案（图例、演练、配套文案用）。标记本体是产品的共享组件
// @shared/agent-activity 的 AssistantMark；这里只放原型自己的展示数据。

import type { AssistantState } from '@shared/agent-activity'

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
