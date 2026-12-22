// 阶段 3 契约 13.2「Gateway 上报」— 计划上报、当前步骤键、live、中止时的副作用规则。
//
// 两层：createStepReporter 的单元行为（假的 onToolEvent 事件序列），以及经 runHeadlessAgent /
// POST /api/ai/agent-run 的整条链（真 plan_update 工具 + MockLanguageModelV3）。后端接口用假钩子
// cfg.reportMatterStep、cfg.reportMatterPlan 代替。1B 的上报器测试在 step_reporter.test.ts。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { simulateReadableStream, tool, type ToolSet } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { z } from 'zod'

import { ActiveRunRegistry } from '../../src/ai-gateway/activeRuns'
import { startAiGatewayServer, type AiGatewayHandle } from '../../src/ai-gateway/server'
import { runHeadlessAgent, type HeadlessToolEvent } from '../../src/ai-gateway/agentRun'
import type { AiGatewayConfig } from '../../src/ai-gateway/config'
import { DomainError, MailAgentDomainClient } from '../../src/ai-gateway/python/domainClient'
import type {
  DomainMatterPlanReport,
  DomainMatterStepReport
} from '../../src/ai-gateway/python/domainTypes'
import {
  createStepReporter,
  PLAN_GOAL_MAX_CHARS,
  PLAN_STEP_KEY_MAX_CHARS,
  PLAN_STEP_NOTE_MAX_CHARS,
  PLAN_STEP_TITLE_MAX_CHARS,
  SIDE_EFFECT_TOOL_NAMES,
  STEP_REPORT_TIMEOUT_MS,
  type StepReporterOpts
} from '../../src/ai-gateway/stepReporter'
import { createPlanTools } from '../../src/ai-gateway/tools/plan'
import type { AgentRunSpec } from '../../src/shared/api/types'

// 记下 handleAgentRun 交给上报器的参数，用来核对钩子和中止信号的接线；行为仍是真实现。
const reporterOpts = vi.hoisted(() => [] as StepReporterOpts[])
vi.mock('../../src/ai-gateway/stepReporter', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/ai-gateway/stepReporter')>()
  return {
    ...real,
    createStepReporter: (opts: StepReporterOpts) => {
      reporterOpts.push(opts)
      return real.createStepReporter(opts)
    }
  }
})

const handles: AiGatewayHandle[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  reporterOpts.length = 0
  while (handles.length) await handles.pop()!.close()
})

const PLAN_KEYS = new Set(['job_id', 'goal', 'steps'])
const PLAN_STEP_KEYS = new Set(['key', 'title', 'status', 'note'])

/** 两个钩子写进同一份日志，用来看计划和调用的先后。 */
type Sent =
  | { kind: 'step'; body: DomainMatterStepReport }
  | { kind: 'plan'; body: DomainMatterPlanReport }

function recorder(): {
  sent: Sent[]
  report: NonNullable<AiGatewayConfig['reportMatterStep']>
  reportPlan: NonNullable<AiGatewayConfig['reportMatterPlan']>
} {
  const sent: Sent[] = []
  return {
    sent,
    report: async (_p, _d, body) => {
      sent.push({ kind: 'step', body })
      return { applied: true }
    },
    reportPlan: async (_p, _d, body) => {
      sent.push({ kind: 'plan', body })
      return { applied: true }
    }
  }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve()
}

function reporterWith(over?: Partial<StepReporterOpts>): {
  sent: Sent[]
  onToolEvent: ReturnType<typeof createStepReporter>
} {
  const r = recorder()
  const onToolEvent = createStepReporter({
    publicId: 'MAT-000042',
    dispatchId: 3,
    jobId: 7,
    report: r.report,
    reportPlan: r.reportPlan,
    ...over
  })
  return { sent: r.sent, onToolEvent }
}

type PlanStep = { id: string; title: string; status: string; note?: string }

/** 一次 plan_update 的起止。 */
function planCall(
  onToolEvent: ReturnType<typeof createStepReporter>,
  callId: string,
  input: unknown,
  ok = true
): void {
  onToolEvent({ phase: 'start', callId, toolName: 'plan_update', input })
  onToolEvent({ phase: 'end', callId, ok })
}

function plan(steps: PlanStep[], goal = '回签补充协议'): { goal: string; steps: PlanStep[] } {
  return { goal, steps }
}

function stepStarts(sent: Sent[]): Extract<DomainMatterStepReport, { phase: 'start' }>[] {
  return sent.flatMap((s) => (s.kind === 'step' && s.body.phase === 'start' ? [s.body] : []))
}

// ── 计划上报 ─────────────────────────────────────────────────────────────────────────────────

describe('createStepReporter — plan_update', () => {
  test('成功的 plan_update 只报一条计划，起止都不生成调用上报', async () => {
    const { sent, onToolEvent } = reporterWith()
    planCall(
      onToolEvent,
      'call_p',
      plan([
        { id: 's1', title: '找合同', status: 'in_progress' },
        { id: 's2', title: '核对条款', status: 'pending', note: '先看第 3 条' }
      ])
    )
    await flush()
    expect(sent).toEqual([
      {
        kind: 'plan',
        body: {
          job_id: 7,
          goal: '回签补充协议',
          steps: [
            { key: 's1', title: '找合同', status: 'in_progress' },
            { key: 's2', title: '核对条款', status: 'pending', note: '先看第 3 条' }
          ]
        }
      }
    ])
  })

  // 出错和被拒在排空循环里都是 ok:false 的结束（agentRun.ts 的 toolEventOf）。
  test('失败的 plan_update 什么都不报', async () => {
    const { sent, onToolEvent } = reporterWith()
    planCall(onToolEvent, 'call_p', plan([{ id: 's1', title: '找合同', status: 'pending' }]), false)
    await flush()
    expect(sent).toEqual([])
  })

  test.each([
    ['缺目标', { steps: [{ id: 's1', title: 'a', status: 'pending' }] }],
    ['目标为空白', { goal: '  ', steps: [] }],
    [
      '步骤编号重复',
      plan([
        { id: 's1', title: 'a', status: 'pending' },
        { id: 's1', title: 'b', status: 'pending' }
      ])
    ],
    [
      '超过 12 步',
      plan(Array.from({ length: 13 }, (_, i) => ({ id: `s${i}`, title: 't', status: 'pending' })))
    ],
    ['状态不在词表里', plan([{ id: 's1', title: 'a', status: 'running' }])],
    ['入参不是对象', 'not a plan']
  ])('入参按 planUpdateSchema 解析失败（%s）：不上报，当前步骤键不变', async (_label, bad) => {
    const { sent, onToolEvent } = reporterWith()
    planCall(onToolEvent, 'call_p1', plan([{ id: 'keep', title: '保留', status: 'in_progress' }]))
    planCall(onToolEvent, 'call_p2', bad)
    onToolEvent({ phase: 'start', callId: 'call_1', toolName: 'email_body', input: {} })
    await flush()
    expect(sent.filter((s) => s.kind === 'plan')).toHaveLength(1)
    expect(sent.filter((s) => s.kind === 'step')).toHaveLength(1)
    expect(stepStarts(sent)[0].plan_step_key).toBe('keep')
  })

  test('计划上报体只有 plan_update 的目标、步骤编号、标题、状态、备注', async () => {
    const { sent, onToolEvent } = reporterWith()
    planCall(onToolEvent, 'call_p', {
      goal: '目标',
      secret: 'TOP-LEVEL-EXTRA',
      steps: [{ id: 's1', title: '标题', status: 'done', note: '结论', secret: 'STEP-EXTRA' }]
    })
    await flush()
    expect(sent).toHaveLength(1)
    const body = sent[0].body as DomainMatterPlanReport
    expect(new Set(Object.keys(body))).toEqual(PLAN_KEYS)
    for (const step of body.steps) {
      for (const key of Object.keys(step)) expect(PLAN_STEP_KEYS.has(key), key).toBe(true)
    }
    expect(JSON.stringify(body)).not.toContain('EXTRA')
  })

  test('各字段按码点截长：目标 2000、编号 200、标题 1000、备注 4000；空备注不带', async () => {
    const { sent, onToolEvent } = reporterWith()
    planCall(onToolEvent, 'call_p', {
      goal: '😀'.repeat(PLAN_GOAL_MAX_CHARS + 3),
      steps: [
        {
          id: 'k'.repeat(PLAN_STEP_KEY_MAX_CHARS + 1),
          title: '题'.repeat(PLAN_STEP_TITLE_MAX_CHARS + 5),
          status: 'in_progress',
          note: '😀'.repeat(PLAN_STEP_NOTE_MAX_CHARS + 1)
        },
        { id: 's2', title: '短', status: 'pending', note: '   ' }
      ]
    })
    onToolEvent({ phase: 'start', callId: 'call_1', toolName: 'email_body', input: {} })
    await flush()
    const body = sent[0].body as DomainMatterPlanReport
    expect(body.goal).toBe('😀'.repeat(PLAN_GOAL_MAX_CHARS))
    expect(body.steps[0].key).toBe('k'.repeat(PLAN_STEP_KEY_MAX_CHARS))
    expect(body.steps[0].title).toBe('题'.repeat(PLAN_STEP_TITLE_MAX_CHARS))
    expect(body.steps[0].note).toBe('😀'.repeat(PLAN_STEP_NOTE_MAX_CHARS))
    expect('note' in body.steps[1]).toBe(false)
    // 当前步骤键用截长后的编号，和计划上报体里的一致。
    expect(stepStarts(sent)[0].plan_step_key).toBe('k'.repeat(PLAN_STEP_KEY_MAX_CHARS))
  })

  test('计划先于之后的调用到达：计划请求没结束，后面的调用开始不发', async () => {
    const order: string[] = []
    const resolvers: Array<() => void> = []
    const hold = (label: string) => (): Promise<unknown> => {
      order.push(label)
      return new Promise((resolve) => resolvers.push(() => resolve({ applied: true })))
    }
    const onToolEvent = createStepReporter({
      publicId: 'MAT-1',
      dispatchId: 1,
      jobId: 1,
      report: vi.fn((_p, _d, body: DomainMatterStepReport) => hold(`step:${body.call_id}`)()),
      reportPlan: vi.fn(() => hold('plan')())
    })
    onToolEvent({ phase: 'start', callId: 'call_0', toolName: 'email_body', input: {} })
    planCall(onToolEvent, 'call_p', plan([{ id: 's1', title: 'a', status: 'in_progress' }]))
    onToolEvent({ phase: 'start', callId: 'call_1', toolName: 'email_body', input: {} })
    await flush()
    expect(order).toEqual(['step:call_0'])
    resolvers[0]()
    await flush()
    expect(order).toEqual(['step:call_0', 'plan'])
    resolvers[1]()
    await flush()
    expect(order).toEqual(['step:call_0', 'plan', 'step:call_1'])
  })

  test('计划钩子永不返回：2 秒后中止，队列继续', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'debug').mockImplementation(() => {})
    const signals: AbortSignal[] = []
    const report = vi.fn(async () => ({ applied: true }))
    const onToolEvent = createStepReporter({
      publicId: 'MAT-1',
      dispatchId: 1,
      jobId: 1,
      report,
      reportPlan: (_p, _d, _b, s) => {
        signals.push(s)
        return new Promise<unknown>(() => {})
      }
    })
    planCall(onToolEvent, 'call_p', plan([{ id: 's1', title: 'a', status: 'pending' }]))
    onToolEvent({ phase: 'start', callId: 'call_1', toolName: 'email_body', input: {} })
    await vi.advanceTimersByTimeAsync(STEP_REPORT_TIMEOUT_MS - 1)
    expect(report).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(signals[0].aborted).toBe(true)
    expect(report).toHaveBeenCalledTimes(1)
  })

  test('没有计划钩子：plan_update 仍不生成调用上报，其他调用照常', async () => {
    const r = recorder()
    const onToolEvent = createStepReporter({
      publicId: 'MAT-1',
      dispatchId: 1,
      jobId: 1,
      report: r.report
    })
    planCall(onToolEvent, 'call_p', plan([{ id: 's1', title: 'a', status: 'pending' }]))
    onToolEvent({ phase: 'start', callId: 'call_1', toolName: 'email_body', input: {} })
    onToolEvent({ phase: 'end', callId: 'call_1', ok: true })
    await flush()
    expect(r.sent.map((s) => s.kind)).toEqual(['step', 'step'])
    expect(r.sent.every((s) => s.kind === 'step' && s.body.call_id === 'call_1')).toBe(true)
  })

  test('日志只写任务号和错误码，不写计划文字和工具入参', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const onToolEvent = createStepReporter({
      publicId: 'MAT-1',
      dispatchId: 1,
      jobId: 41,
      report: async () => ({ applied: true }),
      reportPlan: () =>
        Promise.reject(new DomainError('E_INVALID_ARG', 'body.goal: 计划机密文字 rejected'))
    })
    planCall(
      onToolEvent,
      'call_p',
      plan([{ id: 's1', title: '机密标题', status: 'pending' }], '计划机密文字')
    )
    await flush()
    expect(debug).toHaveBeenCalledTimes(1)
    const logged = JSON.stringify(debug.mock.calls)
    expect(logged).toContain('41')
    expect(logged).toContain('E_INVALID_ARG')
    expect(logged).not.toContain('机密')
  })
})

// ── 当前步骤键 ───────────────────────────────────────────────────────────────────────────────

describe('createStepReporter — 当前步骤键', () => {
  test.each([
    [
      '第一个进行中的',
      [
        { id: 'a', title: 'a', status: 'done' },
        { id: 'b', title: 'b', status: 'pending' },
        { id: 'c', title: 'c', status: 'in_progress' },
        { id: 'd', title: 'd', status: 'in_progress' }
      ],
      'c'
    ],
    [
      '没有进行中的就第一个未开始的',
      [
        { id: 'a', title: 'a', status: 'done' },
        { id: 'b', title: 'b', status: 'blocked' },
        { id: 'c', title: 'c', status: 'pending' },
        { id: 'd', title: 'd', status: 'pending' }
      ],
      'c'
    ],
    [
      '再没有就最后一个',
      [
        { id: 'a', title: 'a', status: 'done' },
        { id: 'b', title: 'b', status: 'unavailable' },
        { id: 'c', title: 'c', status: 'done' }
      ],
      'c'
    ]
  ])('%s', async (_label, steps, expected) => {
    const { sent, onToolEvent } = reporterWith()
    planCall(onToolEvent, 'call_p', plan(steps))
    onToolEvent({ phase: 'start', callId: 'call_1', toolName: 'email_body', input: {} })
    await flush()
    expect(stepStarts(sent)[0].plan_step_key).toBe(expected)
  })

  test('还没有计划时为空：调用开始的上报体和 1B 一样，没有 plan_step_key', async () => {
    const { sent, onToolEvent } = reporterWith()
    onToolEvent({ phase: 'start', callId: 'call_1', toolName: 'email_body', input: {} })
    await flush()
    expect(stepStarts(sent)).toEqual([
      { job_id: 7, phase: 'start', call_id: 'call_1', tool_name: 'email_body' }
    ])
  })

  test('计划为空时为空，之前的步骤键被清掉', async () => {
    const { sent, onToolEvent } = reporterWith()
    planCall(onToolEvent, 'call_p1', plan([{ id: 's1', title: 'a', status: 'in_progress' }]))
    onToolEvent({ phase: 'start', callId: 'call_1', toolName: 'email_body', input: {} })
    planCall(onToolEvent, 'call_p2', plan([]))
    onToolEvent({ phase: 'start', callId: 'call_2', toolName: 'email_body', input: {} })
    await flush()
    const starts = stepStarts(sent)
    expect(starts[0].plan_step_key).toBe('s1')
    expect('plan_step_key' in starts[1]).toBe(false)
  })

  test('跟着最近一次成功的计划走；失败的 plan_update 不改它', async () => {
    const { sent, onToolEvent } = reporterWith()
    planCall(
      onToolEvent,
      'call_p1',
      plan([
        { id: 's1', title: 'a', status: 'in_progress' },
        { id: 's2', title: 'b', status: 'pending' }
      ])
    )
    onToolEvent({ phase: 'start', callId: 'call_1', toolName: 'email_body', input: {} })
    planCall(
      onToolEvent,
      'call_p2',
      plan([
        { id: 's1', title: 'a', status: 'done' },
        { id: 's2', title: 'b', status: 'in_progress' }
      ])
    )
    onToolEvent({ phase: 'start', callId: 'call_2', toolName: 'email_body', input: {} })
    planCall(onToolEvent, 'call_p3', plan([{ id: 'zz', title: 'z', status: 'in_progress' }]), false)
    onToolEvent({ phase: 'start', callId: 'call_3', toolName: 'email_body', input: {} })
    await flush()
    expect(stepStarts(sent).map((s) => s.plan_step_key)).toEqual(['s1', 's2', 's2'])
  })
})

// ── live、parent_call_id ────────────────────────────────────────────────────────────────────

describe('createStepReporter — live 和 parent_call_id', () => {
  test.each([
    ['browser', 'browser'],
    ['desktop', 'computer'],
    ['auto', 'computer'],
    [undefined, 'computer']
  ])('computer_use_run 的 target_hint 为 %s 时 live 是 %s', async (hint, expected) => {
    const { sent, onToolEvent } = reporterWith()
    onToolEvent({
      phase: 'start',
      callId: 'call_cu',
      toolName: 'computer_use_run',
      input: { goal: '打开页面', ...(hint !== undefined ? { target_hint: hint } : {}) }
    })
    await flush()
    expect(stepStarts(sent)[0].live).toBe(expected)
  })

  test('别的工具没有 live 键，哪怕入参里有 target_hint', async () => {
    const { sent, onToolEvent } = reporterWith()
    onToolEvent({
      phase: 'start',
      callId: 'call_1',
      toolName: 'web_fetch',
      input: { target_hint: 'browser' }
    })
    await flush()
    expect('live' in stepStarts(sent)[0]).toBe(false)
  })

  test('parent_call_id 原样透传；不合调用编号字符集的不带', async () => {
    const { sent, onToolEvent } = reporterWith()
    onToolEvent({
      phase: 'start',
      callId: 'call_c1',
      toolName: 'email_body',
      input: {},
      parentCallId: 'call_parent'
    })
    onToolEvent({
      phase: 'start',
      callId: 'call_c2',
      toolName: 'email_body',
      input: {},
      parentCallId: 'bad id/with space'
    })
    await flush()
    const starts = stepStarts(sent)
    expect(starts[0].parent_call_id).toBe('call_parent')
    expect('parent_call_id' in starts[1]).toBe(false)
  })
})

// ── 中止时不报带副作用调用的失败结束 ─────────────────────────────────────────────────────────

describe('createStepReporter — 中止时的副作用规则', () => {
  const endsOf = (sent: Sent[]): Array<{ call_id: string; ok: boolean }> =>
    sent.flatMap((s) =>
      s.kind === 'step' && s.body.phase === 'end'
        ? [{ call_id: s.body.call_id, ok: s.body.ok }]
        : []
    )

  test('镜像就是契约 3.8 的三个工具', () => {
    expect([...SIDE_EFFECT_TOOL_NAMES]).toEqual([
      'library_append',
      'computer_use_run',
      'email_draft_reply'
    ])
  })

  test.each(SIDE_EFFECT_TOOL_NAMES.map((name) => [name]))(
    '%s：信号已触发时失败结束不上报，开始照常',
    async (toolName) => {
      const stop = new AbortController()
      const { sent, onToolEvent } = reporterWith({ abortSignal: stop.signal })
      onToolEvent({ phase: 'start', callId: 'call_w', toolName, input: {} })
      stop.abort('E_RUN_STOPPED')
      onToolEvent({ phase: 'end', callId: 'call_w', ok: false })
      await flush()
      expect(stepStarts(sent).map((s) => s.call_id)).toEqual(['call_w'])
      expect(endsOf(sent)).toEqual([])
    }
  )

  test('信号没触发时，带副作用调用的失败结束照常上报', async () => {
    const stop = new AbortController()
    const { sent, onToolEvent } = reporterWith({ abortSignal: stop.signal })
    onToolEvent({ phase: 'start', callId: 'call_w', toolName: 'library_append', input: {} })
    onToolEvent({ phase: 'end', callId: 'call_w', ok: false })
    stop.abort()
    await flush()
    expect(endsOf(sent)).toEqual([{ call_id: 'call_w', ok: false }])
  })

  test('成功结束任何时候都上报', async () => {
    const stop = new AbortController()
    const { sent, onToolEvent } = reporterWith({ abortSignal: stop.signal })
    onToolEvent({ phase: 'start', callId: 'call_w', toolName: 'library_append', input: {} })
    stop.abort()
    onToolEvent({ phase: 'end', callId: 'call_w', ok: true })
    await flush()
    expect(endsOf(sent)).toEqual([{ call_id: 'call_w', ok: true }])
  })

  test('不带副作用的工具不受影响：信号已触发时失败结束照常上报', async () => {
    const stop = new AbortController()
    const { sent, onToolEvent } = reporterWith({ abortSignal: stop.signal })
    onToolEvent({ phase: 'start', callId: 'call_r', toolName: 'email_search_fulltext', input: {} })
    stop.abort()
    onToolEvent({ phase: 'end', callId: 'call_r', ok: false })
    await flush()
    expect(endsOf(sent)).toEqual([{ call_id: 'call_r', ok: false }])
  })

  test('没有中止信号时行为同 1B', async () => {
    const { sent, onToolEvent } = reporterWith()
    onToolEvent({ phase: 'start', callId: 'call_w', toolName: 'computer_use_run', input: {} })
    onToolEvent({ phase: 'end', callId: 'call_w', ok: false })
    await flush()
    expect(endsOf(sent)).toEqual([{ call_id: 'call_w', ok: false }])
  })
})

// ── 整条链 ──────────────────────────────────────────────────────────────────────────────────

const USAGE = {
  inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 7, text: 7, reasoning: 0 }
}
const OUTPUT_SECRET = 'TOOL-OUTPUT-SECRET-5d1e'

/** 第一步 plan_update，第二步一次检索，第三步收尾出文字。 */
function planThenSearchModel(): MockLanguageModelV3 {
  let step = 0
  const toolStep = (toolCallId: string, toolName: string, input: unknown) => ({
    stream: simulateReadableStream({
      chunks: [
        { type: 'stream-start' as const, warnings: [] },
        { type: 'tool-call' as const, toolCallId, toolName, input: JSON.stringify(input) },
        {
          type: 'finish' as const,
          finishReason: { unified: 'tool-calls' as const, raw: undefined },
          usage: USAGE
        }
      ]
    })
  })
  return new MockLanguageModelV3({
    doStream: async () => {
      step += 1
      if (step === 1) {
        return toolStep('call_plan', 'plan_update', {
          goal: '回签补充协议',
          steps: [
            { id: 's1', title: '找合同', status: 'in_progress' },
            { id: 's2', title: '核对条款', status: 'pending' }
          ]
        })
      }
      if (step === 2) return toolStep('call_1', 'email_search_fulltext', { query: '合同' })
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'stream-start' as const, warnings: [] },
            { type: 'text-start' as const, id: '1' },
            { type: 'text-delta' as const, id: '1', delta: '查完了。' },
            { type: 'text-end' as const, id: '1' },
            {
              type: 'finish' as const,
              finishReason: { unified: 'stop' as const, raw: undefined },
              usage: USAGE
            }
          ]
        })
      }
    }
  })
}

function probeTools(onSearch?: () => void): ToolSet {
  return {
    ...createPlanTools(),
    email_search_fulltext: tool({
      description: 'probe',
      inputSchema: z.object({ query: z.string() }),
      execute: async () => {
        onSearch?.()
        return { hits: [{ text: OUTPUT_SECRET }] }
      }
    })
  }
}

function probeCfg(over?: Partial<AiGatewayConfig>): AiGatewayConfig {
  return {
    port: 0,
    baseUrl: 'https://crs.example/api',
    apiKey: 'sk-test',
    model: 'claude-sonnet-4-6',
    createModel: () => planThenSearchModel(),
    buildTools: () => probeTools(),
    persistTurn: () => {},
    ...over
  }
}

function makeItemRunSpec(): AgentRunSpec {
  return {
    jobId: 7,
    agentId: 'matter_item:MAT-000042:9',
    agentTitle: '行动项',
    runKind: 'matter_item_run',
    matterItem: {
      matterId: 42,
      publicId: 'MAT-000042',
      matterTitle: 'Atlas rollout',
      itemId: 9,
      itemTitle: '回签补充协议',
      dispatchId: 3
    },
    trigger: { kind: 'manual', firedAt: '2026-08-25T09:00:00Z' },
    prompt: { taskPrompt: '查一下合同' },
    model: 'claude-sonnet-4-6',
    toolPolicy: { allowedTools: [], skills: ['email', 'search'] },
    budget: { maxRunSeconds: 1800 },
    sessionTitle: '行动项 · 回签补充协议'
  } as AgentRunSpec
}

const EXPECTED_CHAIN = ['plan', 'step:start:call_1', 'step:end:call_1']

function labels(sent: Sent[]): string[] {
  return sent.map((s) => (s.kind === 'plan' ? 'plan' : `step:${s.body.phase}:${s.body.call_id}`))
}

describe('runHeadlessAgent — 真 plan_update 经上报器', () => {
  test('计划先到，之后的调用归到进行中的步骤；plan_update 没有调用行，上报里没有工具输出', async () => {
    const r = recorder()
    await runHeadlessAgent(
      probeCfg(),
      {
        jobId: 7,
        spec: makeItemRunSpec(),
        sessionId: null,
        onToolEvent: createStepReporter({
          publicId: 'MAT-000042',
          dispatchId: 3,
          jobId: 7,
          report: r.report,
          reportPlan: r.reportPlan
        })
      },
      new AbortController().signal
    )
    await flush()
    expect(labels(r.sent)).toEqual(EXPECTED_CHAIN)
    expect(r.sent[0].body).toEqual({
      job_id: 7,
      goal: '回签补充协议',
      steps: [
        { key: 's1', title: '找合同', status: 'in_progress' },
        { key: 's2', title: '核对条款', status: 'pending' }
      ]
    })
    expect(stepStarts(r.sent)[0]).toEqual({
      job_id: 7,
      phase: 'start',
      call_id: 'call_1',
      tool_name: 'email_search_fulltext',
      caption: '合同',
      plan_step_key: 's1'
    })
    expect(JSON.stringify(r.sent)).not.toContain(OUTPUT_SECRET)
    expect(JSON.stringify(r.sent)).not.toContain('call_plan')
  })
})

/** 第一步两个入参不合模式的调用（plan_update 和一次检索），第二步一次正常检索，第三步收尾。 */
function invalidInputThenSearchModel(): MockLanguageModelV3 {
  let step = 0
  const call = (toolCallId: string, toolName: string, input: unknown) => ({
    type: 'tool-call' as const,
    toolCallId,
    toolName,
    input: JSON.stringify(input)
  })
  const finish = (unified: 'tool-calls' | 'stop') => ({
    type: 'finish' as const,
    finishReason: { unified, raw: undefined },
    usage: USAGE
  })
  return new MockLanguageModelV3({
    doStream: async () => {
      step += 1
      if (step === 1) {
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start' as const, warnings: [] },
              call('call_bad_plan', 'plan_update', {
                goal: '回签补充协议',
                steps: [{ id: 's1', title: '找合同', status: 'bogus' }]
              }),
              call('call_bad_search', 'email_search_fulltext', { query: 123 }),
              finish('tool-calls')
            ]
          })
        }
      }
      if (step === 2) {
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start' as const, warnings: [] },
              call('call_1', 'email_search_fulltext', { query: '合同' }),
              finish('tool-calls')
            ]
          })
        }
      }
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'stream-start' as const, warnings: [] },
            { type: 'text-start' as const, id: '1' },
            { type: 'text-delta' as const, id: '1', delta: '查完了。' },
            { type: 'text-end' as const, id: '1' },
            finish('stop')
          ]
        })
      }
    }
  })
}

describe('runHeadlessAgent — 入参不合模式的调用不交给上报器', () => {
  test('没有开始的调用，结束也不交出；plan_update 不生成调用行，计划也不报', async () => {
    const events: HeadlessToolEvent[] = []
    await runHeadlessAgent(
      probeCfg({ createModel: () => invalidInputThenSearchModel() }),
      { jobId: 7, spec: makeItemRunSpec(), sessionId: null, onToolEvent: (e) => events.push(e) },
      new AbortController().signal
    )
    expect(events.map((e) => `${e.phase}:${e.callId}`)).toEqual(['start:call_1', 'end:call_1'])
  })

  test('经真上报器：后端只收到合法那次调用的起止', async () => {
    const r = recorder()
    await runHeadlessAgent(
      probeCfg({ createModel: () => invalidInputThenSearchModel() }),
      {
        jobId: 7,
        spec: makeItemRunSpec(),
        sessionId: null,
        onToolEvent: createStepReporter({
          publicId: 'MAT-000042',
          dispatchId: 3,
          jobId: 7,
          report: r.report,
          reportPlan: r.reportPlan
        })
      },
      new AbortController().signal
    )
    await flush()
    expect(labels(r.sent)).toEqual(['step:start:call_1', 'step:end:call_1'])
  })
})

describe('POST /api/ai/agent-run — 计划钩子和合并中止信号交给上报器', () => {
  const postAgentRun = (base: string): Promise<Response> =>
    fetch(`${base}/api/ai/agent-run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: 7, claimToken: 'tok' })
    })

  test('行动项运行：计划经 reportMatterPlan 先于之后的调用到达', async () => {
    const r = recorder()
    const handle = await startAiGatewayServer(
      probeCfg({
        fetchAgentRunSpec: async () => makeItemRunSpec(),
        createAgentSession: () => 55,
        reportMatterStep: r.report,
        reportMatterPlan: r.reportPlan
      })
    )
    handles.push(handle)
    const res = await postAgentRun(`http://127.0.0.1:${handle.port}`)
    expect(res.status).toBe(200)
    await vi.waitFor(() => expect(r.sent).toHaveLength(EXPECTED_CHAIN.length))
    expect(labels(r.sent)).toEqual(EXPECTED_CHAIN)
  })

  test('上报器拿到的中止信号就是本轮的合并信号：停止这一轮会让它触发', async () => {
    const registry = new ActiveRunRegistry()
    let abortedDuringRun: boolean | null = null
    const r = recorder()
    const handle = await startAiGatewayServer(
      probeCfg({
        fetchAgentRunSpec: async () => makeItemRunSpec(),
        createAgentSession: () => 55,
        reportMatterStep: r.report,
        reportMatterPlan: r.reportPlan,
        activeRuns: registry,
        buildTools: () =>
          probeTools(() => {
            const signal = reporterOpts[0]?.abortSignal
            const before = signal?.aborted
            registry.stop(55)
            const after = signal?.aborted
            abortedDuringRun = before === false && after === true
          })
      })
    )
    handles.push(handle)
    const res = await postAgentRun(`http://127.0.0.1:${handle.port}`)
    expect(res.status).toBe(200)
    expect(reporterOpts).toHaveLength(1)
    expect(reporterOpts[0].reportPlan).toBe(r.reportPlan)
    expect(abortedDuringRun).toBe(true)
  })
})

// ── 客户端 ─────────────────────────────────────────────────────────────────────────────────

describe('MailAgentDomainClient.reportMatterPlan', () => {
  test('POST 到这一派发的 /plan，带本地令牌，请求体原样', async () => {
    const calls: Array<{
      url: string
      method?: string
      headers: Record<string, string>
      body?: unknown
    }> = []
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({
        url: String(input),
        method: init?.method,
        headers: (init?.headers as Record<string, string>) ?? {},
        body: init?.body
      })
      return new Response(
        JSON.stringify({ status: 'success', data: { applied: true, seq: 1, plan_rev: 1 } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }) as unknown as typeof fetch
    const client = new MailAgentDomainClient({
      baseUrl: 'http://127.0.0.1:8200/api',
      localToken: 'local-tok',
      fetchImpl
    })
    const body: DomainMatterPlanReport = {
      job_id: 7,
      goal: '目标',
      steps: [{ key: 's1', title: '标题', status: 'pending' }]
    }
    const out = await client.reportMatterPlan('MAT-000042', 3, body)
    expect(out).toEqual({ applied: true, seq: 1, plan_rev: 1 })
    expect(calls).toHaveLength(1)
    expect(calls[0].method).toBe('POST')
    expect(calls[0].url).toBe('http://127.0.0.1:8200/api/matters/MAT-000042/item-dispatches/3/plan')
    expect(calls[0].headers['X-MailAgent-Local-Token']).toBe('local-tok')
    expect(JSON.parse(calls[0].body as string)).toEqual(body)
  })
})
