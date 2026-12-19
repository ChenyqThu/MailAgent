// 「助手正在做」与任务视图用的任务，覆盖生命线的全部八种状态（spec §6.3 的表）。

import type { AssistantTask, TaskStatus } from './types'

export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  suggested: '建议',
  later: '稍后',
  running: '进行中',
  'needs-me': '需要我',
  'waiting-others': '等待他人',
  blocked: '受阻或暂停',
  review: '待审阅',
  resolved: '已解决'
}

export const TASKS: readonly AssistantTask[] = [
  {
    id: 't-review-prep',
    title: '准备周四的方案评审',
    matterId: 'm-q-review',
    owner: 'assistant',
    status: 'running',
    line: '正在读 Notion 上的方案',
    mark: 'running',
    step: { index: 2, total: 5 },
    minutesAgo: 1
  },
  {
    id: 't-quote-compare',
    title: '整理北辰电子的三版报价对比',
    matterId: 'm-store-net',
    owner: 'assistant',
    status: 'suggested',
    line: '助手建议 · 来自 Teams 消息',
    mark: 'resting',
    decisionId: 'dc-start-quote',
    minutesAgo: 25
  },
  {
    id: 't-reply-lin',
    title: '回复林若溪的采购细节',
    matterId: 'm-store-net',
    owner: 'assistant',
    status: 'needs-me',
    line: '按草稿回复林若溪吗',
    mark: 'waiting',
    decisionId: 'dc-reply-lin',
    minutesAgo: 11 * 60 + 20
  },
  {
    id: 't-agenda-draft',
    title: '起草评审会后的纪要模板',
    matterId: 'm-q-review',
    owner: 'assistant',
    status: 'running',
    line: '正在写草稿',
    mark: 'drafting',
    step: { index: 1, total: 2 },
    minutesAgo: 3
  },
  {
    id: 't-wait-wang',
    title: '拿到青禾对第 7 条的意见',
    matterId: 'm-contract',
    owner: 'assistant',
    status: 'waiting-others',
    line: '等待王立衡 · 已 3 天',
    mark: 'resting',
    minutesAgo: 3 * 24 * 60
  },
  {
    id: 't-budget-sync',
    title: '同步成本表到预算初稿',
    matterId: 'm-budget',
    owner: 'assistant',
    status: 'blocked',
    line: '受阻：Notion 连接已失效',
    mark: 'error',
    minutesAgo: 40
  },
  {
    id: 't-board-pull',
    title: '每周一拉取看板数据',
    matterId: 'm-store-net',
    owner: 'assistant',
    status: 'running',
    line: '这一步比预期久',
    mark: 'stuck',
    step: { index: 3, total: 4 },
    minutesAgo: 6
  },
  {
    id: 't-pilot-check',
    title: '核对试点设备清单',
    matterId: 'm-pilot',
    owner: 'assistant',
    status: 'review',
    line: '已完成 · 3 份产出',
    mark: 'done',
    outputs: 3,
    minutesAgo: 2 * 24 * 60
  },
  {
    id: 't-fapiao',
    title: '把上月差旅发票整理给财务',
    matterId: 'm-loose',
    owner: 'me',
    status: 'later',
    line: '周四再提醒',
    mark: 'resting',
    minutesAgo: 26 * 60
  },
  {
    id: 't-weekly-notes',
    title: '整理上周周会纪要',
    matterId: 'm-store-net',
    owner: 'assistant',
    status: 'resolved',
    line: '已解决 · 周一确认',
    mark: 'resting',
    minutesAgo: 2 * 24 * 60
  }
]

/** 「今天」页「助手正在做」的默认内容：进行中和停顿中的助手任务 */
export const ACTIVE_TASKS: readonly AssistantTask[] = TASKS.filter(
  (t) =>
    t.owner === 'assistant' &&
    (t.status === 'running' ||
      t.status === 'waiting-others' ||
      t.status === 'blocked' ||
      t.status === 'review')
)
