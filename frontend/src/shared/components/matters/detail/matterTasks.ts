// 事项页任务列表的分组。行动项、阻塞、待解问题排在一起；里程碑、决策、备注归到进展里。

import type {
  MatterItem,
  MatterItemDispatch,
  MatterItemKind,
  MatterProgress
} from '@shared/api/types/matter'

import { isLiveDispatchState } from '../matterDispatchVocab'

const SOON_MS = 7 * 86_400_000
const ASSISTANT_DONE_SHOWN_MS = 86_400_000

/** 任务列表里的三种条目，也是列表末尾能直接加的三种。 */
export const MATTER_TASK_KINDS = ['action', 'blocker', 'question'] as const satisfies readonly [
  MatterItemKind,
  ...MatterItemKind[]
]
export type MatterTaskKind = (typeof MATTER_TASK_KINDS)[number]

export const MATTER_TASK_GROUPS = ['mine', 'agent', 'next', 'others', 'done'] as const
export type MatterTaskGroupId = (typeof MATTER_TASK_GROUPS)[number]

export interface MatterTaskGroup {
  id: MatterTaskGroupId
  items: MatterItem[]
}

export interface MatterTaskGroupInput {
  /** 每条行动项最近的一次派发 */
  latestDispatch: ReadonlyMap<number, MatterItemDispatch>
  /** 前置任务还没做完的行动项 */
  blockedItemIds: ReadonlySet<number>
  /** 有事等着用户决定的条目，不管归谁、到了哪一步 */
  decidingItemIds: ReadonlySet<number>
  now: number
}

export function isTaskKind(kind: MatterItemKind): kind is MatterTaskKind {
  return (MATTER_TASK_KINDS as readonly string[]).includes(kind)
}

export function isTaskEnded(item: MatterItem): boolean {
  return item.status === 'done' || item.status === 'canceled'
}

/** 到期只在七天内或已经逾期时才占一行的位置。 */
export function taskDueShown(item: MatterItem, now: number): boolean {
  return item.due_at !== null && !isTaskEnded(item) && item.due_at < now + SOON_MS
}

/** 助手刚做完的在「已完成」外面再留一天，免得做完了什么都看不到。 */
export function justDoneByAssistant(
  item: MatterItem,
  latest: MatterItemDispatch | undefined,
  now: number
): boolean {
  return (
    item.completed_at !== null &&
    now - item.completed_at < ASSISTANT_DONE_SHOWN_MS &&
    latest?.state === 'done'
  )
}

export function taskGroupOf(
  item: MatterItem,
  { latestDispatch, blockedItemIds, decidingItemIds, now }: MatterTaskGroupInput
): MatterTaskGroupId {
  if (decidingItemIds.has(item.id)) return 'mine'
  if (isTaskEnded(item)) return 'done'
  // 阻塞和待解问题在服务端没有状态和负责人，留在列表里就是还等着用户处理。
  if (item.kind !== 'action') return 'mine'
  const latest = latestDispatch.get(item.id)
  if (latest) {
    if (latest.state === 'queued' || latest.state === 'running') return 'agent'
    if (isLiveDispatchState(latest.state)) return 'mine'
    if (latest.state === 'failed' && item.owner_kind === 'agent') return 'mine'
  }
  if (item.waiting_on_stakeholder_id !== null || item.status === 'waiting') return 'others'
  if (blockedItemIds.has(item.id) || item.status === 'blocked') return 'next'
  if (item.owner_kind === 'agent') return 'next'
  return item.status === 'in_progress' || taskDueShown(item, now) ? 'mine' : 'next'
}

export function groupMatterTasks(
  items: readonly MatterItem[],
  input: MatterTaskGroupInput
): MatterTaskGroup[] {
  const buckets = new Map<MatterTaskGroupId, MatterItem[]>(MATTER_TASK_GROUPS.map((id) => [id, []]))
  for (const item of items) {
    if (item.deleted_at !== null || !isTaskKind(item.kind)) continue
    buckets.get(taskGroupOf(item, input))?.push(item)
  }
  buckets.get('done')?.sort((a, b) => (b.completed_at ?? 0) - (a.completed_at ?? 0))
  return MATTER_TASK_GROUPS.map((id) => ({ id, items: buckets.get(id) ?? [] })).filter(
    (group) => group.items.length > 0
  )
}

export type MatterProgressEntry =
  | { from: 'progress'; key: string; at: number; row: MatterProgress }
  | { from: 'item'; key: string; at: number; row: MatterItem }

/** 进展和里程碑、决策、记录写在一起，从新到旧。 */
export function mergeProgress(
  progress: readonly MatterProgress[],
  items: readonly MatterItem[]
): MatterProgressEntry[] {
  return [
    ...progress.map((row) => ({
      from: 'progress' as const,
      key: `progress-${row.id}`,
      at: row.happened_at,
      row
    })),
    ...items
      .filter((item) => item.deleted_at === null && !isTaskKind(item.kind))
      .map((row) => ({ from: 'item' as const, key: `item-${row.id}`, at: row.created_at, row }))
  ].sort((a, b) => b.at - a.at)
}
