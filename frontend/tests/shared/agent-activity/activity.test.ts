// 步骤流纯函数：事件归并、步骤状态对应图标、助手状态派生、焦点步骤。

import { describe, expect, test } from 'vitest'

import {
  deriveAssistantState,
  pickFocusStepId,
  reduceActivity,
  stepIconState
} from '@shared/agent-activity/activity'
import type {
  ActivityEvent,
  ActivityPhase,
  ActivityRun,
  ActivityStep,
  ActivityStepStatus,
  AssistantState,
  StepIconState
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

function run(patch: Partial<ActivityRun> = {}): ActivityRun {
  return {
    id: 'r1',
    phase: 'idle',
    activity: 'checking',
    steps: [step('s1'), step('s2')],
    outputs: [],
    seq: 0,
    ...patch
  }
}

type EventBody = ActivityEvent extends infer E
  ? E extends unknown
    ? Omit<E, 'runId' | 'seq' | 'at'>
    : never
  : never

function ev(seq: number, body: EventBody, at = 1000 + seq): ActivityEvent {
  return { runId: 'r1', seq, at, ...body } as ActivityEvent
}

function apply(r: ActivityRun, ...bodies: EventBody[]): ActivityRun {
  let cur = r
  for (const body of bodies) {
    const res = reduceActivity(cur, ev(cur.seq + 1, body))
    expect(res.status).toBe('applied')
    cur = res.run
  }
  return cur
}

describe('reduceActivity：每种事件', () => {
  test('plan：按给出的步骤建立 pending 列表，运行从 idle 进入 running，记下开始时刻', () => {
    const res = reduceActivity(
      run({ steps: [] }),
      ev(1, {
        type: 'plan',
        steps: [
          { id: 'a', title: '查邮件', lane: 'x' },
          { id: 'b', title: '写草稿' }
        ]
      })
    )
    expect(res.status).toBe('applied')
    expect(res.run.steps.map((s) => [s.id, s.status, s.lane])).toEqual([
      ['a', 'pending', 'x'],
      ['b', 'pending', undefined]
    ])
    expect(res.run.phase).toBe('running')
    expect(res.run.startedAt).toBe(1001)
    expect(res.run.seq).toBe(1)
  })

  test('step-add：步骤不存在时追加一个 pending 步骤，排在已有步骤后面', () => {
    const r = apply(run(), { type: 'step-add', step: { id: 'c1', title: '搜邮件' } })
    expect(r.steps.map((s) => [s.id, s.status])).toEqual([
      ['s1', 'pending'],
      ['s2', 'pending'],
      ['c1', 'pending']
    ])
    expect(r.steps[2]).toMatchObject({
      title: '搜邮件',
      calls: [],
      outputIds: [],
      lastActivityAt: 1001
    })
    expect(r.seq).toBe(1)
  })

  test('step-add：同 id 再追加不重复、不改已有步骤，只推进序号', () => {
    const once = apply(
      run({ steps: [] }),
      { type: 'step-add', step: { id: 'c1', title: '搜邮件' } },
      { type: 'step-start', stepId: 'c1', work: '查合同' }
    )
    const twice = apply(once, { type: 'step-add', step: { id: 'c1', title: '换了标题' } })
    expect(twice.steps).toEqual(once.steps)
    expect(twice.seq).toBe(3)
  })

  test('step-add：在 plan 之后追加不打乱已有步骤', () => {
    const r = apply(
      run({ steps: [] }),
      {
        type: 'plan',
        steps: [
          { id: 'a', title: '一' },
          { id: 'b', title: '二' }
        ]
      },
      { type: 'step-start', stepId: 'a' },
      { type: 'step-add', step: { id: 'c', title: '三', lane: 'x' } }
    )
    expect(r.steps.map((s) => [s.id, s.status, s.lane])).toEqual([
      ['a', 'running', undefined],
      ['b', 'pending', undefined],
      ['c', 'pending', 'x']
    ])
  })

  test('step-start：步骤进入 running，写入 work，activity 随事件更新', () => {
    const r = apply(run(), {
      type: 'step-start',
      stepId: 's1',
      work: '正在读邮件',
      activity: 'running'
    })
    expect(r.steps[0]).toMatchObject({ status: 'running', work: '正在读邮件' })
    expect(r.activity).toBe('running')
    expect(r.phase).toBe('running')
  })

  test('step-work：只更新 work 和最近动静时刻；不带 activity 时保持原值', () => {
    const r = apply(
      run({ activity: 'drafting' }),
      { type: 'step-start', stepId: 's1' },
      { type: 'step-work', stepId: 's1', work: '换了一句' }
    )
    expect(r.steps[0]).toMatchObject({ work: '换了一句', status: 'running', lastActivityAt: 1002 })
    expect(r.activity).toBe('drafting')
  })

  test('tool-start：追加一次进行中的调用并记开始时刻', () => {
    const r = apply(run(), {
      type: 'tool-start',
      stepId: 's1',
      call: { id: 'c1', name: 'email_search', label: '邮件', detail: '搜索', live: 'browser' }
    })
    expect(r.steps[0]!.calls).toEqual([
      {
        id: 'c1',
        name: 'email_search',
        label: '邮件',
        detail: '搜索',
        live: 'browser',
        status: 'running',
        startedAt: 1001
      }
    ])
  })

  test('tool-end：ok 为真变 done，带上耗时和结果', () => {
    const r = apply(
      run(),
      { type: 'tool-start', stepId: 's1', call: { id: 'c1', name: 'n', label: 'L' } },
      {
        type: 'tool-end',
        stepId: 's1',
        callId: 'c1',
        ok: true,
        durationMs: 420,
        result: '找到 3 封'
      }
    )
    expect(r.steps[0]!.calls[0]).toMatchObject({
      status: 'done',
      durationMs: 420,
      result: '找到 3 封'
    })
  })

  test('tool-end：ok 为假使这次调用变为 failed，步骤本身不变', () => {
    const r = apply(
      run(),
      { type: 'step-start', stepId: 's1' },
      { type: 'tool-start', stepId: 's1', call: { id: 'c1', name: 'n', label: 'L' } },
      { type: 'tool-end', stepId: 's1', callId: 'c1', ok: false, result: '超时' }
    )
    expect(r.steps[0]!.calls[0]).toMatchObject({ status: 'failed', result: '超时' })
    expect(r.steps[0]!.status).toBe('running')
  })

  test('output：产出进入运行级列表；带 stepId 时步骤引用它', () => {
    const r = apply(
      run(),
      { type: 'output', stepId: 's2', output: { id: 'o1', kind: 'doc', title: '周报' } },
      { type: 'output', output: { id: 'o2', kind: 'list', title: '清单' } }
    )
    expect(r.outputs.map((o) => o.id)).toEqual(['o1', 'o2'])
    expect(r.steps[1]!.outputIds).toEqual(['o1'])
    expect(r.steps[0]!.outputIds).toEqual([])
  })

  test('step-done：步骤完成并清掉说明', () => {
    const r = apply(
      run(),
      { type: 'step-start', stepId: 's1' },
      { type: 'step-stalled', stepId: 's1', note: '慢' },
      { type: 'step-done', stepId: 's1' }
    )
    expect(r.steps[0]).toMatchObject({ status: 'done', note: undefined })
  })

  test('step-needs-me：步骤等回答，运行阶段变 needs-me；step-resume 清掉决策卡后回到 running', () => {
    const waiting = apply(run(), { type: 'step-needs-me', stepId: 's1', decisionId: 'd1' })
    expect(waiting.steps[0]).toMatchObject({ status: 'needs-me', decisionId: 'd1' })
    expect(waiting.phase).toBe('needs-me')

    const resumed = apply(waiting, { type: 'step-resume', stepId: 's1' })
    expect(resumed.steps[0]).toMatchObject({ status: 'running', decisionId: undefined })
    expect(resumed.phase).toBe('running')
  })

  test('step-stalled、step-stopped、step-failed：各自的状态、说明和运行阶段', () => {
    const stalled = apply(run(), { type: 'step-stalled', stepId: 's1', note: '比预期久' })
    expect(stalled.steps[0]).toMatchObject({ status: 'stalled', note: '比预期久' })
    expect(stalled.phase).toBe('stalled')

    const stopped = apply(run(), { type: 'step-stopped', stepId: 's1', note: '登录过期' })
    expect(stopped.steps[0]).toMatchObject({ status: 'stopped', note: '登录过期' })
    expect(stopped.phase).toBe('stopped')

    const failed = apply(run(), { type: 'step-failed', stepId: 's1', note: '出错' })
    expect(failed.steps[0]).toMatchObject({ status: 'failed', note: '出错' })
    expect(failed.phase).toBe('failed')
  })

  test('阶段优先级：失败 > 受阻 > 等我 > 卡住 > 进行中', () => {
    const r = apply(
      run({ steps: [step('a'), step('b'), step('c'), step('d')] }),
      { type: 'step-stalled', stepId: 'a' },
      { type: 'step-needs-me', stepId: 'b', decisionId: 'd' },
      { type: 'step-stopped', stepId: 'c' }
    )
    expect(r.phase).toBe('stopped')
    expect(apply(r, { type: 'step-failed', stepId: 'd' }).phase).toBe('failed')
  })

  test('run-done：阶段 done，记总结和结束时刻，之后的事件不再改阶段', () => {
    const done = apply(run(), { type: 'run-done', summary: '2 步 · 1 份产出' })
    expect(done).toMatchObject({ phase: 'done', summary: '2 步 · 1 份产出', endedAt: 1001 })
    const after = apply(done, { type: 'step-work', stepId: 's1', work: '迟到的事件' })
    expect(after.phase).toBe('done')
  })

  test('不改动传入的快照', () => {
    const before = run()
    const frozen = JSON.stringify(before)
    reduceActivity(before, ev(1, { type: 'step-start', stepId: 's1', work: 'x' }))
    expect(JSON.stringify(before)).toBe(frozen)
  })
})

describe('reduceActivity：序号规则', () => {
  test('重复的序号丢弃，快照原样返回', () => {
    const r = run({ seq: 5 })
    for (const seq of [5, 4, 1]) {
      const res = reduceActivity(r, ev(seq, { type: 'step-start', stepId: 's1' }))
      expect(res.status).toBe('duplicate')
      expect(res.run).toBe(r)
    }
  })

  test('断档不归并，并让调用方知道', () => {
    const r = run({ seq: 5 })
    const res = reduceActivity(r, ev(7, { type: 'step-start', stepId: 's1' }))
    expect(res.status).toBe('gap')
    expect(res.run).toBe(r)
    expect(res.run.seq).toBe(5)
  })

  test('只接受 seq 恰好是 run.seq + 1，并推进 run.seq', () => {
    const res = reduceActivity(run({ seq: 5 }), ev(6, { type: 'step-start', stepId: 's1' }))
    expect(res.status).toBe('applied')
    expect(res.run.seq).toBe(6)
  })

  test('属于另一个运行的事件不归并', () => {
    const r = run()
    const res = reduceActivity(r, {
      runId: 'other',
      seq: 1,
      at: 1,
      type: 'step-done',
      stepId: 's1'
    })
    expect(res.status).toBe('foreign')
    expect(res.run).toBe(r)
  })
})

describe('步骤状态到图标状态', () => {
  test('七种状态一一对应', () => {
    const expected: Record<ActivityStepStatus, StepIconState> = {
      pending: 'todo',
      running: 'running',
      'needs-me': 'waiting',
      stalled: 'stuck',
      stopped: 'stopped',
      failed: 'failed',
      done: 'done'
    }
    for (const [status, icon] of Object.entries(expected)) {
      expect(stepIconState(status as ActivityStepStatus)).toBe(icon)
    }
    expect(new Set(Object.values(expected)).size).toBe(7)
  })
})

describe('deriveAssistantState', () => {
  const cases: [ActivityPhase, Partial<ActivityRun>, { state: AssistantState; count?: number }][] =
    [
      ['idle', {}, { state: 'resting' }],
      ['running', { activity: 'checking' }, { state: 'checking' }],
      ['running', { activity: 'running' }, { state: 'running' }],
      ['running', { activity: 'drafting' }, { state: 'drafting' }],
      [
        'needs-me',
        {
          steps: [step('a', { status: 'needs-me' }), step('b', { status: 'needs-me' }), step('c')]
        },
        { state: 'waiting', count: 2 }
      ],
      ['stalled', {}, { state: 'stuck' }],
      ['stopped', {}, { state: 'stuck' }],
      ['failed', {}, { state: 'error' }],
      ['done', {}, { state: 'done' }]
    ]
  test.each(cases)('阶段 %s %j → %j', (phase, patch, expected) => {
    expect(deriveAssistantState(run({ phase, ...patch }))).toEqual(expected)
  })

  test('八种助手状态都能派生出来', () => {
    const states = new Set(
      cases.map(([phase, patch]) => deriveAssistantState(run({ phase, ...patch })).state)
    )
    expect(states).toEqual(
      new Set(['resting', 'checking', 'running', 'drafting', 'waiting', 'done', 'stuck', 'error'])
    )
  })
})

describe('pickFocusStepId', () => {
  const two = run({
    steps: [
      step('a', { status: 'running', lastActivityAt: 100 }),
      step('b', { status: 'running', lastActivityAt: 200 })
    ]
  })

  test('没有进行中的步骤时没有焦点', () => {
    expect(pickFocusStepId(run(), null, 0, 900)).toBeNull()
  })

  test('没有当前焦点时取最近有动静的那一步', () => {
    expect(pickFocusStepId(two, null, 0, 900)).toBe('b')
  })

  test('时间相同取靠前的', () => {
    const tie = run({
      steps: [
        step('a', { status: 'running', lastActivityAt: 5 }),
        step('b', { status: 'running', lastActivityAt: 5 })
      ]
    })
    expect(pickFocusStepId(tie, null, 0, 900)).toBe('a')
  })

  test('当前焦点还在进行中：停留不够不换，够了才换', () => {
    expect(pickFocusStepId(two, 'a', 899, 900)).toBe('a')
    expect(pickFocusStepId(two, 'a', 900, 900)).toBe('b')
  })

  test('当前焦点结束或停下时立即换，不等停留', () => {
    const r = run({
      steps: [
        step('a', { status: 'done', lastActivityAt: 100 }),
        step('b', { status: 'running', lastActivityAt: 200 })
      ]
    })
    expect(pickFocusStepId(r, 'a', 0, 900)).toBe('b')
  })

  test('停留为 0 时立即跟到最新的一步', () => {
    expect(pickFocusStepId(two, 'a', 0, 0)).toBe('b')
  })
})
