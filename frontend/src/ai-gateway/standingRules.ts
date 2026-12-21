// 阶段 4 契约 5.2、5.3、5.5 — Gateway 一侧的常设规则判定。
//
// Gateway 只做三件事：决定哪些调用去问（工具在 STANDING_RULE_TOOLS 且模式在
// EVALUATED_CONTEXT_MODES）；组请求、带 2500 毫秒超时去问后端；把回答收成四种结果交给审批阶梯
// （tools/types.ts 的两个包装函数）。规则、类别、硬性清单都在后端算，这里一样都不算。
//
// 🔴 放行（契约 5.2、5.3）：只有 email_prepare_send 在手动对话里认 `allow`，而且必须带命中编号和
//    依据；别的工具、`phase=resume`、不带 `hitId` 或 `basis` 的 `allow` 一律当失败处理（出卡）。
//    失败还包括：非 2xx、超时、形状不对、`phase=resume` 时收到 `ask`。
// 🔴 当轮事实（契约 5.4）：外部内容以 SDK 交给 needsApproval 的 `messages` 为主判据，运行语境的
//    getFacts 作补充，任一为真即为真；拿不到时按真报。
// 🔴 日志只写工具名、调用编号和结果代码：收件人、主题、正文一律不进日志（安全线 S14）。

import { randomUUID } from 'node:crypto'

import type {
  DomainStandingRuleEvaluateRequest,
  DomainStandingRulePayload
} from './python/domainTypes'
import { hashOutbound } from './security/sendToken'
import { normalizeContextMode, type AgentContextMode } from './tools/policy'
// RELATIVE import（不走 @shared 别名），同 tools/types.ts 的理由：纯 Node 的 poc harness 也要能加载。
import {
  EVALUATED_CONTEXT_MODES,
  RULE_CLEAN_TOOLS,
  STANDING_RULE_TOOLS
} from '../shared/lib/standingRuleVocab'
import { detectSensitiveTerms } from '../shared/assistant/tools/security/hashOutboundPayload'

/** 契约 5.3 — 判定请求的超时。超时按失败处理（出卡）。 */
export const STANDING_RULE_EVALUATE_TIMEOUT_MS = 2500

/** 契约 4.3 — 唯一能被放行的工具。 */
export const RELEASABLE_TOOL = 'email_prepare_send'

/** 契约 5.3 的 `facts`。 */
export type StandingRuleFacts = DomainStandingRuleEvaluateRequest['facts']

/** 契约 5.4 — 运行语境报的当轮事实（不含按工具入参算的 riskyContent）。 */
export type StandingRuleTurnFacts = Omit<StandingRuleFacts, 'riskyContent'>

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
  /** 契约 5.4 — 当轮事实，判定时现取（手动对话由 prepareChatRun 组）。不传或抛错时三项都按真报。 */
  getFacts?: () => StandingRuleTurnFacts
}

export type StandingRulePhase = 'first' | 'resume'

/** 契约 5.2 — 后端回答 `allow` 且通过校验时交给发送工具的放行凭据。 */
export interface StandingRuleRelease {
  kind: 'allow'
  basis: 'rule' | 'task_grant'
  hitId: number
  windowSeconds: number | null
}

/** 交给审批阶梯的结果。`fail` 一律出卡（完全授权下也出卡，契约第 16 节 Q17）；放行只有
 *  email_prepare_send 的判定口会给出。 */
export type StandingRuleOutcome = 'deny' | 'ask' | 'none' | 'fail' | StandingRuleRelease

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
    /** SDK 交给 needsApproval 的 `messages`（这一步交给模型的消息）。 */
    messages?: unknown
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
 *  在原始输入上算，规整方式和 tools/send.ts 实际发出时相同（测试钉住两边相等）。 */
export function describeInput(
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

const CLEAN_TOOL_SET: ReadonlySet<string> = new Set(RULE_CLEAN_TOOLS)

/** 工具名在白名单里才算干净；没有名字、形状不对的一律算外部内容。 */
function isCleanToolName(name: unknown): boolean {
  return typeof name === 'string' && name.length > 0 && CLEAN_TOOL_SET.has(name)
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null
}

/**
 * 契约 5.4 第 1 条（主判据）— SDK 交给 needsApproval 的模型消息里有没有外部内容：任何一条工具结果
 * 不在白名单或认不出工具名；用户消息里有文件片或图片。`messages` 不是数组时判断不了，按真。
 */
export function modelMessagesCarryExternalContent(messages: unknown): boolean {
  if (!Array.isArray(messages)) return true
  for (const m of messages) {
    const msg = asRecord(m)
    if (!msg) return true
    if (!Array.isArray(msg.content)) continue
    for (const p of msg.content) {
      const part = asRecord(p)
      if (!part) return true
      if (part.type === 'tool-result' && !isCleanToolName(part.toolName)) return true
      if (msg.role === 'user' && (part.type === 'file' || part.type === 'image')) return true
    }
  }
  return false
}

/** UI 工具部件里还没有结果的几种状态；其余状态（含认不出的）都当作已经有结果。 */
const UI_TOOL_STATES_WITHOUT_RESULT: ReadonlySet<string> = new Set([
  'input-streaming',
  'input-available',
  'approval-requested',
  'approval-responded',
  'output-denied'
])

/** 契约 5.4 第 4 条 — 请求带来的 UI 消息（压缩边界之前的也在）里有没有不在白名单的工具结果。 */
export function uiMessagesCarryExternalContent(messages: unknown): boolean {
  if (!Array.isArray(messages)) return true
  for (const m of messages) {
    const parts = asRecord(m)?.parts
    if (!Array.isArray(parts)) continue
    for (const p of parts) {
      const part = asRecord(p)
      if (!part || typeof part.type !== 'string') continue
      let name: unknown
      if (part.type === 'dynamic-tool') name = part.toolName
      else if (part.type.startsWith('tool-')) name = part.type.slice('tool-'.length)
      else continue
      if (typeof part.state === 'string' && UI_TOOL_STATES_WITHOUT_RESULT.has(part.state)) continue
      if (!isCleanToolName(name)) return true
    }
  }
  return false
}

/** 契约 5.4 第 3a 条 — 语境快照带了当前邮件、当前事项、选中的文字、引用或附件。只有界面状态不算。 */
export function snapshotCarriesExternalContent(snapshot: unknown): boolean {
  const s = asRecord(snapshot)
  if (!s) return false
  return (
    s.activeEmail != null ||
    s.activeMatter != null ||
    s.selection != null ||
    (Array.isArray(s.references) && s.references.length > 0) ||
    (Array.isArray(s.attachments) && s.attachments.length > 0)
  )
}

const ADDRESS_RE = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]+$/

function parsesAsAddress(recipient: string): boolean {
  const m = /<([^<>]+)>\s*$/.exec(recipient)
  return ADDRESS_RE.test((m ? m[1]! : recipient).trim())
}

/** 契约 4.4 F6 的 Gateway 一层 — 主题或正文命中敏感词、有密送、没有收件人或有解析不出的地址。
 *  只对邮件发送有意义，其余工具恒为假。 */
export function riskyContentOf(toolName: string, input: unknown): boolean {
  if (toolName !== RELEASABLE_TOOL) return false
  const rec = asRecord(input) ?? {}
  const to = cleanList(rec.to)
  const cc = cleanList(rec.cc)
  const bcc = cleanList(rec.bcc)
  if (bcc.length > 0) return true
  const all = [...to, ...cc]
  if (all.length === 0 || !all.every(parsesAsAddress)) return true
  return (
    detectSensitiveTerms({
      subject: typeof rec.subject === 'string' ? rec.subject : '',
      body: typeof rec.body_markdown === 'string' ? rec.body_markdown : ''
    }).length > 0
  )
}

/** 契约 5.3、5.4 — 一次判定要带的 `facts`。三项当轮事实来自运行语境，`messages` 再单独判一遍；
 *  语境没给 getFacts 或它抛错时按真。 */
export function computeFacts(
  ctx: StandingRuleCtx,
  toolName: string,
  input: unknown,
  messages: unknown
): StandingRuleFacts {
  let turn: StandingRuleTurnFacts = {
    turnExternalContent: true,
    memoryPresent: true,
    compacted: true
  }
  if (ctx.getFacts) {
    try {
      turn = ctx.getFacts()
    } catch {
      /* 判断不了：保持全真 */
    }
  }
  return {
    turnExternalContent:
      turn.turnExternalContent === true || modelMessagesCarryExternalContent(messages),
    memoryPresent: turn.memoryPresent !== false,
    compacted: turn.compacted !== false,
    riskyContent: riskyContentOf(toolName, input)
  }
}

/** 契约 5.3 — 组判定请求。 */
export function buildEvaluateRequest(args: {
  toolName: string
  contextMode: AgentContextMode
  phase: StandingRulePhase
  toolCallId: string
  ctx: StandingRuleCtx
  fullAccess: boolean
  idempotencyKey: string | null
  input: unknown
  facts: StandingRuleFacts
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
    facts: { ...args.facts },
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
  // 契约 5.6：恢复那一轮后端只回 deny 或 none，别的都不可信。人已经看过卡，不改走放行路径。
  if (phase === 'resume' && (decision === 'ask' || decision === 'allow')) {
    return { outcome: 'fail', reason: 'resume_unexpected' }
  }
  if (decision === 'allow') {
    // 契约 5.3、S7：没有命中编号就没有留痕，不认；依据缺了审计写不对，同样不认。
    if (typeof v.hitId !== 'number' || v.hitId < 1) {
      return { outcome: 'fail', reason: 'allow_without_hit' }
    }
    if (v.basis !== 'rule' && v.basis !== 'task_grant') {
      return { outcome: 'fail', reason: 'allow_without_basis' }
    }
    return {
      outcome: {
        kind: 'allow',
        basis: v.basis,
        hitId: v.hitId,
        windowSeconds: typeof v.windowSeconds === 'number' ? v.windowSeconds : null
      },
      reason: null
    }
  }
  return { outcome: decision, reason: null }
}

function outcomeCode(outcome: StandingRuleOutcome): string {
  return typeof outcome === 'string' ? outcome : 'allow'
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
  /** 测试用：换一张授权意图表。缺省用进程里唯一的那张。 */
  grantIntents?: TaskGrantIntentTable
}): StandingRuleGate | undefined {
  const ctx = opts.ctx
  if (!ctx || !shouldEvaluateStandingRules(opts.toolName, opts.contextMode)) return undefined
  const contextMode = normalizeContextMode(opts.contextMode)
  const timeoutMs = opts.timeoutMs ?? STANDING_RULE_EVALUATE_TIMEOUT_MS
  const intents = opts.grantIntents ?? taskGrantIntents
  return {
    async evaluate({ input, toolCallId, phase, idempotencyKey, fullAccess, messages }) {
      const ac = new AbortController()
      let timer: ReturnType<typeof setTimeout> | undefined
      let facts: StandingRuleFacts | null = null
      let outcome: StandingRuleOutcome = 'fail'
      try {
        facts = computeFacts(ctx, opts.toolName, input, messages)
        const req = buildEvaluateRequest({
          toolName: opts.toolName,
          contextMode,
          phase,
          toolCallId,
          ctx,
          fullAccess,
          idempotencyKey,
          input,
          facts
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
        const verdict = interpretVerdict(data, phase)
        outcome = verdict.outcome
        let reason = verdict.reason
        // 契约 4.3、5.2：只有手动对话里的 email_prepare_send 认放行，别的当失败出卡。
        if (
          typeof outcome !== 'string' &&
          (opts.toolName !== RELEASABLE_TOOL || contextMode !== 'manual_chat')
        ) {
          outcome = 'fail'
          reason = 'allow_not_releasable'
        }
        if (outcome !== 'none') logOutcome(opts.toolName, toolCallId, outcomeCode(outcome), reason)
        return outcome
      } catch (e) {
        const code = (e as { code?: unknown } | null)?.code
        logOutcome(opts.toolName, toolCallId, 'fail', typeof code === 'string' ? code : 'error')
        outcome = 'fail'
        return outcome
      } finally {
        if (timer !== undefined) clearTimeout(timer)
        // 契约 9.4 第 0 步 — 第一次判定时记下这次调用能不能设为「本任务内」。
        if (opts.toolName === RELEASABLE_TOOL && phase === 'first') {
          intents.note(toolCallId, {
            ...grantability(ctx, contextMode, facts, outcome),
            sessionId: ctx.sessionId,
            contextMode,
            gatewayBootId: ctx.gatewayBootId,
            facts
          })
        }
      }
    }
  }
}

// ── 契约 9.4 — 「本任务内」授权意图 ─────────────────────────────────────────────────────────

/** 授权意图最多留多久（不超过任何审批记录的寿命；真正的过期由发送执行时的 guard.verify 把关）。 */
const GRANT_INTENT_MAX_AGE_MS = 24 * 3600 * 1000
const GRANT_INTENT_MAX_ENTRIES = 1000

/** 契约 9.4 第 0 步 — `grantable`：会话、模式、类别、F3、F4 都过才为真，拿不准为假。F3 里锚点和
 *  来源 Gateway 看不到，只判得了「有会话、不是团队助手的会话」，其余由后端建授权时把关。 */
function grantability(
  ctx: StandingRuleCtx,
  contextMode: AgentContextMode,
  facts: StandingRuleFacts | null,
  outcome: StandingRuleOutcome
): { grantable: boolean; reason: string | null } {
  const no = (reason: string): { grantable: false; reason: string } => ({
    grantable: false,
    reason
  })
  if (typeof outcome !== 'string') return no('released')
  if (outcome === 'deny') return no('denied')
  if (contextMode !== 'manual_chat') return no('not_owner_present')
  if (ctx.sessionId == null || ctx.agentId != null) return no('external_origin')
  if (!facts || facts.turnExternalContent || facts.memoryPresent || facts.compacted) {
    return no('external_content')
  }
  if (facts.riskyContent) return no('risky_content')
  return { grantable: true, reason: null }
}

/** 一次发送调用的授权意图：判定时记下候选，人勾选后由路由登记，发送成功后取走。 */
export interface GrantIntent {
  grantable: boolean
  reason: string | null
  sessionId: number | null
  contextMode: AgentContextMode
  gatewayBootId: string
  facts: StandingRuleFacts | null
  notedAt: number
  registered: boolean
}

export type GrantIntentRegisterResult =
  | { ok: true }
  | { ok: false; status: 404 }
  | { ok: false; status: 409; reason: string }

/** 契约 9.4 — 只在内存里，Gateway 重启即清空。按工具调用编号存，同一个调用只记第一次判定。 */
export class TaskGrantIntentTable {
  private readonly entries = new Map<string, GrantIntent>()

  constructor(private readonly now: () => number = Date.now) {}

  note(toolCallId: string, entry: Omit<GrantIntent, 'notedAt' | 'registered'>): void {
    this.prune()
    if (this.entries.has(toolCallId)) return
    this.entries.set(toolCallId, { ...entry, notedAt: this.now(), registered: false })
  }

  peek(toolCallId: string): GrantIntent | null {
    const e = this.entries.get(toolCallId)
    if (!e || this.expired(e)) return null
    return e
  }

  /** `POST /api/ai/approval/grant-intent` 用：候选不在为 404，不能设为 409，否则登记。 */
  register(toolCallId: string): GrantIntentRegisterResult {
    const e = this.peek(toolCallId)
    if (!e) return { ok: false, status: 404 }
    if (!e.grantable) return { ok: false, status: 409, reason: e.reason ?? 'not_grantable' }
    e.registered = true
    return { ok: true }
  }

  /** 发送成功后取走已登记的意图（取后即删）。没登记、不能设、已过期都返回 null。 */
  take(toolCallId: string): GrantIntent | null {
    const e = this.peek(toolCallId)
    this.entries.delete(toolCallId)
    return e && e.registered && e.grantable ? e : null
  }

  discard(toolCallId: string): void {
    this.entries.delete(toolCallId)
  }

  private expired(e: GrantIntent): boolean {
    return this.now() - e.notedAt > GRANT_INTENT_MAX_AGE_MS
  }

  private prune(): void {
    for (const [id, e] of this.entries) {
      if (this.expired(e)) this.entries.delete(id)
    }
    while (this.entries.size >= GRANT_INTENT_MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
  }
}

/** Gateway 进程里唯一的一张意图表（Gateway 随主进程启动，契约第 16 节 Q1）。 */
export const taskGrantIntents = new TaskGrantIntentTable()
