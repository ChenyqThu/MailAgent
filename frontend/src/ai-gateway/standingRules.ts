// 阶段 4 契约 5.2、5.3、5.5 — Gateway 一侧的常设规则判定。
//
// Gateway 只做三件事：决定哪些调用去问（工具在 STANDING_RULE_TOOLS 且模式在
// EVALUATED_CONTEXT_MODES）；组请求、带 2500 毫秒超时去问后端；把回答收成四种结果交给审批阶梯
// （tools/types.ts 的两个包装函数）。规则、类别、硬性清单都在后端算，这里一样都不算。
//
// 🔴 收紧批：回答只可能让调用多问一次或被拒，不可能少问一次。后端回答 `allow` 一律当失败处理
//    （出卡），放行路径在放宽批（P4-8b）才接。失败包括：非 2xx、超时、形状不对、`allow`、
//    `phase=resume` 时收到 `ask`。
// 🔴 日志只写工具名、调用编号和结果代码：收件人、主题、正文一律不进日志（安全线 S14）。

import { randomUUID } from 'node:crypto'

import type {
  DomainStandingRuleEvaluateRequest,
  DomainStandingRulePayload
} from './python/domainTypes'
import { hashOutbound } from './security/sendToken'
import { normalizeContextMode, type AgentContextMode } from './tools/policy'
// RELATIVE import（不走 @shared 别名），同 tools/types.ts 的理由：纯 Node 的 poc harness 也要能加载。
import { EVALUATED_CONTEXT_MODES, STANDING_RULE_TOOLS } from '../shared/lib/standingRuleVocab'

/** 契约 5.3 — 判定请求的超时。超时按失败处理（出卡）。 */
export const STANDING_RULE_EVALUATE_TIMEOUT_MS = 2500

/** 契约 5.5 — 一次运行的判定语境。手动对话由 prepareChatRun 组出（会话编号来自请求体、助手
 *  编号来自服务端解析的团队会话、`fullAccess` 来自服务端解析的完全授权）；无界面运行由
 *  wrapCfgForAgentRun 从 agentRunContext 组出，不看请求体。 */
export interface StandingRuleCtx {
  sessionId: number | null
  agentId: string | null
  jobId: number | null
  /** Gateway 每次启动生成一次（newGatewayBootId），36 位。 */
  gatewayBootId: string
  /** 服务端解析出的完全授权（只在手动对话可能为真）。包装函数再和自己是否真的走完全授权取与，
   *  所以 Teams 发送（不接完全授权）恒为假。 */
  fullAccess: boolean
}

export type StandingRulePhase = 'first' | 'resume'

/** 交给审批阶梯的四种结果。`fail` 一律出卡（完全授权下也出卡，契约第 16 节 Q17）。 */
export type StandingRuleOutcome = 'deny' | 'ask' | 'none' | 'fail'

/** 包装函数在登记审批记录之后调用的判定口。永不抛错：任何异常都收成 `fail`。 */
export interface StandingRuleGate {
  evaluate(args: {
    input: unknown
    toolCallId: string
    phase: StandingRulePhase
    /** 审批记录的幂等键（只有发送类的阻断档记录有）。 */
    idempotencyKey: string | null
    /** 包装函数这一次是否真的会走完全授权。 */
    fullAccess: boolean
  }): Promise<StandingRuleOutcome>
}

/** 判定接口的调用方。生产里就是 MailAgentDomainClient；测试里换成桩。 */
export interface StandingRuleEvaluator {
  evaluateStandingRule(
    req: DomainStandingRuleEvaluateRequest,
    signal?: AbortSignal
  ): Promise<unknown>
}

const TOOL_SET: ReadonlySet<string> = new Set(STANDING_RULE_TOOLS)
const MODE_SET: ReadonlySet<string> = new Set(EVALUATED_CONTEXT_MODES)

/** Gateway 每次启动调一次，生成启动编号（契约 5.3 的 `gatewayBootId`）。 */
export function newGatewayBootId(): string {
  return randomUUID()
}

/** 这个工具在这个模式下要不要去问规则（契约 5.1）。 */
export function shouldEvaluateStandingRules(toolName: string, contextMode: unknown): boolean {
  return TOOL_SET.has(toolName) && MODE_SET.has(normalizeContextMode(contextMode))
}

function cleanList(xs: unknown): string[] {
  if (!Array.isArray(xs)) return []
  return xs
    .filter((s): s is string => typeof s === 'string')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

/** 契约 5.3 — `payload` 和 `contentHash`。只带收件人和开关，不带主题和正文；邮件的内容哈希
 *  在原始输入上算，规整方式和 tools/send.ts 实际发出时相同。 */
function describeInput(
  toolName: string,
  input: unknown
): { payload: DomainStandingRulePayload; contentHash: string | null } {
  const rec = (input ?? {}) as Record<string, unknown>
  if (toolName === 'email_prepare_send') {
    const to = cleanList(rec.to)
    const cc = cleanList(rec.cc)
    const bcc = cleanList(rec.bcc)
    const internalId =
      typeof rec.internal_id === 'number' && Number.isInteger(rec.internal_id)
        ? rec.internal_id
        : null
    const contentHash = hashOutbound({
      to,
      cc,
      bcc,
      subject: typeof rec.subject === 'string' ? rec.subject : '',
      body: typeof rec.body_markdown === 'string' ? rec.body_markdown : ''
    })
    return { payload: { to, cc, bcc, internalId }, contentHash }
  }
  if (toolName === 'computer_use_run') {
    // 缺省按真：执行时也是 `stop_before_submit !== false` 才算真（tools/computer_use.ts）。
    return { payload: { stopBeforeSubmit: rec.stop_before_submit !== false }, contentHash: null }
  }
  return { payload: null, contentHash: null }
}

/** 契约 5.3 — 组判定请求。`facts` 在收紧批恒为假（后端在收紧批不读，真正的计算在 P4-8b）。 */
export function buildEvaluateRequest(args: {
  toolName: string
  contextMode: AgentContextMode
  phase: StandingRulePhase
  toolCallId: string
  ctx: StandingRuleCtx
  fullAccess: boolean
  idempotencyKey: string | null
  input: unknown
}): DomainStandingRuleEvaluateRequest {
  const { payload, contentHash } = describeInput(args.toolName, args.input)
  return {
    toolName: args.toolName,
    contextMode: args.contextMode,
    phase: args.phase,
    toolCallId: args.toolCallId,
    sessionId: args.ctx.sessionId,
    agentId: args.ctx.agentId,
    jobId: args.ctx.jobId,
    gatewayBootId: args.ctx.gatewayBootId,
    fullAccess: args.ctx.fullAccess === true && args.fullAccess,
    facts: {
      turnExternalContent: false,
      memoryPresent: false,
      compacted: false,
      riskyContent: false
    },
    payload,
    contentHash,
    idempotencyKey: args.idempotencyKey
  }
}

const DECISIONS: ReadonlySet<string> = new Set(['deny', 'ask', 'allow', 'none'])

function isIntOrNull(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === 'number' && Number.isInteger(v))
}

/** 契约 5.3 — 校验回答并收成四种结果。第二个返回值是失败原因代码（只进日志）。 */
export function interpretVerdict(
  data: unknown,
  phase: StandingRulePhase
): { outcome: StandingRuleOutcome; reason: string | null } {
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return { outcome: 'fail', reason: 'bad_shape' }
  }
  const v = data as Record<string, unknown>
  const shapeOk =
    typeof v.decision === 'string' &&
    DECISIONS.has(v.decision) &&
    (v.basis === undefined || v.basis === null || v.basis === 'rule' || v.basis === 'task_grant') &&
    isIntOrNull(v.ruleId) &&
    isIntOrNull(v.grantId) &&
    isIntOrNull(v.hitId) &&
    isIntOrNull(v.windowSeconds) &&
    (v.floor === undefined || v.floor === null || typeof v.floor === 'string')
  if (!shapeOk) return { outcome: 'fail', reason: 'bad_shape' }
  const decision = v.decision as 'deny' | 'ask' | 'allow' | 'none'
  // 收紧批不认放行：带不带命中编号都当失败。
  if (decision === 'allow') return { outcome: 'fail', reason: 'allow_not_accepted' }
  // 契约 5.6：恢复那一轮后端只回 deny 或 none，别的都不可信。
  if (phase === 'resume' && decision === 'ask') {
    return { outcome: 'fail', reason: 'resume_unexpected' }
  }
  return { outcome: decision, reason: null }
}

function logOutcome(
  toolName: string,
  toolCallId: string,
  outcome: string,
  reason: string | null
): void {
  console.warn(
    `[standing-rules] tool=${toolName} call=${toolCallId} decision=${outcome}` +
      (reason ? ` reason=${reason}` : '')
  )
}

class EvaluateTimeout extends Error {
  readonly code = 'timeout'
}

/**
 * 给一个工具建判定口。工具不在 STANDING_RULE_TOOLS、模式不在 EVALUATED_CONTEXT_MODES、或者没有
 * 判定语境时返回 undefined —— 工厂原样把 undefined 交给包装函数，阶梯和现在一字不差。
 */
export function createStandingRuleGate(opts: {
  evaluator: StandingRuleEvaluator
  toolName: string
  contextMode: AgentContextMode | undefined
  ctx: StandingRuleCtx | undefined
  timeoutMs?: number
}): StandingRuleGate | undefined {
  const ctx = opts.ctx
  if (!ctx || !shouldEvaluateStandingRules(opts.toolName, opts.contextMode)) return undefined
  const contextMode = normalizeContextMode(opts.contextMode)
  const timeoutMs = opts.timeoutMs ?? STANDING_RULE_EVALUATE_TIMEOUT_MS
  return {
    async evaluate({ input, toolCallId, phase, idempotencyKey, fullAccess }) {
      const ac = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const req = buildEvaluateRequest({
          toolName: opts.toolName,
          contextMode,
          phase,
          toolCallId,
          ctx,
          fullAccess,
          idempotencyKey,
          input
        })
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            ac.abort()
            reject(new EvaluateTimeout('standing rule evaluate timed out'))
          }, timeoutMs)
        })
        const data = await Promise.race([
          opts.evaluator.evaluateStandingRule(req, ac.signal),
          timeout
        ])
        const { outcome, reason } = interpretVerdict(data, phase)
        if (outcome !== 'none') logOutcome(opts.toolName, toolCallId, outcome, reason)
        return outcome
      } catch (e) {
        const code = (e as { code?: unknown } | null)?.code
        logOutcome(opts.toolName, toolCallId, 'fail', typeof code === 'string' ? code : 'error')
        return 'fail'
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
    }
  }
}
