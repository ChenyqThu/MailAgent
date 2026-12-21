// plan 事件按编号合并（阶段 3 契约 12.5）：保留已有步骤上的调用，非计划步骤在前，不在事件里的计划步骤被去掉。

import { describe, expect, test } from 'vitest'

import { reduceActivity } from '@shared/agent-activity/activity'
import type {
  ActivityEvent,
  ActivityRun,
  ActivityStep,
  ActivityToolCall
} from '@shared/agent-activity/types'

function step(id: string, patch: Partial<ActivityStep> = {}): ActivityStep {
  return {
    id,
    title: `步骤 ${id}`,
    status: 'pending',
    calls: [],
    outputIds: [],
    lastActivityAt: 0,
    ...patch
  }
}

function run(steps: ActivityStep[], seq = 0): ActivityRun {
  return { id: 'r1', phase: 'running', activity: 'running', steps, outputs: [], seq }
}

type Plan = Extract<ActivityEvent, { type: 'plan' }>['steps']

function plan(r: ActivityRun, steps: Plan): ActivityRun {
  const res = reduceActivity(r, { runId: 'r1', seq: r.seq + 1, at: 5000, type: 'plan', steps })
  expect(res.status).toBe('applied')
  return res.run
}

const call: ActivityToolCall = { id: 'c1', name: 'email_search', label: '搜邮件', status: 'done' }

describe('plan 事件的合并', () => {
  test('空运行上：每步 pending、标记为计划步骤，和旧的整体替换结果相同', () => {
    const r = plan(run([]), [
      { id: 'a', title: '一', lane: 'x' },
      { id: 'b', title: '二' }
    ])
    expect(r.steps).toEqual([
      expect.objectContaining({
        id: 'a',
        title: '一',
        status: 'pending',
        lane: 'x',
        calls: [],
        outputIds: [],
        lastActivityAt: 5000,
        planned: true
      }),
      expect.objectContaining({
        id: 'b',
        title: '二',
        status: 'pending',
        calls: [],
        outputIds: [],
        lastActivityAt: 5000,
        planned: true
      })
    ])
  })

  test('同编号的步骤保留调用、产出、工作说明和最近动静时刻，标题取事件里的', () => {
    const before = run([
      step('p1', {
        planned: true,
        status: 'running',
        title: '旧标题',
        work: '正在查',
        calls: [call],
        outputIds: ['o1'],
        lastActivityAt: 123
      })
    ])
    const r = plan(before, [{ id: 'p1', title: '新标题' }])
    expect(r.steps[0]).toMatchObject({
      id: 'p1',
      title: '新标题',
      work: '正在查',
      calls: [call],
      outputIds: ['o1'],
      lastActivityAt: 123,
      planned: true
    })
  })

  test('没给状态保留原值，给了状态取事件里的；note 取事件里的', () => {
    const before = run([
      step('p1', { planned: true, status: 'running', note: '旧备注' }),
      step('p2', { planned: true, status: 'running' })
    ])
    const r = plan(before, [
      { id: 'p1', title: '一' },
      { id: 'p2', title: '二', status: 'stopped', note: '没有权限' }
    ])
    expect(r.steps.map((s) => [s.id, s.status, s.note])).toEqual([
      ['p1', 'running', undefined],
      ['p2', 'stopped', '没有权限']
    ])
  })

  test('非计划步骤排在计划步骤前面且保持原顺序；不在事件里的计划步骤被去掉', () => {
    const before = run([
      step('p1', { planned: true }),
      step('c1'),
      step('p2', { planned: true, calls: [call] }),
      step('c2')
    ])
    const r = plan(before, [
      { id: 'p3', title: '三' },
      { id: 'p2', title: '二' }
    ])
    expect(r.steps.map((s) => s.id)).toEqual(['c1', 'c2', 'p3', 'p2'])
    expect(r.steps.find((s) => s.id === 'p2')!.calls).toEqual([call])
    expect(r.steps.find((s) => s.id === 'p3')!.status).toBe('pending')
  })

  test('离开 needs-me 的步骤不再带着决策卡编号', () => {
    const before = run([
      step('p1', { planned: true, status: 'needs-me', decisionId: 'dispatch:5' })
    ])
    expect(plan(before, [{ id: 'p1', title: '一', status: 'needs-me' }]).steps[0]!.decisionId).toBe(
      'dispatch:5'
    )
    expect(
      plan(before, [{ id: 'p1', title: '一', status: 'running' }]).steps[0]!.decisionId
    ).toBeUndefined()
  })

  test('之后的调用事件落在合并保留下来的步骤上', () => {
    let r = plan(run([]), [{ id: 'p1', title: '一' }])
    r = reduceActivity(r, {
      runId: 'r1',
      seq: 2,
      at: 6000,
      type: 'tool-start',
      stepId: 'p1',
      call: { id: 'c9', name: 'kos_search', label: '搜 KOS' }
    }).run
    r = plan(r, [{ id: 'p1', title: '一（改）', status: 'running' }])
    expect(r.steps[0]!.calls.map((c) => c.id)).toEqual(['c9'])
    expect(r.steps[0]!.status).toBe('running')
  })

  test('tool-start 带 work 时写到步骤上，不带时保持原值', () => {
    const base = run([step('p1', { planned: true, work: '旧' })])
    const c = { id: 'c1', name: 'email_search', label: '搜邮件' }
    const withWork = reduceActivity(base, {
      runId: 'r1',
      seq: 1,
      at: 1,
      type: 'tool-start',
      stepId: 'p1',
      call: c,
      work: '新'
    })
    expect(withWork.run.steps[0]!.work).toBe('新')
    const without = reduceActivity(base, {
      runId: 'r1',
      seq: 1,
      at: 1,
      type: 'tool-start',
      stepId: 'p1',
      call: c
    })
    expect(without.run.steps[0]!.work).toBe('旧')
  })
})
