// 任务页列表的分组、筛选和展开规则。

import { describe, expect, test } from 'vitest'

import type { MatterTask } from '@shared/api/matters'
import type { RowDecision } from '@shared/components/matters/assistant/useMatterDecisions'
import {
  buildTaskEntries,
  groupTaskEntries,
  matchesFilter,
  sourceOf,
  taskListRows,
  type TaskEntry
} from '@shared/components/tasks/taskRows'

import { NOW, dispatch, later, task } from './fixtures'

const DAY = 86_400_000
const decision = (id: string, dto: object = {}): RowDecision =>
  ({ card: { id, kind: 'review', dto }, entry: {}, answered: null }) as unknown as RowDecision

function build(
  tasks: MatterTask[],
  extra: Partial<Parameters<typeof buildTaskEntries>[0]> = {}
): TaskEntry[] {
  return buildTaskEntries({
    tasks,
    decisions: [],
    later: [],
    adding: [],
    settling: new Map(),
    cardTitle: ({ card }) => card.id,
    now: NOW,
    ...extra
  })
}
const shape = (entries: TaskEntry[], grouping: 'state' | 'matter' | 'source'): string[] =>
  groupTaskEntries(entries, grouping).map(
    ({ id, entries: rows }) => `${id}=${rows.map(({ key }) => key).join(',')}`
  )

describe('按状态分组', () => {
  test('六个组的先后固定，每条只在一个组里', () => {
    const entries = build(
      [
        task({ id: 1, status: 'done', completed_at: NOW }),
        task({ id: 2, status: 'waiting', waiting_on_name: '林岚' }),
        task({ id: 3 }),
        task({ id: 4, latest_dispatch: dispatch({ item_id: 4 }) }),
        task({ id: 5, due_at: NOW - DAY })
      ],
      { later: [later()] }
    )
    expect(shape(entries, 'state')).toEqual([
      'state:mine=5',
      'state:agent=4',
      'state:next=3',
      'state:others=2',
      'state:later=later:31',
      'done=1'
    ])
  })

  test('等着决定的任务排在「需要我」最前面，对不上任务的卡单独一行，整理提议在最上面', () => {
    const entries = build([task({ id: 1, due_at: NOW - DAY }), task({ id: 2 })], {
      decisions: [
        { key: 2, decision: decision('a') },
        { key: 'b', decision: decision('b') },
        { key: 'c', decision: decision('c', { start: { suggestion_kind: 'organize' } }) }
      ]
    })
    expect(shape(entries, 'state')).toEqual(['state:mine=c,2,b,1'])
  })

  test('刚勾选的先留在原来那一组', () => {
    const done = task({ id: 1, status: 'done', completed_at: NOW })
    expect(shape(build([done], { settling: new Map([[1, 'next']]) }), 'state')).toEqual([
      'state:next=1'
    ])
  })

  test('有到期时间的在前，没有的从新到旧', () => {
    const entries = build([
      task({ id: 1, created_at: 10 }),
      task({ id: 2, created_at: 20 }),
      task({ id: 3, due_at: NOW + 9 * DAY }),
      task({ id: 4, due_at: NOW + 8 * DAY })
    ])
    expect(shape(entries, 'state')).toEqual(['state:next=4,3,2,1'])
  })
})

describe('按事项、按来源', () => {
  const inbox = { matter_public_id: 'MAT-0001', matter_title: 'Inbox', matter_builtin: 'inbox' }
  test('收集箱在最前，没有事项的建议在最后，做完的都收进「已完成」', () => {
    const entries = build(
      [
        task({ id: 1 }),
        task({ id: 2, ...inbox } as Partial<MatterTask>),
        task({ id: 3, status: 'done', completed_at: NOW })
      ],
      { later: [later({ matter_public_id: null, matter_title: null })] }
    )
    expect(shape(entries, 'matter')).toEqual([
      'matter:inbox=2',
      'matter:MAT-0042=1',
      'matter:=later:31',
      'done=3'
    ])
  })

  test('正在加的那条和收集箱里已有的在同一组，组名仍能点开收集箱', () => {
    const entries = build([task({ id: 2, ...inbox } as Partial<MatterTask>)], {
      adding: [{ key: 'adding:1', title: '订蛋糕', owner: 'agent', itemId: null, written: false }]
    })
    const [group] = groupTaskEntries(entries, 'matter')
    expect(group.entries.map(({ key }) => key).sort()).toEqual([2, 'adding:1'])
    expect(group.label).toMatchObject({ matter: { publicId: 'MAT-0001' } })
  })

  test('来源认不出的归「其他」，快速添加的算自己写的', () => {
    expect([sourceOf('quick_add'), sourceOf('manual'), sourceOf(undefined)]).toEqual([
      'manual',
      'manual',
      'other'
    ])
    const entries = build([
      task({ id: 1, source_kind: undefined }),
      task({ id: 2, source_kind: 'quick_add' }),
      task({ id: 3, source_kind: 'teams' }),
      task({ id: 4, source_kind: 'email' })
    ])
    expect(shape(entries, 'source')).toEqual([
      'source:email=4',
      'source:teams=3',
      'source:manual=2',
      'source:other=1'
    ])
  })
})

test('筛选看归谁做：助手建议没答之前算我的', () => {
  const entries = build([task({ id: 1 }), task({ id: 2, owner_kind: 'agent' })], {
    decisions: [{ key: 'b', decision: decision('b') }]
  })
  const keys = (filter: 'all' | 'mine' | 'assistant'): unknown[] =>
    entries.filter((entry) => matchesFilter(entry, filter)).map(({ key }) => key)
  expect(keys('all')).toEqual(['b', 2, 1])
  expect(keys('mine')).toEqual(['b', 1])
  expect(keys('assistant')).toEqual([2])
})

test('「已完成」收起来时，助手刚做完的仍露在外面；别的组收起来就一条不留', () => {
  const entries = build([
    task({ id: 1, status: 'done', completed_at: NOW }),
    task({
      id: 2,
      status: 'done',
      completed_at: NOW,
      latest_dispatch: dispatch({ item_id: 2, state: 'done', ended_at: NOW })
    }),
    task({ id: 3 })
  ])
  const rows = taskListRows(
    groupTaskEntries(entries, 'state'),
    new Set(['done', 'state:next']),
    NOW
  ).map((row) => (row.kind === 'head' ? row.group.id : row.entry.key))
  expect(rows).toEqual(['state:next', 'done', 2])
})
