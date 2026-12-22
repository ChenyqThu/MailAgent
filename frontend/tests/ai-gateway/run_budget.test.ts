// 阶段 3 契约 13.2「Gateway 预算和停止」的预算一半：8.3、8.4、12.2、12.3。
//
// 两层：RunCostMeter 的计价和终止条件（三种来源、取最差、>= 命中、上限和限额码的解析），以及经
// runHeadlessAgent / POST /api/ai/agent-run 的整条链（MockLanguageModelV3，不发真实请求）：命中后
// 不再开始下一步、各结局都带 costUsd 和 costSource、聊天路径的 stopWhen 不变。

import { afterEach, describe, expect, test } from 'vitest'
import { APICallError, simulateReadableStream, tool, type ToolSet } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { z } from 'zod'

import { runHeadlessAgent } from '../../src/ai-gateway/agentRun'
import { prepareChatRun } from '../../src/ai-gateway/chatRun'
import type { AiGatewayConfig } from '../../src/ai-gateway/config'
import { costUsdFor } from '../../src/ai-gateway/modelCost'
import {
  FALLBACK_FLAT_USD_PER_STEP,
  parseCostLimitCode,
  parseMaxCostUsd,
  RunCostMeter,
  stepCostOf
} from '../../src/ai-gateway/runBudget'
import { startAiGatewayServer, type AiGatewayHandle } from '../../src/ai-gateway/server'
import type { AgentRunSpec } from '../../src/shared/api/types'

const handles: AiGatewayHandle[] = []
afterEach(async () => {
  while (handles.length) await handles.pop()!.close()
})

/** 价格表里没有的模型编号：有用量时走保守费率。 */
const UNPRICED_MODEL = 'unpriced-test-model'

/** 1000 输入、2000 输出：保守费率下 (1000×15 + 2000×75) / 1e6 = 0.165 美元一步。 */
const RATE_USAGE = {
  inputTokens: { total: 1000, noCache: 1000, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 2000, text: 2000, reasoning: 0 }
}
const RATE_STEP_USD = 0.165

/** 供应商没报用量：每步按 0.50 美元。 */
const NO_USAGE = {
  inputTokens: {
    total: undefined,
    noCache: undefined,
    cacheRead: undefined,
    cacheWrite: undefined
  },
  outputTokens: { total: undefined, text: undefined, reasoning: undefined }
}

type V3Usage = typeof RATE_USAGE | typeof NO_USAGE

function toolStep(callId: string, usage: V3Usage, toolName = 'email_search_fulltext') {
  return {
    stream: simulateReadableStream({
      chunks: [
        { type: 'stream-start' as const, warnings: [] },
        {
          type: 'tool-call' as const,
          toolCallId: callId,
          toolName,
          input: JSON.stringify({ query: '合同' })
        },
        {
          type: 'finish' as const,
          finishReason: { unified: 'tool-calls' as const, raw: undefined },
          usage
        }
      ]
    })
  }
}

function textStep(usage: V3Usage) {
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
          usage
        }
      ]
    })
  }
}

/** 每一步都调一次检索，永不自己结束；calls 记模型被调了几次（= 开始了几步）。 */
function loopingModel(usage: V3Usage, calls: { n: number }): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doStream: async () => {
      calls.n += 1
      return toolStep(`call_${calls.n}`, usage)
    }
  })
}

function searchTools(onSearch?: () => void): ToolSet {
  return {
    email_search_fulltext: tool({
      description: 'probe',
      inputSchema: z.object({ query: z.string() }),
      execute: async () => {
        onSearch?.()
        return { hits: [] }
      }
    })
  }
}

function itemSpec(budget: Record<string, unknown> = {}): AgentRunSpec {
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
    model: UNPRICED_MODEL,
    toolPolicy: { allowedTools: [], skills: ['email', 'search'] },
    budget: { maxRunSeconds: 1800, ...budget },
    sessionTitle: '行动项 · 回签补充协议'
  } as AgentRunSpec
}

function cfgWith(model: MockLanguageModelV3, over?: Partial<AiGatewayConfig>): AiGatewayConfig {
  return {
    port: 0,
    baseUrl: 'https://crs.example/api',
    apiKey: 'sk-test',
    model: 'claude-sonnet-4-6',
    createModel: () => model,
    buildTools: () => searchTools(),
    persistTurn: () => {},
    ...over
  }
}

function sdkUsage(input: number, output: number, cacheRead = 0, cacheWrite = 0) {
  return {
    inputTokens: input,
    inputTokenDetails: {
      noCacheTokens: undefined,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite
    },
    outputTokens: output,
    outputTokenDetails: { textTokens: undefined, reasoningTokens: undefined },
    totalTokens: input + output
  }
}

// ── 计价 ─────────────────────────────────────────────────────────────────────────────────────

describe('stepCostOf — 8.4 的三种来源', () => {
  test('价格表有价：用价格表，来源 catalog', () => {
    const usage = sdkUsage(1000, 2000)
    const expected = costUsdFor(
      'claude-sonnet-4-6',
      { inputTokens: 1000, outputTokens: 2000, cacheReadTokens: 0, cacheWriteTokens: 0 },
      'anthropic'
    )
    expect(expected).not.toBeNull()
    const cost = stepCostOf('claude-sonnet-4-6', usage, 'anthropic')
    expect(cost.source).toBe('catalog')
    expect(cost.usd).toBeCloseTo(expected as number, 12)
  })

  test('有用量、查不到价格：按每百万 15 / 75 / 1.5 / 18.75 美元估，来源 fallback_rate', () => {
    // inputTokens 是含缓存的总数：未缓存 = 5800 − 4000 − 800 = 1000。
    const cost = stepCostOf(UNPRICED_MODEL, sdkUsage(5800, 2000, 4000, 800))
    expect(cost.source).toBe('fallback_rate')
    expect(cost.usd).toBeCloseTo((1000 * 15 + 2000 * 75 + 4000 * 1.5 + 800 * 18.75) / 1e6, 12)
  })

  test('拿不到用量：这一步 0.50 美元，来源 fallback_flat', () => {
    expect(stepCostOf(UNPRICED_MODEL, undefined)).toEqual({ usd: 0.5, source: 'fallback_flat' })
    expect(stepCostOf('claude-sonnet-4-6', sdkUsage(0, 0), 'anthropic')).toEqual({
      usd: 0.5,
      source: 'fallback_flat'
    })
    expect(
      stepCostOf(
        'claude-sonnet-4-6',
        { inputTokens: undefined, outputTokens: undefined },
        'anthropic'
      )
    ).toEqual({ usd: FALLBACK_FLAT_USD_PER_STEP, source: 'fallback_flat' })
  })

  test('一轮取最差的来源：fallback_flat > fallback_rate > catalog，和先后无关', () => {
    const meter = new RunCostMeter()
    expect(meter.costSource).toBe('catalog')
    meter.setPricing('claude-sonnet-4-6', 'anthropic')
    meter.addSteps([{ usage: sdkUsage(10, 10) }])
    expect(meter.costSource).toBe('catalog')
    meter.addSteps([{ usage: undefined }])
    expect(meter.costSource).toBe('fallback_flat')
    meter.setPricing(UNPRICED_MODEL, undefined)
    meter.addSteps([{ usage: sdkUsage(10, 10) }])
    expect(meter.costSource).toBe('fallback_flat')

    const rateOnly = new RunCostMeter()
    rateOnly.setPricing(UNPRICED_MODEL, undefined)
    rateOnly.addSteps([{ usage: sdkUsage(10, 10) }])
    expect(rateOnly.costSource).toBe('fallback_rate')
  })
})

describe('规格里的上限和限额码（12.3）', () => {
  test('maxCostUsd 只认有限正数', () => {
    expect(parseMaxCostUsd(3)).toBe(3)
    expect(parseMaxCostUsd(0.01)).toBe(0.01)
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, '3', null, undefined, {}]) {
      expect(parseMaxCostUsd(bad)).toBeNull()
    }
  })

  test('costLimitCode 不合法时用 E_BUDGET_TASK', () => {
    expect(parseCostLimitCode('E_BUDGET_DAILY')).toBe('E_BUDGET_DAILY')
    expect(parseCostLimitCode('E_BUDGET_TASK')).toBe('E_BUDGET_TASK')
    for (const bad of ['e_budget_daily', 'E_BUDGET_TIME', '', 1, undefined, null]) {
      expect(parseCostLimitCode(bad)).toBe('E_BUDGET_TASK')
    }
  })
})

describe('RunCostMeter — 终止条件', () => {
  const flat = { usage: undefined }

  test('累计达到上限（>=）时命中；没到时不命中', () => {
    const meter = new RunCostMeter({ maxCostUsd: 1 })
    const loop = meter.parentLoop()
    expect(loop.stopCondition({ steps: [flat] as never })).toBe(false)
    expect(meter.stoppedByBudget).toBe(false)
    // 两步正好 1.00 美元 = 上限。
    expect(loop.stopCondition({ steps: [flat, flat] as never })).toBe(true)
    expect(meter.stoppedByBudget).toBe(true)
    expect(meter.costUsd).toBe(1)
  })

  test('同一步不计两次：终止条件和收尾看到的是同一份 steps', () => {
    const meter = new RunCostMeter()
    const loop = meter.parentLoop()
    loop.stopCondition({ steps: [flat] as never })
    loop.sync([flat])
    loop.sync([flat, flat])
    loop.stopCondition({ steps: [flat, flat] as never })
    expect(meter.costUsd).toBe(1)
  })

  test('没有有效上限时只记账，从不命中', () => {
    for (const budget of [
      undefined,
      {},
      { maxCostUsd: 0 },
      { maxCostUsd: -2 },
      { maxCostUsd: '1' }
    ]) {
      const meter = new RunCostMeter(budget)
      const loop = meter.parentLoop()
      const steps = Array.from({ length: 50 }, () => flat)
      expect(loop.stopCondition({ steps: steps as never })).toBe(false)
      expect(meter.stoppedByBudget).toBe(false)
      expect(meter.costUsd).toBe(25)
    }
  })

  test('子循环记的用量算进同一个累计', () => {
    const meter = new RunCostMeter({ maxCostUsd: 1 })
    const loop = meter.parentLoop()
    meter.addSteps([flat])
    expect(loop.stopCondition({ steps: [flat] as never })).toBe(true)
  })
})

// ── 整条链 ──────────────────────────────────────────────────────────────────────────────────

describe('runHeadlessAgent — 预算终止条件', () => {
  test('累计达到上限后不再开始下一步，返回 costLimitCode 并带本轮费用', async () => {
    const calls = { n: 0 }
    let searches = 0
    const result = await runHeadlessAgent(
      cfgWith(loopingModel(NO_USAGE, calls), { buildTools: () => searchTools(() => searches++) }),
      { jobId: 7, spec: itemSpec({ maxCostUsd: 1 }), sessionId: null },
      new AbortController().signal
    )
    // 每步 0.50：第二步结束时累计 1.00 = 上限，第三步不开始。
    expect(calls.n).toBe(2)
    expect(searches).toBe(2)
    expect(result).toMatchObject({
      ok: false,
      outcome: 'error',
      steps: 2,
      error: { code: 'E_BUDGET_TASK' },
      costUsd: 1,
      costSource: 'fallback_flat'
    })
  })

  test('costLimitCode 原样用作错误码；不合法时用 E_BUDGET_TASK', async () => {
    const daily = await runHeadlessAgent(
      cfgWith(loopingModel(NO_USAGE, { n: 0 })),
      {
        jobId: 7,
        spec: itemSpec({ maxCostUsd: 0.5, costLimitCode: 'E_BUDGET_DAILY' }),
        sessionId: null
      },
      new AbortController().signal
    )
    expect(daily.error?.code).toBe('E_BUDGET_DAILY')
    const junk = await runHeadlessAgent(
      cfgWith(loopingModel(NO_USAGE, { n: 0 })),
      {
        jobId: 7,
        spec: itemSpec({ maxCostUsd: 0.5, costLimitCode: 'E_BUDGET_TIME' }),
        sessionId: null
      },
      new AbortController().signal
    )
    expect(junk.error?.code).toBe('E_BUDGET_TASK')
  })

  test('按用量估价时，在越过上限的那一步之后停', async () => {
    const calls = { n: 0 }
    const result = await runHeadlessAgent(
      cfgWith(loopingModel(RATE_USAGE, calls)),
      // 0.165 × 3 = 0.495 < 0.4951 ≤ 0.165 × 4。
      { jobId: 7, spec: itemSpec({ maxCostUsd: 0.4951 }), sessionId: null },
      new AbortController().signal
    )
    expect(calls.n).toBe(4)
    expect(result.error?.code).toBe('E_BUDGET_TASK')
    expect(result.costSource).toBe('fallback_rate')
    expect(result.costUsd).toBeCloseTo(RATE_STEP_USD * 4, 10)
  })

  test('maxCostUsd 不是有限正数时当作没有上限：运行照旧跑到步数上限，完成', async () => {
    for (const maxCostUsd of [0, -1, '0.5', null]) {
      const calls = { n: 0 }
      const result = await runHeadlessAgent(
        cfgWith(loopingModel(NO_USAGE, calls), { internalMaxSteps: 4 }),
        { jobId: 7, spec: itemSpec({ maxCostUsd }), sessionId: null },
        new AbortController().signal
      )
      expect(calls.n).toBe(4)
      expect(result.ok).toBe(true)
      expect(result.outcome).toBe('completed')
      expect(result.costUsd).toBe(2)
    }
  })

  test('模型自己结束的那一轮不算被预算截断，哪怕最后一步越过了上限', async () => {
    let step = 0
    const model = new MockLanguageModelV3({
      doStream: async () => {
        step += 1
        return step === 1 ? toolStep('call_1', NO_USAGE) : textStep(NO_USAGE)
      }
    })
    const result = await runHeadlessAgent(
      cfgWith(model),
      { jobId: 7, spec: itemSpec({ maxCostUsd: 0.75 }), sessionId: null },
      new AbortController().signal
    )
    expect(result.outcome).toBe('completed')
    expect(result.costUsd).toBe(1)
  })
})

describe('runHeadlessAgent — 各结局都带 costUsd 和 costSource', () => {
  test('完成：所有步之和', async () => {
    let step = 0
    const model = new MockLanguageModelV3({
      doStream: async () => {
        step += 1
        return step === 1 ? toolStep('call_1', RATE_USAGE) : textStep(RATE_USAGE)
      }
    })
    const result = await runHeadlessAgent(
      cfgWith(model),
      { jobId: 7, spec: itemSpec(), sessionId: null },
      new AbortController().signal
    )
    expect(result.outcome).toBe('completed')
    expect(result.costUsd).toBeCloseTo(RATE_STEP_USD * 2, 10)
    expect(result.costSource).toBe('fallback_rate')
  })

  test('出错：已完成各步之和（出错的那一步拿不到用量，不计）', async () => {
    let step = 0
    const model = new MockLanguageModelV3({
      doStream: async () => {
        step += 1
        if (step === 1) return toolStep('call_1', RATE_USAGE)
        throw new APICallError({
          message: 'upstream down',
          url: 'https://crs.example/api',
          requestBodyValues: {},
          statusCode: 500,
          isRetryable: false
        })
      }
    })
    const result = await runHeadlessAgent(
      cfgWith(model),
      { jobId: 7, spec: itemSpec(), sessionId: null },
      new AbortController().signal
    )
    expect(result.outcome).toBe('error')
    expect(result.error?.code).toBe('E_UPSTREAM')
    expect(result.costUsd).toBeCloseTo(RATE_STEP_USD, 10)
    expect(result.costSource).toBe('fallback_rate')
  })

  test.each([
    ['E_RUN_STOPPED', 'E_RUN_STOPPED'],
    ['deadline', 'E_BUDGET_TIME']
  ])('中止（原因 %s → %s）：已完成各步之和', async (reason, code) => {
    const ac = new AbortController()
    let step = 0
    const model = new MockLanguageModelV3({
      doStream: async () => {
        step += 1
        if (step === 1) return toolStep('call_1', RATE_USAGE)
        ac.abort(reason)
        const e = new Error('aborted')
        e.name = 'AbortError'
        throw e
      }
    })
    const result = await runHeadlessAgent(
      cfgWith(model),
      { jobId: 7, spec: itemSpec(), sessionId: null },
      ac.signal
    )
    expect(result.error?.code).toBe(code)
    expect(result.costUsd).toBeCloseTo(RATE_STEP_USD, 10)
    expect(result.costSource).toBe('fallback_rate')
  })

  test('准备阶段就失败：一步都没跑，costUsd 为 0，来源 catalog', async () => {
    const calls = { n: 0 }
    const result = await runHeadlessAgent(
      cfgWith(loopingModel(RATE_USAGE, calls), { apiKey: '' }),
      { jobId: 7, spec: itemSpec(), sessionId: null },
      new AbortController().signal
    )
    expect(result.outcome).toBe('error')
    expect(result.error?.code).toBe('E_NO_LLM_KEY')
    expect(calls.n).toBe(0)
    expect(result.costUsd).toBe(0)
    expect(result.costSource).toBe('catalog')
  })

  test('暂停在审批上：已完成各步之和', async () => {
    const model = new MockLanguageModelV3({
      doStream: async () => toolStep('call_1', RATE_USAGE, 'needs_card')
    })
    const result = await runHeadlessAgent(
      cfgWith(model, {
        buildTools: () => ({
          needs_card: tool({
            description: 'probe',
            inputSchema: z.object({ query: z.string() }),
            needsApproval: true,
            execute: async () => ({ ok: true })
          })
        })
      }),
      {
        jobId: 7,
        spec: {
          ...itemSpec(),
          runKind: undefined,
          matterItem: undefined,
          trigger: { kind: 'cron', firedAt: '2026-08-25T09:00:00Z' }
        } as AgentRunSpec,
        sessionId: null
      },
      new AbortController().signal
    )
    expect(result.outcome).toBe('paused_handoff')
    expect(result.costUsd).toBeCloseTo(RATE_STEP_USD, 10)
    expect(result.costSource).toBe('fallback_rate')
  })
})

describe('POST /api/ai/agent-run — 回包带 costUsd 和 costSource', () => {
  test('预算命中：error 是限额码，回包带本轮费用和来源', async () => {
    const handle = await startAiGatewayServer(
      cfgWith(loopingModel(NO_USAGE, { n: 0 }), {
        fetchAgentRunSpec: async () => itemSpec({ maxCostUsd: 1, costLimitCode: 'E_BUDGET_DAILY' }),
        createAgentSession: () => 55
      })
    )
    handles.push(handle)
    const res = await fetch(`http://127.0.0.1:${handle.port}/api/ai/agent-run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: 7, claimToken: 'tok' })
    })
    expect(res.status).toBe(200)
    const body = (await res.json()) as Record<string, unknown>
    expect(body).toMatchObject({
      ok: false,
      outcome: 'error',
      error: 'E_BUDGET_DAILY',
      costUsd: 1,
      costSource: 'fallback_flat'
    })
  })
})

describe('预算命中排在流错误之前', () => {
  test('前面一次工具报过错、之后费用越线：回包是 costLimitCode，不是 E_AGENT', async () => {
    let searches = 0
    const result = await runHeadlessAgent(
      cfgWith(loopingModel(NO_USAGE, { n: 0 }), {
        buildTools: () => ({
          email_search_fulltext: tool({
            description: 'probe',
            inputSchema: z.object({ query: z.string() }),
            execute: async () => {
              searches += 1
              if (searches === 1) throw new Error('index unavailable')
              return { hits: [] }
            }
          })
        })
      }),
      { jobId: 7, spec: itemSpec({ maxCostUsd: 1 }), sessionId: null },
      new AbortController().signal
    )
    expect(searches).toBe(2)
    expect(result.error?.code).toBe('E_BUDGET_TASK')
    expect(result.costUsd).toBe(1)
  })
})

describe('工具报错之后的结局', () => {
  /** 第一步的入参不合格式，第二步重来一次，第三步写完正文。 */
  function recoveringModel(last: () => ReturnType<typeof textStep>): MockLanguageModelV3 {
    const inputs = ['{}', JSON.stringify({ query: '合同' })]
    let n = 0
    return new MockLanguageModelV3({
      doStream: async () => {
        const input = inputs[n++]
        if (input === undefined) return last()
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start' as const, warnings: [] },
              {
                type: 'tool-call' as const,
                toolCallId: `call_${n}`,
                toolName: 'email_search_fulltext',
                input
              },
              {
                type: 'finish' as const,
                finishReason: { unified: 'tool-calls' as const, raw: undefined },
                usage: RATE_USAGE
              }
            ]
          })
        }
      }
    })
  }

  test('入参不合格式、改对之后正常做完：算完成', async () => {
    let searches = 0
    const result = await runHeadlessAgent(
      cfgWith(
        recoveringModel(() => textStep(RATE_USAGE)),
        { buildTools: () => searchTools(() => (searches += 1)) }
      ),
      { jobId: 7, spec: itemSpec(), sessionId: null },
      new AbortController().signal
    )
    expect(searches).toBe(1)
    expect(result.error).toBeUndefined()
    expect(result.outcome).toBe('completed')
    expect(result.summary).toBe('查完了。')
  })

  test('之后流真的断了：仍算出错，报的是断流的原因', async () => {
    const result = await runHeadlessAgent(
      cfgWith(
        recoveringModel(() => {
          throw new APICallError({
            message: 'quota exhausted',
            url: 'https://crs.example/api',
            requestBodyValues: {},
            statusCode: 429,
            isRetryable: false
          })
        }),
        { buildTools: () => searchTools() }
      ),
      { jobId: 7, spec: itemSpec(), sessionId: null },
      new AbortController().signal
    )
    expect(result.outcome).toBe('error')
    expect(result.error?.code).toBe('E_QUOTA')
  })
})

describe('POST /api/ai/agent-run — 估算的费用只给行动项运行', () => {
  function customAgentSpec(model: string): AgentRunSpec {
    return {
      jobId: 8,
      agentId: 'dms',
      agentTitle: 'DMS',
      trigger: { kind: 'cron', firedAt: '2026-07-03T09:00:00Z' },
      prompt: { taskPrompt: '总结今天的邮件' },
      model,
      toolPolicy: { allowedTools: [] },
      budget: { maxRunSeconds: 1800 },
      sessionTitle: 'DMS'
    }
  }

  async function postRun(
    spec: AgentRunSpec,
    usage: V3Usage,
    over?: Partial<AiGatewayConfig>
  ): Promise<Record<string, unknown>> {
    const handle = await startAiGatewayServer(
      cfgWith(new MockLanguageModelV3({ doStream: async () => textStep(usage) }), {
        fetchAgentRunSpec: async () => spec,
        createAgentSession: () => 55,
        ...over
      })
    )
    handles.push(handle)
    const res = await fetch(`http://127.0.0.1:${handle.port}/api/ai/agent-run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: spec.jobId, claimToken: 'tok' })
    })
    expect(res.status).toBe(200)
    return (await res.json()) as Record<string, unknown>
  }

  const PRICED_MODEL = 'claude-sonnet-4-6'

  test('行动项运行：三档来源都带 costUsd', async () => {
    const catalog = await postRun({ ...itemSpec(), model: PRICED_MODEL }, RATE_USAGE)
    expect(catalog.costSource).toBe('catalog')
    expect(catalog.costUsd).toBeGreaterThan(0)

    const rate = await postRun(itemSpec(), RATE_USAGE)
    expect(rate.costSource).toBe('fallback_rate')
    expect(rate.costUsd).toBeCloseTo(RATE_STEP_USD, 10)

    const flat = await postRun(itemSpec(), NO_USAGE)
    expect(flat.costSource).toBe('fallback_flat')
    expect(flat.costUsd).toBe(0.5)
  })

  test('准备阶段就失败：行动项回包带 costUsd 0；其他运行费用为 0 时不带这个键', async () => {
    const item = await postRun(itemSpec(), RATE_USAGE, { apiKey: '' })
    expect(item.error).toBe('E_NO_LLM_KEY')
    expect(item.costUsd).toBe(0)
    expect(item.costSource).toBe('catalog')

    const custom = await postRun(customAgentSpec(PRICED_MODEL), RATE_USAGE, { apiKey: '' })
    expect(custom.error).toBe('E_NO_LLM_KEY')
    expect(custom.costSource).toBe('catalog')
    expect('costUsd' in custom).toBe(false)
  })

  test('其他运行：只有价格表算出的正数才带 costUsd，估算的不带这个键；costSource 照常带', async () => {
    const catalog = await postRun(customAgentSpec(PRICED_MODEL), RATE_USAGE)
    expect(catalog.outcome).toBe('completed')
    expect(catalog.costSource).toBe('catalog')
    expect(catalog.costUsd).toBeGreaterThan(0)

    const rate = await postRun(customAgentSpec(UNPRICED_MODEL), RATE_USAGE)
    expect(rate.costSource).toBe('fallback_rate')
    expect('costUsd' in rate).toBe(false)

    const flat = await postRun(customAgentSpec(UNPRICED_MODEL), NO_USAGE)
    expect(flat.costSource).toBe('fallback_flat')
    expect('costUsd' in flat).toBe(false)
  })
})

describe('聊天路径的 stopWhen', () => {
  async function drainSteps(cfg: AiGatewayConfig): Promise<number> {
    const prepared = await prepareChatRun(
      { messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: '查' }] }] },
      cfg,
      new AbortController().signal,
      'manual_chat'
    )
    if (!prepared.ok) throw new Error(prepared.body.error)
    const steps = await prepared.run.result.steps
    return steps.length
  }

  test('没有追加条件时只有步数上限：跑满步数', async () => {
    const calls = { n: 0 }
    const n = await drainSteps(cfgWith(loopingModel(NO_USAGE, calls), { internalMaxSteps: 5 }))
    expect(n).toBe(5)
    expect(calls.n).toBe(5)
  })

  test('追加的条件和步数上限并列生效', async () => {
    const calls = { n: 0 }
    const n = await drainSteps(
      cfgWith(loopingModel(NO_USAGE, calls), {
        internalMaxSteps: 5,
        runStopConditions: [({ steps }) => steps.length >= 2]
      })
    )
    expect(n).toBe(2)
    expect(calls.n).toBe(2)
  })
})
