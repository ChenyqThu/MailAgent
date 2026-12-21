// 步骤数据层里计划相关的部分（阶段 3 契约 12.6）：快照把调用折进计划步骤，事件的步骤编号取法，
// 等回答时的阶段，网页版只给浏览器类调用留实时观看。

import { QueryClient } from '@tanstack/react-query'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const ipc = vi.hoisted(() => ({ available: true }))
vi.mock('@shared/ipc/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/ipc/client')>()),
  canInvokeElectronIpc: () => ipc.available
}))

import {
  applyRunStepMessage,
  matterRunStepsKey,
  snapshotToEntry,
  wireEventToActivity,
  type MatterRunStepMessage,
  type MatterRunStepsEntry,
  type MatterRunStepWireEvent
} from '@shared/components/matters/steps/runSteps'
import i18n from '@shared/i18n'
import type { MatterRunStepsSnapshotDto } from '@shared/types/openapi.gen'

await i18n.changeLanguage('zh-CN')
const t = i18n.t

const T0 = Date.UTC(2026, 11, 19, 9, 0)
const PID = 'MAT-0044'

type Calls = MatterRunStepsSnapshotDto['steps']

function call(id: string, patch: Partial<Calls[number]> = {}): Calls[number] {
  return {
    call_id: id,
    tool_name: 'email_search',
    caption: null,
    state: 'done',
    started_at_ms: T0,
    duration_ms: 10,
    ...patch
  }
}

function snapshot(patch: Partial<MatterRunStepsSnapshotDto> = {}): MatterRunStepsSnapshotDto {
  return {
    run_id: 'job:31',
    job_id: 31,
    dispatch_id: 5,
    item_id: 12,
    dispatch_state: 'running',
    outcome: 'running',
    error_code: null,
    started_at_ms: T0,
    ended_at_ms: null,
    seq: 6,
    steps: [],
    ...patch
  }
}

beforeEach(() => {
  ipc.available = true
})

describe('快照：计划步骤', () => {
  test('没归步的调用按一调用一步放在前面，归步的调用折进计划步骤，保持开始顺序', () => {
    const entry = snapshotToEntry(
      snapshot({
        plan_goal: '整理报价',
        steps: [
          call('c1', { step_id: 'p1', started_at_ms: T0 + 1 }),
          call('c0', { started_at_ms: T0 }),
          call('c2', { step_id: 'p1', started_at_ms: T0 + 2, state: 'running', duration_ms: null })
        ],
        plan_steps: [
          { step_id: 'p1', title: '查报价', status: 'running' },
          { step_id: 'p2', title: '写草稿', status: 'pending' }
        ]
      }),
      t
    )
    expect(entry.planGoal).toBe('整理报价')
    expect(entry.run.steps.map((s) => [s.id, s.planned ?? false])).toEqual([
      ['c0', false],
      ['p1', true],
      ['p2', true]
    ])
    const p1 = entry.run.steps[1]!
    expect(p1).toMatchObject({ title: '查报价', status: 'running' })
    expect(p1.calls.map((c) => [c.id, c.status])).toEqual([
      ['c1', 'done'],
      ['c2', 'running']
    ])
    expect(entry.run.steps[2]!.calls).toEqual([])
    expect(entry.run.steps[0]!.calls.map((c) => c.id)).toEqual(['c0'])
  })

  test('step_id 对不上任何计划步骤的调用不丢，按一调用一步显示', () => {
    const entry = snapshotToEntry(
      snapshot({
        steps: [call('c1', { step_id: 'p9' })],
        plan_steps: [{ step_id: 'p1', title: '一', status: 'pending' }]
      }),
      t
    )
    expect(entry.run.steps.map((s) => s.id)).toEqual(['c1', 'p1'])
  })

  test('没有计划（缺字段）的快照和 1B 一致，计划目标为空', () => {
    const entry = snapshotToEntry(snapshot({ steps: [call('c1')] }), t)
    expect(entry.planGoal).toBeNull()
    expect(entry.waitingOn).toBeNull()
    expect(entry.run.steps.map((s) => [s.id, s.planned])).toEqual([['c1', undefined]])
  })

  test('计划步骤的状态和备注照搬，等我的那一步带派发编号拼出的决策卡编号', () => {
    const entry = snapshotToEntry(
      snapshot({
        dispatch_state: 'awaiting_input',
        outcome: 'awaiting_input',
        plan_steps: [
          { step_id: 'p1', title: '一', status: 'done' },
          { step_id: 'p2', title: '二', status: 'needs-me' },
          { step_id: 'p3', title: '三', status: 'stopped', note: '这一步没有权限' }
        ]
      }),
      t
    )
    expect(entry.run.steps.map((s) => [s.status, s.decisionId, s.note])).toEqual([
      ['done', undefined, undefined],
      ['needs-me', 'dispatch:5', undefined],
      ['stopped', undefined, '这一步没有权限']
    ])
  })

  test('等回答：有计划读作 needs-me（不收起），没有计划仍是 done', () => {
    const base = { dispatch_state: 'awaiting_input', outcome: 'awaiting_input' } as const
    expect(
      snapshotToEntry(
        snapshot({ ...base, plan_steps: [{ step_id: 'p1', title: '一', status: 'needs-me' }] }),
        t
      ).run.phase
    ).toBe('needs-me')
    expect(snapshotToEntry(snapshot({ ...base, plan_steps: [] }), t).run.phase).toBe('done')
    expect(snapshotToEntry(snapshot({ ...base }), t).run.phase).toBe('done')
  })

  test('异常结束的字段原样搬运；接口没给的按不能继续、已花 0', () => {
    const full = snapshotToEntry(
      snapshot({
        end_class: 'truncated',
        resumable: true,
        budget_usd: 2.5,
        spent_usd: 2.7,
        error_code: 'E_BUDGET_TASK'
      }),
      t,
      'M-1'
    )
    expect(full).toMatchObject({
      endClass: 'truncated',
      resumable: true,
      budgetUsd: 2.5,
      spentUsd: 2.7,
      publicId: 'M-1'
    })
    const bare = snapshotToEntry(snapshot({}), t)
    expect(bare).toMatchObject({
      endClass: null,
      resumable: false,
      budgetUsd: null,
      spentUsd: 0,
      publicId: null
    })
  })

  test('排队说明：搬运 waiting_on', () => {
    const entry = snapshotToEntry(
      snapshot({ dispatch_state: 'queued', outcome: 'queued', waiting_on: 'same_matter' }),
      t
    )
    expect(entry.waitingOn).toBe('same_matter')
    expect(entry.run.phase).toBe('idle')
  })
})

describe('实时观看的入口', () => {
  const live = [
    call('cb', { live: 'browser', state: 'running', duration_ms: null }),
    call('cc', { live: 'computer', state: 'running', duration_ms: null })
  ]

  test('桌面应用：两类调用都保留 live', () => {
    const entry = snapshotToEntry(snapshot({ steps: live }), t)
    expect(entry.run.steps.map((s) => s.calls[0]!.live)).toEqual(['browser', 'computer'])
  })

  test('网页版没有 IPC：只留浏览器类，电脑类去掉', () => {
    ipc.available = false
    const entry = snapshotToEntry(snapshot({ steps: live }), t)
    expect(entry.run.steps.map((s) => s.calls[0]!.live)).toEqual(['browser', undefined])
  })

  test('事件的 tool-start 同样处理 live', () => {
    const ev: MatterRunStepWireEvent = {
      seq: 7,
      at_ms: T0,
      type: 'tool-start',
      call_id: 'cc',
      step_id: 'p1',
      tool_name: 'computer_use_run',
      live: 'computer'
    }
    expect(wireEventToActivity('job:31', ev, t)).toMatchObject({ call: { live: 'computer' } })
    ipc.available = false
    expect(wireEventToActivity('job:31', ev, t)).not.toHaveProperty('call.live')
  })
})

describe('事件：步骤编号', () => {
  const run = 'job:31'

  test('归步的调用用 step_id，没归步的用 call_id；计划步骤的 step-start 只有 step_id', () => {
    const at_ms = T0
    expect(
      wireEventToActivity(run, { seq: 1, at_ms, type: 'step-start', step_id: 'p1' }, t)
    ).toMatchObject({ type: 'step-start', stepId: 'p1' })
    expect(
      wireEventToActivity(
        run,
        {
          seq: 2,
          at_ms,
          type: 'tool-start',
          call_id: 'c1',
          step_id: 'p1',
          tool_name: 'email_search'
        },
        t
      )
    ).toMatchObject({ type: 'tool-start', stepId: 'p1', call: { id: 'c1' } })
    expect(
      wireEventToActivity(
        run,
        { seq: 3, at_ms, type: 'tool-end', call_id: 'c1', step_id: 'p1', ok: true, duration_ms: 5 },
        t
      )
    ).toMatchObject({ type: 'tool-end', stepId: 'p1', callId: 'c1' })
    expect(
      wireEventToActivity(
        run,
        { seq: 4, at_ms, type: 'tool-end', call_id: 'c2', ok: false, duration_ms: null },
        t
      )
    ).toMatchObject({ type: 'tool-end', stepId: 'c2', callId: 'c2' })
  })

  test('plan 事件映射成计划步骤，null 的备注变为空', () => {
    expect(
      wireEventToActivity(
        run,
        {
          seq: 1,
          at_ms: T0,
          type: 'plan',
          goal: '目标',
          steps: [
            { step_id: 'p1', title: '一', status: 'running', note: null },
            { step_id: 'p2', title: '二', status: 'stopped', note: '没权限' }
          ]
        },
        t
      )
    ).toMatchObject({
      type: 'plan',
      steps: [
        { id: 'p1', title: '一', status: 'running', note: undefined },
        { id: 'p2', title: '二', status: 'stopped', note: '没权限' }
      ]
    })
  })
})

describe('事件写缓存', () => {
  function seeded(): { client: QueryClient; get: () => MatterRunStepsEntry } {
    const client = new QueryClient()
    client.setQueryData(matterRunStepsKey(PID), [
      snapshotToEntry(snapshot({ seq: 0, plan_steps: [], steps: [] }), t)
    ])
    return {
      client,
      get: () => client.getQueryData<MatterRunStepsEntry[]>(matterRunStepsKey(PID))![0]!
    }
  }
  const msg = (events: MatterRunStepWireEvent[]): MatterRunStepMessage => ({
    public_id: PID,
    item_id: 12,
    dispatch_id: 5,
    run_id: 'job:31',
    events
  })

  test('计划事件之后计划目标和计划步骤进缓存；步骤的调用事件落到计划步骤上；改计划保留调用；运行中整轮恒为 running', () => {
    const { client, get } = seeded()
    applyRunStepMessage(
      client,
      msg([
        {
          seq: 1,
          at_ms: T0,
          type: 'plan',
          goal: '整理报价',
          steps: [
            { step_id: 'p1', title: '查报价', status: 'pending' },
            { step_id: 'p2', title: '写草稿', status: 'pending' }
          ]
        },
        { seq: 2, at_ms: T0, type: 'step-start', step_id: 'p1' },
        {
          seq: 3,
          at_ms: T0,
          type: 'tool-start',
          call_id: 'c1',
          step_id: 'p1',
          tool_name: 'email_search'
        },
        {
          seq: 4,
          at_ms: T0,
          type: 'tool-end',
          call_id: 'c1',
          step_id: 'p1',
          ok: false,
          duration_ms: 9
        }
      ]),
      t
    )
    expect(get().planGoal).toBe('整理报价')
    expect(get().run.phase).toBe('running')
    expect(get().run.steps.map((s) => [s.id, s.status])).toEqual([
      ['p1', 'running'],
      ['p2', 'pending']
    ])
    expect(get().run.steps[0]!.calls.map((c) => [c.id, c.status])).toEqual([['c1', 'failed']])

    applyRunStepMessage(
      client,
      msg([
        {
          seq: 5,
          at_ms: T0,
          type: 'plan',
          goal: '改了目标',
          steps: [
            { step_id: 'p1', title: '查报价（改）', status: 'done' },
            { step_id: 'p3', title: '补充', status: 'pending' }
          ]
        }
      ]),
      t
    )
    expect(get().planGoal).toBe('改了目标')
    expect(get().run.steps.map((s) => [s.id, s.status])).toEqual([
      ['p1', 'done'],
      ['p3', 'pending']
    ])
    expect(get().run.steps[0]!.calls.map((c) => c.id)).toEqual(['c1'])
  })
})

describe('计划步骤那一行「正在做什么」', () => {
  const plan = [{ step_id: 'p1', title: '查报价', status: 'running' as const }]
  const tool = t('chat.toolTitle.email_search')

  test('快照：取最近一次调用；有工作说明带上，没有只用工具标题，没有调用不设', () => {
    const withCaption = snapshotToEntry(
      snapshot({
        plan_steps: plan,
        steps: [
          call('c1', { step_id: 'p1', caption: '旧的' }),
          call('c2', { step_id: 'p1', caption: '合同续签' })
        ]
      }),
      t
    )
    expect(withCaption.run.steps[0]!.work).toBe(`${tool}：合同续签`)
    const noCaption = snapshotToEntry(
      snapshot({ plan_steps: plan, steps: [call('c1', { step_id: 'p1' })] }),
      t
    )
    expect(noCaption.run.steps[0]!.work).toBe(tool)
    const none = snapshotToEntry(snapshot({ plan_steps: plan }), t)
    expect(none.run.steps[0]!.work).toBeUndefined()
  })

  test('事件：归步的 tool-start 更新这一行；没有计划的调用不走这条', () => {
    const planned = wireEventToActivity(
      'job:31',
      {
        seq: 1,
        at_ms: T0,
        type: 'tool-start',
        call_id: 'c1',
        step_id: 'p1',
        tool_name: 'email_search',
        caption: '续签'
      },
      t
    )
    expect(planned).toMatchObject({ work: `${tool}：续签` })
    const loose = wireEventToActivity(
      'job:31',
      {
        seq: 2,
        at_ms: T0,
        type: 'tool-start',
        call_id: 'c2',
        tool_name: 'email_search',
        caption: '续签'
      },
      t
    )
    expect(loose).not.toHaveProperty('work')
  })

  test('事件写缓存后计划步骤的 work 更新；带链接的说明原样保留', () => {
    const client = new QueryClient()
    client.setQueryData(matterRunStepsKey(PID), [
      snapshotToEntry(snapshot({ seq: 0, plan_steps: plan }), t)
    ])
    const text = '<a href="https://example.test/x">合同</a>'
    applyRunStepMessage(
      client,
      {
        public_id: PID,
        item_id: 12,
        dispatch_id: 5,
        run_id: 'job:31',
        events: [
          {
            seq: 1,
            at_ms: T0,
            type: 'tool-start',
            call_id: 'c1',
            step_id: 'p1',
            tool_name: 'email_search',
            caption: text
          }
        ]
      },
      t
    )
    const e = client.getQueryData<MatterRunStepsEntry[]>(matterRunStepsKey(PID))![0]!
    expect(e.run.steps[0]!.work).toBe(`${tool}：${text}`)
  })
})
