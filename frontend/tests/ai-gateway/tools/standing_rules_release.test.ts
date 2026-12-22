// 阶段 4 P4-8b — Gateway 的放行路径（契约 5.2 的 allow 分支、5.3、5.4、9.4、10.6、12.2；13.2 的
// P4-8b 行、13.3 门 A 的 Gateway 部分）。
//
// 后端一律用桩：域客户端的 fetch 换成按 URL 应答的假实现，记下判定、发送、建授权三种请求体。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { simulateReadableStream, tool, type Tool, type ToolSet } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { z } from 'zod'

import { prepareChatRun } from '../../../src/ai-gateway/chatRun'
import type { AiGatewayConfig } from '../../../src/ai-gateway/config'
import type { MailAgentDomainClient } from '../../../src/ai-gateway/python/domainClient'
import {
  ApprovalGuard,
  HIGH_RISK_OUTBOUND_APPROVAL_TTL_MS
} from '../../../src/ai-gateway/security/approval'
import { hashOutbound } from '../../../src/ai-gateway/security/sendToken'
import { startAiGatewayServer } from '../../../src/ai-gateway/server'
import {
  createStandingRuleGate,
  describeInput,
  modelMessagesCarryExternalContent,
  riskyContentOf,
  taskGrantIntents,
  type StandingRuleCtx,
  type StandingRuleTurnFacts
} from '../../../src/ai-gateway/standingRules'
import { createCalendarWriteTools } from '../../../src/ai-gateway/tools/calendar'
import { createComputerUseTools } from '../../../src/ai-gateway/tools/computer_use'
import { createNotionAgentTools } from '../../../src/ai-gateway/tools/notion_agent'
import type { AgentContextMode } from '../../../src/ai-gateway/tools/policy'
import { createSendTools, outboundFromInput } from '../../../src/ai-gateway/tools/send'
import { createTeamsSendTools } from '../../../src/ai-gateway/tools/teams'
import {
  auditedSendTool,
  type GatewayApprovalMode,
  type GatewayToolAuditEntry
} from '../../../src/ai-gateway/tools/types'
import type { ApprovalRunStash } from '../../../src/ai-gateway/approvalStash'
import { errEnvelope, mockDomain, okEnvelope } from './_helpers'

const BOOT = '00000000-0000-4000-8000-0000000000b8'
const CLEAN: StandingRuleTurnFacts = {
  turnExternalContent: false,
  memoryPresent: false,
  compacted: false
}
const CTX: StandingRuleCtx = {
  sessionId: 42,
  agentId: null,
  jobId: null,
  gatewayBootId: BOOT,
  fullAccess: false,
  getFacts: () => CLEAN
}

type Reply = Record<string, unknown> | 'error500'

function verdict(decision: 'deny' | 'ask' | 'allow' | 'none', extra: Record<string, unknown> = {}) {
  return {
    decision,
    basis: decision === 'none' ? null : 'rule',
    ruleId: decision === 'none' ? null : 7,
    grantId: null,
    hitId: null,
    floor: null,
    windowSeconds: null,
    ...extra
  }
}
const ALLOW = verdict('allow', { hitId: 901, windowSeconds: 60 })

/** 放行排队的回包：send_at 比建立时刻晚 60 秒。 */
const QUEUED_60 = {
  sent: false,
  scheduled: true,
  schedule_id: 'sch-r1',
  internal_id: -1,
  status: 'pending',
  created_at: '2026-12-21T10:00:00+00:00',
  send_at: '2026-12-21T10:01:00+00:00'
}

interface Stub {
  domain: ReturnType<typeof mockDomain>
  evalBodies: Record<string, unknown>[]
  sendBodies: Record<string, unknown>[]
  grantBodies: Record<string, unknown>[]
  businessUrls: string[]
}

function stubDomain(
  replies: Reply[],
  opts: { send?: 'ok' | 'queued60' | 'error500'; grant?: 'ok' | 'error409' } = {}
): Stub {
  const evalBodies: Record<string, unknown>[] = []
  const sendBodies: Record<string, unknown>[] = []
  const grantBodies: Record<string, unknown>[] = []
  const businessUrls: string[] = []
  const domain = mockDomain((url, body) => {
    if (url.includes('/standing-rules/evaluate')) {
      evalBodies.push(JSON.parse(body ?? 'null') as Record<string, unknown>)
      const r = replies[Math.min(evalBodies.length - 1, replies.length - 1)] ?? verdict('none')
      return r === 'error500' ? errEnvelope('E_INTERNAL', 'boom', 500) : okEnvelope(r)
    }
    if (url.includes('/standing-rules/task-grants')) {
      grantBodies.push(JSON.parse(body ?? 'null') as Record<string, unknown>)
      return opts.grant === 'error409'
        ? errEnvelope('E_GRANT_REFUSED', 'floored', 409)
        : okEnvelope({
            grantId: 77,
            actionClass: 'email.send.internal',
            recipients: ['alice@example.test'],
            expiresAt: 1_900_000_000_000
          })
    }
    businessUrls.push(url)
    if (url.includes('/email/send-approved')) {
      sendBodies.push(JSON.parse(body ?? 'null') as Record<string, unknown>)
      if (opts.send === 'error500') return errEnvelope('E_INTERNAL', 'smtp down', 500)
      return okEnvelope(
        opts.send === 'queued60'
          ? QUEUED_60
          : { sent: true, message_id: '<m@example.test>', method: 'smtp' }
      )
    }
    return okEnvelope({ ok: true })
  })
  return { domain, evalBodies, sendBodies, grantBodies, businessUrls }
}

type NeedsApproval = (i: unknown, o: { toolCallId: string; messages: unknown[] }) => unknown
const needs = (
  t: Tool,
  input: unknown,
  toolCallId = 'tc-1',
  messages: unknown[] = []
): Promise<unknown> =>
  Promise.resolve((t.needsApproval as NeedsApproval)(input, { toolCallId, messages }))
const exec = (t: Tool, input: unknown, toolCallId = 'tc-1'): Promise<unknown> =>
  (t.execute as (i: unknown, o: unknown) => Promise<unknown>)(input, {
    toolCallId,
    messages: []
  })

/** 干净的一封：内部收件人、没有密送、没有敏感词。 */
const MAIL = {
  to: ['alice@example.test'],
  cc: ['Bob <bob@example.test>'],
  subject: '周会纪要',
  body_markdown: '下周三下午两点继续。',
  internal_id: 51240
}
const CAL_INPUT = { event_id: 'evt-1' }

let callSeq = 0
/** 授权意图表是进程里唯一的一张，每条用例用不同的调用编号。 */
const nextCall = (): string => `tc-rel-${++callSeq}`

function emailHarness(
  replies: Reply[],
  opts: {
    approvalMode?: GatewayApprovalMode
    whitelist?: string[]
    ctx?: StandingRuleCtx
    send?: 'ok' | 'queued60' | 'error500'
    grant?: 'ok' | 'error409'
    guard?: ApprovalGuard
    contextMode?: AgentContextMode
  } = {}
) {
  const stub = stubDomain(replies, { send: opts.send, grant: opts.grant })
  const collector: GatewayToolAuditEntry[] = []
  const guard = opts.guard ?? new ApprovalGuard()
  const t = createSendTools(stub.domain, collector, guard, {
    signingSecret: 'test-secret',
    contextMode: opts.contextMode ?? 'manual_chat',
    approvalMode: opts.approvalMode,
    sendRecipientWhitelist: opts.whitelist,
    standingRuleCtx: opts.ctx ?? CTX
  }).email_prepare_send
  return { ...stub, collector, guard, tool: t }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

// ── 门 A 的 Gateway 部分（契约 13.3 第 6 条） ─────────────────────────────────────────────

describe('放行：桩后端回答 allow 加 hitId', () => {
  test('email_prepare_send 不出卡；verify、consume 照常；审计 auto_standing_rule；带 releaseHitId', async () => {
    const id = nextCall()
    const h = emailHarness([ALLOW], { send: 'queued60' })
    expect(await needs(h.tool, MAIL, id)).toBe(false)
    const out = (await exec(h.tool, MAIL, id)) as Record<string, unknown>

    expect(h.sendBodies).toHaveLength(1)
    expect(h.sendBodies[0]!.releaseHitId).toBe(901)
    // 签名覆盖的幂等键和内容哈希，和判定时交给后端的是同一组（后端按它们核对命中记录）。
    expect(h.sendBodies[0]!.idempotencyKey).toBe(h.evalBodies[0]!.idempotencyKey)
    expect(h.sendBodies[0]!.contentHash).toBe(h.evalBodies[0]!.contentHash)
    expect(typeof h.sendBodies[0]!.approvalToken).toBe('string')
    // guard.consume 用掉了这次批准。
    expect(h.guard.peek(id)!.usedAt).toBeDefined()
    expect(h.collector.at(-1)).toMatchObject({
      toolName: 'email_prepare_send',
      status: 'ok',
      approvalStatus: 'auto_standing_rule',
      confirmationTier: 'edit'
    })
    expect(out).toMatchObject({
      scheduled: true,
      send_at: QUEUED_60.send_at,
      undo_window_seconds: 60,
      released_by: 'standing_rule',
      release_hit_id: 901
    })
  })

  test('依据是「本任务内」：审计 auto_task_grant，输出 released_by=task_grant', async () => {
    const id = nextCall()
    const h = emailHarness([verdict('allow', { basis: 'task_grant', hitId: 12, grantId: 3 })], {
      send: 'queued60'
    })
    expect(await needs(h.tool, MAIL, id)).toBe(false)
    const out = await exec(h.tool, MAIL, id)
    expect(h.collector.at(-1)).toMatchObject({ approvalStatus: 'auto_task_grant' })
    expect(h.sendBodies[0]!.releaseHitId).toBe(12)
    expect(out).toMatchObject({ released_by: 'task_grant', release_hit_id: 12 })
  })

  test('重放同一次放行：第二次被 guard 拒（E_APPROVAL_USED），只发出一次', async () => {
    const id = nextCall()
    const h = emailHarness([ALLOW])
    expect(await needs(h.tool, MAIL, id)).toBe(false)
    await exec(h.tool, MAIL, id)
    await expect(exec(h.tool, MAIL, id)).rejects.toMatchObject({ code: 'E_APPROVAL_USED' })
    expect(h.sendBodies).toHaveLength(1)
  })

  test('执行时入参被换掉：guard.verify 拒，不签令牌、不发', async () => {
    const id = nextCall()
    const h = emailHarness([ALLOW])
    expect(await needs(h.tool, MAIL, id)).toBe(false)
    await expect(
      exec(h.tool, { ...MAIL, to: ['mallory@evil.example.test'] }, id)
    ).rejects.toMatchObject({ code: 'E_APPROVAL_HASH_MISMATCH' })
    expect(h.sendBodies).toHaveLength(0)
  })
})

describe('放行不被认、仍然出卡的情形', () => {
  test('allow 不带 hitId、hitId 不是正整数、不带依据：出卡（白名单本可免卡也出卡）', async () => {
    for (const bad of [
      verdict('allow', { windowSeconds: 60 }),
      verdict('allow', { hitId: 0 }),
      verdict('allow', { hitId: 5, basis: null })
    ]) {
      const id = nextCall()
      const h = emailHarness([bad], { whitelist: ['@example.test'] })
      expect(await needs(h.tool, MAIL, id)).toBe(true)
    }
  })

  test('phase=resume 时的 allow：出卡，人批准后不带 releaseHitId，审计 approved', async () => {
    const id = nextCall()
    const h = emailHarness([verdict('ask'), ALLOW])
    expect(await needs(h.tool, MAIL, id)).toBe(true)
    expect(await needs(h.tool, MAIL, id)).toBe(true) // 恢复那一轮
    expect(h.evalBodies.map((b) => b.phase)).toEqual(['first', 'resume'])
    await exec(h.tool, MAIL, id)
    expect(h.sendBodies[0]).not.toHaveProperty('releaseHitId')
    expect(h.collector.at(-1)).toMatchObject({ approvalStatus: 'approved' })
  })

  test('非手动对话收到 allow：出卡（执行时另有语境拒绝）', async () => {
    const h = emailHarness([ALLOW], { contextMode: 'untrusted_trigger' })
    expect(await needs(h.tool, MAIL, nextCall())).toBe(true)
  })

  test('Teams 发送收到 allow：出卡', async () => {
    const stub = stubDomain([ALLOW])
    const t = createTeamsSendTools(stub.domain, [], new ApprovalGuard(), {
      signingSecret: 'test-secret',
      contextMode: 'manual_chat',
      standingRuleCtx: CTX
    }).teams_prepare_send
    expect(await needs(t, { conversation_id: '19:abc@thread.v2', body_markdown: '周五见' })).toBe(
      true
    )
    expect(stub.evalBodies).toHaveLength(1)
  })

  test('日历收到 allow：出卡（所有者设成「自动」也出卡）', async () => {
    const stub = stubDomain([ALLOW])
    const t = createCalendarWriteTools(stub.domain, [], new ApprovalGuard(), {
      contextMode: 'manual_chat',
      toolApprovalPrefs: { calendar_event_delete: { tier: 'auto', source: 'owner' } },
      standingRuleCtx: CTX
    }).calendar_event_delete
    expect(await needs(t, CAL_INPUT)).toBe(true)
    expect(stub.evalBodies).toHaveLength(1)
  })

  test('Notion 助手收到 allow：出卡（所有者设成「自动」也出卡）', async () => {
    const stub = stubDomain([ALLOW])
    const t = createNotionAgentTools(stub.domain, [], new ApprovalGuard(), {
      contextMode: 'manual_chat',
      toolApprovalPrefs: { notion_agent_chat: { tier: 'auto', source: 'owner' } },
      standingRuleCtx: CTX
    }).notion_agent_chat
    expect(await needs(t, { prompt: '查一下周报' })).toBe(true)
    expect(stub.evalBodies).toHaveLength(1)
  })

  test('电脑操作收到 allow：出卡（有限范围授权本可免卡也出卡）', async () => {
    const stub = stubDomain([ALLOW])
    const t = createComputerUseTools(stub.domain, [], new ApprovalGuard(), {
      contextMode: 'manual_chat',
      standingRuleCtx: CTX,
      evaluateAutoScopeGrant: async () => ({ decision: 'auto_allow', rule_id: 5 })
    }).computer_use_run
    expect(await needs(t, { goal: 'submit the form', stop_before_submit: false })).toBe(true)
    expect(stub.evalBodies).toHaveLength(1)
  })

  test('包装函数这一层：判定口交出放行，工具名不是 email_prepare_send 也出卡', async () => {
    const gate = {
      evaluate: async () => ({
        kind: 'allow' as const,
        basis: 'rule' as const,
        hitId: 5,
        windowSeconds: 60
      })
    }
    const make = (name: string) =>
      auditedSendTool(
        {
          name,
          description: 'x',
          inputSchema: z.object({}).passthrough(),
          editableFields: [],
          contextMode: 'manual_chat',
          standingRuleGate: gate,
          run: async () => ({ output: {}, contentHash: 'h' })
        },
        [],
        new ApprovalGuard()
      )
    expect(await needs(make('teams_prepare_send'), {}, nextCall())).toBe(true)
    expect(await needs(make('email_prepare_send'), {}, nextCall())).toBe(false)
  })

  test('判定口本身：只有 email_prepare_send 把 allow 交出去，别的工具收成 fail', async () => {
    const evaluator = { evaluateStandingRule: async () => ALLOW }
    for (const toolName of [
      'teams_prepare_send',
      'calendar_event_rsvp',
      'calendar_event_reschedule',
      'calendar_event_delete',
      'notion_agent_chat',
      'computer_use_run'
    ]) {
      const gate = createStandingRuleGate({
        evaluator,
        toolName,
        contextMode: 'manual_chat',
        ctx: CTX
      })!
      const outcome = await gate.evaluate({
        input: {},
        toolCallId: nextCall(),
        phase: 'first',
        idempotencyKey: null,
        fullAccess: false,
        messages: []
      })
      expect(outcome, toolName).toBe('fail')
    }
  })
})

describe('放行排在完全授权和发送白名单之前（契约 5.2）', () => {
  test('完全授权下拿到 allow：走放行路径（不是 auto_bypass，带 releaseHitId）', async () => {
    const id = nextCall()
    const h = emailHarness([ALLOW], {
      approvalMode: 'bypass',
      ctx: { ...CTX, fullAccess: true }
    })
    expect(await needs(h.tool, MAIL, id)).toBe(false)
    await exec(h.tool, MAIL, id)
    expect(h.evalBodies[0]!.fullAccess).toBe(true)
    expect(h.collector.at(-1)).toMatchObject({ approvalStatus: 'auto_standing_rule' })
    expect(h.sendBodies[0]!.releaseHitId).toBe(901)
  })

  test('发送白名单命中时拿到 allow：同样走放行路径', async () => {
    const id = nextCall()
    const h = emailHarness([ALLOW], { whitelist: ['@example.test'] })
    expect(await needs(h.tool, MAIL, id)).toBe(false)
    await exec(h.tool, MAIL, id)
    expect(h.collector.at(-1)).toMatchObject({ approvalStatus: 'auto_standing_rule' })
    expect(h.sendBodies[0]!.releaseHitId).toBe(901)
  })
})

describe('出卡后人批准的发送一律不带 releaseHitId（契约 10.6）', () => {
  test('ask 出卡、人批准：没有 releaseHitId，审计 approved，输出不带放行字段', async () => {
    const id = nextCall()
    const h = emailHarness([verdict('ask')])
    expect(await needs(h.tool, MAIL, id)).toBe(true)
    const out = await exec(h.tool, MAIL, id)
    expect(h.sendBodies).toHaveLength(1)
    expect(h.sendBodies[0]).not.toHaveProperty('releaseHitId')
    expect(h.sendBodies[0]!.delaySeconds).toBe(10)
    expect(h.collector.at(-1)).toMatchObject({ approvalStatus: 'approved' })
    expect(out).not.toHaveProperty('released_by')
    expect(out).not.toHaveProperty('release_hit_id')
  })

  test('先 allow 超时出卡、人再批准：不带 releaseHitId', async () => {
    vi.useFakeTimers()
    const sent: Record<string, unknown>[] = []
    const domain = {
      evaluateStandingRule: () => new Promise((resolve) => setTimeout(() => resolve(ALLOW), 3000)),
      sendApproved: async (req: Record<string, unknown>) => {
        sent.push(req)
        return { sent: true, message_id: '<m@example.test>' }
      }
    } as unknown as MailAgentDomainClient
    const collector: GatewayToolAuditEntry[] = []
    const t = createSendTools(domain, collector, new ApprovalGuard(), {
      signingSecret: 'test-secret',
      contextMode: 'manual_chat',
      standingRuleCtx: CTX
    }).email_prepare_send
    const id = nextCall()
    let carded: unknown
    void needs(t, MAIL, id).then((v) => {
      carded = v
    })
    await vi.advanceTimersByTimeAsync(2500)
    expect(carded).toBe(true)
    await vi.advanceTimersByTimeAsync(1000) // 迟到的 allow 不改变任何东西
    vi.useRealTimers()
    await exec(t, MAIL, id)
    expect(sent).toHaveLength(1)
    expect(sent[0]).not.toHaveProperty('releaseHitId')
    expect(collector.at(-1)).toMatchObject({ approvalStatus: 'approved' })
  })

  test('人批准的排队发送：撤销窗口按回包的 send_at 算', async () => {
    const id = nextCall()
    const h = emailHarness([verdict('none')], { send: 'queued60' })
    await needs(h.tool, MAIL, id)
    const out = await exec(h.tool, MAIL, id)
    expect(out).toMatchObject({ scheduled: true, undo_window_seconds: 60 })
  })
})

// ── 当轮事实（契约 5.4） ─────────────────────────────────────────────────────────────

describe('facts：当轮外部内容以 needsApproval 收到的 messages 为主判据', () => {
  const toolResult = (toolName: unknown) => ({
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: 'r1',
        toolName,
        output: { type: 'json', value: {} }
      }
    ]
  })

  test('messages 里有读邮件的结果：turnExternalContent 为真（语境报的全假）', async () => {
    const h = emailHarness([verdict('none')])
    await needs(h.tool, MAIL, nextCall(), [
      { role: 'user', content: [{ type: 'text', text: '回一下' }] },
      toolResult('email_body')
    ])
    expect(h.evalBodies[0]!.facts).toMatchObject({ turnExternalContent: true })
  })

  test('白名单里的三个工具的结果不让它为真；认不出名字的为真；messages 不是数组为真', () => {
    expect(
      modelMessagesCarryExternalContent([
        toolResult('plan_update'),
        toolResult('suggest_followups'),
        toolResult('email_prepare_send')
      ])
    ).toBe(false)
    expect(modelMessagesCarryExternalContent([toolResult(undefined)])).toBe(true)
    expect(modelMessagesCarryExternalContent([toolResult('')])).toBe(true)
    expect(modelMessagesCarryExternalContent(undefined)).toBe(true)
    expect(
      modelMessagesCarryExternalContent([
        { role: 'user', content: [{ type: 'file', mediaType: 'text/plain', data: 'aGk=' }] }
      ])
    ).toBe(true)
  })

  test('语境没给 getFacts：三项按真报', async () => {
    const h = emailHarness([verdict('none')], {
      ctx: { ...CTX, getFacts: undefined }
    })
    await needs(h.tool, MAIL, nextCall())
    expect(h.evalBodies[0]!.facts).toEqual({
      turnExternalContent: true,
      memoryPresent: true,
      compacted: true,
      riskyContent: false
    })
  })

  test('getFacts 抛错：三项按真报，判定照常', async () => {
    const h = emailHarness([verdict('none')], {
      ctx: {
        ...CTX,
        getFacts: () => {
          throw new Error('boom')
        }
      }
    })
    await needs(h.tool, MAIL, nextCall())
    expect(h.evalBodies[0]!.facts).toMatchObject({ turnExternalContent: true, memoryPresent: true })
  })

  test('riskyContent：敏感词、密送、解析不出的收件人为真；干净的一封为假', () => {
    expect(riskyContentOf('email_prepare_send', MAIL)).toBe(false)
    expect(riskyContentOf('email_prepare_send', { ...MAIL, body_markdown: '验证码是 1234' })).toBe(
      true
    )
    expect(riskyContentOf('email_prepare_send', { ...MAIL, subject: 'Confidential' })).toBe(true)
    expect(riskyContentOf('email_prepare_send', { ...MAIL, bcc: ['carol@example.test'] })).toBe(
      true
    )
    expect(riskyContentOf('email_prepare_send', { ...MAIL, to: ['alice'] })).toBe(true)
    expect(riskyContentOf('email_prepare_send', { ...MAIL, cc: ['Bob <bob>'] })).toBe(true)
    expect(riskyContentOf('teams_prepare_send', { body_markdown: '密码' })).toBe(false)
  })

  test('riskyContent 随判定请求带上', async () => {
    const h = emailHarness([verdict('none')])
    await needs(h.tool, { ...MAIL, bcc: ['carol@example.test'] }, nextCall())
    expect(h.evalBodies[0]!.facts).toMatchObject({ riskyContent: true })
  })
})

// ── 经 prepareChatRun 的 getFacts ─────────────────────────────────────────────────────

const USAGE = {
  inputTokens: { total: 5, noCache: 5, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 7, text: 7, reasoning: 0 }
}

function textModel(): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          { type: 'stream-start' as const, warnings: [] },
          { type: 'text-start' as const, id: '1' },
          { type: 'text-delta' as const, id: '1', delta: 'ok' },
          { type: 'text-end' as const, id: '1' },
          {
            type: 'finish' as const,
            finishReason: { unified: 'stop' as const, raw: undefined },
            usage: USAGE
          }
        ]
      })
    })
  })
}

type BuildTools = NonNullable<AiGatewayConfig['buildTools']>

/** chunk 字面量推断出的 union 对不上 provider 的 `LanguageModelV3StreamPart`，断言一次；写法同
 *  queued_input_run_settle.test.ts。 */
type MockDoStream = NonNullable<ConstructorParameters<typeof MockLanguageModelV3>[0]>['doStream']

function baseCfg(extra: Partial<AiGatewayConfig> = {}): AiGatewayConfig {
  return {
    port: 0,
    baseUrl: 'https://crs.example/api',
    apiKey: 'sk-test',
    model: 'claude-sonnet-4-6',
    createModel: () => textModel(),
    gatewayBootId: BOOT,
    ...extra
  }
}

const userText = (text: string) => ({ id: 'u1', role: 'user', parts: [{ type: 'text', text }] })

/** 跑一遍 prepareChatRun，拿到交给 buildTools 的判定语境和审计收集器。 */
async function captureCtx(
  body: Record<string, unknown>,
  extra: Partial<AiGatewayConfig> = {}
): Promise<{ ctx: StandingRuleCtx; collector: GatewayToolAuditEntry[] }> {
  let ctx: StandingRuleCtx | undefined
  let collector: GatewayToolAuditEntry[] = []
  const buildTools: BuildTools = (c, _m, _mode, _arc, _p, _s, _a, _g, srCtx) => {
    ctx = srCtx
    collector = c
    return {}
  }
  const out = await prepareChatRun(
    { messages: [userText('发给 Alice')], ...body },
    baseCfg({ buildTools, ...extra }),
    new AbortController().signal,
    'manual_chat'
  )
  expect(out.ok).toBe(true)
  if (out.ok) await out.run.result.consumeStream()
  expect(ctx).toBeDefined()
  return { ctx: ctx!, collector }
}

describe('getFacts：收集器、rawMessages、注入内容、文件片各自单独也能为真', () => {
  test('什么都没有：三项全假', async () => {
    const { ctx } = await captureCtx({ sessionId: 3101 })
    expect(ctx.getFacts!()).toEqual(CLEAN)
  })

  test('只有收集器里有读工具：为真；只有白名单工具：为假', async () => {
    const { ctx, collector } = await captureCtx({ sessionId: 3102 })
    const entry = (toolName: string): GatewayToolAuditEntry => ({
      toolUseId: `t-${toolName}`,
      toolName,
      inputJson: '{}',
      outputJson: '{}',
      status: 'ok',
      durationMs: 1
    })
    collector.push(entry('plan_update'), entry('suggest_followups'), entry('email_prepare_send'))
    expect(ctx.getFacts!().turnExternalContent).toBe(false)
    collector.push(entry('teams_thread_read'))
    expect(ctx.getFacts!().turnExternalContent).toBe(true)
  })

  test('只有 rawMessages 里有读邮件的结果：为真；白名单工具的结果：为假', async () => {
    const history = (type: string) => [
      userText('先看看'),
      {
        id: 'a1',
        role: 'assistant',
        parts: [{ type, toolCallId: 'old', state: 'output-available', input: {}, output: {} }]
      },
      { id: 'u2', role: 'user', parts: [{ type: 'text', text: '然后呢' }] }
    ]
    const dirty = await captureCtx({ sessionId: 3103, messages: history('tool-email_body') })
    expect(dirty.ctx.getFacts!().turnExternalContent).toBe(true)
    const clean = await captureCtx({ sessionId: 3104, messages: history('tool-plan_update') })
    expect(clean.ctx.getFacts!().turnExternalContent).toBe(false)
  })

  test('请求带注入内容：为真', async () => {
    const { ctx } = await captureCtx({ sessionId: 3105, injectedContext: '<mention>…</mention>' })
    expect(ctx.getFacts!().turnExternalContent).toBe(true)
  })

  test('用户消息带文件片：为真', async () => {
    const { ctx } = await captureCtx({
      sessionId: 3106,
      messages: [
        {
          id: 'u1',
          role: 'user',
          parts: [
            { type: 'text', text: '看看这个' },
            { type: 'file', mediaType: 'text/plain', url: 'data:text/plain;base64,aGk=' }
          ]
        }
      ]
    })
    expect(ctx.getFacts!().turnExternalContent).toBe(true)
  })

  test('memoryPresent：注入了非空记忆为真，空记忆为假', async () => {
    const on = await captureCtx(
      { sessionId: 3107 },
      { systemPromptProvider: () => ({ memorySummary: '喜欢早上开会' }) }
    )
    expect(on.ctx.getFacts!()).toEqual({ ...CLEAN, memoryPresent: true })
    const off = await captureCtx(
      { sessionId: 3108 },
      { systemPromptProvider: () => ({ memorySummary: '' }) }
    )
    expect(off.ctx.getFacts!()).toEqual(CLEAN)
  })

  test('compacted：上下文用到了压缩摘要为真，没用到为假', async () => {
    const on = await captureCtx(
      { sessionId: 3109 },
      {
        selectMessagesForModelContext: (messages) => ({
          messages,
          summary: '之前聊过的内容',
          metadata: null
        })
      }
    )
    expect(on.ctx.getFacts!().compacted).toBe(true)
    const off = await captureCtx(
      { sessionId: 3110 },
      { selectMessagesForModelContext: (messages) => ({ messages, summary: null, metadata: null }) }
    )
    expect(off.ctx.getFacts!().compacted).toBe(false)
  })
})

describe('语境快照（契约 5.4 第 3a 条）', () => {
  const UI_ONLY = {
    version: 'mailagent.context.v1',
    activeEmail: null,
    activeMatter: null,
    selection: null,
    references: [],
    attachments: [],
    uiState: { route: '/today' }
  }

  test.each([
    ['当前邮件', { activeEmail: { internalId: 9, subject: 'x' } }],
    ['选中的文字', { selection: { text: '这一段' } }],
    ['引用', { references: [{ kind: 'email', internalId: 9 }] }],
    ['当前事项', { activeMatter: { id: 4 } }],
    ['附件', { attachments: [{ name: 'a.pdf' }] }]
  ])('带%s：为真，且写会话的外部内容标记', async (_label, patch) => {
    const markExternal = vi.fn()
    const { ctx } = await captureCtx(
      { sessionId: 3201, contextSnapshot: { ...UI_ONLY, ...patch } },
      { markSessionExternalContent: markExternal }
    )
    expect(ctx.getFacts!().turnExternalContent).toBe(true)
    expect(markExternal).toHaveBeenCalledWith(3201)
  })

  test('只有界面状态：不算，也不写标记', async () => {
    const markExternal = vi.fn()
    const { ctx } = await captureCtx(
      { sessionId: 3202, contextSnapshot: UI_ONLY },
      { markSessionExternalContent: markExternal }
    )
    expect(ctx.getFacts!().turnExternalContent).toBe(false)
    expect(markExternal).not.toHaveBeenCalled()
  })
})

describe('标记写失败要记住（契约 5.4 第 3b 条）', () => {
  test('回调抛错之后，同一会话后面的判定 turnExternalContent 恒为真；别的会话不受影响', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const failing = vi.fn(() => {
      throw new Error('disk full')
    })
    await captureCtx(
      { sessionId: 3301, injectedContext: '<mention>…</mention>' },
      { markSessionExternalContent: failing }
    )
    expect(failing).toHaveBeenCalled()
    const later = await captureCtx({ sessionId: 3301 }, { markSessionExternalContent: vi.fn() })
    expect(later.ctx.getFacts!().turnExternalContent).toBe(true)
    const other = await captureCtx({ sessionId: 3302 }, { markSessionExternalContent: vi.fn() })
    expect(other.ctx.getFacts!().turnExternalContent).toBe(false)
  })
})

describe('经 streamText：前一步的工具结果从 SDK 的 messages 进到判定', () => {
  test('第一步读了邮件、第二步发信：判定请求 turnExternalContent 为真（收集器里没有它）', async () => {
    let call = 0
    const model = new MockLanguageModelV3({
      doStream: (async () => {
        call++
        const chunks: unknown[] =
          call === 1
            ? [
                { type: 'stream-start' as const, warnings: [] },
                {
                  type: 'tool-call' as const,
                  toolCallId: 'r1',
                  toolName: 'email_body',
                  input: '{}'
                },
                {
                  type: 'finish' as const,
                  finishReason: { unified: 'tool-calls' as const, raw: undefined },
                  usage: USAGE
                }
              ]
            : call === 2
              ? [
                  { type: 'stream-start' as const, warnings: [] },
                  {
                    type: 'tool-call' as const,
                    toolCallId: 's1',
                    toolName: 'email_prepare_send',
                    input: JSON.stringify({
                      to: ['alice@example.test'],
                      subject: '周会纪要',
                      body_markdown: '下周三继续。'
                    })
                  },
                  {
                    type: 'finish' as const,
                    finishReason: { unified: 'tool-calls' as const, raw: undefined },
                    usage: USAGE
                  }
                ]
              : [
                  { type: 'stream-start' as const, warnings: [] },
                  {
                    type: 'finish' as const,
                    finishReason: { unified: 'stop' as const, raw: undefined },
                    usage: USAGE
                  }
                ]
        return { stream: simulateReadableStream({ chunks }) }
      }) as unknown as MockDoStream
    })
    const stub = stubDomain([verdict('ask')])
    const collectors: GatewayToolAuditEntry[][] = []
    const buildTools: BuildTools = (
      collector,
      approvalMode,
      contextMode,
      _arc,
      _p,
      _s,
      _a,
      _g,
      ctx
    ) => {
      collectors.push(collector)
      return {
        // 不经审计的读工具：只有 SDK 的 messages 能把它的结果带给判定。
        email_body: tool({ inputSchema: z.object({}), execute: async () => ({ body: '…' }) }),
        ...createSendTools(stub.domain, collector, new ApprovalGuard(), {
          signingSecret: 'test-secret',
          approvalMode,
          contextMode,
          standingRuleCtx: ctx
        })
      } as ToolSet
    }
    const out = await prepareChatRun(
      { messages: [userText('读一下再回')], sessionId: 3401 },
      baseCfg({ buildTools, createModel: () => model }),
      new AbortController().signal,
      'manual_chat'
    )
    expect(out.ok).toBe(true)
    if (out.ok) await out.run.result.consumeStream()
    expect(stub.evalBodies).toHaveLength(1)
    expect(collectors.flat().some((e) => e.toolName === 'email_body')).toBe(false)
    expect(stub.evalBodies[0]!.facts).toMatchObject({ turnExternalContent: true })
  })
})

// ── 内容哈希两处相等（范围第 5 条） ─────────────────────────────────────────────────────

describe('判定时的内容哈希和签进令牌的是同一份规整', () => {
  test.each([
    ['普通的一封', MAIL],
    [
      '收件人带空白和空串',
      {
        to: ['  alice@example.test ', ''],
        cc: ['Bob <bob@example.test>  ', '   '],
        bcc: [' carol@example.test'],
        subject: '周会纪要',
        body_markdown: '下周三继续。'
      }
    ],
    ['主题缺省', { to: ['alice@example.test'], body_markdown: '只有正文' }],
    ['抄送和密送缺省', { to: ['alice@example.test'], subject: 's', body_markdown: 'b' }]
  ])('%s', (_label, input) => {
    const atEvaluate = describeInput('email_prepare_send', input).contentHash
    const atSend = hashOutbound(outboundFromInput(input as Parameters<typeof outboundFromInput>[0]))
    expect(atEvaluate).toBe(atSend)
  })
})

// ── 「本任务内」授权意图（契约 9.4、12.2） ────────────────────────────────────────────

describe('grantable 与授权意图的结局', () => {
  test('干净的会话：grantable 为真；勾选登记后人批准、发送成功，建授权（实际发出的收件人）', async () => {
    const id = nextCall()
    const h = emailHarness([verdict('none')])
    expect(await needs(h.tool, MAIL, id)).toBe(true)
    expect(taskGrantIntents.peek(id)?.grantable).toBe(true)
    expect(taskGrantIntents.register(id)).toEqual({ ok: true })
    // 人在卡上把抄送去掉后批准。
    h.guard.applyEdit(id, { ...MAIL, cc: [] })
    const out = await exec(h.tool, MAIL, id)
    expect(h.grantBodies).toEqual([
      {
        sessionId: 42,
        contextMode: 'manual_chat',
        sourceToolCallId: id,
        gatewayBootId: BOOT,
        payload: { to: ['alice@example.test'], cc: [], bcc: [] },
        facts: {
          turnExternalContent: false,
          memoryPresent: false,
          compacted: false,
          riskyContent: false
        }
      }
    ])
    expect(out).toMatchObject({
      task_grant: { status: 'granted', grant_id: 77, expires_at: 1_900_000_000_000 }
    })
    expect(taskGrantIntents.peek(id)).toBeNull()
  })

  test('没勾选：发送成功也不建', async () => {
    const id = nextCall()
    const h = emailHarness([verdict('none')])
    await needs(h.tool, MAIL, id)
    const out = await exec(h.tool, MAIL, id)
    expect(h.grantBodies).toHaveLength(0)
    expect(out).not.toHaveProperty('task_grant')
  })

  test('拒绝：不建', async () => {
    const id = nextCall()
    const h = emailHarness([verdict('none')])
    await needs(h.tool, MAIL, id)
    expect(taskGrantIntents.register(id)).toEqual({ ok: true })
    h.guard.reject(id)
    await expect(exec(h.tool, MAIL, id)).rejects.toMatchObject({ code: 'E_APPROVAL_USED' })
    expect(h.sendBodies).toHaveLength(0)
    expect(h.grantBodies).toHaveLength(0)
  })

  test('执行失败：不建，意图被丢掉', async () => {
    const id = nextCall()
    const h = emailHarness([verdict('none')], { send: 'error500' })
    await needs(h.tool, MAIL, id)
    expect(taskGrantIntents.register(id)).toEqual({ ok: true })
    await expect(exec(h.tool, MAIL, id)).rejects.toMatchObject({ code: 'E_INTERNAL' })
    expect(h.grantBodies).toHaveLength(0)
    expect(taskGrantIntents.peek(id)).toBeNull()
  })

  test('过期（审批记录过期）：不建', async () => {
    let now = 1_000_000
    const guard = new ApprovalGuard({ ttlMs: 1000, now: () => now })
    const id = nextCall()
    const h = emailHarness([verdict('none')], { guard })
    await needs(h.tool, MAIL, id)
    expect(taskGrantIntents.register(id)).toEqual({ ok: true })
    now += 5000
    await expect(exec(h.tool, MAIL, id)).rejects.toMatchObject({ code: 'E_APPROVAL_EXPIRED' })
    expect(h.sendBodies).toHaveLength(0)
    expect(h.grantBodies).toHaveLength(0)
  })

  test('后端拒建（409）：发送照样成功，输出 not_granted', async () => {
    const id = nextCall()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const h = emailHarness([verdict('none')], { grant: 'error409' })
    await needs(h.tool, MAIL, id)
    taskGrantIntents.register(id)
    const out = await exec(h.tool, MAIL, id)
    expect(h.sendBodies).toHaveLength(1)
    expect(out).toMatchObject({
      task_grant: { status: 'not_granted', error_code: 'E_GRANT_REFUSED' }
    })
  })

  test('F4 为真（当轮有外部内容、开着记忆、压缩过）：grantable 为假，登记回 409', async () => {
    for (const facts of [
      { ...CLEAN, turnExternalContent: true },
      { ...CLEAN, memoryPresent: true },
      { ...CLEAN, compacted: true }
    ]) {
      const id = nextCall()
      const h = emailHarness([verdict('none')], { ctx: { ...CTX, getFacts: () => facts } })
      await needs(h.tool, MAIL, id)
      expect(taskGrantIntents.peek(id)?.grantable).toBe(false)
      expect(taskGrantIntents.register(id)).toEqual({
        ok: false,
        status: 409,
        reason: 'external_content'
      })
    }
  })

  test('其余拿不准或不满足的情形：grantable 为假', async () => {
    const cases: Array<[string, Parameters<typeof emailHarness>[1], unknown, string]> = [
      ['没有会话', { ctx: { ...CTX, sessionId: null } }, MAIL, 'external_origin'],
      ['团队助手的会话', { ctx: { ...CTX, agentId: 'agent-x' } }, MAIL, 'external_origin'],
      ['有密送', {}, { ...MAIL, bcc: ['carol@example.test'] }, 'risky_content'],
      ['没有 getFacts', { ctx: { ...CTX, getFacts: undefined } }, MAIL, 'external_content']
    ]
    for (const [label, opts, input, reason] of cases) {
      const id = nextCall()
      const h = emailHarness([verdict('none')], opts)
      await needs(h.tool, input, id)
      expect(taskGrantIntents.peek(id), label).toMatchObject({ grantable: false, reason })
    }
    const released = nextCall()
    const r = emailHarness([ALLOW])
    await needs(r.tool, MAIL, released)
    expect(taskGrantIntents.peek(released)).toMatchObject({ grantable: false, reason: 'released' })
  })

  test('完全授权免卡的发送：即使有人登记了意图也不建（不是人批准的）', async () => {
    const id = nextCall()
    const h = emailHarness([verdict('none')], {
      approvalMode: 'bypass',
      ctx: { ...CTX, fullAccess: true }
    })
    expect(await needs(h.tool, MAIL, id)).toBe(false)
    taskGrantIntents.register(id)
    await exec(h.tool, MAIL, id)
    expect(h.collector.at(-1)).toMatchObject({ approvalStatus: 'auto_bypass' })
    expect(h.grantBodies).toHaveLength(0)
  })

  test('恢复那一轮的判定不改写第一次记下的结果', async () => {
    const id = nextCall()
    let facts = CLEAN
    const h = emailHarness([verdict('ask')], { ctx: { ...CTX, getFacts: () => facts } })
    await needs(h.tool, MAIL, id)
    taskGrantIntents.register(id)
    facts = { ...CLEAN, turnExternalContent: true }
    await needs(h.tool, MAIL, id) // resume
    expect(taskGrantIntents.peek(id)).toMatchObject({ grantable: true, registered: true })
  })
})

describe('POST /api/ai/approval/grant-intent', () => {
  async function withServer(
    extra: Partial<AiGatewayConfig>,
    run: (base: string) => Promise<void>
  ): Promise<void> {
    const handle = await startAiGatewayServer({
      port: 0,
      baseUrl: 'http://127.0.0.1:0',
      apiKey: 'test',
      model: 'test-model',
      ...extra
    })
    try {
      await run(`http://127.0.0.1:${handle.port}`)
    } finally {
      await handle.close()
    }
  }
  const post = (base: string, body: unknown): Promise<Response> =>
    fetch(`${base}/api/ai/approval/grant-intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })

  test('可设：200 并登记；不可设：409 E_GRANT_NOT_ALLOWED；找不到：404；缺参数：400', async () => {
    const ok = nextCall()
    const okH = emailHarness([verdict('none')])
    await needs(okH.tool, MAIL, ok)
    const no = nextCall()
    const noH = emailHarness([verdict('none')], {
      ctx: { ...CTX, getFacts: () => ({ ...CLEAN, turnExternalContent: true }) }
    })
    await needs(noH.tool, MAIL, no)
    await withServer({}, async (base) => {
      const r1 = await post(base, { toolCallId: ok })
      expect(r1.status).toBe(200)
      expect(await r1.json()).toEqual({ ok: true })
      expect(taskGrantIntents.peek(ok)?.registered).toBe(true)

      const r2 = await post(base, { toolCallId: no })
      expect(r2.status).toBe(409)
      expect(await r2.json()).toEqual({ error: 'E_GRANT_NOT_ALLOWED', reason: 'external_content' })

      const r3 = await post(base, { toolCallId: 'tc-never-seen' })
      expect(r3.status).toBe(404)

      const r4 = await post(base, {})
      expect(r4.status).toBe(400)
    })
  })

  test('{ approvalId } 经暂存解析成工具调用编号（同 /resolve）；暂存里没有回 404', async () => {
    const id = nextCall()
    const h = emailHarness([verdict('none')])
    await needs(h.tool, MAIL, id)
    const stash = {
      peekByApprovalId: (approvalId: string) =>
        approvalId === 'ap-live' ? { toolCallId: id } : null
    } as unknown as ApprovalRunStash
    await withServer({ approvalStash: stash }, async (base) => {
      expect((await post(base, { approvalId: 'ap-stale' })).status).toBe(404)
      expect((await post(base, { approvalId: 'ap-live' })).status).toBe(200)
      expect(taskGrantIntents.peek(id)?.registered).toBe(true)
    })
  })

  const query = (base: string, qs: string): Promise<Response> =>
    fetch(`${base}/api/ai/approval/grant-intent?${qs}`)

  test('GET 只读查询：可设为真、不可设为假、查不到为假（不回 404），且不登记意图', async () => {
    const ok = nextCall()
    const okH = emailHarness([verdict('none')])
    await needs(okH.tool, MAIL, ok)
    const no = nextCall()
    const noH = emailHarness([verdict('none')], {
      ctx: { ...CTX, getFacts: () => ({ ...CLEAN, memoryPresent: true }) }
    })
    await needs(noH.tool, MAIL, no)
    await withServer({}, async (base) => {
      const r1 = await query(base, `toolCallId=${ok}`)
      expect(r1.status).toBe(200)
      expect(await r1.json()).toEqual({ grantable: true })
      expect(taskGrantIntents.peek(ok)?.registered).toBe(false)

      const r2 = await query(base, `toolCallId=${no}`)
      expect(r2.status).toBe(200)
      expect(await r2.json()).toEqual({ grantable: false })

      for (const qs of ['toolCallId=tc-never-seen', '', 'approvalId=ap-x']) {
        const r = await query(base, qs)
        expect(r.status, qs).toBe(200)
        expect(await r.json(), qs).toEqual({ grantable: false })
      }
    })
    // 查过之后发送照常，没登记就不建授权。
    await exec(okH.tool, MAIL, ok)
    expect(okH.grantBodies).toHaveLength(0)
  })

  test('GET 只读查询：{ approvalId } 经暂存解析；审批记录已经不在时为假', async () => {
    const id = nextCall()
    const h = emailHarness([verdict('none')])
    await needs(h.tool, MAIL, id)
    const stash = {
      peekByApprovalId: (approvalId: string) =>
        approvalId === 'ap-live' ? { toolCallId: id } : null
    } as unknown as ApprovalRunStash
    await withServer({ approvalStash: stash }, async (base) => {
      expect(await (await query(base, 'approvalId=ap-live')).json()).toEqual({ grantable: true })
      expect(await (await query(base, 'approvalId=ap-stale')).json()).toEqual({
        grantable: false
      })
    })
    await withServer({ peekApprovalRecord: () => null }, async (base) => {
      expect(await (await query(base, `toolCallId=${id}`)).json()).toEqual({ grantable: false })
    })
    expect(taskGrantIntents.peek(id)?.registered).toBe(false)
  })

  test('GET 只读查询：审批记录还在时带上剩余有效期，已过期为 0', async () => {
    const id = nextCall()
    const h = emailHarness([verdict('none')])
    await needs(h.tool, MAIL, id)
    const at = (expiresAt: number): Partial<AiGatewayConfig> => ({
      peekApprovalRecord: () => ({ input: {}, editableFields: [], expiresAt })
    })
    await withServer(at(Date.now() + HIGH_RISK_OUTBOUND_APPROVAL_TTL_MS), async (base) => {
      const body = await (await query(base, `toolCallId=${id}`)).json()
      expect(body.grantable).toBe(true)
      expect(body.expiresInMs).toBeLessThanOrEqual(HIGH_RISK_OUTBOUND_APPROVAL_TTL_MS)
      expect(body.expiresInMs).toBeGreaterThan(HIGH_RISK_OUTBOUND_APPROVAL_TTL_MS - 60_000)
    })
    await withServer(at(Date.now() - 1), async (base) => {
      expect((await (await query(base, `toolCallId=${id}`)).json()).expiresInMs).toBe(0)
    })
  })

  test('审批记录已经不在：404，不登记', async () => {
    const id = nextCall()
    const h = emailHarness([verdict('none')])
    await needs(h.tool, MAIL, id)
    await withServer({ peekApprovalRecord: () => null }, async (base) => {
      expect((await post(base, { toolCallId: id })).status).toBe(404)
      expect(taskGrantIntents.peek(id)?.registered).toBe(false)
    })
  })
})

describe('域客户端 sendApproved 的请求体', () => {
  const BASE_REQ = {
    to: ['alice@example.test'],
    cc: [],
    bcc: [],
    subject: 's',
    bodyText: 'b',
    internalId: -1,
    contentHash: 'h'.repeat(64),
    idempotencyKey: 'idem-1',
    approvalToken: 'tok',
    expiresAt: 1_900_000_000_000,
    delaySeconds: 10
  }
  /** 改动之前请求体的全部键（顺序也算）。 */
  const KEYS_BEFORE = [
    'to',
    'cc',
    'bcc',
    'subject',
    'bodyText',
    'internalId',
    'contentHash',
    'idempotencyKey',
    'approvalToken',
    'expiresAt',
    'delaySeconds'
  ]

  async function sentBody(req: Record<string, unknown>): Promise<Record<string, unknown>> {
    let raw = ''
    const domain = mockDomain((_url, body) => {
      raw = body ?? ''
      return okEnvelope({ sent: true })
    })
    await domain.sendApproved(req as unknown as Parameters<typeof domain.sendApproved>[0])
    return JSON.parse(raw) as Record<string, unknown>
  }

  test('不带 releaseHitId：键和改动之前完全一样', async () => {
    const body = await sentBody(BASE_REQ)
    expect(Object.keys(body)).toEqual(KEYS_BEFORE)
    expect(body).toEqual(BASE_REQ)
  })

  test('带 releaseHitId：出现在发出去的请求体里', async () => {
    const body = await sentBody({ ...BASE_REQ, releaseHitId: 901 })
    expect(Object.keys(body)).toEqual([...KEYS_BEFORE, 'releaseHitId'])
    expect(body.releaseHitId).toBe(901)
  })
})
