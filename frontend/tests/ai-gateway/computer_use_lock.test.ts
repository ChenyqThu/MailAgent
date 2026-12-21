// 阶段 3 契约 4.5、8.3 — 电脑操作锁和子循环用量。
//
// 锁：第二个 computer_use_run 拿不到锁时工具结果是 E_COMPUTER_USE_BUSY、运行继续；正常结束、抛错、
// 被中止三条路径都释放。用量：子循环每一步进了本轮的计量器，父运行的 costUsd 含子循环的花费。
// 模型一律用 MockLanguageModelV3。

import { afterEach, describe, expect, test } from 'vitest'
import { simulateReadableStream, tool, type Tool, type ToolSet } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { z } from 'zod'

import { runHeadlessAgent } from '../../src/ai-gateway/agentRun'
import type { AiGatewayConfig } from '../../src/ai-gateway/config'
import type { MailAgentDomainClient } from '../../src/ai-gateway/python/domainClient'
import { RunCostMeter, stepCostOf } from '../../src/ai-gateway/runBudget'
import { ApprovalGuard } from '../../src/ai-gateway/security/approval'
import { buildGatewayTools } from '../../src/ai-gateway/tools'
import {
  computerUseLockHolder,
  tryAcquireComputerUseLock,
  withComputerUseLock
} from '../../src/ai-gateway/tools/computer_use_lock'
import {
  createComputerUseChildConnectorTools,
  type ConnectorToolManifestEntry
} from '../../src/ai-gateway/tools/connector'
import { resetRuntimeToolClasses, type AgentRunContext } from '../../src/ai-gateway/tools/policy'
import type { GatewayToolAuditEntry } from '../../src/ai-gateway/tools/types'
import type { AgentRunSpec } from '../../src/shared/api/types'
import { mockDomain, okEnvelope } from './tools/_helpers'

afterEach(() => {
  resetRuntimeToolClasses()
  // 每条测试结束时锁必须是空闲的；不空闲说明有路径漏了释放。
  expect(computerUseLockHolder()).toBeNull()
})

const UNPRICED_MODEL = 'unpriced-test-model'
const USAGE = {
  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 6, text: 6, reasoning: 0 }
} as const
/** 保守费率下一步：(10×15 + 6×75) / 1e6。 */
const STEP_USD = (10 * 15 + 6 * 75) / 1e6

const CU_ARGS = {
  goal: 'Inspect page',
  target_hint: 'browser' as const,
  stop_before_submit: true,
  max_steps: 5
}

function abortError(): Error {
  const e = new Error('aborted')
  e.name = 'AbortError'
  return e
}

function toolCallStream(toolCallId: string, toolName: string, input: unknown) {
  return {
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
  }
}

function textStream(text = 'done') {
  return {
    stream: simulateReadableStream({
      chunks: [
        { type: 'stream-start' as const, warnings: [] },
        { type: 'text-start' as const, id: '1' },
        { type: 'text-delta' as const, id: '1', delta: text },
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

const SNAPSHOT_TOOL: ToolSet = {
  mcp__browser_use__browser_snapshot: tool({
    description: 'Snapshot',
    inputSchema: z.object({}),
    execute: async () => ({ content: 'ok' })
  })
}

/** 手动聊天里的 computer_use_run（bypass 档，needsApproval 登记后直接执行）。 */
function manualCuTool(childModel: MockLanguageModelV3, agentRunContext?: AgentRunContext): Tool {
  const built = buildGatewayTools({
    domain: mockDomain(() => okEnvelope([])),
    contextMode: 'manual_chat',
    approvalGuard: new ApprovalGuard(),
    approvalMode: 'bypass',
    ...(agentRunContext ? { agentRunContext } : {}),
    computerUse: { model: childModel, childTools: SNAPSHOT_TOOL }
  })
  return built.computer_use_run
}

async function invoke(t: Tool, toolCallId: string, abortSignal?: AbortSignal): Promise<unknown> {
  if (typeof t.needsApproval === 'function') {
    await t.needsApproval(CU_ARGS as never, { toolCallId, messages: [] } as never)
  }
  return t.execute!(
    CU_ARGS as never,
    { toolCallId, messages: [], ...(abortSignal ? { abortSignal } : {}) } as never
  )
}

// ── 锁本身 ───────────────────────────────────────────────────────────────────────────────────

describe('computer_use_lock', () => {
  test('同一时刻只有一个持有者；释放只放自己那一次', () => {
    const releaseA = tryAcquireComputerUseLock('run-a')
    expect(releaseA).not.toBeNull()
    expect(computerUseLockHolder()).toBe('run-a')
    expect(tryAcquireComputerUseLock('run-b')).toBeNull()
    releaseA!()
    const releaseB = tryAcquireComputerUseLock('run-b')
    expect(releaseB).not.toBeNull()
    // A 的释放函数再调一次不能放掉 B 的锁。
    releaseA!()
    expect(computerUseLockHolder()).toBe('run-b')
    releaseB!()
  })

  test('包装后的执行体：正常返回、抛错、被中止都释放', async () => {
    const ok = withComputerUseLock(async (_i: unknown, _c: { toolCallId: string }) => {
      expect(computerUseLockHolder()).toBe('c1')
      return 'ok'
    })
    await expect(ok({}, { toolCallId: 'c1' })).resolves.toBe('ok')
    expect(computerUseLockHolder()).toBeNull()

    const boom = withComputerUseLock(async () => {
      throw new Error('boom')
    })
    await expect(boom({}, { toolCallId: 'c2' })).rejects.toThrow('boom')
    expect(computerUseLockHolder()).toBeNull()

    const ac = new AbortController()
    const aborted = withComputerUseLock(
      (_i: unknown, _c: { toolCallId: string }) =>
        new Promise((_resolve, reject) => {
          ac.signal.addEventListener('abort', () => reject(abortError()))
        })
    )
    const pending = aborted({}, { toolCallId: 'c3' })
    expect(computerUseLockHolder()).toBe('c3')
    ac.abort()
    await expect(pending).rejects.toThrow('aborted')
    expect(computerUseLockHolder()).toBeNull()
  })
})

// ── 真 computer_use_run ─────────────────────────────────────────────────────────────────────

describe('computer_use_run — 锁', () => {
  test('锁被占着：抛 E_COMPUTER_USE_BUSY，子循环不开始，别人的锁不动', async () => {
    let childCalls = 0
    const t = manualCuTool(
      new MockLanguageModelV3({
        doStream: async () => {
          childCalls += 1
          return textStream()
        }
      })
    )
    const release = tryAcquireComputerUseLock('other-run')!
    try {
      await expect(invoke(t, 'cu-busy')).rejects.toMatchObject({ code: 'E_COMPUTER_USE_BUSY' })
      expect(childCalls).toBe(0)
      expect(computerUseLockHolder()).toBe('other-run')
    } finally {
      release()
    }
  })

  test('正常结束：子循环期间由这次调用持有，结束后释放', async () => {
    const holders: (string | null)[] = []
    const t = manualCuTool(
      new MockLanguageModelV3({
        doStream: async () => {
          holders.push(computerUseLockHolder())
          return textStream()
        }
      })
    )
    const output = (await invoke(t, 'cu-ok')) as { status: string }
    expect(output.status).toBe('completed')
    expect(holders).toEqual(['cu-ok'])
  })

  test('子循环抛错：错误照常抛出，锁释放', async () => {
    const t = manualCuTool(
      new MockLanguageModelV3({
        doStream: async () => {
          throw new Error('upstream 500')
        }
      })
    )
    await expect(invoke(t, 'cu-throw')).rejects.toThrow()
  })

  test('父运行中止：子循环被中止，锁释放', async () => {
    const ac = new AbortController()
    const t = manualCuTool(
      new MockLanguageModelV3({
        doStream: async ({ abortSignal }) => {
          ac.abort(new Error('parent-cancelled'))
          if (abortSignal?.aborted) throw abortError()
          return textStream()
        }
      })
    )
    await expect(invoke(t, 'cu-abort', ac.signal)).rejects.toThrow()
  })

  test('两个并发：第一个在跑时第二个拿到 E_COMPUTER_USE_BUSY；第一个结束后可以再拿', async () => {
    let releaseFirst: () => void = () => {}
    let firstStarted: () => void = () => {}
    const started = new Promise<void>((r) => (firstStarted = r))
    let calls = 0
    const t = manualCuTool(
      new MockLanguageModelV3({
        doStream: async () => {
          calls += 1
          if (calls === 1) {
            firstStarted()
            await new Promise<void>((r) => (releaseFirst = r))
          }
          return textStream()
        }
      })
    )
    const first = invoke(t, 'cu-first')
    await started
    await expect(invoke(t, 'cu-second')).rejects.toMatchObject({ code: 'E_COMPUTER_USE_BUSY' })
    releaseFirst()
    expect(((await first) as { status: string }).status).toBe('completed')
    expect(((await invoke(t, 'cu-third')) as { status: string }).status).toBe('completed')
  })
})

describe('computer_use_run — 子循环用量', () => {
  test('子循环每一步计入运行上下文里的计量器', async () => {
    const meter = new RunCostMeter()
    meter.setPricing(UNPRICED_MODEL, undefined)
    let step = 0
    const t = manualCuTool(
      new MockLanguageModelV3({
        doStream: async () => {
          step += 1
          return step === 1
            ? toolCallStream('child-1', 'mcp__browser_use__browser_snapshot', {})
            : textStream()
        }
      }),
      { agentId: 'probe', costMeter: meter } as AgentRunContext
    )
    const output = (await invoke(t, 'cu-meter')) as { status: string }
    expect(output.status).toBe('completed')
    expect(meter.costUsd).toBeCloseTo(STEP_USD * 2, 12)
    expect(meter.costSource).toBe('fallback_rate')
    expect(stepCostOf(UNPRICED_MODEL, { inputTokens: 10, outputTokens: 6 }).usd).toBeCloseTo(
      STEP_USD,
      12
    )
  })
})

// ── 经行动项运行的整条链 ─────────────────────────────────────────────────────────────────────

function itemSpec(): AgentRunSpec {
  return {
    jobId: 701,
    agentId: 'builtin',
    agentTitle: 'Matter Item Executor',
    runKind: 'matter_item_run',
    trigger: { kind: 'manual', firedAt: '2026-11-20T09:00:00Z' },
    prompt: { taskPrompt: 'Fill the expense form and stop before submit.' },
    sessionTitle: 'OA Draft Run',
    model: UNPRICED_MODEL,
    toolPolicy: { allowedTools: [], skills: [] },
    matterItem: {
      matterId: 12,
      publicId: 'MAT-000012',
      matterTitle: 'OA Reimbursement Matter',
      itemId: 34,
      itemTitle: 'Submit OA Expense Draft',
      dispatchId: 88
    },
    computerUsePolicy: {
      enabled: true,
      mode: 'propose_only',
      stopBeforeSubmit: true,
      allowedApps: [],
      allowedDomains: ['oa.company.test'],
      connectors: ['browser_use']
    },
    budget: { maxRunSeconds: 120 }
  }
}

function browserEntry(toolName: string): ConnectorToolManifestEntry {
  return {
    connectorId: 'browser_use',
    connectorName: 'browser_use',
    toolName,
    description: `browser_use:${toolName}`,
    inputSchemaJson: JSON.stringify({ type: 'object', additionalProperties: true }),
    crudType: 'write',
    mode: 'ask',
    destructive: false,
    orphan: false
  }
}

/** 父循环：电脑操作 → 交付 → 收尾文字；子循环：打开页面 → 收尾文字。 */
function itemRunCfg(childCalls: { n: number }): {
  cfg: AiGatewayConfig
  audit: GatewayToolAuditEntry[]
} {
  const guard = new ApprovalGuard()
  const audit: GatewayToolAuditEntry[] = []
  const domain = {
    ...mockDomain(() => okEnvelope([])),
    invokeConnectorTool: async (connectorId: string, toolName: string) => ({
      connector_id: connectorId,
      tool_name: toolName,
      content: 'current_url: https://oa.company.test/expense/42\nStatus: Form Loaded',
      is_error: false,
      truncated: false
    }),
    reportItemDispatch: async (_p: string, dispatchId: number) => ({
      dispatch_id: dispatchId,
      state: 'proposed',
      update_id: 901,
      accepted: ['summary'],
      dropped: []
    })
  } as unknown as MailAgentDomainClient
  const manifest = [browserEntry('browser_navigate')]
  let outer = 0
  const model = new MockLanguageModelV3({
    doStream: async (opts) => {
      if (JSON.stringify(opts.prompt).includes('# Computer Use Sub-Agent Policy')) {
        childCalls.n += 1
        return childCalls.n === 1
          ? toolCallStream('cu-nav', 'mcp__browser_use__browser_navigate', {
              url: 'https://oa.company.test/expense/42'
            })
          : textStream('Form loaded.')
      }
      outer += 1
      if (outer === 1) {
        return toolCallStream('outer-cu-1', 'computer_use_run', {
          goal: 'Open expense #42 on oa.company.test',
          target_hint: 'browser',
          allowed_domains: ['oa.company.test'],
          max_steps: 6
        })
      }
      if (outer === 2) {
        return toolCallStream('outer-rep-2', 'matter_item_report', {
          summary: 'Expense form opened; nothing submitted.'
        })
      }
      return textStream('Reported.')
    }
  })
  const cfg: AiGatewayConfig = {
    port: 0,
    baseUrl: 'https://crs.example/api',
    apiKey: 'sk-test',
    model: 'claude-sonnet-4-6',
    createModel: () => model,
    ensureConnectorManifest: async () => {},
    buildTools: (collector, approvalMode, contextMode, agentRunContext) => {
      const policy = agentRunContext?.modeGrants?.matterItemComputerUse
      const childTools = policy
        ? createComputerUseChildConnectorTools(domain, collector, manifest, {
            connectors: policy.connectors,
            agentId: agentRunContext?.agentId,
            jobId: policy.jobId ?? agentRunContext?.jobId,
            dispatchId: policy.dispatchId
          })
        : undefined
      const built = buildGatewayTools(
        {
          domain,
          writeToolsEnabled: true,
          execToolsEnabled: true,
          approvalGuard: guard,
          approvalMode,
          contextMode,
          agentRunContext,
          computerUse: childTools
            ? { childTools, forceStopBeforeSubmit: true, matterItemPolicy: policy }
            : undefined
        },
        collector
      )
      const push = collector.push.bind(collector)
      collector.push = (...items) => {
        audit.push(...items)
        return push(...items)
      }
      return built
    },
    persistTurn: () => {}
  }
  return { cfg, audit }
}

describe('行动项运行 — 电脑操作锁和用量', () => {
  test('父运行的 costUsd 含子循环每一步的花费', async () => {
    const childCalls = { n: 0 }
    const { cfg } = itemRunCfg(childCalls)
    const result = await runHeadlessAgent(
      cfg,
      { jobId: 701, spec: itemSpec(), sessionId: null },
      new AbortController().signal
    )
    expect(result.outcome).toBe('completed')
    expect(childCalls.n).toBe(2)
    // 父循环三步 + 子循环两步，每步同价。
    expect(result.costUsd).toBeCloseTo(STEP_USD * 5, 12)
    expect(result.costSource).toBe('fallback_rate')
  })

  test('锁被别的运行占着：这次电脑操作的结果是 E_COMPUTER_USE_BUSY，运行继续到交付', async () => {
    const childCalls = { n: 0 }
    const { cfg, audit } = itemRunCfg(childCalls)
    const events: { phase: string; callId: string; ok?: boolean }[] = []
    const release = tryAcquireComputerUseLock('someone-else')!
    try {
      const result = await runHeadlessAgent(
        cfg,
        {
          jobId: 701,
          spec: itemSpec(),
          sessionId: null,
          onToolEvent: (e) =>
            events.push(e.phase === 'end' ? e : { phase: e.phase, callId: e.callId })
        },
        new AbortController().signal
      )
      // 运行没有停在这次调用上：父循环照常走完三步，交付成功。
      expect(result.steps).toBe(3)
      expect(childCalls.n).toBe(0)
      const cuAudit = audit.find((a) => a.toolName === 'computer_use_run')
      expect(cuAudit?.status).toBe('error')
      expect(cuAudit?.outputJson).toContain('E_COMPUTER_USE_BUSY')
      expect(events).toContainEqual({ phase: 'end', callId: 'outer-cu-1', ok: false })
      expect(audit.find((a) => a.toolName === 'matter_item_report')?.status).toBe('ok')
      expect(computerUseLockHolder()).toBe('someone-else')
    } finally {
      release()
    }
  })
})
