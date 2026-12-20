// 阶段 1B 契约 9.1「1B-2（Gateway）」— 行动项运行的步骤上报。
//
// 两层：createStepReporter 的单元行为（请求体、白名单、字符集、串行队列、超时、吞错），以及经
// runHeadlessAgent / POST /api/ai/agent-run 的整条链（真 prepareChatRun + streamText + 工具执行，
// MockLanguageModelV3 出两次工具调用）。后端写入接口用假钩子 cfg.reportMatterStep 代替。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { simulateReadableStream, tool, type ToolSet } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { z } from 'zod'

import { startAiGatewayServer, type AiGatewayHandle } from '../../src/ai-gateway/server'
import { runHeadlessAgent, type HeadlessToolEvent } from '../../src/ai-gateway/agentRun'
import type { AiGatewayConfig } from '../../src/ai-gateway/config'
import type { DomainMatterStepReport } from '../../src/ai-gateway/python/domainTypes'
import {
  createStepReporter,
  STEP_CAPTION_MAX_CHARS,
  STEP_QUEUE_MAX_PENDING,
  STEP_REPORT_TIMEOUT_MS,
  stepCaption
} from '../../src/ai-gateway/stepReporter'
import type { AgentRunSpec } from '../../src/shared/api/types'

const handles: AiGatewayHandle[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  while (handles.length) await handles.pop()!.close()
})

/** 契约 6.3 请求体允许的字段。 */
const START_KEYS = new Set(['job_id', 'phase', 'call_id', 'tool_name', 'caption'])
const END_KEYS = new Set(['job_id', 'phase', 'call_id', 'ok', 'duration_ms'])

const OUTPUT_SECRET = 'TOOL-OUTPUT-SECRET-7f3a'
const ERROR_SECRET = 'TOOL-ERROR-SECRET-91bc'

type ReportCall = {
  publicId: string
  dispatchId: number
  body: DomainMatterStepReport
  signal: AbortSignal
}

function recordingHook(calls: ReportCall[]): NonNullable<AiGatewayConfig['reportMatterStep']> {
  return async (publicId, dispatchId, body, signal) => {
    calls.push({ publicId, dispatchId, body, signal })
    return { applied: true, seq: calls.length }
  }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

// ── createStepReporter 单元行为 ────────────────────────────────────────────────────────────────

describe('createStepReporter', () => {
  test('一对 start、end 按 6.3 的形状发出，路径参数来自锚点，耗时非负', async () => {
    const calls: ReportCall[] = []
    const onToolEvent = createStepReporter({
      publicId: 'MAT-000042',
      dispatchId: 3,
      jobId: 7,
      report: recordingHook(calls)
    })
    onToolEvent({ phase: 'start', callId: 'call_1', toolName: 'email_body', input: { id: 1 } })
    onToolEvent({ phase: 'end', callId: 'call_1', ok: true })
    await flush()
    expect(calls.map((c) => [c.publicId, c.dispatchId])).toEqual([
      ['MAT-000042', 3],
      ['MAT-000042', 3]
    ])
    expect(calls[0].body).toEqual({
      job_id: 7,
      phase: 'start',
      call_id: 'call_1',
      tool_name: 'email_body'
    })
    const end = calls[1].body as Extract<DomainMatterStepReport, { phase: 'end' }>
    expect(end).toMatchObject({ job_id: 7, phase: 'end', call_id: 'call_1', ok: true })
    expect(end.duration_ms).toBeGreaterThanOrEqual(0)
    expect(Number.isInteger(end.duration_ms)).toBe(true)
  })

  test('没收到开始的结束不带 duration_ms', async () => {
    const calls: ReportCall[] = []
    const onToolEvent = createStepReporter({
      publicId: 'MAT-1',
      dispatchId: 1,
      jobId: 1,
      report: recordingHook(calls)
    })
    onToolEvent({ phase: 'end', callId: 'orphan', ok: false })
    await flush()
    expect(calls.map((c) => c.body)).toEqual([
      { job_id: 1, phase: 'end', call_id: 'orphan', ok: false }
    ])
  })

  test('调用 id 不合 6.3 字符集时，这次调用的开始和结束都不上报', async () => {
    const calls: ReportCall[] = []
    const onToolEvent = createStepReporter({
      publicId: 'MAT-1',
      dispatchId: 1,
      jobId: 1,
      report: recordingHook(calls)
    })
    for (const bad of ['', 'has space', 'slash/x', 'x'.repeat(129), '中文']) {
      onToolEvent({ phase: 'start', callId: bad, toolName: 'email_body', input: {} })
      onToolEvent({ phase: 'end', callId: bad, ok: true })
    }
    onToolEvent({ phase: 'start', callId: 'ok_id-1.a:b', toolName: 'email_body', input: {} })
    await flush()
    expect(calls.map((c) => c.body.call_id)).toEqual(['ok_id-1.a:b'])
  })

  test('上报是串行的：上一个请求结束才发下一个', async () => {
    const resolvers: Array<() => void> = []
    const report = vi.fn(
      () =>
        new Promise<unknown>((resolve) => {
          resolvers.push(() => resolve({ applied: true }))
        })
    )
    const onToolEvent = createStepReporter({ publicId: 'MAT-1', dispatchId: 1, jobId: 1, report })
    onToolEvent({ phase: 'start', callId: 'a', toolName: 't', input: {} })
    onToolEvent({ phase: 'end', callId: 'a', ok: true })
    onToolEvent({ phase: 'start', callId: 'b', toolName: 't', input: {} })
    await flush()
    expect(report).toHaveBeenCalledTimes(1)
    resolvers[0]()
    await flush()
    expect(report).toHaveBeenCalledTimes(2)
    resolvers[1]()
    await flush()
    expect(report).toHaveBeenCalledTimes(3)
    const order = report.mock.calls.map((args) => {
      const body = (args as unknown[])[2] as DomainMatterStepReport
      return `${body.phase}:${body.call_id}`
    })
    expect(order).toEqual(['start:a', 'end:a', 'start:b'])
  })

  test('钩子永不返回：2 秒后中止这一个，队列继续', async () => {
    vi.useFakeTimers()
    const signals: AbortSignal[] = []
    const report = vi.fn((_p: string, _d: number, _b: DomainMatterStepReport, s: AbortSignal) => {
      signals.push(s)
      return new Promise<unknown>(() => {})
    })
    const onToolEvent = createStepReporter({ publicId: 'MAT-1', dispatchId: 1, jobId: 1, report })
    onToolEvent({ phase: 'start', callId: 'a', toolName: 't', input: {} })
    onToolEvent({ phase: 'end', callId: 'a', ok: true })
    expect(report).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(STEP_REPORT_TIMEOUT_MS - 1)
    expect(report).toHaveBeenCalledTimes(1)
    expect(signals[0].aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(signals[0].aborted).toBe(true)
    expect(report).toHaveBeenCalledTimes(2)
  })

  test(`等待的请求超过 ${STEP_QUEUE_MAX_PENDING} 个时丢弃新的`, async () => {
    vi.useFakeTimers()
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    const report = vi.fn(() => new Promise<unknown>(() => {}))
    const onToolEvent = createStepReporter({ publicId: 'MAT-1', dispatchId: 1, jobId: 1, report })
    const total = STEP_QUEUE_MAX_PENDING + 40
    for (let i = 0; i < total; i++) {
      expect(() =>
        onToolEvent({ phase: 'start', callId: `c${i}`, toolName: 't', input: {} })
      ).not.toThrow()
    }
    // 第一个已经在途，另外 64 个在等，其余丢弃。
    await vi.advanceTimersByTimeAsync(STEP_REPORT_TIMEOUT_MS * (total + 5))
    expect(report).toHaveBeenCalledTimes(STEP_QUEUE_MAX_PENDING + 1)
    const sent = report.mock.calls.map(
      (args) => ((args as unknown[])[2] as DomainMatterStepReport).call_id
    )
    expect(sent).toEqual(Array.from({ length: STEP_QUEUE_MAX_PENDING + 1 }, (_, i) => `c${i}`))
    // 丢弃和后面的超时失败合起来，这一轮只记一条调试日志。
    expect(debug).toHaveBeenCalledTimes(1)
  })

  test('钩子同步抛错、返回失败：onToolEvent 不抛，后续照常发，只记一条调试日志', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {})
    let n = 0
    const report = vi.fn(() => {
      n += 1
      if (n === 1) throw new Error('sync boom')
      return Promise.reject(new Error('async boom'))
    })
    const onToolEvent = createStepReporter({ publicId: 'MAT-1', dispatchId: 1, jobId: 1, report })
    expect(() =>
      onToolEvent({ phase: 'start', callId: 'a', toolName: 't', input: {} })
    ).not.toThrow()
    expect(() => onToolEvent({ phase: 'end', callId: 'a', ok: true })).not.toThrow()
    expect(() =>
      onToolEvent({ phase: 'start', callId: 'b', toolName: 't', input: {} })
    ).not.toThrow()
    await flush()
    expect(report).toHaveBeenCalledTimes(3)
    expect(debug).toHaveBeenCalledTimes(1)
  })
})

describe('stepCaption — 工作说明的白名单', () => {
  test('表里的工具取到清洗、截断后的说明', () => {
    const raw =
      '  合同\u0000条款\n\t续签\u202E反转\u2066隔离\u0085  ' + '很长的检索词'.repeat(30) + '😀'
    const caption = stepCaption('email_search_fulltext', { query: raw, limit: 5 })
    expect(caption).toBeDefined()
    expect(Array.from(caption!)).toHaveLength(STEP_CAPTION_MAX_CHARS)
    expect(caption!.startsWith('合同 条款 续签反转隔离 很长的检索词')).toBe(true)
    expect(caption).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/)
    expect(caption).not.toMatch(/\s{2}/)
  })

  test('按码点截断，不切开代理对', () => {
    const caption = stepCaption('library_search', { q: '😀'.repeat(STEP_CAPTION_MAX_CHARS + 5) })
    expect(caption).toBe('😀'.repeat(STEP_CAPTION_MAX_CHARS))
  })

  test('只取登记的那一个参数', () => {
    expect(stepCaption('library_search', { q: '服务协议', query: '别的' })).toBe('服务协议')
    expect(stepCaption('library_search', { query: '服务协议' })).toBeUndefined()
  })

  test('不在表里的工具、取到的不是字符串、清洗后为空：都没有说明', () => {
    expect(stepCaption('email_body', { query: '不该取' })).toBeUndefined()
    expect(stepCaption('matter_item_report', { summary: '写入类工具不登记' })).toBeUndefined()
    expect(stepCaption('email_search_fulltext', { query: 42 })).toBeUndefined()
    expect(stepCaption('email_search_fulltext', { query: ' \u0000\n ' })).toBeUndefined()
    expect(stepCaption('email_search_fulltext', undefined)).toBeUndefined()
    expect(stepCaption('constructor', { constructor: 'x' })).toBeUndefined()
  })

  test('请求体：表里的工具带 caption，不在表里的工具没有 caption 键', async () => {
    const calls: ReportCall[] = []
    const onToolEvent = createStepReporter({
      publicId: 'MAT-1',
      dispatchId: 1,
      jobId: 1,
      report: recordingHook(calls)
    })
    onToolEvent({ phase: 'start', callId: 'a', toolName: 'matter_find', input: { q: 'Atlas' } })
    onToolEvent({ phase: 'start', callId: 'b', toolName: 'email_body', input: { q: 'Atlas' } })
    await flush()
    expect(calls[0].body).toEqual({
      job_id: 1,
      phase: 'start',
      call_id: 'a',
      tool_name: 'matter_find',
      caption: 'Atlas'
    })
    expect('caption' in calls[1].body).toBe(false)
  })
})

// ── 整条链：runHeadlessAgent 和 POST /api/ai/agent-run ─────────────────────────────────────────

const USAGE = {
  inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 7, text: 7, reasoning: 0 }
}

/** 第一步并发调用两个工具，第二步收尾出文字。 */
function twoToolCallModel(): MockLanguageModelV3 {
  let step = 0
  return new MockLanguageModelV3({
    doStream: async () => {
      step += 1
      if (step === 1) {
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start' as const, warnings: [] },
              {
                type: 'tool-call' as const,
                toolCallId: 'call_1',
                toolName: 'email_search_fulltext',
                input: JSON.stringify({ query: '合同\n续签' })
              },
              {
                type: 'tool-call' as const,
                toolCallId: 'call_2',
                toolName: 'library_search',
                input: JSON.stringify({ q: '服务协议' })
              },
              {
                type: 'finish' as const,
                finishReason: { unified: 'tool-calls' as const, raw: undefined },
                usage: USAGE
              }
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

/** 两个类为 read 的工具（行动项运行的工具面会放行）：一个返回带特殊字符串的输出，一个抛错。 */
function probeTools(): ToolSet {
  return {
    email_search_fulltext: tool({
      description: 'probe',
      inputSchema: z.object({ query: z.string() }),
      execute: async () => ({ hits: [{ text: OUTPUT_SECRET }] })
    }),
    library_search: tool({
      description: 'probe',
      inputSchema: z.object({ q: z.string() }),
      execute: async (): Promise<{ hits: unknown[] }> => {
        throw new Error(ERROR_SECRET)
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
    createModel: () => twoToolCallModel(),
    buildTools: () => probeTools(),
    persistTurn: () => {},
    ...over
  }
}

function makeItemRunSpec(over?: Partial<AgentRunSpec>): AgentRunSpec {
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
    sessionTitle: '行动项 · 回签补充协议',
    ...over
  } as AgentRunSpec
}

function assertOnlyContractFields(calls: ReportCall[]): void {
  for (const { body } of calls) {
    const allowed = body.phase === 'start' ? START_KEYS : END_KEYS
    for (const key of Object.keys(body)) expect(allowed.has(key), key).toBe(true)
  }
  const wire = JSON.stringify(calls.map((c) => c.body))
  expect(wire).not.toContain(OUTPUT_SECRET)
  expect(wire).not.toContain(ERROR_SECRET)
}

describe('runHeadlessAgent — onToolEvent', () => {
  test('两次工具调用：两对 start、end，每对先开始后结束，出错的那次 ok 为 false', async () => {
    const events: HeadlessToolEvent[] = []
    await runHeadlessAgent(
      probeCfg(),
      {
        jobId: 7,
        spec: makeItemRunSpec(),
        sessionId: null,
        onToolEvent: (e) => events.push(e)
      },
      new AbortController().signal
    )
    const starts = events.filter((e) => e.phase === 'start')
    expect(starts.map((e) => [e.callId, e.toolName])).toEqual([
      ['call_1', 'email_search_fulltext'],
      ['call_2', 'library_search']
    ])
    for (const id of ['call_1', 'call_2']) {
      const startAt = events.findIndex((e) => e.phase === 'start' && e.callId === id)
      const endAt = events.findIndex((e) => e.phase === 'end' && e.callId === id)
      expect(startAt).toBeGreaterThanOrEqual(0)
      expect(endAt).toBeGreaterThan(startAt)
    }
    expect(events.filter((e) => e.phase === 'end')).toEqual(
      expect.arrayContaining([
        { phase: 'end', callId: 'call_1', ok: true },
        { phase: 'end', callId: 'call_2', ok: false }
      ])
    )
    expect(events).toHaveLength(4)
    // end 事件本身没有任何装输出的字段。
    expect(JSON.stringify(events)).not.toContain(OUTPUT_SECRET)
    expect(JSON.stringify(events)).not.toContain(ERROR_SECRET)
  })

  test('上报器经整条链：请求体只有 6.3 的字段，没有工具输出和错误文字', async () => {
    const calls: ReportCall[] = []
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
          report: recordingHook(calls)
        })
      },
      new AbortController().signal
    )
    await flush()
    expect(calls).toHaveLength(4)
    assertOnlyContractFields(calls)
    const starts = calls.filter((c) => c.body.phase === 'start').map((c) => c.body)
    expect(starts).toEqual([
      {
        job_id: 7,
        phase: 'start',
        call_id: 'call_1',
        tool_name: 'email_search_fulltext',
        caption: '合同 续签'
      },
      {
        job_id: 7,
        phase: 'start',
        call_id: 'call_2',
        tool_name: 'library_search',
        caption: '服务协议'
      }
    ])
    for (const { body } of calls) {
      if (body.phase === 'end') expect(body.duration_ms).toBeGreaterThanOrEqual(0)
    }
  })

  test.each([
    [
      '同步抛错',
      (): Promise<unknown> => {
        throw new Error('sync boom')
      }
    ],
    ['返回失败', (): Promise<unknown> => Promise.reject(new Error('async boom'))],
    ['永不返回', (): Promise<unknown> => new Promise(() => {})]
  ])('上报钩子%s：结果和不接上报器时相同，返回不被推迟', async (_label, hook) => {
    vi.spyOn(console, 'debug').mockImplementation(() => {})
    const baseline = await runHeadlessAgent(
      probeCfg(),
      { jobId: 7, spec: makeItemRunSpec(), sessionId: 55 },
      new AbortController().signal
    )
    const report = vi.fn(hook)
    const t0 = performance.now()
    const withReporter = await runHeadlessAgent(
      probeCfg(),
      {
        jobId: 7,
        spec: makeItemRunSpec(),
        sessionId: 55,
        onToolEvent: createStepReporter({ publicId: 'MAT-000042', dispatchId: 3, jobId: 7, report })
      },
      new AbortController().signal
    )
    const elapsed = performance.now() - t0
    expect(report).toHaveBeenCalled()
    expect(withReporter).toEqual(baseline)
    // 四个请求若被串行等待，最慢要 4 × 2 秒；运行在第一个超时之前就返回了。
    expect(elapsed).toBeLessThan(STEP_REPORT_TIMEOUT_MS)
  })

  test('onToolEvent 自己抛错：运行结果不变', async () => {
    const baseline = await runHeadlessAgent(
      probeCfg(),
      { jobId: 7, spec: makeItemRunSpec(), sessionId: 55 },
      new AbortController().signal
    )
    const result = await runHeadlessAgent(
      probeCfg(),
      {
        jobId: 7,
        spec: makeItemRunSpec(),
        sessionId: 55,
        onToolEvent: () => {
          throw new Error('observer boom')
        }
      },
      new AbortController().signal
    )
    expect(result).toEqual(baseline)
  })
})

describe('POST /api/ai/agent-run — 只为行动项运行建上报器', () => {
  async function startWith(cfg: Partial<AiGatewayConfig>): Promise<string> {
    const handle = await startAiGatewayServer({ ...probeCfg(), ...cfg })
    handles.push(handle)
    return `http://127.0.0.1:${handle.port}`
  }

  const postAgentRun = (base: string): Promise<Response> =>
    fetch(`${base}/api/ai/agent-run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: 7, claimToken: 'tok' })
    })

  test('行动项运行：钩子收到这一派发的四次上报，请求体只有 6.3 的字段', async () => {
    const calls: ReportCall[] = []
    const base = await startWith({
      fetchAgentRunSpec: async () => makeItemRunSpec(),
      createAgentSession: () => 55,
      reportMatterStep: recordingHook(calls)
    })
    const res = await postAgentRun(base)
    expect(res.status).toBe(200)
    await vi.waitFor(() => expect(calls).toHaveLength(4))
    expect(calls.every((c) => c.publicId === 'MAT-000042' && c.dispatchId === 3)).toBe(true)
    expect(calls.every((c) => c.body.job_id === 7)).toBe(true)
    assertOnlyContractFields(calls)
  })

  test('钩子永不返回：响应和不接钩子时相同，不被推迟', async () => {
    const baseBase = await startWith({
      fetchAgentRunSpec: async () => makeItemRunSpec(),
      createAgentSession: () => 55
    })
    const baseline = await (await postAgentRun(baseBase)).json()

    const report = vi.fn(() => new Promise<unknown>(() => {}))
    const base = await startWith({
      fetchAgentRunSpec: async () => makeItemRunSpec(),
      createAgentSession: () => 55,
      reportMatterStep: report
    })
    const t0 = performance.now()
    const res = await postAgentRun(base)
    const body = await res.json()
    const elapsed = performance.now() - t0
    expect(res.status).toBe(200)
    expect(report).toHaveBeenCalled()
    expect(body).toEqual(baseline)
    expect(elapsed).toBeLessThan(STEP_REPORT_TIMEOUT_MS)
  })

  test.each([
    [
      '定时跟进（matter_followup）',
      () =>
        makeItemRunSpec({
          runKind: 'matter_followup',
          matter: { id: 42, publicId: 'MAT-000042', title: 'Atlas rollout', runId: 7 }
        } as Partial<AgentRunSpec>)
    ],
    [
      '自定义智能体',
      () =>
        makeItemRunSpec({
          runKind: undefined,
          matterItem: undefined,
          agentId: 'dms',
          trigger: { kind: 'cron', firedAt: '2026-07-03T09:00:00Z' },
          toolPolicy: { allowedTools: ['email_search_fulltext', 'library_search'] }
        } as Partial<AgentRunSpec>)
    ],
    [
      '锚点缺 dispatchId',
      () =>
        makeItemRunSpec({
          matterItem: { matterId: 42, publicId: 'MAT-000042', itemId: 9 }
        } as unknown as Partial<AgentRunSpec>)
    ],
    [
      '锚点 publicId 为空',
      () =>
        makeItemRunSpec({
          matterItem: { matterId: 42, publicId: '', itemId: 9, dispatchId: 3 }
        } as unknown as Partial<AgentRunSpec>)
    ]
  ])('%s：不建上报器，钩子一次都不调用', async (_label, spec) => {
    const report = vi.fn(async () => ({ applied: true }))
    const base = await startWith({
      fetchAgentRunSpec: async () => spec(),
      createAgentSession: () => 55,
      reportMatterStep: report
    })
    const res = await postAgentRun(base)
    expect(res.status).toBe(200)
    await flush()
    expect(report).not.toHaveBeenCalled()
  })
})
