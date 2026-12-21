// 阶段 4 P4-3 — Gateway 的常设规则判定接线（契约 5.2、5.3、5.5、5.6、12.3；13.2 的 P4-3 行）。
//
// 后端的判定接口要到 P4-2 才有，这里一律用桩：域客户端的 fetch 换成按 URL 应答的假实现，记下
// 判定请求体，再按用例回 deny / ask / none / 500 / allow。放行路径（P4-8b）的用例在
// standing_rules_release.test.ts；这里的 allow 只出现在不认放行的情形。

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'
import { simulateReadableStream, type Tool, type ToolSet } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'

import { wrapCfgForAgentRun } from '../../../src/ai-gateway/agentRun'
import { prepareChatRun } from '../../../src/ai-gateway/chatRun'
import type { AiGatewayConfig } from '../../../src/ai-gateway/config'
import { ApprovalGuard } from '../../../src/ai-gateway/security/approval'
import { hashOutbound } from '../../../src/ai-gateway/security/sendToken'
import {
  createStandingRuleGate,
  interpretVerdict,
  newGatewayBootId,
  shouldEvaluateStandingRules,
  STANDING_RULE_EVALUATE_TIMEOUT_MS,
  type StandingRuleCtx
} from '../../../src/ai-gateway/standingRules'
import { buildGatewayTools } from '../../../src/ai-gateway/tools'
import { createCalendarWriteTools } from '../../../src/ai-gateway/tools/calendar'
import { createComputerUseTools } from '../../../src/ai-gateway/tools/computer_use'
import { createNotionAgentTools } from '../../../src/ai-gateway/tools/notion_agent'
import type { AgentContextMode, AgentRunContext } from '../../../src/ai-gateway/tools/policy'
import { createSendTools } from '../../../src/ai-gateway/tools/send'
import { createTeamsSendTools } from '../../../src/ai-gateway/tools/teams'
import type {
  GatewayApprovalMode,
  GatewayToolAuditEntry
} from '../../../src/ai-gateway/tools/types'
import type { MailAgentUIMessage } from '../../../src/shared/assistant/uiMessage'
import {
  EVALUATED_CONTEXT_MODES,
  STANDING_RULE_TOOLS
} from '../../../src/shared/lib/standingRuleVocab'
import { errEnvelope, mockDomain, okEnvelope } from './_helpers'

const BOOT = '00000000-0000-4000-8000-000000000001'
const CTX: StandingRuleCtx = {
  sessionId: 42,
  agentId: null,
  jobId: null,
  gatewayBootId: BOOT,
  fullAccess: false,
  getFacts: () => ({ turnExternalContent: false, memoryPresent: false, compacted: false })
}

type Reply = Record<string, unknown> | 'error500'

/** 契约 5.3 的回答形状。 */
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

interface Stub {
  domain: ReturnType<typeof mockDomain>
  evalBodies: Record<string, unknown>[]
  /** 判定接口之外的所有请求（发送、日历、Notion……）。 */
  businessUrls: string[]
}

/** 判定接口按 replies 依次回答（用完后重复最后一个）；其余请求一律成功。 */
function stubDomain(...replies: Reply[]): Stub {
  const evalBodies: Record<string, unknown>[] = []
  const businessUrls: string[] = []
  const domain = mockDomain((url, body) => {
    if (url.includes('/standing-rules/evaluate')) {
      evalBodies.push(JSON.parse(body ?? 'null') as Record<string, unknown>)
      const r = replies[Math.min(evalBodies.length - 1, replies.length - 1)] ?? verdict('none')
      return r === 'error500' ? errEnvelope('E_INTERNAL', 'boom', 500) : okEnvelope(r)
    }
    businessUrls.push(url)
    if (url.includes('/email/send-approved')) {
      return okEnvelope({ sent: true, message_id: '<m@example.test>', method: 'smtp' })
    }
    return okEnvelope({ ok: true })
  })
  return { domain, evalBodies, businessUrls }
}

type NeedsApproval = (i: unknown, o: { toolCallId: string; messages: unknown[] }) => unknown
const needs = (tool: Tool, input: unknown, toolCallId = 'tc-1'): Promise<unknown> =>
  Promise.resolve((tool.needsApproval as NeedsApproval)(input, { toolCallId, messages: [] }))
const exec = (tool: Tool, input: unknown, toolCallId = 'tc-1'): Promise<unknown> =>
  (tool.execute as (i: unknown, o: unknown) => Promise<unknown>)(input, {
    toolCallId,
    messages: []
  })

const EMAIL_INPUT = {
  to: [' alice@example.test ', ''],
  cc: ['Bob <bob@example.test>'],
  bcc: ['carol@example.test'],
  subject: '季度报价结论',
  body_markdown: '单价确认，交期四周。',
  internal_id: 51240
}
const CAL_INPUT = { event_id: 'evt-1' }

function emailHarness(
  replies: Reply[],
  opts: { approvalMode?: GatewayApprovalMode; whitelist?: string[]; ctx?: StandingRuleCtx } = {}
) {
  const stub = stubDomain(...replies)
  const collector: GatewayToolAuditEntry[] = []
  const guard = new ApprovalGuard()
  const tool = createSendTools(stub.domain, collector, guard, {
    signingSecret: 'test-secret',
    contextMode: 'manual_chat',
    approvalMode: opts.approvalMode,
    sendRecipientWhitelist: opts.whitelist,
    standingRuleCtx: opts.ctx ?? CTX
  }).email_prepare_send
  return { ...stub, collector, guard, tool }
}

function calendarHarness(
  replies: Reply[],
  opts: { approvalMode?: GatewayApprovalMode; ownerAuto?: boolean; ctx?: StandingRuleCtx } = {}
) {
  const stub = stubDomain(...replies)
  const collector: GatewayToolAuditEntry[] = []
  const guard = new ApprovalGuard()
  const tool = createCalendarWriteTools(stub.domain, collector, guard, {
    contextMode: 'manual_chat',
    approvalMode: opts.approvalMode,
    toolApprovalPrefs: opts.ownerAuto
      ? { calendar_event_delete: { tier: 'auto', source: 'owner' } }
      : undefined,
    standingRuleCtx: opts.ctx ?? CTX
  }).calendar_event_delete
  return { ...stub, collector, guard, tool }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('判定口建不建：只有映射的工具、只在会去问的模式', () => {
  test('七个工具 × 四个模式建判定口；其余工具、其余模式、没有语境时不建', () => {
    const evaluator = { evaluateStandingRule: vi.fn() }
    for (const toolName of STANDING_RULE_TOOLS) {
      for (const mode of EVALUATED_CONTEXT_MODES) {
        expect(shouldEvaluateStandingRules(toolName, mode)).toBe(true)
        expect(
          createStandingRuleGate({ evaluator, toolName, contextMode: mode, ctx: CTX })
        ).toBeDefined()
      }
      for (const mode of ['matter_followup', 'contact_governance'] as const) {
        expect(
          createStandingRuleGate({ evaluator, toolName, contextMode: mode, ctx: CTX })
        ).toBeUndefined()
      }
      expect(
        createStandingRuleGate({ evaluator, toolName, contextMode: 'manual_chat', ctx: undefined })
      ).toBeUndefined()
    }
    for (const toolName of [
      'email_archive',
      'email_draft_reply',
      'run_command',
      'teams_reply_propose'
    ]) {
      expect(
        createStandingRuleGate({ evaluator, toolName, contextMode: 'manual_chat', ctx: CTX })
      ).toBeUndefined()
    }
  })

  test('装配：手动对话里非映射的写工具不去问，映射的日历写工具去问', async () => {
    const stub = stubDomain(verdict('none'))
    const guard = new ApprovalGuard()
    const tools = buildGatewayTools(
      {
        domain: stub.domain,
        writeToolsEnabled: true,
        calendarToolsEnabled: true,
        approvalGuard: guard,
        contextMode: 'manual_chat',
        standingRuleCtx: CTX
      },
      []
    )
    expect(tools.email_archive).toBeDefined()
    await needs(tools.email_archive!, { internal_id: 1 }, 'tc-a')
    expect(stub.evalBodies).toHaveLength(0)
    await needs(tools.calendar_event_delete!, CAL_INPUT, 'tc-b')
    expect(stub.evalBodies.map((b) => b.toolName)).toEqual(['calendar_event_delete'])
  })

  test('装配：没有判定语境时映射的工具也不去问（逐字节回到现状）', async () => {
    const stub = stubDomain(verdict('deny'))
    const tools = buildGatewayTools(
      {
        domain: stub.domain,
        writeToolsEnabled: true,
        calendarToolsEnabled: true,
        approvalGuard: new ApprovalGuard(),
        contextMode: 'manual_chat'
      },
      []
    )
    expect(await needs(tools.calendar_event_delete!, CAL_INPUT)).toBe(true)
    expect(stub.evalBodies).toHaveLength(0)
  })

  test('行动项运行（matter_followup）的电脑操作不去问；自定义助手（untrusted_trigger）的去问', async () => {
    const cuInput = {
      goal: 'fill the form',
      target_hint: 'browser',
      allowed_domains: ['portal.example.test'],
      stop_before_submit: true,
      max_steps: 5
    }
    const matterCtx: AgentRunContext = {
      agentId: 'matter-item',
      modeGrants: {
        matterItemComputerUse: {
          enabled: true,
          mode: 'propose_only',
          stopBeforeSubmit: true,
          allowedApps: [],
          allowedDomains: ['portal.example.test'],
          connectors: ['browser_use'],
          dispatchId: 3
        }
      }
    }
    const m = stubDomain(verdict('deny'))
    const matterTool = createComputerUseTools(m.domain, [], new ApprovalGuard(), {
      contextMode: 'matter_followup',
      agentRunContext: matterCtx,
      standingRuleCtx: CTX
    }).computer_use_run
    expect(await needs(matterTool, cuInput)).toBe(false) // 现有的行动项草稿授权照旧免卡
    expect(m.evalBodies).toHaveLength(0)

    const agentCtx: AgentRunContext = {
      agentId: 'agent-x',
      modeGrants: {
        customAgentComputerUse: {
          enabled: true,
          submitMode: 'allow_submit',
          allowedApps: [],
          allowedDomains: ['portal.example.test'],
          connectors: ['browser_use']
        }
      }
    }
    const a = stubDomain('error500')
    const agentTool = createComputerUseTools(a.domain, [], new ApprovalGuard(), {
      contextMode: 'untrusted_trigger',
      agentRunContext: agentCtx,
      standingRuleCtx: { ...CTX, sessionId: null, agentId: 'agent-x', jobId: 9 }
    }).computer_use_run
    // 后端不可达 → 出卡，盖过 allow_submit 的授权免卡（契约 13.6：收紧批的中间状态）。
    expect(await needs(agentTool, { ...cuInput, stop_before_submit: false })).toBe(true)
    expect(a.evalBodies).toHaveLength(1)
    expect(a.evalBodies[0]).toMatchObject({
      toolName: 'computer_use_run',
      contextMode: 'untrusted_trigger',
      sessionId: null,
      agentId: 'agent-x',
      jobId: 9,
      payload: { stopBeforeSubmit: false }
    })
  })
})

describe('七个映射的工具各自会去问，请求体只带契约 5.3 的字段', () => {
  test('email_prepare_send：to、cc、bcc、内容哈希、幂等键；没有主题和正文', async () => {
    const h = emailHarness([verdict('none')])
    await needs(h.tool, EMAIL_INPUT)
    expect(h.evalBodies).toHaveLength(1)
    const body = h.evalBodies[0]!
    const record = h.guard.peek('tc-1')!
    expect(body).toEqual({
      toolName: 'email_prepare_send',
      contextMode: 'manual_chat',
      phase: 'first',
      toolCallId: 'tc-1',
      sessionId: 42,
      agentId: null,
      jobId: null,
      gatewayBootId: BOOT,
      fullAccess: false,
      facts: {
        turnExternalContent: false,
        memoryPresent: false,
        compacted: false,
        // EMAIL_INPUT 带密送
        riskyContent: true
      },
      payload: {
        to: ['alice@example.test'],
        cc: ['Bob <bob@example.test>'],
        bcc: ['carol@example.test'],
        internalId: 51240
      },
      contentHash: hashOutbound({
        to: ['alice@example.test'],
        cc: ['Bob <bob@example.test>'],
        bcc: ['carol@example.test'],
        subject: EMAIL_INPUT.subject,
        body: EMAIL_INPUT.body_markdown
      }),
      idempotencyKey: record.idempotencyKey
    })
    expect(record.idempotencyKey).toMatch(/^idem-/)
    const raw = JSON.stringify(body)
    expect(raw).not.toContain(EMAIL_INPUT.subject)
    expect(raw).not.toContain(EMAIL_INPUT.body_markdown)
  })

  test('email_prepare_send：判定时的内容哈希和实际发出时的相同（没有编辑）', async () => {
    const h = emailHarness([verdict('none')])
    await needs(h.tool, EMAIL_INPUT)
    await exec(h.tool, EMAIL_INPUT)
    const audit = h.collector.at(-1)!
    expect(audit.status).toBe('ok')
    expect(audit.contentHash).toBe(h.evalBodies[0]!.contentHash)
    expect(audit.idempotencyKey).toBe(h.evalBodies[0]!.idempotencyKey)
  })

  test('teams_prepare_send：带幂等键、payload 为空；开着完全授权也恒传 fullAccess=false', async () => {
    const stub = stubDomain(verdict('none'))
    const guard = new ApprovalGuard()
    const tool = createTeamsSendTools(stub.domain, [], guard, {
      signingSecret: 'test-secret',
      contextMode: 'manual_chat',
      standingRuleCtx: { ...CTX, fullAccess: true }
    }).teams_prepare_send
    expect(
      await needs(tool, { conversation_id: '19:abc@thread.v2', body_markdown: '周五见' })
    ).toBe(true)
    expect(stub.evalBodies).toHaveLength(1)
    expect(stub.evalBodies[0]).toMatchObject({
      toolName: 'teams_prepare_send',
      fullAccess: false,
      payload: null,
      contentHash: null,
      idempotencyKey: guard.peek('tc-1')!.idempotencyKey
    })
    expect(stub.evalBodies[0]!.idempotencyKey).toMatch(/^idem-/)
    expect(JSON.stringify(stub.evalBodies[0])).not.toContain('周五见')
  })

  test('日历三写各自去问，payload 和幂等键为空', async () => {
    const stub = stubDomain(verdict('none'))
    const tools = createCalendarWriteTools(stub.domain, [], new ApprovalGuard(), {
      contextMode: 'manual_chat',
      standingRuleCtx: CTX
    })
    await needs(tools.calendar_event_rsvp!, { event_id: 'evt-1', response: 'accept' }, 'c1')
    await needs(
      tools.calendar_event_reschedule!,
      {
        event_id: 'evt-1',
        scope: 'series',
        new_start: '2026-12-21T10:00',
        new_end: '2026-12-21T11:00'
      },
      'c2'
    )
    await needs(tools.calendar_event_delete!, CAL_INPUT, 'c3')
    expect(
      stub.evalBodies.map((b) => [b.toolName, b.toolCallId, b.payload, b.idempotencyKey])
    ).toEqual([
      ['calendar_event_rsvp', 'c1', null, null],
      ['calendar_event_reschedule', 'c2', null, null],
      ['calendar_event_delete', 'c3', null, null]
    ])
  })

  test('notion_agent_chat 去问，提示词不进请求', async () => {
    const stub = stubDomain(verdict('none'))
    const tool = createNotionAgentTools(stub.domain, [], new ApprovalGuard(), {
      contextMode: 'manual_chat',
      standingRuleCtx: CTX
    }).notion_agent_chat
    await needs(tool, { prompt: '把周报页更新一下' })
    expect(stub.evalBodies).toHaveLength(1)
    expect(stub.evalBodies[0]).toMatchObject({ toolName: 'notion_agent_chat', payload: null })
    expect(JSON.stringify(stub.evalBodies[0])).not.toContain('周报')
  })

  test('computer_use_run 去问：stopBeforeSubmit 缺省按真，显式 false 才是 false', async () => {
    const stub = stubDomain(verdict('none'))
    const tool = createComputerUseTools(stub.domain, [], new ApprovalGuard(), {
      contextMode: 'manual_chat',
      standingRuleCtx: CTX,
      evaluateAutoScopeGrant: async () => ({ decision: 'ask', rule_id: null })
    }).computer_use_run
    await needs(tool, { goal: 'open the portal' }, 'u1')
    await needs(tool, { goal: 'submit the form', stop_before_submit: false }, 'u2')
    expect(stub.evalBodies.map((b) => b.payload)).toEqual([
      { stopBeforeSubmit: true },
      { stopBeforeSubmit: false }
    ])
    expect(JSON.stringify(stub.evalBodies)).not.toContain('portal')
  })
})

// 五种回答在两个包装函数里各一条。为了让「none 走原阶梯」和「ask 出卡」分得开，原阶梯配成
// 会免卡的样子：日历删除设成所有者「自动」，发信的收件人全在白名单里。
const WHITELIST = ['@example.test']

describe('auditedWriteTool（calendar_event_delete）的五种回答', () => {
  test('deny：不出卡；执行时拒，E_RULE_DENIED，审计 rejected，run 没被调用', async () => {
    const h = calendarHarness([verdict('deny')], { ownerAuto: true })
    expect(await needs(h.tool, CAL_INPUT)).toBe(false)
    await expect(exec(h.tool, CAL_INPUT)).rejects.toMatchObject({ code: 'E_RULE_DENIED' })
    expect(h.businessUrls).toHaveLength(0)
    expect(h.collector).toHaveLength(1)
    expect(h.collector[0]).toMatchObject({
      toolName: 'calendar_event_delete',
      status: 'error',
      approvalStatus: 'rejected'
    })
    expect(h.collector[0]!.outputJson).toContain('E_RULE_DENIED')
  })

  test('ask：出卡（盖过所有者的「自动」）', async () => {
    const h = calendarHarness([verdict('ask')], { ownerAuto: true })
    expect(await needs(h.tool, CAL_INPUT)).toBe(true)
  })

  test('none：原阶梯照走（所有者「自动」免卡，审计 auto_tool_pref）', async () => {
    const h = calendarHarness([verdict('none')], { ownerAuto: true })
    expect(await needs(h.tool, CAL_INPUT)).toBe(false)
    await exec(h.tool, CAL_INPUT)
    expect(h.collector.at(-1)).toMatchObject({ status: 'ok', approvalStatus: 'auto_tool_pref' })
    expect(h.businessUrls).toHaveLength(1)
  })

  test('失败（后端 500）：出卡', async () => {
    const h = calendarHarness(['error500'], { ownerAuto: true })
    expect(await needs(h.tool, CAL_INPUT)).toBe(true)
  })

  test('allow（带命中编号也不认，日历不能放行）：当失败，出卡', async () => {
    const h = calendarHarness([verdict('allow', { hitId: 11, windowSeconds: 60 })], {
      ownerAuto: true
    })
    expect(await needs(h.tool, CAL_INPUT)).toBe(true)
  })
})

describe('auditedSendTool（email_prepare_send）的五种回答', () => {
  test('deny：不出卡；执行时拒，没签令牌、没调后端、审批没被用掉', async () => {
    const h = emailHarness([verdict('deny')], { whitelist: WHITELIST })
    expect(await needs(h.tool, EMAIL_INPUT)).toBe(false)
    await expect(exec(h.tool, EMAIL_INPUT)).rejects.toMatchObject({ code: 'E_RULE_DENIED' })
    expect(h.businessUrls).toHaveLength(0)
    expect(h.guard.peek('tc-1')!.usedAt).toBeUndefined()
    expect(h.collector).toEqual([
      expect.objectContaining({
        toolName: 'email_prepare_send',
        status: 'error',
        approvalStatus: 'rejected',
        confirmationTier: 'edit'
      })
    ])
    expect(h.collector[0]!.outputJson).toContain('E_RULE_DENIED')
  })

  test('ask：出卡（排在发送白名单之前）', async () => {
    const h = emailHarness([verdict('ask')], { whitelist: WHITELIST })
    expect(await needs(h.tool, EMAIL_INPUT)).toBe(true)
  })

  test('none：原阶梯照走（白名单免卡，审计 auto_tool_pref）', async () => {
    const h = emailHarness([verdict('none')], { whitelist: WHITELIST })
    expect(await needs(h.tool, EMAIL_INPUT)).toBe(false)
    await exec(h.tool, EMAIL_INPUT)
    expect(h.collector.at(-1)).toMatchObject({ status: 'ok', approvalStatus: 'auto_tool_pref' })
  })

  test('失败（后端 500）：出卡', async () => {
    const h = emailHarness(['error500'], { whitelist: WHITELIST })
    expect(await needs(h.tool, EMAIL_INPUT)).toBe(true)
  })

  test('不带命中编号的 allow：当失败，出卡（白名单本可免卡也出卡）', async () => {
    const h = emailHarness([verdict('allow', { windowSeconds: 60 })], {
      whitelist: WHITELIST
    })
    expect(await needs(h.tool, EMAIL_INPUT)).toBe(true)
  })
})

describe('完全授权下', () => {
  const FULL: StandingRuleCtx = { ...CTX, fullAccess: true }

  test('写工具：deny 仍拒；失败仍出卡；ask 不出卡（auto_bypass）；none 走完全授权', async () => {
    const deny = calendarHarness([verdict('deny')], { approvalMode: 'bypass', ctx: FULL })
    expect(await needs(deny.tool, CAL_INPUT)).toBe(false)
    await expect(exec(deny.tool, CAL_INPUT)).rejects.toMatchObject({ code: 'E_RULE_DENIED' })
    expect(deny.businessUrls).toHaveLength(0)

    const fail = calendarHarness(['error500'], { approvalMode: 'bypass', ctx: FULL })
    expect(await needs(fail.tool, CAL_INPUT)).toBe(true)

    const ask = calendarHarness([verdict('ask')], { approvalMode: 'bypass', ctx: FULL })
    expect(await needs(ask.tool, CAL_INPUT)).toBe(false)
    await exec(ask.tool, CAL_INPUT)
    expect(ask.collector.at(-1)).toMatchObject({ status: 'ok', approvalStatus: 'auto_bypass' })
    expect(ask.evalBodies[0]!.fullAccess).toBe(true)

    const none = calendarHarness([verdict('none')], { approvalMode: 'bypass', ctx: FULL })
    expect(await needs(none.tool, CAL_INPUT)).toBe(false)
    await exec(none.tool, CAL_INPUT)
    expect(none.collector.at(-1)).toMatchObject({ approvalStatus: 'auto_bypass' })
  })

  test('发送工具：deny 仍拒；失败仍出卡；ask 不出卡；none 走完全授权', async () => {
    const deny = emailHarness([verdict('deny')], { approvalMode: 'bypass', ctx: FULL })
    expect(await needs(deny.tool, EMAIL_INPUT)).toBe(false)
    await expect(exec(deny.tool, EMAIL_INPUT)).rejects.toMatchObject({ code: 'E_RULE_DENIED' })
    expect(deny.businessUrls).toHaveLength(0)

    const fail = emailHarness(['error500'], { approvalMode: 'bypass', ctx: FULL })
    expect(await needs(fail.tool, EMAIL_INPUT)).toBe(true)

    const ask = emailHarness([verdict('ask')], { approvalMode: 'bypass', ctx: FULL })
    expect(await needs(ask.tool, EMAIL_INPUT)).toBe(false)
    await exec(ask.tool, EMAIL_INPUT)
    expect(ask.collector.at(-1)).toMatchObject({ status: 'ok', approvalStatus: 'auto_bypass' })
    expect(ask.evalBodies[0]!.fullAccess).toBe(true)

    const none = emailHarness([verdict('none')], { approvalMode: 'bypass', ctx: FULL })
    expect(await needs(none.tool, EMAIL_INPUT)).toBe(false)
  })

  test('语境说完全授权、包装函数不走完全授权时传 false（两边取与）', async () => {
    const h = emailHarness([verdict('none')], { ctx: FULL })
    await needs(h.tool, EMAIL_INPUT)
    expect(h.evalBodies[0]!.fullAccess).toBe(false)
  })
})

describe('phase：审批记录在不在（契约 5.6）', () => {
  test('第一次判定 first，同一个调用再判定 resume', async () => {
    const h = calendarHarness([verdict('ask')])
    await needs(h.tool, CAL_INPUT)
    await needs(h.tool, CAL_INPUT)
    expect(h.evalBodies.map((b) => b.phase)).toEqual(['first', 'resume'])
  })

  test('恢复那一轮新出现的 deny 让执行被拒（写工具和发送工具）', async () => {
    const cal = calendarHarness([verdict('ask'), verdict('deny')])
    expect(await needs(cal.tool, CAL_INPUT)).toBe(true) // 出卡，人批准
    await needs(cal.tool, CAL_INPUT) // 恢复那一轮的重新判定
    await expect(exec(cal.tool, CAL_INPUT)).rejects.toMatchObject({ code: 'E_RULE_DENIED' })
    expect(cal.businessUrls).toHaveLength(0)

    const mail = emailHarness([verdict('none'), verdict('deny')])
    expect(await needs(mail.tool, EMAIL_INPUT)).toBe(true)
    await needs(mail.tool, EMAIL_INPUT)
    await expect(exec(mail.tool, EMAIL_INPUT)).rejects.toMatchObject({ code: 'E_RULE_DENIED' })
    expect(mail.businessUrls).toHaveLength(0)
  })

  test('resume 时回答 ask 或 allow 按失败处理：完全授权下也出卡，执行审计为人批准', async () => {
    const FULL: StandingRuleCtx = { ...CTX, fullAccess: true }
    for (const reply of [verdict('ask'), verdict('allow', { hitId: 3, windowSeconds: 60 })]) {
      const h = calendarHarness(['error500', reply], { approvalMode: 'bypass', ctx: FULL })
      expect(await needs(h.tool, CAL_INPUT)).toBe(true)
      expect(await needs(h.tool, CAL_INPUT)).toBe(true)
      await exec(h.tool, CAL_INPUT)
      expect(h.collector.at(-1)).toMatchObject({ status: 'ok', approvalStatus: 'approved' })

      const m = emailHarness(['error500', reply], { approvalMode: 'bypass', ctx: FULL })
      expect(await needs(m.tool, EMAIL_INPUT)).toBe(true)
      expect(await needs(m.tool, EMAIL_INPUT)).toBe(true)
      await exec(m.tool, EMAIL_INPUT)
      expect(m.collector.at(-1)).toMatchObject({ status: 'ok', approvalStatus: 'approved' })
    }
  })
})

describe('回答的校验和超时（契约 5.3）', () => {
  test('形状不对、不带命中编号或依据的 allow、resume 的 ask 和 allow 都是失败', () => {
    expect(interpretVerdict(verdict('deny'), 'first').outcome).toBe('deny')
    expect(interpretVerdict(verdict('ask'), 'first').outcome).toBe('ask')
    expect(interpretVerdict(verdict('none'), 'first').outcome).toBe('none')
    expect(interpretVerdict(verdict('deny'), 'resume').outcome).toBe('deny')
    expect(interpretVerdict(verdict('none'), 'resume').outcome).toBe('none')
    for (const bad of [
      null,
      'deny',
      [],
      {},
      { decision: 'maybe' },
      verdict('deny', { hitId: '1' }),
      verdict('ask', { basis: 'magic' }),
      verdict('none', { floor: 3 }),
      verdict('allow'),
      verdict('allow', { hitId: 0 }),
      verdict('allow', { hitId: 5, basis: null })
    ]) {
      expect(interpretVerdict(bad, 'first').outcome).toBe('fail')
    }
    expect(interpretVerdict(verdict('allow', { hitId: 5, windowSeconds: 60 }), 'first')).toEqual({
      outcome: { kind: 'allow', basis: 'rule', hitId: 5, windowSeconds: 60 },
      reason: null
    })
    expect(interpretVerdict(verdict('ask'), 'resume').outcome).toBe('fail')
    expect(interpretVerdict(verdict('allow', { hitId: 5 }), 'resume').outcome).toBe('fail')
  })

  test('2500 毫秒内没回答算失败，并中止请求', async () => {
    vi.useFakeTimers()
    let signal: AbortSignal | undefined
    const gate = createStandingRuleGate({
      evaluator: {
        evaluateStandingRule: (_req, s) => {
          signal = s
          return new Promise(() => undefined)
        }
      },
      toolName: 'calendar_event_delete',
      contextMode: 'manual_chat',
      ctx: CTX
    })!
    let settled: unknown
    void gate
      .evaluate({
        input: CAL_INPUT,
        toolCallId: 'tc-1',
        phase: 'first',
        idempotencyKey: null,
        fullAccess: false
      })
      .then((o) => {
        settled = o
      })
    await vi.advanceTimersByTimeAsync(STANDING_RULE_EVALUATE_TIMEOUT_MS - 1)
    expect(settled).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toBe('fail')
    expect(signal?.aborted).toBe(true)
    expect(STANDING_RULE_EVALUATE_TIMEOUT_MS).toBe(2500)
  })

  test('接口还不存在（404）时出卡', async () => {
    const domain = mockDomain((url) =>
      url.includes('/standing-rules/evaluate')
        ? errEnvelope('E_NOT_FOUND', 'Not Found', 404)
        : okEnvelope({})
    )
    const tool = createCalendarWriteTools(domain, [], new ApprovalGuard(), {
      contextMode: 'manual_chat',
      toolApprovalPrefs: { calendar_event_delete: { tier: 'auto', source: 'owner' } },
      standingRuleCtx: CTX
    }).calendar_event_delete
    expect(await needs(tool, CAL_INPUT)).toBe(true)
  })
})

describe('日志只有工具名、调用编号和结果代码', () => {
  test('deny 和失败的日志里没有收件人、主题、正文', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    const deny = emailHarness([verdict('deny')])
    await needs(deny.tool, EMAIL_INPUT, 'tc-deny')
    const fail = emailHarness(['error500'])
    await needs(fail.tool, EMAIL_INPUT, 'tc-fail')
    const lines = [...warn.mock.calls, ...log.mock.calls, ...info.mock.calls].map((c) =>
      c.map(String).join(' ')
    )
    expect(lines).toEqual([
      '[standing-rules] tool=email_prepare_send call=tc-deny decision=deny',
      '[standing-rules] tool=email_prepare_send call=tc-fail decision=fail reason=E_INTERNAL'
    ])
    const all = lines.join('\n')
    for (const secret of ['alice', 'bob', 'carol', 'example.test', EMAIL_INPUT.subject]) {
      expect(all).not.toContain(secret)
    }
  })
})

// ── 经 prepareChatRun / streamText 的整条路径 ──────────────────────────────────────────────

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

function baseCfg(buildTools: BuildTools, extra: Partial<AiGatewayConfig> = {}): AiGatewayConfig {
  return {
    port: 0,
    baseUrl: 'https://crs.example/api',
    apiKey: 'sk-test',
    model: 'claude-sonnet-4-6',
    createModel: () => textModel(),
    buildTools,
    gatewayBootId: BOOT,
    ...extra
  }
}

async function runPrepared(
  cfg: AiGatewayConfig,
  body: Record<string, unknown>,
  mode: AgentContextMode = 'manual_chat'
): Promise<void> {
  const out = await prepareChatRun(body, cfg, new AbortController().signal, mode)
  expect(out.ok).toBe(true)
  if (out.ok) await out.run.result.consumeStream()
}

const USER_MSG = { id: 'u1', role: 'user', parts: [{ type: 'text', text: '发给 Alice' }] }

/** 经 streamText 时入参要过 schema（EMAIL_INPUT 里的空串过不了），这里用干净的一份。 */
const STREAM_INPUT = {
  to: ['alice@example.test'],
  subject: '季度报价结论',
  body_markdown: '单价确认，交期四周。'
}

describe('prepareChatRun 组判定语境（契约 5.5）', () => {
  test('fullAccess 只来自服务端解析的完全授权；请求体伪造无效；同一次启动编号不变', async () => {
    const seen: (StandingRuleCtx | undefined)[] = []
    const buildTools: BuildTools = (...args) => {
      seen.push(args[8])
      return {}
    }
    const forged = {
      messages: [USER_MSG],
      sessionId: 7,
      approvalMode: 'bypass',
      fullAccess: true,
      standingRuleCtx: { fullAccess: true, agentId: 'evil', gatewayBootId: 'x' }
    }
    await runPrepared(
      baseCfg(buildTools, { resolveGlobalApprovalMode: async () => 'manual' as const }),
      forged
    )
    await runPrepared(
      baseCfg(buildTools, { resolveGlobalApprovalMode: async () => 'bypass' as const }),
      forged
    )
    const getFacts = expect.any(Function) as unknown
    expect(seen).toEqual([
      {
        sessionId: 7,
        agentId: null,
        jobId: null,
        gatewayBootId: BOOT,
        fullAccess: false,
        getFacts
      },
      { sessionId: 7, agentId: null, jobId: null, gatewayBootId: BOOT, fullAccess: true, getFacts }
    ])
  })

  test('没有启动编号时不传第 9 槽（buildTools 的调用逐字节不变）', async () => {
    const calls: unknown[][] = []
    const cfg = baseCfg((...args) => {
      calls.push(args)
      return {}
    })
    delete cfg.gatewayBootId
    await runPrepared(cfg, { messages: [USER_MSG], sessionId: 7 })
    expect(calls[0]).toHaveLength(8)
  })

  test('无界面运行：语境从 agentRunContext 组出，请求体里塞会话编号、助手编号不起作用', async () => {
    const inner: unknown[][] = []
    const base = baseCfg((...args) => {
      inner.push(args)
      return {}
    })
    const ctx: AgentRunContext = { agentId: 'agent-real', jobId: 314, allowedTools: [] }
    const wrapped = wrapCfgForAgentRun(base, ctx)
    await runPrepared(
      wrapped,
      {
        messages: [USER_MSG],
        sessionId: 999,
        agentId: 'agent-forged',
        jobId: 1,
        approvalMode: 'bypass'
      },
      'cron_headless'
    )
    expect(inner).toHaveLength(1)
    expect(inner[0]![8]).toEqual({
      sessionId: null,
      agentId: 'agent-real',
      jobId: 314,
      gatewayBootId: BOOT,
      fullAccess: false
    })
  })
})

describe('经 streamText 的判定时机（契约 5.6）', () => {
  function sendToolsCfg(stub: Stub, guard: ApprovalGuard, audit: GatewayToolAuditEntry[][]) {
    return baseCfg((collector, approvalMode, contextMode, _arc, _prefs, _sid, _agent, _g, ctx) => {
      audit.push(collector)
      return createSendTools(stub.domain, collector, guard, {
        signingSecret: 'test-secret',
        approvalMode,
        contextMode,
        standingRuleCtx: ctx
      }) as ToolSet
    })
  }

  test('下一轮请求里带着上一轮已经执行过的调用时，判定接口不被调用', async () => {
    const stub = stubDomain(verdict('deny'))
    const guard = new ApprovalGuard()
    const audit: GatewayToolAuditEntry[][] = []
    const history = [
      USER_MSG,
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-email_prepare_send',
            toolCallId: 'tc-old',
            state: 'output-available',
            input: STREAM_INPUT,
            output: { scheduled: true, sent: false },
            approval: { id: 'ap-old', approved: true }
          },
          { type: 'text', text: '已排队。' }
        ]
      },
      { id: 'u2', role: 'user', parts: [{ type: 'text', text: '谢谢' }] }
    ] as unknown as MailAgentUIMessage[]
    await runPrepared(sendToolsCfg(stub, guard, audit), { messages: history, sessionId: 7 })
    expect(stub.evalBodies).toHaveLength(0)
    expect(stub.businessUrls).toHaveLength(0)
  })

  test('恢复那一轮会以 phase=resume 再判定，新出现的 deny 让执行被拒', async () => {
    const stub = stubDomain(verdict('deny'))
    const guard = new ApprovalGuard()
    // 第一轮已经登记过审批记录（出了卡）。
    guard.register('tc-r', 'email_prepare_send', 'blocking', STREAM_INPUT, [
      'to',
      'cc',
      'bcc',
      'subject',
      'body_markdown'
    ])
    const audit: GatewayToolAuditEntry[][] = []
    const resume = [
      USER_MSG,
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-email_prepare_send',
            toolCallId: 'tc-r',
            state: 'approval-responded',
            input: STREAM_INPUT,
            approval: { id: 'ap-r', approved: true }
          }
        ]
      }
    ] as unknown as MailAgentUIMessage[]
    await runPrepared(sendToolsCfg(stub, guard, audit), { messages: resume, sessionId: 7 })
    expect(stub.evalBodies.map((b) => [b.toolCallId, b.phase])).toEqual([['tc-r', 'resume']])
    expect(stub.businessUrls).toHaveLength(0)
    const entries = audit.flat().filter((e) => e.toolUseId === 'tc-r')
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ status: 'error', approvalStatus: 'rejected' })
    expect(entries[0]!.outputJson).toContain('E_RULE_DENIED')
  })
})

describe('启动编号（契约 5.3）', () => {
  test('36 位 UUID，每次生成都不同', () => {
    const a = newGatewayBootId()
    const b = newGatewayBootId()
    expect(a).toHaveLength(36)
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(a).not.toBe(b)
  })

  test('lifecycle 在每次启动建配置时生成一次，挂在 gatewayConfig 上', () => {
    const src = readFileSync(
      join(__dirname, '../../../src/electron/main/ai_gateway_lifecycle.ts'),
      'utf8'
    )
    expect(src.match(/newGatewayBootId\(\)/g)).toHaveLength(1)
    const start = src.indexOf('export async function startEmbeddedAiGateway(')
    const stop = src.indexOf('export async function stopEmbeddedAiGateway(')
    const call = src.indexOf('gatewayBootId: newGatewayBootId()')
    const cfgStart = src.indexOf('const gatewayConfig: AiGatewayConfig = {')
    expect(start).toBeGreaterThan(-1)
    expect(cfgStart).toBeGreaterThan(start)
    expect(call).toBeGreaterThan(cfgStart)
    expect(call).toBeLessThan(stop)
  })
})

describe('总装：真实的 buildGatewayTools 把判定语境转到七个映射的工具', () => {
  const SEVEN: Array<[string, unknown]> = [
    ['email_prepare_send', STREAM_INPUT],
    ['teams_prepare_send', { conversation_id: '19:abc@thread.v2', body_markdown: '周五见' }],
    ['calendar_event_rsvp', { event_id: 'evt-1', response: 'accept' }],
    [
      'calendar_event_reschedule',
      {
        event_id: 'evt-1',
        scope: 'series',
        new_start: '2026-12-21T10:00',
        new_end: '2026-12-21T11:00'
      }
    ],
    ['calendar_event_delete', CAL_INPUT],
    ['notion_agent_chat', { prompt: '查一下周报' }],
    ['computer_use_run', { goal: 'open the portal' }]
  ]

  function assemble(stub: Stub, ctx: StandingRuleCtx | undefined): ToolSet {
    return buildGatewayTools(
      {
        domain: stub.domain,
        writeToolsEnabled: true,
        sendToolEnabled: true,
        sendSigningSecret: 'test-secret',
        teamsToolsEnabled: true,
        calendarToolsEnabled: true,
        notionAgentToolsEnabled: true,
        computerUse: {},
        approvalGuard: new ApprovalGuard(),
        contextMode: 'manual_chat',
        ...(ctx ? { standingRuleCtx: ctx } : {})
      },
      []
    )
  }

  test('带语境：七个工具各问一次，toolName 对得上', async () => {
    const stub = stubDomain(verdict('ask'))
    const tools = assemble(stub, CTX)
    for (const [name, input] of SEVEN) {
      expect(tools[name], name).toBeDefined()
      expect(await needs(tools[name]!, input, `tc-${name}`)).toBe(true)
    }
    expect(stub.evalBodies.map((b) => [b.toolName, b.toolCallId])).toEqual(
      SEVEN.map(([name]) => [name, `tc-${name}`])
    )
  })

  test('对照：不带语境时七个工具一次都不问', async () => {
    const stub = stubDomain(verdict('deny'))
    const tools = assemble(stub, undefined)
    for (const [name, input] of SEVEN) {
      expect(tools[name], name).toBeDefined()
      await needs(tools[name]!, input, `tc-${name}`)
    }
    expect(stub.evalBodies).toHaveLength(0)
  })
})

describe('完全授权只在手动对话里算数', () => {
  // 语境里 fullAccess 故意给真，免得「两边取与」把包装函数这一侧的错误盖住。
  const CTX_FULL: StandingRuleCtx = {
    ...CTX,
    sessionId: null,
    agentId: 'agent-x',
    fullAccess: true
  }

  test('写工具：untrusted_trigger 误带 approvalMode=bypass，判定回 ask 仍出卡，请求 fullAccess=false', async () => {
    const stub = stubDomain(verdict('ask'))
    const tool = createCalendarWriteTools(stub.domain, [], new ApprovalGuard(), {
      contextMode: 'untrusted_trigger',
      approvalMode: 'bypass',
      standingRuleCtx: CTX_FULL
    }).calendar_event_delete
    expect(await needs(tool, CAL_INPUT)).toBe(true)
    expect(stub.evalBodies).toHaveLength(1)
    expect(stub.evalBodies[0]).toMatchObject({
      contextMode: 'untrusted_trigger',
      fullAccess: false
    })
  })

  test('发送工具：非手动模式误带 bypass，判定回 ask 仍出卡，请求 fullAccess=false', async () => {
    const stub = stubDomain(verdict('ask'))
    const tool = createSendTools(stub.domain, [], new ApprovalGuard(), {
      signingSecret: 'test-secret',
      contextMode: 'untrusted_trigger',
      approvalMode: 'bypass',
      standingRuleCtx: CTX_FULL
    }).email_prepare_send
    expect(await needs(tool, STREAM_INPUT)).toBe(true)
    expect(stub.evalBodies).toHaveLength(1)
    expect(stub.evalBodies[0]).toMatchObject({
      contextMode: 'untrusted_trigger',
      fullAccess: false
    })
  })
})
