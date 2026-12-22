import { describe, expect, test } from 'vitest'

import type { MatterItem, MatterItemDispatch, MatterProgress } from '@shared/api/types/matter'
import {
  groupMatterTasks,
  mergeProgress,
  taskDueShown
} from '@shared/components/matters/detail/matterTasks'

const NOW = Date.UTC(2026, 11, 21, 18)
const DAY = 86_400_000

const item = (id: number, patch: Partial<MatterItem> = {}): MatterItem =>
  ({
    id,
    kind: 'action',
    title: `任务 ${id}`,
    status: 'open',
    owner_kind: 'user',
    waiting_on_stakeholder_id: null,
    due_at: null,
    completed_at: null,
    checklist: [],
    deleted_at: null,
    ...patch
  }) as MatterItem

const dispatch = (item_id: number, state: MatterItemDispatch['state']): MatterItemDispatch =>
  ({ id: item_id * 10, item_id, state }) as MatterItemDispatch

const grouped = (
  items: MatterItem[],
  dispatches: MatterItemDispatch[] = [],
  blocked: number[] = []
): Record<string, number[]> =>
  Object.fromEntries(
    groupMatterTasks(items, {
      latestDispatch: new Map(dispatches.map((row) => [row.item_id, row])),
      decidingItemIds: new Set<number>(),
      blockedItemIds: new Set(blocked),
      now: NOW
    }).map((group) => [group.id, group.items.map((row) => row.id)])
  )

describe('groupMatterTasks', () => {
  test('空的组不出现，组的先后固定', () => {
    expect(grouped([])).toEqual({})
    const groups = groupMatterTasks(
      [
        item(1, { status: 'done' }),
        item(2),
        item(3, { status: 'waiting' }),
        item(4, { status: 'in_progress' }),
        item(5, { owner_kind: 'agent' })
      ],
      {
        latestDispatch: new Map([[5, dispatch(5, 'running')]]),
        decidingItemIds: new Set<number>(),
        blockedItemIds: new Set(),
        now: NOW
      }
    )
    expect(groups.map((group) => group.id)).toEqual(['mine', 'agent', 'next', 'others', 'done'])
  })

  test('有事等着决定的都归「需要我」，不管归谁、做完没有', () => {
    const groups = groupMatterTasks(
      [item(1, { status: 'done' }), item(2, { owner_kind: 'agent' }), item(3)],
      {
        latestDispatch: new Map([[2, dispatch(2, 'running')]]),
        blockedItemIds: new Set(),
        decidingItemIds: new Set([1, 2]),
        now: NOW
      }
    )
    expect(groups.map((group) => [group.id, group.items.map((row) => row.id)])).toEqual([
      ['mine', [1, 2]],
      ['next', [3]]
    ])
  })

  test('我手上的：已经开始的、七天内到期和逾期的归「需要我」，其余归「接下来」', () => {
    expect(
      grouped([
        item(1, { status: 'in_progress' }),
        item(2, { due_at: NOW + 6 * DAY }),
        item(3, { due_at: NOW - DAY }),
        item(4, { due_at: NOW + 20 * DAY }),
        item(5)
      ])
    ).toEqual({ mine: [1, 2, 3], next: [4, 5] })
  })

  test('派给助手的：在跑归「助手在做」，等我回答、等我看提案、失败了都归「需要我」', () => {
    const items = [1, 2, 3, 4, 5].map((id) => item(id, { owner_kind: 'agent' }))
    expect(
      grouped(items, [
        dispatch(1, 'queued'),
        dispatch(2, 'running'),
        dispatch(3, 'awaiting_input'),
        dispatch(4, 'proposed'),
        dispatch(5, 'failed')
      ])
    ).toEqual({ mine: [3, 4, 5], agent: [1, 2] })
  })

  test('归助手但没在跑的不说「在做」', () => {
    expect(grouped([item(1, { owner_kind: 'agent' })])).toEqual({ next: [1] })
  })

  test('在等某个人、状态是等待中的归「等别人」', () => {
    expect(
      grouped([item(1, { waiting_on_stakeholder_id: 7 }), item(2, { status: 'waiting' })])
    ).toEqual({ others: [1, 2] })
  })

  test('前置没做完的归「接下来」，哪怕快到期', () => {
    expect(grouped([item(1, { due_at: NOW + DAY })], [], [1])).toEqual({ next: [1] })
  })

  test('阻塞和待解问题跟行动项排在一起，归「需要我」；里程碑、决策、备注不是任务', () => {
    const items = [
      item(1, { kind: 'blocker', status: null }),
      item(2, { kind: 'question', status: null }),
      item(3, { kind: 'milestone', status: null }),
      item(4, { kind: 'decision', status: null }),
      item(5, { kind: 'note', status: null }),
      item(6, { status: 'in_progress' })
    ]
    expect(grouped(items)).toEqual({ mine: [1, 2, 6] })
  })

  test('删掉的不出现；已完成按完成时间从新到旧，取消的也在里面', () => {
    expect(
      grouped([
        item(1, { status: 'done', completed_at: NOW - 3 * DAY }),
        item(2, { status: 'done', completed_at: NOW - DAY }),
        item(3, { status: 'canceled' }),
        item(4, { deleted_at: NOW })
      ])
    ).toEqual({ done: [2, 1, 3] })
  })
})

describe('mergeProgress', () => {
  test('记录和里程碑、决策、备注按时间从新到旧排在一起，任务和删掉的不进来', () => {
    const progress = [
      { id: 1, happened_at: NOW - 2 * DAY },
      { id: 2, happened_at: NOW }
    ] as MatterProgress[]
    const items = [
      item(3, { kind: 'milestone', created_at: NOW - DAY }),
      item(4, { kind: 'note', created_at: NOW - 3 * DAY }),
      item(5, { kind: 'decision', created_at: NOW, deleted_at: NOW }),
      item(6, { created_at: NOW }),
      item(7, { kind: 'blocker', created_at: NOW })
    ]
    expect(mergeProgress(progress, items).map((entry) => entry.key)).toEqual([
      'progress-2',
      'item-3',
      'progress-1',
      'item-4'
    ])
  })
})

describe('taskDueShown', () => {
  test('只在七天内或逾期时显示，做完的不显示', () => {
    expect(taskDueShown(item(1, { due_at: NOW + 6 * DAY }), NOW)).toBe(true)
    expect(taskDueShown(item(1, { due_at: NOW - 30 * DAY }), NOW)).toBe(true)
    expect(taskDueShown(item(1, { due_at: NOW + 8 * DAY }), NOW)).toBe(false)
    expect(taskDueShown(item(1), NOW)).toBe(false)
    expect(taskDueShown(item(1, { due_at: NOW, status: 'done' }), NOW)).toBe(false)
  })
})
