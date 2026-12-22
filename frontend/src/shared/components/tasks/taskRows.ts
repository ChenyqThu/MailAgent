// 任务页的列表：任务、对不上任务的决策卡、放到稍后的建议、正在加的那几条，合起来分组。
// 每条任务在哪一组和事项页同一套规则（taskGroupOf）。

import type { MatterTask, MatterTaskSourceKind } from '@shared/api/matters'
import type { MatterItemDispatch } from '@shared/api/types/matter'
import type { LaterSuggestionDto } from '@shared/types/openapi.gen'

import type { RowDecision } from '../matters/assistant/useMatterDecisions'
import type { DecisionRowKey } from '../matters/assistant/matterDecisionRows'
import {
  MATTER_TASK_GROUPS,
  justDoneByAssistant,
  taskGroupOf,
  type MatterTaskGroupId
} from '../matters/detail/matterTasks'
import {
  DONE_GROUP,
  type NewTaskOwner,
  type TaskFilter,
  type TaskGrouping,
  type TaskKey
} from './tasksStore'

export type TaskStateId = MatterTaskGroupId | 'later'

/** 「稍后」排在等别人和已完成之间。 */
export const TASK_STATES: readonly TaskStateId[] = [
  ...MATTER_TASK_GROUPS.filter((id) => id !== 'done'),
  'later',
  'done'
]

export const TASK_SOURCES = ['email', 'teams', 'calendar', 'manual', 'other'] as const
export type TaskSource = (typeof TASK_SOURCES)[number]

/** 还在写入的一条。`itemId` 是服务端已经建出来的编号。 */
export interface AddingTask {
  key: string
  title: string
  owner: NewTaskOwner
  itemId: number | null
  /** 都写完了，等列表刷新后换成真正的那一条 */
  written: boolean
}

export interface TaskMatterRef {
  publicId: string
  title: string
  builtin: string | null
}

interface EntryBase {
  key: TaskKey
  title: string
  state: TaskStateId
  owner: NewTaskOwner
  matter: TaskMatterRef | null
  source: TaskSource
}

export type TaskEntry = EntryBase &
  (
    | {
        kind: 'task'
        key: number
        item: MatterTask
        state: MatterTaskGroupId
        decision?: RowDecision
      }
    | { kind: 'card'; decision: RowDecision }
    | { kind: 'later'; suggestion: LaterSuggestionDto }
    | { kind: 'adding' }
  )

export interface TaskGroup {
  id: string
  label:
    | { by: 'state'; state: TaskStateId }
    | { by: 'matter'; matter: TaskMatterRef | null }
    | { by: 'source'; source: TaskSource }
  entries: TaskEntry[]
}

export type TaskListRow =
  | { kind: 'head'; group: TaskGroup; collapsed: boolean }
  | { kind: 'entry'; group: TaskGroup; entry: TaskEntry }

export function sourceOf(kind: MatterTaskSourceKind | undefined): TaskSource {
  switch (kind) {
    case 'email':
    case 'teams':
    case 'calendar':
      return kind
    case 'manual':
    case 'quick_add':
      return 'manual'
    default:
      return 'other'
  }
}

const isOrganize = (decision: RowDecision): boolean =>
  decision.card.dto?.start?.suggestion_kind === 'organize'

/** 先看到期，没有到期的排后面，再从新到旧。 */
function byDue(a: MatterTask, b: MatterTask): number {
  return (
    (a.due_at ?? Infinity) - (b.due_at ?? Infinity) || b.created_at - a.created_at || b.id - a.id
  )
}

export function buildTaskEntries({
  tasks,
  decisions,
  later,
  adding,
  settling,
  cardTitle,
  now
}: {
  tasks: readonly MatterTask[]
  decisions: readonly { key: DecisionRowKey; decision: RowDecision }[]
  later: readonly LaterSuggestionDto[]
  adding: readonly AddingTask[]
  /** 刚勾选、还留在原来那一组的 */
  settling: ReadonlyMap<number, MatterTaskGroupId>
  cardTitle(decision: RowDecision): string
  now: number
}): TaskEntry[] {
  const latestDispatch = new Map(
    tasks.flatMap((task): [number, MatterItemDispatch][] =>
      task.latest_dispatch ? [[task.id, task.latest_dispatch]] : []
    )
  )
  const decisionOf = new Map(decisions.map(({ key, decision }) => [key, decision]))
  const input = {
    latestDispatch,
    blockedItemIds: new Set(tasks.filter((task) => task.blocked).map((task) => task.id)),
    decidingItemIds: new Set(
      decisions.flatMap(({ key }) => (typeof key === 'number' ? [key] : []))
    ),
    now
  }
  const buckets = new Map<TaskStateId, TaskEntry[]>(TASK_STATES.map((id) => [id, []]))
  const push = (entry: TaskEntry): void => void buckets.get(entry.state)?.push(entry)

  for (const row of adding) {
    push({
      kind: 'adding',
      key: row.key,
      title: row.title,
      state: row.owner === 'agent' ? 'agent' : 'next',
      owner: row.owner,
      matter: { publicId: '', title: '', builtin: 'inbox' },
      source: 'manual'
    })
  }
  const taskEntry = (item: MatterTask): TaskEntry => ({
    kind: 'task',
    key: item.id,
    title: item.title,
    item,
    state: settling.get(item.id) ?? taskGroupOf(item, input),
    owner: item.owner_kind === 'agent' ? 'agent' : 'me',
    matter: {
      publicId: item.matter_public_id,
      title: item.matter_title,
      builtin: item.matter_builtin
    },
    source: sourceOf(item.source_kind),
    decision: decisionOf.get(item.id)
  })
  const cardEntry = (decision: RowDecision): TaskEntry => {
    const ref = decision.card.dto?.matter
    return {
      kind: 'card',
      key: decision.card.id,
      title: cardTitle(decision),
      state: 'mine',
      owner: 'me',
      matter: ref
        ? { publicId: ref.public_id, title: ref.title, builtin: ref.builtin ?? null }
        : null,
      source: sourceOf(decision.card.dto?.start?.source_kind),
      decision
    }
  }

  // 等着决定的排在「需要我」最前面，最急的在最上；整理提议说的是好几条任务，放在它们上面。
  const byId = new Map(tasks.map((task) => [task.id, task]))
  for (const wantOrganize of [true, false]) {
    for (const { key, decision } of decisions) {
      if (isOrganize(decision) !== wantOrganize) continue
      const task = typeof key === 'number' ? byId.get(key) : undefined
      if (task) push(taskEntry(task))
      else push(cardEntry(decision))
    }
  }
  for (const task of tasks.filter((row) => !decisionOf.has(row.id)).sort(byDue)) {
    push(taskEntry(task))
  }
  for (const suggestion of later) {
    push({
      kind: 'later',
      key: `later:${suggestion.id}`,
      title: suggestion.title,
      suggestion,
      state: 'later',
      owner: suggestion.proposed_owner,
      matter:
        suggestion.matter_public_id === null
          ? null
          : {
              publicId: suggestion.matter_public_id,
              title: suggestion.matter_title ?? '',
              builtin: suggestion.matter_builtin
            },
      source: sourceOf(suggestion.source_kind)
    })
  }
  const completedAt = (entry: TaskEntry): number =>
    entry.kind === 'task' ? (entry.item.completed_at ?? 0) : 0
  buckets.get('done')!.sort((a, b) => completedAt(b) - completedAt(a))
  return TASK_STATES.flatMap((id) => buckets.get(id)!)
}

export function matchesFilter(entry: TaskEntry, filter: TaskFilter): boolean {
  return filter === 'all' || (entry.owner === 'agent') === (filter === 'assistant')
}

/** `entries` 已经按状态排好，组里保持这个先后。做完的不管按什么分都收在最后一组。 */
export function groupTaskEntries(
  entries: readonly TaskEntry[],
  grouping: TaskGrouping
): TaskGroup[] {
  const groups = new Map<string, TaskGroup>()
  for (const entry of entries) {
    const label: TaskGroup['label'] =
      grouping === 'state' || entry.state === 'done'
        ? { by: 'state', state: entry.state }
        : grouping === 'matter'
          ? { by: 'matter', matter: entry.matter }
          : { by: 'source', source: entry.source }
    const id =
      label.by === 'state'
        ? label.state === 'done'
          ? DONE_GROUP
          : `state:${label.state}`
        : label.by === 'matter'
          ? `matter:${label.matter?.builtin === 'inbox' ? 'inbox' : (label.matter?.publicId ?? '')}`
          : `source:${label.source}`
    const group = groups.get(id)
    if (group) {
      group.entries.push(entry)
      // 正在加的那条不知道收集箱的编号
      if (group.label.by === 'matter' && group.label.matter?.publicId === '') group.label = label
    } else groups.set(id, { id, label, entries: [entry] })
  }
  const rank = ({ id, label }: TaskGroup): number =>
    id === DONE_GROUP
      ? 100
      : label.by === 'source'
        ? TASK_SOURCES.indexOf(label.source)
        : label.by === 'matter'
          ? label.matter === null
            ? 2
            : label.matter.builtin === 'inbox'
              ? 0
              : 1
          : TASK_STATES.indexOf(label.state)
  return [...groups.values()].sort((a, b) => rank(a) - rank(b))
}

/** 展开成一行一行。收起的「已完成」外面仍留着助手刚做完的。 */
export function taskListRows(
  groups: readonly TaskGroup[],
  collapsed: ReadonlySet<string>,
  now: number
): TaskListRow[] {
  return groups.flatMap((group): TaskListRow[] => {
    const closed = collapsed.has(group.id)
    const shown = !closed
      ? group.entries
      : group.id === DONE_GROUP
        ? group.entries.filter(
            (entry) =>
              entry.kind === 'task' &&
              justDoneByAssistant(entry.item, entry.item.latest_dispatch ?? undefined, now)
          )
        : []
    return [
      { kind: 'head', group, collapsed: closed },
      ...shown.map((entry) => ({ kind: 'entry' as const, group, entry }))
    ]
  })
}
