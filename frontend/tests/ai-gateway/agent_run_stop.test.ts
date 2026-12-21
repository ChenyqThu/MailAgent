// 阶段 3 契约 13.2「Gateway 预算和停止」的停止一半：4.7、12.2。
//
// 停止登记的单元行为（令牌不对、任务号不在登记里都不停；只按同一个控制器注销），以及经
// POST /api/ai/agent-run 和 POST /api/ai/agent-run/stop 的整条链：登记在拉规格之前、命中时这一轮
// 返回 E_RUN_STOPPED、结束后注销、两轮并发互不影响。模型一律用 MockLanguageModelV3。

import { afterEach, describe, expect, test } from 'vitest'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'

import {
  agentRunStopJobCount,
  registerAgentRunStop,
  stopAgentRun,
  unregisterAgentRunStop
} from '../../src/ai-gateway/agentRunStops'
import type { AiGatewayConfig } from '../../src/ai-gateway/config'
import { startAiGatewayServer, type AiGatewayHandle } from '../../src/ai-gateway/server'
import type { AgentRunSpec } from '../../src/shared/api/types'

const handles: AiGatewayHandle[] = []
afterEach(async () => {
  while (handles.length) await handles.pop()!.close()
})

const TOKEN = 'claim-token-7f3a'

const USAGE = {
  inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 7, text: 7, reasoning: 0 }
}

function textStream() {
  return {
    stream: simulateReadableStream({
      chunks: [
        { type: 'stream-start' as const, warnings: [] },
        { type: 'text-start' as const, id: '1' },
        { type: 'text-delta' as const, id: '1', delta: 'done' },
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

function abortError(): Error {
  const e = new Error('aborted')
  e.name = 'AbortError'
  return e
}

/** 每次模型调用都挂起，直到被中止（抛 AbortError）或被测试放行（出一段文字）。 */
function gatedModel(): {
  model: MockLanguageModelV3
  started: Promise<void>[]
  release: (index: number) => void
} {
  const startedResolvers: (() => void)[] = []
  const started: Promise<void>[] = []
  const releasers: (() => void)[] = []
  for (let i = 0; i < 4; i++) {
    started.push(new Promise<void>((r) => startedResolvers.push(r)))
  }
  let calls = 0
  const model = new MockLanguageModelV3({
    doStream: async ({ abortSignal }) => {
      const index = calls++
      startedResolvers[index]?.()
      await new Promise<void>((resolve, reject) => {
        releasers[index] = resolve
        if (abortSignal?.aborted) reject(abortError())
        abortSignal?.addEventListener('abort', () => reject(abortError()), { once: true })
      })
      return textStream()
    }
  })
  return { model, started, release: (index) => releasers[index]?.() }
}

function makeSpec(jobId: number): AgentRunSpec {
  return {
    jobId,
    agentId: 'dms',
    agentTitle: 'DMS',
    trigger: { kind: 'cron', firedAt: '2026-07-03T09:00:00Z' },
    prompt: { taskPrompt: '总结今天的邮件' },
    model: 'claude-sonnet-4-6',
    toolPolicy: { allowedTools: [] },
    budget: { maxRunSeconds: 1800 },
    sessionTitle: 'DMS'
  }
}

async function start(over: Partial<AiGatewayConfig>): Promise<string> {
  const handle = await startAiGatewayServer({
    port: 0,
    baseUrl: 'https://crs.example/api',
    apiKey: 'sk-test',
    model: 'claude-sonnet-4-6',
    createModel: () => {
      throw new Error('test must provide createModel')
    },
    buildTools: () => ({}),
    persistTurn: () => {},
    fetchAgentRunSpec: async (jobId) => makeSpec(jobId),
    createAgentSession: () => null,
    ...over
  })
  handles.push(handle)
  return `http://127.0.0.1:${handle.port}`
}

function post(base: string, path: string, body: unknown): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
}

async function stopVia(base: string, body: unknown): Promise<{ status: number; text: string }> {
  const res = await post(base, '/api/ai/agent-run/stop', body)
  return { status: res.status, text: await res.text() }
}

// ── 登记 ─────────────────────────────────────────────────────────────────────────────────────

describe('agentRunStops', () => {
  test('令牌不对、任务号不在登记里：不停，什么都不动', () => {
    const controller = new AbortController()
    registerAgentRunStop(101, TOKEN, controller)
    try {
      expect(stopAgentRun(101, 'wrong-token')).toBe(false)
      expect(stopAgentRun(101, `${TOKEN}x`)).toBe(false)
      expect(stopAgentRun(101, '')).toBe(false)
      expect(stopAgentRun(102, TOKEN)).toBe(false)
      expect(controller.signal.aborted).toBe(false)
      expect(stopAgentRun(101, TOKEN)).toBe(true)
      expect(controller.signal.aborted).toBe(true)
      expect(controller.signal.reason).toBe('E_RUN_STOPPED')
    } finally {
      unregisterAgentRunStop(101, controller)
    }
  })

  test('同一任务号多条登记：令牌对得上的每一条都中止，对不上的不动；全部注销后不留空条目', () => {
    const before = agentRunStopJobCount()
    const a = new AbortController()
    const b = new AbortController()
    const other = new AbortController()
    registerAgentRunStop(104, TOKEN, a)
    registerAgentRunStop(104, 'not-the-token', other)
    registerAgentRunStop(104, TOKEN, b)
    expect(agentRunStopJobCount()).toBe(before + 1)
    expect(stopAgentRun(104, TOKEN)).toBe(true)
    expect(a.signal.aborted).toBe(true)
    expect(b.signal.aborted).toBe(true)
    expect(other.signal.aborted).toBe(false)
    unregisterAgentRunStop(104, a)
    unregisterAgentRunStop(104, other)
    expect(agentRunStopJobCount()).toBe(before + 1)
    unregisterAgentRunStop(104, b)
    expect(agentRunStopJobCount()).toBe(before)
    expect(stopAgentRun(104, TOKEN)).toBe(false)
  })

  test('只在任务号和控制器都对得上时注销', () => {
    const first = new AbortController()
    const second = new AbortController()
    registerAgentRunStop(103, 'tok-a', first)
    registerAgentRunStop(103, 'tok-b', second)
    unregisterAgentRunStop(103, first)
    expect(stopAgentRun(103, 'tok-b')).toBe(true)
    expect(second.signal.aborted).toBe(true)
    expect(first.signal.aborted).toBe(false)
    unregisterAgentRunStop(103, second)
    expect(stopAgentRun(103, 'tok-b')).toBe(false)
  })
})

// ── 路由 ─────────────────────────────────────────────────────────────────────────────────────

describe('POST /api/ai/agent-run/stop', () => {
  test('入参不合形状 400；任务号不在登记里 200 {stopped:false}，不回显令牌', async () => {
    const base = await start({})
    expect((await stopVia(base, { jobId: '7', claimToken: TOKEN })).status).toBe(400)
    expect((await stopVia(base, { jobId: 7 })).status).toBe(400)
    const miss = await stopVia(base, { jobId: 99_999, claimToken: TOKEN })
    expect(miss.status).toBe(200)
    expect(JSON.parse(miss.text)).toEqual({ stopped: false })
    expect(miss.text).not.toContain(TOKEN)
  })

  test('进行中的一轮：令牌不对不停；令牌对了停下，这一轮返回 E_RUN_STOPPED，之后注销', async () => {
    const gate = gatedModel()
    const base = await start({ createModel: () => gate.model })
    const run = post(base, '/api/ai/agent-run', { jobId: 201, claimToken: TOKEN })
    await gate.started[0]

    const wrong = await stopVia(base, { jobId: 201, claimToken: 'not-the-token' })
    expect(JSON.parse(wrong.text)).toEqual({ stopped: false })
    expect(wrong.text).not.toContain(TOKEN)

    const hit = await stopVia(base, { jobId: 201, claimToken: TOKEN })
    expect(JSON.parse(hit.text)).toEqual({ stopped: true })
    expect(hit.text).not.toContain(TOKEN)

    const res = await run
    expect(res.status).toBe(200)
    const body = (await res.json()) as Record<string, unknown>
    expect(body.error).toBe('E_RUN_STOPPED')
    expect(body.ok).toBe(false)

    const after = await stopVia(base, { jobId: 201, claimToken: TOKEN })
    expect(JSON.parse(after.text)).toEqual({ stopped: false })
  })

  test('登记在拉规格之前：拉规格途中被停的一轮回 E_RUN_STOPPED，不建会话、不调模型', async () => {
    let releaseSpec: () => void = () => {}
    let specRequested: () => void = () => {}
    const requested = new Promise<void>((r) => (specRequested = r))
    let modelCalls = 0
    let sessionCreates = 0
    const base = await start({
      createModel: () =>
        new MockLanguageModelV3({
          doStream: async () => {
            modelCalls += 1
            return textStream()
          }
        }),
      createAgentSession: () => {
        sessionCreates += 1
        return 55
      },
      fetchAgentRunSpec: async (jobId) => {
        specRequested()
        await new Promise<void>((r) => (releaseSpec = r))
        return makeSpec(jobId)
      }
    })
    const run = post(base, '/api/ai/agent-run', { jobId: 202, claimToken: TOKEN })
    await requested
    const hit = await stopVia(base, { jobId: 202, claimToken: TOKEN })
    expect(JSON.parse(hit.text)).toEqual({ stopped: true })
    releaseSpec()
    const body = (await (await run).json()) as Record<string, unknown>
    expect(body.error).toBe('E_RUN_STOPPED')
    expect(body.ok).toBe(false)
    expect(modelCalls).toBe(0)
    expect(sessionCreates).toBe(0)
    // 自定义助手的运行：费用为 0（来源 catalog）时回包不带 costUsd 这个键。
    expect(body.costSource).toBe('catalog')
    expect('costUsd' in body).toBe(false)
  })

  test('同一任务号后来一次令牌不对的请求（拉规格失败后注销）挤不掉先前那一轮的登记', async () => {
    const gate = gatedModel()
    const base = await start({
      createModel: () => gate.model,
      fetchAgentRunSpec: async (jobId, claimToken) => {
        if (claimToken !== TOKEN) {
          throw Object.assign(new Error('claimed'), {
            code: 'E_SPEC_ALREADY_CLAIMED',
            httpStatus: 409
          })
        }
        return makeSpec(jobId)
      }
    })
    const run = post(base, '/api/ai/agent-run', { jobId: 204, claimToken: TOKEN })
    await gate.started[0]
    const intruder = await post(base, '/api/ai/agent-run', { jobId: 204, claimToken: 'forged' })
    expect(intruder.status).toBe(409)

    const hit = await stopVia(base, { jobId: 204, claimToken: TOKEN })
    expect(JSON.parse(hit.text)).toEqual({ stopped: true })
    const body = (await (await run).json()) as Record<string, unknown>
    expect(body.error).toBe('E_RUN_STOPPED')
  })

  test('拉规格失败的一轮也会注销', async () => {
    const base = await start({
      fetchAgentRunSpec: async () => {
        throw Object.assign(new Error('gone'), { code: 'E_SPEC_NOT_FOUND', httpStatus: 404 })
      }
    })
    const res = await post(base, '/api/ai/agent-run', { jobId: 203, claimToken: TOKEN })
    expect(res.status).toBe(404)
    const after = await stopVia(base, { jobId: 203, claimToken: TOKEN })
    expect(JSON.parse(after.text)).toEqual({ stopped: false })
  })

  test('两轮并发：停一轮不影响另一轮', async () => {
    const gate = gatedModel()
    const base = await start({ createModel: () => gate.model })
    const runA = post(base, '/api/ai/agent-run', { jobId: 301, claimToken: 'tok-a' })
    await gate.started[0]
    const runB = post(base, '/api/ai/agent-run', { jobId: 302, claimToken: 'tok-b' })
    await gate.started[1]

    // 拿 B 的令牌停 A：不停。
    expect(JSON.parse((await stopVia(base, { jobId: 301, claimToken: 'tok-b' })).text)).toEqual({
      stopped: false
    })
    expect(JSON.parse((await stopVia(base, { jobId: 301, claimToken: 'tok-a' })).text)).toEqual({
      stopped: true
    })
    const bodyA = (await (await runA).json()) as Record<string, unknown>
    expect(bodyA.error).toBe('E_RUN_STOPPED')

    gate.release(1)
    const bodyB = (await (await runB).json()) as Record<string, unknown>
    expect(bodyB.ok).toBe(true)
    expect(bodyB.outcome).toBe('completed')
  })
})
