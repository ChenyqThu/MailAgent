// S4 W3 — headless custom-agent run on the embedded AI SDK Gateway (ADR-003 D2/D3/D6/D7).
//
// The fresh-spawn counterpart to approvalResume.ts's resume-drain: instead of restoring a stashed
// renderer-initiated run, this constructs a run FROM the pulled AgentRunSpec and drives the same
// prepareChatRun + streamText + tools + ApprovalGuard + makePersistOnFinish that /api/ai/chat uses.
// It is the ONLY path a cron/email-triggered agent executes on (路径 C); the Python run_tool_loop
// (path B, no approval gate) is frozen and never reached from here.
//
// 🔴 Pure-ish (gateway core discipline): depends only on chatRun (prepareChatRun / makePersistOnFinish
//    / makeIdGenerator / responseMessageAwaitsApproval), policy (contextMode normalize), config +
//    shared TYPES (erased). No node:http (the server handler feeds an already-pulled spec + a merged
//    AbortSignal), no electron / chat_db / keytar. The ai_chat.db session is pre-created by the
//    endpoint via cfg.createAgentSession (lifecycle-injected) and threaded in as sessionId.
//
// 🔴 NOT a new gateway tool surface: runHeadlessAgent is an ENDPOINT primitive (like
//    runHeadlessSearchAgent), never a registered tool — it must not enter GATEWAY_*_TOOL_NAMES /
//    skill_gating sets / tool_catalog.json (the completeness gate scans those). This wave adds ZERO
//    gateway tools.
//
// 🔴 The context mode is DERIVED from the spec's trigger.kind here in trusted code and passed to
//    prepareChatRun as its trustedContextMode parameter (never from a request body). The tool面 of a
//    headless run is therefore the MATRIX's product under the derived mode (applyContextModePolicy
//    strips every capability_change/exec/outbound tool outside manual_chat) — NOT the manual full set.
//    This module does NOT re-implement the matrix; it only picks a mode + intersects an owner
//    allow-list on top of whatever cfg.buildTools already filtered.

import { APICallError, type ToolSet, type UIMessageChunk } from 'ai'

import type { AiGatewayConfig } from './config'
import { isPrivacyMaskError } from './providerRef'
import { parseConnectorToolGrants } from './tools/connector'
import { reportStreamError } from './streamError'
import { unwrapUpstreamError } from './upstreamError'
import { RunCostMeter, type AgentRunContextWithCostMeter } from './runBudget'
import {
  createRunSubtasksTool,
  createSubtaskCallIds,
  RUN_SUBTASKS_TOOL_NAME,
  selectSubtaskTools,
  SubtaskSlots,
  type RunSubtasksDeps
} from './subtasks'
import {
  extractSdkUsage,
  makeIdGenerator,
  makePersistOnFinish,
  noteStreamError,
  prepareChatRun,
  resolveModelFactory,
  responseMessageAwaitsApproval
} from './chatRun'
import { unrecoveredToolError } from './chatRunPersist'
import {
  classOfTool,
  CONTACT_PROPOSE_TOOLS,
  isCustomAgentComputerUseEnabled,
  isMatterItemComputerUseEnabled,
  LIBRARY_RUN_APPEND_TOOL,
  MATTER_ITEM_REPORT_TOOL,
  MATTER_RUN_PROPOSE_TOOL,
  TEAMS_PROPOSE_TOOL,
  normalizeContextMode,
  parseConnectorGrants,
  parseMatterRunWebFace,
  parseSessionsGrant,
  parseWebGrant,
  type AgentContextMode,
  type AgentRunContext,
  type CustomAgentComputerUsePolicy,
  type GatewayToolClass,
  type MatterItemComputerUsePolicy,
  type MatterRunWebFace
} from './tools/policy'
// RELATIVE import (pure TS, zero imports — safe for the tsx harness): the ONE naming source for
// connector tools, used below to exempt them from the allowedTools intersection by NAME (their
// classes are 'read'/'connector_write', so a class-based exemption cannot see them).
import { isMcpToolName } from '../shared/assistant/tools/mcpToolName'
// task 09-02 — the ONE naming source for the chat-session tools, exempted from the allowedTools
// intersection by NAME below: they register in every custom-agent run (their read radius is the
// grant_sessions key, not a checkbox), so allowed_tools has no legal say over their presence.
import { GATEWAY_SESSION_TOOL_NAMES } from './tools/sessions'
import type { MailAgentUIMessage } from '@shared/assistant/uiMessage'
// Relative type-only import (erased) — same discipline as searchAgentRun.ts: the pure-Node harness
// (tsx) must be able to load this module without resolving vite aliases.
import type { AgentRunSpec, HeadlessAgentResult } from '../shared/api/types'

/** task 09-02 — chat_session_list/search/get are exempt from the allowedTools intersection BY
 *  NAME (like plan_update): a custom agent always holds them, and grant_sessions ('own' default /
 *  'all') decides how far they read, so a Settings checkbox for them no longer exists
 *  (HEADLESS_TOOL_OPTIONS dropped them the same batch). */
const SESSION_TOOL_NAMES: ReadonlySet<string> = new Set(GATEWAY_SESSION_TOOL_NAMES)

/** Microsoft Teams M3/M6 — read & propose tools admitted when custom agent mounts the `teams` skill. */
const TEAMS_HEADLESS_SKILL_TOOLS: ReadonlySet<string> = new Set([
  'teams_search',
  'teams_thread_read',
  'teams_digest_read',
  'teams_reply_propose'
])

export const DEFAULT_AGENT_RUN_SECONDS = 1800
export const MAX_AGENT_RUN_SECONDS = 1800

/** Contact Directory WP7 — the SERVER's run-kind stamp for the contact-directory governance scan.
 *  🔴 Hand-copied from Python `src/contacts/governance.py::CONTACT_GOVERNANCE_JOB_TYPE` (the spec
 *  assembler writes it as both the job_type and `runKind`); `tests/api/test_context_mode_consistency.py`
 *  pins the literal on both sides. Consumed by the forced-empty allowedTools and the run-context
 *  stamp below. 🔴 `deriveContextMode` deliberately spells the LITERAL instead of using this
 *  constant: that gate's extractor regex matches `spec.runKind === '<kind>'` on the source text and
 *  an identifier there would make it抽不到 → red. */
export const CONTACT_GOVERNANCE_RUN_KIND = 'contact_governance'

/** L4 批次3 (task 08-25) — the SERVER's run-kind stamp for a 行动项 (matter_item) dispatch run.
 *  🔴 Hand-copied from Python `src/matters/run_spec.py::MATTER_ITEM_RUN_KIND` (which equals the
 *  async_jobs job_type); `tests/api/test_context_mode_consistency.py` pins the literal on both
 *  sides. Consumed by the forced-empty allowedTools, the item anchor and the belt below.
 *  🔴 `deriveContextMode` spells the LITERAL instead of this constant for the same extractor
 *  reason CONTACT_GOVERNANCE_RUN_KIND documents. */
export const MATTER_ITEM_RUN_KIND = 'matter_item_run'

/** Mirror the backend Budget clamp at the gateway boundary so stale or malformed specs cannot
 * silently restore the retired five-minute timeout or bypass the 30-minute ceiling. */
export function resolveAgentRunSeconds(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_AGENT_RUN_SECONDS
  return Math.max(1, Math.min(MAX_AGENT_RUN_SECONDS, Math.trunc(value)))
}

export interface RunHeadlessAgentOpts {
  jobId: number
  spec: AgentRunSpec
  /** Pre-created ai_chat.db session (origin='agent') the run persists into. null → the run streams
   *  but persists nothing (createAgentSession degraded gracefully). */
  sessionId: number | null
  /** 阶段 1B 契约 6.5 — 排空循环里每次工具调用开始、结束时同步回调一次。只有行动项运行由
   *  handleAgentRun 传入；回调抛错被吞掉，循环不等它。缺省 → 循环与之前完全一致。 */
  onToolEvent?: (e: HeadlessToolEvent) => void
}

/** 阶段 1B 契约 6.5 — 排空循环交给 onToolEvent 的工具起止。`end` 不带工具返回内容。
 *  `parentCallId`、`planStepKey` 只有 3b 子循环的调用带（阶段 3 契约 7.6，subtasks.ts）：前者指向
 *  发起它的 run_subtasks 调用，后者是这个子任务的计划步骤编号。 */
export type HeadlessToolEvent =
  | {
      phase: 'start'
      callId: string
      toolName: string
      input: unknown
      parentCallId?: string
      planStepKey?: string
    }
  | { phase: 'end'; callId: string; ok: boolean }

/** 阶段 1B 契约 6.5 的片段表：参数完整（工具即将执行）是开始；输出、出错、被拒是结束。
 *  只取调用 id、工具名和参数；🔴 不读 `output`、`errorText`。其余片段（参数未生成完、审批请求）
 *  不算步骤。 */
function toolEventOf(chunk: UIMessageChunk): HeadlessToolEvent | null {
  switch (chunk.type) {
    case 'tool-input-available':
      return {
        phase: 'start',
        callId: chunk.toolCallId,
        toolName: chunk.toolName,
        input: chunk.input
      }
    case 'tool-output-available':
      return { phase: 'end', callId: chunk.toolCallId, ok: true }
    case 'tool-output-error':
    case 'tool-output-denied':
      return { phase: 'end', callId: chunk.toolCallId, ok: false }
    default:
      return null
  }
}

/** ADR-003 D2 — derive the run's trusted context mode from the pulled spec's trigger.kind:
 *  email_filter → untrusted_trigger, cron | schedule → cron_headless, anything else fail-closes to
 *  untrusted_trigger (normalizeContextMode(undefined), the strictest). The input is the SERVER-pulled
 *  spec, never a poke body. Exported for the derivation test.
 *
 *  🔴 `schedule`（07-24 结构化排程）与 `cron` 同族 —— 都是「到点就跑、输入里没有攻击者可控内容」，
 *  故同映射到 cron_headless。少了这一行会 fail-close 成 untrusted_trigger：安全方向没错，但
 *  白白套上「邮件正文不可信」那套收窄，且与 owner 在 cron_headless 下配的免卡规则对不上。
 *  **必须与 Python `src/api/routers/agent.py::_derive_rule_context_mode` 同表** —— 规则的
 *  context_mode 是它在创建时盖章的，两边不一致 = 规则永不命中。
 *
 *  `im`（阶段 0b 预置，harness-expansion epic grill Q10=A）→ 'im_chat'：阶段 2 飞书对话的第四
 *  场合。当前没有任何 spec 会带这个 kind（Python `parse_trigger` 尚不认识 'im'，行存不进库），
 *  本分支 dormant。
 *
 *  🔴 Matters MVP P4 (D5) — `spec.runKind === 'matter_followup'` 先于整张 kind 阶梯判定：runKind 是
 *  服务端 spec 的**盖章字段**（`src/matters/run_spec.py`），不是 trigger 词表的成员。Matter 手动
 *  跟进的 trigger.kind 恒为 'manual'，走 kind 阶梯会 fail-close 到 untrusted_trigger —— 安全方向
 *  没错，但那一档仍然放行 domain_write，正是 matter_followup 要禁掉的。
 *  🔴 分支体**故意写成花括号块**：`tests/api/test_context_mode_consistency.py` 的 kind 表抽取器
 *  匹配 `if (…) return '…'` 单行习语并要求条件里有 `kind === '…'` 字面量；单行写法会被它抓到、
 *  却抽不出 kind → 那张（与本分支无关的）三镜像表闸会误红。块写法对它不可见，而本分支自己的
 *  漂移守护是同一文件里新增的独立断言节（习语 + 行序都钉死）。
 *
 *  🔴 Contact Directory WP7 — `spec.runKind === 'contact_governance'` 同理先于 kind 阶梯：治理扫描
 *  的 trigger.kind 是 'schedule'（每日）或 'manual'，走阶梯会落到 cron_headless / untrusted_trigger
 *  —— 两档**都放行 domain_write**，而「身份字段只能建议、绝不直写」正是这个 venue 的全部意义。
 *  分支体同样是花括号块（理由见上一段）。 */
export function deriveContextMode(spec: AgentRunSpec): AgentContextMode {
  if (spec.runKind === 'matter_followup') {
    return 'matter_followup'
  }
  if (spec.runKind === 'contact_governance') {
    return 'contact_governance'
  }
  // L4 批次3 — a 行动项 dispatch run asserts the SAME venue as a follow-up run (see the
  // matter_followup paragraph in policy.ts: identical posture, one row, one set of owner rules).
  // It must still be its own branch AHEAD of the ladder: its trigger.kind is 'manual', which the
  // ladder would fail-close to untrusted_trigger — a mode that still admits domain_write.
  // 🔴 块写法（不是单行）：单行会被 trigger-kind 表的抽取器抓到却抽不出 kind → 那张表误红。
  if (spec.runKind === 'matter_item_run') {
    return 'matter_followup'
  }
  const kind = spec.trigger?.kind
  if (kind === 'email_filter') return 'untrusted_trigger'
  if (kind === 'calendar_event_change') return 'untrusted_trigger'
  if (kind === 'calendar_before_start') return 'untrusted_trigger'
  if (kind === 'cron' || kind === 'schedule') return 'cron_headless'
  if (kind === 'im') return 'im_chat'
  return normalizeContextMode(undefined)
}

/** ADR-003 D6 — narrow an assembled ToolSet to the owner's per-agent allow-list. ONLY reduces
 *  (a name in `allowed` that isn't in `all` — e.g. a capability_change/exec/outbound tool the matrix
 *  already stripped under the non-manual mode — simply stays absent). allowed undefined → no
 *  narrowing (full set); allowed=[] → empty (owner explicitly selected zero tools). Exported for the
 *  intersection test. 🔴 The undefined=no-narrowing semantic is reserved for NON-agent callers.
 *  The agent-run path does NOT go through this function any more: wrapCfgForAgentRun applies its
 *  own filter (missing list → [] fail-closed per ADR-004 §5.1, and exec-class tools exempt from
 *  the intersection — their presence is the matrix's call alone, codex终审 P1). */
export function intersectAllowedTools(all: ToolSet, allowed?: string[]): ToolSet {
  if (!allowed) return all
  const keep = new Set(allowed)
  const out: ToolSet = {}
  for (const [name, t] of Object.entries(all)) {
    if (keep.has(name)) out[name] = t
  }
  return out
}

/** ADR-004 §4.1 (+ rev3.1 D1 web) — construct the per-agent run context from the pulled spec.
 *  Grants are DISCRIMINATED typed values built here (`grantExec === true`; `parseWebGrant`
 *  collapsing anything but the exact 'gated'/'open' literals to 'off'), NEVER a passthrough of the
 *  spec's raw toolPolicy object — any other value/type ("yes", 1, {}, a junk key) yields the
 *  narrowest grant, so a future spec field can never silently flow into the matrix (codex P1-4).
 *  allowedTools missing / non-array → [] (fail-closed, §5.1). The shared AgentRunSpec TYPE
 *  (@shared/api/types) now spells all four toolPolicy keys, so this reads them directly — the
 *  structural cast that used to stand in for the stale type is gone. The runtime narrowing below
 *  is NOT redundant with those types: the spec is JSON off the wire, so it is re-derived from
 *  discriminated literals regardless of what the type claims. Exported for the
 *  discriminated-construction tests. */
export function agentRunContextFromSpec(spec: AgentRunSpec, jobId?: number): AgentRunContext {
  const toolPolicy = spec.toolPolicy
  // 0812 codex修复批 — a matter_followup spec's allowedTools is FORCED to []: the run's tool face
  // is fixed server-side (the matrix row + the wrap belt derive it BY CLASS), so a list on the
  // spec has no legal use there — and before this fix, the wrap belt's `keep.has(name)` let such
  // a list pull matrix-admitted tools (e.g. report_write, class artifact) back into an unattended
  // run. The stamp is the SAME field matterRunFromSpec keys on, checked before the anchor's shape
  // so even a malformed-anchor matter spec (matterRun undefined → generic belt) keeps [].
  // 🔴 WP7 — a contact_governance spec's allowedTools is FORCED to [] for the SAME reason: the
  // scan's tool face is fixed server-side (the matrix row + the wrap belt derive it BY CLASS), so a
  // list on the spec has no legal use, and leaving one honoured would let it pull matrix-admitted
  // artifact tools (report_write, matter_update_propose) into an unattended directory scan through
  // the wrap belt's `keep.has(name)`. Today the assembler writes `{allowedTools: []}` already —
  // this makes it structural rather than a promise.
  // 🔴 L4 批次3 — an item-dispatch spec joins the FORCED-[] list for the same reason: its tool
  // face is fixed server-side (matrix row + the item belt derive it BY CLASS), so a list on the
  // spec has no legal use and honouring one would let it pull matrix-admitted tools back in.
  const allowedRaw: unknown =
    spec.runKind === 'matter_followup' ||
    spec.runKind === CONTACT_GOVERNANCE_RUN_KIND ||
    spec.runKind === MATTER_ITEM_RUN_KIND
      ? []
      : toolPolicy?.allowedTools
  // S6 W3 (rev3.1 §5.1) — the mount list mirrors allowedTools' fail-closed shape: the Python
  // projection always emits the RESOLVED array (NULL → default mount set substituted server-side,
  // never re-derived here), so a spec missing/malforming it is a broken spec → [] (zero mounts),
  // NEVER null-passthrough into applySkillGating's fail-open manual semantic.
  const skillsRaw: unknown = toolPolicy?.skills
  // PR3 — connector grants ride the same discriminated funnel (parseConnectorGrants: per-entry
  // fail-closed; 'delete'/junk values and empty keys dropped; empty result → undefined).
  // Conditional include: absent/empty grants keep the modeGrants object byte-identical to the
  // pre-PR3 two-key shape (the stash-freeze assertions depend on that).
  const connectors = parseConnectorGrants(toolPolicy?.grantConnectors)
  const connectorTools = parseConnectorToolGrants(toolPolicy?.grantConnectorTools)
  // P4 (D5/D7) — the Matter anchor of a follow-up run. Same discriminated discipline as the
  // grants: BOTH the runKind stamp and every field's runtime type are re-checked here, so a
  // partial/junk `matter` key can never mint a half-anchor (a scope filter without a runId would
  // silently register a propose tool that cannot address any run).
  const matterRun = matterRunFromSpec(spec)
  // L4 批次3 — same all-or-nothing funnel for the item-dispatch anchor (a half anchor would
  // register a report tool that cannot address any dispatch).
  const matterItemRun = matterItemRunFromSpec(spec)
  // WS-5 — bounded propose-only Computer Use draft policy, constructed strictly for
  // `matter_item_run` with `mode === 'propose_only' && stopBeforeSubmit === true` and non-empty
  // concrete scope; autonomous/malformed specs fail closed to undefined.
  const matterItemComputerUse = matterItemComputerUseFromSpec(spec, jobId, matterItemRun)
  const customAgentComputerUse = customAgentComputerUseFromSpec(spec, jobId)
  const specUseKos = (spec as AgentRunSpec & { useKos?: unknown }).useKos
  // task 09-02 — the chat-history read radius, same discriminated funnel as the grants: only the
  // exact 'all' literal widens; conditional include keeps every pre-09-02 context byte-identical.
  const grantSessions = parseSessionsGrant(toolPolicy?.grantSessions)
  return {
    agentId: spec.agentId,
    allowedTools: Array.isArray(allowedRaw)
      ? allowedRaw.filter((n): n is string => typeof n === 'string')
      : [],
    skills: Array.isArray(skillsRaw)
      ? skillsRaw.filter((n): n is string => typeof n === 'string')
      : [],
    modeGrants: {
      exec: toolPolicy?.grantExec === true,
      web: parseWebGrant(toolPolicy?.grantWeb),
      ...(connectors !== undefined ? { connectors } : {}),
      ...(connectorTools !== undefined ? { connectorTools } : {}),
      ...(matterItemComputerUse !== undefined ? { matterItemComputerUse } : {}),
      // 只认字面 true，且只给锚点齐全的行动项运行：跟进运行的说明里就算带了这个键也没用。
      ...(matterItemRun !== undefined && toolPolicy?.grantReplyDraft === true
        ? { matterItemReplyDraft: true as const }
        : {}),
      ...(customAgentComputerUse !== undefined ? { customAgentComputerUse } : {})
    },
    // S6 W1 — carry the run's jobId so a paused approval freezes it into the stash for the
    // record-view pending projection. Conditional include: a caller that omits it (every existing
    // test + the shared type's cast callers) yields the pre-S6 object shape, byte-identical.
    ...(jobId != null ? { jobId } : {}),
    ...(grantSessions === 'all' ? { grantSessions } : {}),
    // P4 — conditional include for the same reason: a non-matter run's context object keeps the
    // pre-P4 shape (the stash-freeze assertions depend on that).
    ...(matterRun !== undefined ? { matterRun } : {}),
    // L4 批次3 — same conditional-include discipline.
    ...(matterItemRun !== undefined ? { matterItemRun } : {}),
    ...(matterItemComputerUse !== undefined ? { matterItemComputerUse } : {}),
    ...(customAgentComputerUse !== undefined ? { customAgentComputerUse } : {}),
    // WP7 — same conditional-include discipline: only a spec STAMPED contact_governance mints the
    // flag, so every other run's context object is byte-identical to the pre-WP7 shape.
    ...(spec.runKind === CONTACT_GOVERNANCE_RUN_KIND
      ? { contactGovernanceRun: true, useKos: specUseKos !== false }
      : {})
  }
}

/** P4 (D5/D7) — the fail-closed funnel for the spec's Matter anchor. Returns undefined unless the
 *  spec is stamped `runKind: 'matter_followup'` AND carries a fully-formed `matter` object
 *  ({id, publicId, title, runId} — `title` is prompt-side only, so it is not projected here).
 *  Every field is re-derived from the JSON at runtime (the shared TYPE states what the server
 *  promises; this assumes it may lie — ADR-004 P1-4). A malformed anchor yields undefined rather
 *  than a partial object: the matter scope filter and the propose tool must be all-or-nothing. */
function matterRunFromSpec(spec: AgentRunSpec): AgentRunContext['matterRun'] {
  if (spec.runKind !== 'matter_followup') return undefined
  const matter = spec.matter
  if (matter == null || typeof matter !== 'object') return undefined
  const matterId = matter.id
  const publicId = matter.publicId
  const runId = matter.runId
  if (!Number.isInteger(matterId) || (matterId as number) <= 0) return undefined
  if (typeof publicId !== 'string' || publicId.length === 0) return undefined
  if (!Number.isInteger(runId) || (runId as number) <= 0) return undefined
  return { matterId, publicId, runId }
}

/** L4 批次3 (task 08-25) — the fail-closed funnel for the spec's ITEM DISPATCH anchor. Returns
 *  undefined unless the spec is stamped `runKind: 'matter_item_run'` AND carries a fully-formed
 *  `matterItem` object ({matterId, publicId, itemId, dispatchId} — the two titles are prompt-side
 *  only, so they are not projected). Every field is re-derived from the JSON at runtime: the
 *  shared TYPE states what the server promises, this assumes it may lie (ADR-004 P1-4). A
 *  malformed anchor yields undefined rather than a partial object — the report tool must be
 *  all-or-nothing, and its identity comes from here alone. Exported for handleAgentRun's step
 *  reporter (阶段 1B 契约 6.5), which addresses the same dispatch. */
export function matterItemRunFromSpec(spec: AgentRunSpec): AgentRunContext['matterItemRun'] {
  if (spec.runKind !== MATTER_ITEM_RUN_KIND) return undefined
  const anchor = spec.matterItem
  if (anchor == null || typeof anchor !== 'object') return undefined
  const { matterId, publicId, itemId, dispatchId } = anchor
  if (!Number.isInteger(matterId) || (matterId as number) <= 0) return undefined
  if (typeof publicId !== 'string' || publicId.length === 0) return undefined
  if (!Number.isInteger(itemId) || (itemId as number) <= 0) return undefined
  if (!Number.isInteger(dispatchId) || (dispatchId as number) <= 0) return undefined
  return { matterId, publicId, itemId, dispatchId }
}

const VALID_MATTER_CU_CONNECTORS = new Set<'browser_use' | 'desktop_use'>([
  'browser_use',
  'desktop_use'
])

function normalizeConcreteScopeList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed || trimmed.includes('*')) continue
    const lower = trimmed.toLowerCase()
    if (lower === 'all' || lower === 'any') continue
    if (!seen.has(trimmed)) {
      seen.add(trimmed)
      out.push(trimmed)
    }
  }
  return out
}

/** WS-5 (Belt 1/2 spec funnel) — fail-closed construction of the bounded propose-only Computer Use
 *  policy for `matter_item_run`. Rejects autonomous mode, stopBeforeSubmit !== true, wildcards,
 *  or missing dispatch anchor. */
function matterItemComputerUseFromSpec(
  spec: AgentRunSpec,
  jobId: number | undefined,
  matterItemRun: AgentRunContext['matterItemRun']
): MatterItemComputerUsePolicy | undefined {
  if (spec.runKind !== MATTER_ITEM_RUN_KIND || !matterItemRun) return undefined
  const raw = spec.computerUsePolicy as unknown as Record<string, unknown> | undefined
  if (!raw || typeof raw !== 'object') return undefined
  if (raw.enabled !== true) return undefined
  if (raw.mode !== 'propose_only') return undefined
  if (raw.stopBeforeSubmit !== true) return undefined

  const allowedApps = normalizeConcreteScopeList(raw.allowedApps)
  const allowedDomains = normalizeConcreteScopeList(raw.allowedDomains)
  if (allowedApps.length === 0 && allowedDomains.length === 0) return undefined

  let connectors: Array<'browser_use' | 'desktop_use'>
  if (Array.isArray(raw.connectors)) {
    connectors = Array.from(
      new Set(
        raw.connectors.filter(
          (c): c is 'browser_use' | 'desktop_use' =>
            typeof c === 'string' &&
            VALID_MATTER_CU_CONNECTORS.has(c as 'browser_use' | 'desktop_use')
        )
      )
    )
  } else {
    connectors = []
    if (allowedDomains.length > 0) connectors.push('browser_use')
    if (allowedApps.length > 0) connectors.push('desktop_use')
  }
  if (connectors.length === 0) return undefined

  return {
    enabled: true,
    mode: 'propose_only',
    stopBeforeSubmit: true,
    allowedApps,
    allowedDomains,
    connectors,
    ...(typeof jobId === 'number' && Number.isInteger(jobId) && jobId > 0 ? { jobId } : {}),
    dispatchId: matterItemRun.dispatchId
  }
}

/** Wave 6 — fail-closed construction of bounded Custom Agent `grant_computer_use` policy.
 *  Never enabled for matter/contact sentinel runs; requires non-wildcard allowedApps or allowedDomains. */
function customAgentComputerUseFromSpec(
  spec: AgentRunSpec,
  jobId: number | undefined
): CustomAgentComputerUsePolicy | undefined {
  if (
    spec.runKind === 'matter_followup' ||
    spec.runKind === CONTACT_GOVERNANCE_RUN_KIND ||
    spec.runKind === MATTER_ITEM_RUN_KIND
  ) {
    return undefined
  }
  const raw = spec.toolPolicy?.grantComputerUse as unknown as Record<string, unknown> | undefined
  if (!raw || typeof raw !== 'object') return undefined
  if (raw.enabled !== true) return undefined
  const submitMode = raw.submitMode
  if (submitMode !== 'stop_before_submit' && submitMode !== 'allow_submit') return undefined

  const allowedApps = normalizeConcreteScopeList(raw.allowedApps)
  const allowedDomains = normalizeConcreteScopeList(raw.allowedDomains)
  if (allowedApps.length === 0 && allowedDomains.length === 0) return undefined

  let connectors: Array<'browser_use' | 'desktop_use'>
  if (Array.isArray(raw.connectors)) {
    connectors = Array.from(
      new Set(
        raw.connectors.filter(
          (c): c is 'browser_use' | 'desktop_use' =>
            typeof c === 'string' &&
            VALID_MATTER_CU_CONNECTORS.has(c as 'browser_use' | 'desktop_use')
        )
      )
    )
  } else {
    connectors = []
    if (allowedDomains.length > 0) connectors.push('browser_use')
    if (allowedApps.length > 0) connectors.push('desktop_use')
  }
  if (connectors.length === 0) return undefined

  return {
    enabled: true,
    submitMode,
    allowedApps,
    allowedDomains,
    connectors,
    ...(typeof jobId === 'number' && Number.isInteger(jobId) && jobId > 0 ? { jobId } : {})
  }
}

/** 🔴 0812 codex修复批 — the SINGLE decision point for web tools in a Matter follow-up run
 *  (owner 拍板 pending on codex's 🔴 “grantWeb:'open' 是无审批的数据外传通道”). The wrap belt
 *  below consults ONLY this tier, and the final ToolSet is the intersection of both belts —
 *  so the tier alone implements any of the three candidate outcomes without touching the matrix
 *  (policy.ts) or the Python spec assembler:
 *    'keep'        — status quo: the matrix's grant-gated web pair (web_search + web_fetch)
 *                    survives the belt;
 *    'search_only' — the belt keeps web_search and drops web_fetch (the URL-encoding exfil
 *                    channel) even when the matrix admitted both;
 *    'off'         — the belt drops the whole web class regardless of the spec's grantWeb.
 *
 *  🔴 0812 dogfood — this is no longer a compile-time constant: owner configures it in Settings
 *  (owner_settings `matter_run_web_face`, GET/PUT /api/agent/matter-web-face), the lifecycle
 *  hot-reads it on a short TTL, and runHeadlessAgent freezes the resolved tier onto the run
 *  context (ctx.matterWebFace). The constant below survives ONLY as the DEFAULT — the value used
 *  when nothing resolved a tier (no resolver injected: every test/harness cfg and every
 *  pre-dogfood call site) and the fail-safe when the read throws. 🔴 fail-safe is 'keep', NOT
 *  'off': a transient DB/loopback error must not silently amputate an unattended run's ability
 *  to check the web — the owner would never see it happen. */
export const MATTER_RUN_WEB_FACE_DEFAULT: MatterRunWebFace = 'keep'

/** The wrap belt's web verdict for a matter run — see MATTER_RUN_WEB_FACE_DEFAULT. */
function matterRunAdmitsWeb(name: string, cls: GatewayToolClass, face: MatterRunWebFace): boolean {
  if (cls !== 'web') return false
  if (face === 'off') return false
  if (face === 'search_only') return name === 'web_search'
  return true
}

/** Resolve THIS run's web tier from the injected owner-setting reader. Returns undefined when no
 *  resolver is wired (tests / harness cfgs) so the run context keeps its pre-dogfood shape and the
 *  belt falls back to MATTER_RUN_WEB_FACE_DEFAULT — i.e. `keep` behaviour stays byte-identical.
 *  Any failure OR any junk value resolves to the default (fail-safe 'keep', see above). */
async function resolveMatterRunWebFace(
  cfg: AiGatewayConfig
): Promise<MatterRunWebFace | undefined> {
  if (!cfg.resolveMatterRunWebFace) return undefined
  try {
    return parseMatterRunWebFace(await cfg.resolveMatterRunWebFace()) ?? MATTER_RUN_WEB_FACE_DEFAULT
  } catch (err) {
    console.warn(
      '[ai-gateway] matter web face unavailable — follow-up run keeps the default web tier',
      err
    )
    return MATTER_RUN_WEB_FACE_DEFAULT
  }
}

/**
 * ADR-004 §4.4 — the SINGLE cfg wrapper for a per-agent tool face, shared by the fresh spawn
 * (runHeadlessAgent) and the island resume (approvalResume). Layers the owner's allowedTools
 * intersection on cfg.buildTools' OUTPUT (after create* → applySkillGating → applyContextModePolicy,
 * which received the SAME agentRunContext as its fourth parameter — matrix grants + whitelist
 * agentId all come from this one object), and records the context on the cfg so a pause freezes it
 * into the approval stash (maybeStashAndAnnounceApproval reads cfg.agentRunContext — the pause-time
 * server cfg is the authority, never a body).
 *
 * 🔴 This also fixes an S4 defect: before ADR-004 the allowedTools narrowing lived only in
 * runHeadlessAgent's local cfg2, so an island resume rebuilt the run from the BASE cfg and the
 * narrowing (and now the grants) was silently lost — resume drained on the full matrix floor,
 * violating ADR-003 D6's "only reduce" promise. With the stash freezing agentRunContext and both
 * paths rebuilding through this one function, pause→resume can never widen the tool face.
 */
export function wrapCfgForAgentRun(
  cfg: AiGatewayConfig,
  agentRunContext: AgentRunContext,
  identity?: AiGatewayConfig['headlessAgentIdentity']
): AiGatewayConfig {
  // Fail-closed normalization at the ONE funnel both paths share: an agent run never treats a
  // missing list as "no narrowing" (that semantic stays with non-agent callers of
  // intersectAllowedTools). skills mirrors it (S6 W3 §5.1: missing mount list → zero mounts,
  // never fail-open) — the normalized ctx is what the pause stash freezes, so a resume rebuilds
  // the exact same mount face.
  const ctx: AgentRunContext = {
    ...agentRunContext,
    allowedTools: agentRunContext.allowedTools ?? [],
    skills: agentRunContext.skills ?? []
  }
  const keep = new Set(ctx.allowedTools)
  return {
    ...cfg,
    agentRunContext: ctx,
    headlessAgentIdentity: cfg.sessionProvenanceEnabled === false ? undefined : identity,
    // ADR-004 §4.1 (codex终审 P1; rev3.1 §3.2 extends exec → exec ∪ web; PR3 extends it again →
    // exec ∪ web ∪ connector tools BY NAME) — the intersection domain is the NON-granted classes
    // only. exec AND web tools are exempt: their presence is
    // decided SOLELY by the matrix (contextMode + grants) — allowed_tools is the defensive
    // narrowing for the read/domain_write face, while grant_exec/grant_web are the explicit
    // opt-ins for their classes; the control planes are orthogonal. Without the exemption a grant
    // is dead config: allowed_tools comes from the Settings tool picker /
    // DEFAULT_CUSTOM_AGENT_ALLOWED_TOOLS, whose vocabulary is read+domain_write only (the
    // tool-options endpoint offers no exec/web names), so the intersection would strip
    // run_command/web_fetch right after the matrix admitted them. Boundary: allowedTools=[] +
    // grant → the granted tools STILL register (and every call still crosses policy_rules /
    // first-run gate / grant-tier免卡 / HITL). An unclassified name fail-closes to 'exec' and
    // would share the exemption — harmless in practice: policy.test's completeness gate forces
    // every real tool to be classified, and the matrix already floors unclassified names whenever
    // there is no grant.
    //
    // 🔴 PR3 — connector tools (`mcp__<connector>__<tool>`) are exempt BY NAME (isMcpToolName, the
    // one naming source): their presence is decided solely by grant_connectors (the seam +
    // createConnectorTools' per-connector/ceiling registration filter), and their names — dynamic,
    // remote-derived — can never appear in the static allowed_tools vocabulary. A class-based
    // exemption would miss them: connector READS are class 'read' (the intersected face), so
    // without the name exemption the intersection would strip every granted read tool right after
    // registration admitted it — the grant would be dead config.
    // 08-05 WP-11 — this 3-arg wrapper is ALSO the structural gate keeping per-tool approval
    // prefs out of headless runs: prepareChatRun passes them in the 5th buildTools slot, which
    // this signature drops on the floor (and the inner call below deliberately forwards only
    // ctx). Do not widen the signature — headless approval semantics are grants-only.
    //
    // 🔴 0812 (owner拍板「能力=全部只读工具，红线=一个写工具都不给」＋ codex修复批) — a MATTER
    // follow-up run (ctx.matterRun present; only matter_followup specs ever mint one) derives its
    // tool face BY CLASS from the one canonical source (GATEWAY_TOOL_CLASSES via classOfTool),
    // not from a hand-copied name list. 🔴 The matter branch is FIRST and SELF-CONTAINED (it
    // `continue`s past every generic exemption below): the first cut of this filter merged it
    // into the generic OR-chain, whose `keep.has(name)` / unconditional exec/web/mcp passes
    // re-admitted anything the matrix let through — codex proved a spec with
    // allowedTools:['report_write'] handed the run a local write tool, i.e. the two belts were
    // NOT independent. Now a matter run's belt admits ONLY: class 'read' (connector reads
    // included — their runtime-registered class is 'read'), the one artifact propose channel BY
    // NAME, and the web class under the matterWebFace single point. It never consults
    // `keep`, never exempts exec/mcp/plan_update by name (plan_update is class 'read' anyway),
    // so a broken matrix row can no longer flow through — the independence is pinned by the
    // “mutation #2” tests in agent_run.test.ts. A tool MISSING from the class map fail-closes to
    // 'exec' in classOfTool → EXCLUDED here, never silently admitted; new read tools flow in
    // with zero spec changes.
    //
    // 🔴 Contact Directory WP7 — a contact-directory GOVERNANCE run (ctx.contactGovernanceRun;
    // only a spec stamped runKind='contact_governance' ever mints it) gets its own SELF-CONTAINED
    // branch for exactly the same reason the matter one is self-contained: merged into the generic
    // OR-chain, the unconditional exec/web/mcp passes would re-admit whatever the matrix let
    // through. Its belt is one notch tighter than the matter belt — class 'read' plus the three
    // propose channels BY NAME, and NO web at all (a directory scan has no network job). It never
    // consults `keep` (allowedTools is forced [] above) and never exempts exec/web/mcp/plan_update
    // by name. A tool MISSING from the class map fail-closes to 'exec' in classOfTool → EXCLUDED
    // here, never silently admitted. The two belts' independence is pinned by the
    // “mutation” tests in agent_run.test.ts.
    buildTools: (collector, approvalMode, mode) => {
      // 阶段 4 契约 5.5 — 无界面运行的常设规则判定语境只从 ctx 组（会话编号为空、助手和作业编号
      // 来自 ctx、完全授权恒假），prepareChatRun 从请求体组的那一份在上面的三参签名里就被丢掉了。
      // 没有启动编号时不传，内层调用逐字节不变。
      const built =
        (cfg.gatewayBootId
          ? cfg.buildTools?.(
              collector,
              approvalMode,
              mode,
              ctx,
              undefined,
              undefined,
              undefined,
              undefined,
              {
                sessionId: null,
                agentId: ctx.agentId,
                jobId: ctx.jobId ?? null,
                gatewayBootId: cfg.gatewayBootId,
                fullAccess: false
              }
            )
          : cfg.buildTools?.(collector, approvalMode, mode, ctx)) ?? {}
      const matterReadFace = ctx.matterRun != null
      const itemReadFace = ctx.matterItemRun != null
      const contactReadFace = ctx.contactGovernanceRun === true
      const contactUseKos = (ctx as AgentRunContext & { useKos?: boolean }).useKos !== false
      // The tier was resolved ONCE at run start and frozen onto the context (so a pause→resume
      // rebuild reads the same value the fresh spawn did). Absent → the default, which is what
      // every pre-dogfood context carries.
      const webFace = ctx.matterWebFace ?? MATTER_RUN_WEB_FACE_DEFAULT
      const out: ToolSet = {}
      for (const [name, t] of Object.entries(built)) {
        if (mode === 'untrusted_trigger' && name === 'teams_attachment_read') continue
        const cls = classOfTool(name)
        if (matterReadFace) {
          if (
            cls === 'read' ||
            name === MATTER_RUN_PROPOSE_TOOL ||
            name === LIBRARY_RUN_APPEND_TOOL ||
            name === TEAMS_PROPOSE_TOOL ||
            matterRunAdmitsWeb(name, cls, webFace)
          )
            out[name] = t
          continue
        }
        // 🔴 L4 批次3 — the ITEM-dispatch belt, SELF-CONTAINED for exactly the reason the two
        // above are (merged into the generic OR-chain, its unconditional exec/web/mcp passes
        // would re-admit whatever the matrix let through). Same shape as the matter belt — class
        // 'read' + web under the frozen tier — with ONE artifact name: the report channel. It
        // never consults `keep` (allowedTools is forced [] above) and never exempts exec/mcp/
        // plan_update by name. A tool missing from the class map fail-closes to 'exec' in
        // classOfTool → EXCLUDED here, never silently admitted.
        if (itemReadFace) {
          if (
            cls === 'read' ||
            name === MATTER_ITEM_REPORT_TOOL ||
            name === LIBRARY_RUN_APPEND_TOOL ||
            matterRunAdmitsWeb(name, cls, webFace) ||
            (name === 'computer_use_run' && isMatterItemComputerUseEnabled(ctx.modeGrants)) ||
            (name === 'email_draft_reply' && ctx.modeGrants?.matterItemReplyDraft === true)
          )
            out[name] = t
          continue
        }
        if (contactReadFace) {
          if (!contactUseKos && name.startsWith('kos_')) continue
          if (cls === 'read' || CONTACT_PROPOSE_TOOLS.has(name) || name === LIBRARY_RUN_APPEND_TOOL)
            out[name] = t
          continue
        }
        if (
          name === 'plan_update' ||
          name === 'tool_search' ||
          SESSION_TOOL_NAMES.has(name) ||
          (TEAMS_HEADLESS_SKILL_TOOLS.has(name) && ctx.skills?.includes('teams')) ||
          (cls === 'exec' && name !== 'computer_use_run') ||
          (name === 'computer_use_run' && isCustomAgentComputerUseEnabled(ctx.modeGrants)) ||
          cls === 'web' ||
          isMcpToolName(name) ||
          (name !== 'computer_use_run' && keep.has(name))
        )
          out[name] = t
      }
      return out
    }
  }
}

/** 阶段 3 契约 7.2 — 在行动项腰带的输出之后加上私有工具 run_subtasks。认的是腰带的同一个锚点
 *  （ctx.matterItemRun），其他运行的 cfg 原样返回；腰带本身不动。子工具从腰带这一轮的输出里挑
 *  （subtasks.ts 的 selectSubtaskTools），网页类再按同一个网页档位核一次。审批恢复只经
 *  wrapCfgForAgentRun 重建，拿不到它。 */
function withRunSubtasks(
  beltCfg: AiGatewayConfig,
  deps: Omit<RunSubtasksDeps, 'childTools'>
): AiGatewayConfig {
  const ctx = beltCfg.agentRunContext
  const buildBelt = beltCfg.buildTools
  if (ctx?.matterItemRun == null || !buildBelt) return beltCfg
  const webFace = ctx.matterWebFace ?? MATTER_RUN_WEB_FACE_DEFAULT
  return {
    ...beltCfg,
    buildTools: (...args) => {
      const belt = buildBelt(...args)
      const childTools = selectSubtaskTools(belt, (name) =>
        matterRunAdmitsWeb(name, classOfTool(name), webFace)
      )
      return { ...belt, [RUN_SUBTASKS_TOOL_NAME]: createRunSubtasksTool({ ...deps, childTools }) }
    }
  }
}

/** Map a drain failure to a structured error code (mirrors searchAgentRun.normalizeLoopError):
 *  HTTP 429 → E_QUOTA, other upstream API errors → E_UPSTREAM, anything else → E_AGENT. */
function normalizeAgentError(err: unknown): { code: string; message: string } {
  const cause = unwrapUpstreamError(err)
  if (isPrivacyMaskError(cause)) {
    return { code: 'E_PRIVACY_MASK_FAILED', message: cause.message }
  }
  if (APICallError.isInstance(cause)) {
    return { code: cause.statusCode === 429 ? 'E_QUOTA' : 'E_UPSTREAM', message: cause.message }
  }
  return { code: 'E_AGENT', message: cause instanceof Error ? cause.message : String(cause) }
}

/** Clip the accumulated assistant text to a one-line summary (mirrors approvalResume.clipSummary). */
function clipSummary(text: string, max = 180): string {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length > max ? `${one.slice(0, max)}…` : one
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

/** Resolve the finished run's step count (StreamTextResult.steps is a Promise). Best-effort → 0. */
async function resolveSteps(result: { steps?: unknown }): Promise<number> {
  try {
    const steps = await Promise.resolve(result.steps as Promise<unknown[]> | unknown[])
    return Array.isArray(steps) ? steps.length : 0
  } catch {
    return 0
  }
}

/** One attempt's knobs (fallback chain only — absent for the single-attempt default path). */
interface HeadlessAttemptOpts {
  /** Replaces `spec.model` for THIS attempt. */
  modelOverride?: string
  /** Fired on the first streamed text delta — the chain's "already produced something" signal. */
  onOutput?: () => void
}

/**
 * Run one headless custom-agent turn: build a synthetic body from the spec, wrap cfg with the
 * per-agent tool narrowing, prepareChatRun under the DERIVED context mode, then
 * drain the stream server-side (driving the tool loop → execute → guard.verify/consume → write →
 * makePersistOnFinish). Never throws — every failure normalizes into { ok:false, outcome:'error' }.
 *
 * On a paused approval, makePersistOnFinish's既有 pause path runs UNCHANGED: it persists the redacted
 * turn and (only when cfg.islandAgentEnabled) stashes + announces an island card. Island off → the
 * turn just停在 the redacted pause; the outcome is 'paused_handoff' either way (the worker records
 * approval_state='pending', which the read side treats as "not a success").
 */
async function runHeadlessAgentOnce(
  cfg: AiGatewayConfig,
  opts: RunHeadlessAgentOpts,
  abortSignal: AbortSignal,
  meter: RunCostMeter,
  attempt?: HeadlessAttemptOpts
): Promise<HeadlessAgentResult> {
  const { spec, sessionId } = opts
  const contextMode = deriveContextMode(spec)

  // Synthetic body: the owner-configured taskPrompt + the server-fenced emailEnvelope (already an
  // UNTRUSTED_EMAIL_BODY block from W2). The code-owned repeated-failure discipline is injected by
  // prepareChatRun into the trusted system channel when it sees this headless cfg's agentRunContext;
  // no spec/body string participates in that trusted section. Physically ONE user message — the
  // envelope carries its own fence, so concatenate it verbatim WITHOUT re-wrapping. A stable message
  // id (derived from jobId) lets persistTurn's eager-write dedup behave.
  const taskPrompt = spec.prompt?.taskPrompt ?? ''
  const envelope = spec.prompt?.emailEnvelope ?? ''
  const calendarEnvelope = spec.prompt?.calendarEnvelope ?? ''
  const invocation = spec.invocation
  const delegation = invocation
    ? [
        `<delegation_instruction from="main_agent">${escapeXml(invocation.instruction)}</delegation_instruction>`,
        invocation.contextNote
          ? `<context_note>${escapeXml(invocation.contextNote)}</context_note>`
          : '',
        invocation.references.length > 0
          ? `<references>${invocation.references
              .map((ref) => `${ref.type}:${escapeXml(String(ref.id))}`)
              .join(', ')}</references>`
          : ''
      ]
        .filter(Boolean)
        .join('\n')
    : ''
  const userText = [taskPrompt, delegation, envelope, calendarEnvelope].filter(Boolean).join('\n\n')
  const body: Record<string, unknown> = {
    messages: [
      { id: `agent-user-${opts.jobId}`, role: 'user', parts: [{ type: 'text', text: userText }] }
    ],
    sessionId
  }
  if (spec.model) body.model = spec.model
  // 0813 dogfood r3 #10 — the Matter-level effort override. `prepareChatRun` already consumes
  // `body.effort` (the composer's own channel): `effortTierFromBody` validates the tier and an
  // unknown/absent value fail-closes to "send no effort parameter at all". Nothing to add on the
  // wire side; the ONLY thing missing was that the headless entrypoint never forwarded it.
  if (typeof spec.effort === 'string' && spec.effort.length > 0) body.effort = spec.effort
  // Fallback chain (see runHeadlessAgent below): a retry re-enters here with the next model.
  if (attempt?.modelOverride) body.model = attempt.modelOverride

  // cfg' wrapper (ADR-003 D6/D7 + ADR-004 §4.4). The allowedTools intersection is layered on
  // cfg.buildTools' OUTPUT — i.e. AFTER the full assembly chain (create* → applySkillGating →
  // applyContextModePolicy, which consumes the same agentRunContext for matrix grants + the
  // whitelist agentId). So a headless run's tool面 is: (the matrix's product under the derived
  // mode, incl. the per-agent exec grant) ∩ allowedTools. There is no body/prompt control surface.
  // wrapCfgForAgentRun is the SHARED wrapper the island resume also rebuilds through, so a
  // pause→resume chain keeps the exact same tool face. Both fresh and resumed drains use chatRun's
  // internal 10k termination sentinel; the worker's run-seconds abort remains the time budget, and a
  // fresh drain additionally carries the cost meter's stop condition (阶段 3 契约 8.3, below).
  const specContext = agentRunContextFromSpec(spec, opts.jobId)
  // 0812 dogfood — the owner's web tier is read ONCE here, and ONLY for a run that actually
  // carries a Matter anchor (every other run does zero work → byte-identical). The resolved tier
  // is frozen onto the context so (a) the wrap belt below and (b) an island resume rebuilding
  // from the stashed context see the SAME value — a Settings change mid-run can never widen a
  // paused run's face. No resolver wired → undefined → the context keeps its pre-dogfood shape.
  const webFace =
    specContext.matterRun != null || specContext.matterItemRun != null
      ? await resolveMatterRunWebFace(cfg)
      : undefined
  const agentRunContext: AgentRunContext =
    webFace !== undefined ? { ...specContext, matterWebFace: webFace } : specContext
  // 阶段 3 契约 8.3 — 本轮的计量器从两处接进这次尝试：预算条件追加到 stopWhen；计量器本身经
  // 工具装配拿到的运行上下文交给 computer_use_run 记子循环的用量。它只加在交给内层 buildTools 的
  // 那份上下文上，cfg2.agentRunContext（审批暂存冻结的那份）不带它。
  const parentLoop = meter.parentLoop()
  const innerBuildTools = cfg.buildTools
  const meteredCfg: AiGatewayConfig = {
    ...cfg,
    runStopConditions: [parentLoop.stopCondition],
    buildTools: innerBuildTools
      ? (collector, approvalMode, mode, ctx, ...rest) => {
          const metered: AgentRunContextWithCostMeter | undefined = ctx && {
            ...ctx,
            costMeter: meter
          }
          return innerBuildTools(collector, approvalMode, mode, metered, ...rest)
        }
      : undefined
  }
  const beltCfg = wrapCfgForAgentRun(
    meteredCfg,
    agentRunContext,
    sessionId == null
      ? undefined
      : {
          agentId: spec.agentId,
          agentTitle: spec.agentTitle || spec.agentId,
          jobId: opts.jobId,
          sessionId
        }
  )
  // 阶段 3 契约 7.2 — 子循环用本次尝试的模型。模型编号在 prepareChatRun 里才定下来，子循环只在
  // 工具执行时（排空循环里）才要它，那时已经赋值。名额和子调用编号每次尝试一份。
  let attemptModelId: string | null = null
  const cfg2 = withRunSubtasks(beltCfg, {
    jobId: opts.jobId,
    sessionId,
    meter,
    slots: new SubtaskSlots(),
    issueCallId: createSubtaskCallIds(),
    resolveModel: async () => {
      if (attemptModelId == null) throw new Error('attempt model not resolved')
      return resolveModelFactory(beltCfg)(attemptModelId)
    },
    errorCodeOf: (err) => normalizeAgentError(err).code,
    ...(opts.onToolEvent ? { onToolEvent: opts.onToolEvent } : {})
  })

  // PR3 — cold-manifest guard: a headless run is ONE-SHOT, so the lifecycle's fire-and-forget
  // TTL cache is not enough (an empty/stale cache would make a granted cron run silently miss its
  // connector tools with no next turn to recover on). When the agent carries connector grants,
  // await the lifecycle's BOUNDED ensure hook (it resolves fast on a warm cache; the fetch itself
  // is 3s-bounded per request and contracted never to throw). Any failure → warn and continue
  // WITHOUT connector tools (the run must never freeze on a slow serve-api). No grants / no hook
  // (manual cfgs, tests, flag off) → zero work, byte-identical.
  if (
    (agentRunContext.modeGrants?.connectors ||
      agentRunContext.matterItemComputerUse?.enabled ||
      agentRunContext.modeGrants?.customAgentComputerUse?.enabled) &&
    cfg.ensureConnectorManifest
  ) {
    try {
      await cfg.ensureConnectorManifest()
    } catch (err) {
      console.warn(
        '[ai-gateway] connector manifest ensure failed — agent run continues without connector tools',
        err
      )
    }
  }

  const prepared = await prepareChatRun(body, cfg2, abortSignal, contextMode)
  if (!prepared.ok) {
    return {
      ok: false,
      outcome: 'error',
      sessionId,
      steps: 0,
      error: { code: prepared.body.error, message: prepared.body.hint },
      costUsd: meter.costUsd,
      costSource: meter.costSource
    }
  }
  const run = prepared.run
  attemptModelId = run.modelId
  meter.setPricing(run.modelId, run.protocol)
  // 8.3 — 每个结局都带本轮费用。出错、中止时 steps 只含已经完成的步：这些结局的费用就是计量器里
  // 已累计的各步之和，没完成的那一步拿不到用量，不计。
  const withCost = async (result: HeadlessAgentResult): Promise<HeadlessAgentResult> => {
    const finished = await Promise.resolve(run.result.steps).catch(() => null)
    if (Array.isArray(finished)) parentLoop.sync(finished)
    return { ...result, costUsd: meter.costUsd, costSource: meter.costSource }
  }

  // Drain the stream server-side (no client to pipe to) — mirrors approvalResume. basePersist
  // (makePersistOnFinish) owns persistence AND the island stash/announce on a pause (islandAgentEnabled
  // -gated, UNCHANGED — we do NOT introduce "stash even when island off"). We only OBSERVE the finished
  // message: whether it paused at an approval gate, was aborted, or carried a swallowed error chunk.
  const budgetTimeError = (steps: number): HeadlessAgentResult => ({
    ok: false,
    outcome: 'error',
    sessionId,
    steps,
    error: { code: 'E_BUDGET_TIME', message: 'run aborted (budget deadline or client cancel)' }
  })
  const basePersist = makePersistOnFinish(cfg2, run)
  let paused = false
  let aborted = false
  let errorText: string | null = null
  // onError 报过的错误对象，按它给出去的文字查。工具调用失败也走 onError：模型看得到、会接着做，
  // 所以只有流里出现 error 块，或者最后一步的工具全部失败、后面没有再做下去，才算这一轮出错。
  const reportedErrors = new Map<string, unknown>()
  let assistantText = ''
  // 1B 片段表：入参不合模式的调用先发 tool-input-error、再发 tool-output-error，工具没有执行。
  // 前者不算开始，所以只把交出过开始的调用的结束交给 onToolEvent。
  const startedCalls = new Set<string>()
  try {
    const stream = run.result.toUIMessageStream({
      originalMessages: run.rawMessages,
      generateMessageId: makeIdGenerator(),
      sendReasoning: false,
      // Without onError ai@7 masks the error chunk's errorText to a generic "An error occurred."
      // (same gotcha handleChat works around). Keep the error object so the outcome below carries a
      // structured code (429 → E_QUOTA) + the real message, and log it — the worker only stores the
      // code, so this log line is the forensic trail.
      onError: (error: unknown) => {
        console.error('[ai-gateway] agent-run stream error', error)
        const text = reportStreamError(
          cfg2.logEvent,
          'agent_run_stream_error',
          { sessionId: run.sessionId, model: run.modelId },
          error
        )
        if (!reportedErrors.has(text)) reportedErrors.set(text, error)
        return noteStreamError(run, text)
      },
      onFinish: async (args) => {
        aborted = args.isAborted === true
        if (!aborted) {
          const message = args.responseMessage as MailAgentUIMessage
          paused = responseMessageAwaitsApproval(message)
          errorText ??= unrecoveredToolError(message)
        }
        await basePersist(args)
      }
    })
    for await (const chunk of stream) {
      if (opts.onToolEvent) {
        const toolEvent = toolEventOf(chunk)
        if (toolEvent?.phase === 'start') startedCalls.add(toolEvent.callId)
        if (toolEvent && startedCalls.has(toolEvent.callId)) {
          try {
            opts.onToolEvent(toolEvent)
          } catch {
            // 步骤上报是旁路（阶段 1B 安全线 S4）：它出任何问题都不能改变这次运行。
          }
        }
      }
      const c = chunk as { type?: string; delta?: unknown; text?: unknown; errorText?: unknown }
      if (c.type === 'text-delta') {
        assistantText +=
          typeof c.delta === 'string' ? c.delta : typeof c.text === 'string' ? c.text : ''
        // Fallback chain: "this attempt already put something on the record" — reported even for a
        // turn that errors mid-text (where `steps` can still be 0 because no step ever completed),
        // so the chain never re-runs a turn the user would see twice.
        attempt?.onOutput?.()
      } else if (c.type === 'error') {
        // streamText surfaces a non-abort upstream error as an error chunk (it does NOT always throw
        // from the drain). Capture it so an errored run never reports 'completed'. Keep the FIRST:
        // the propagation chain re-reports the same failure wrapped in a plain Error.
        errorText ??= typeof c.errorText === 'string' ? c.errorText : 'stream error'
      }
    }
  } catch (err) {
    // A thrown drain failure. A budget/timeout abort OR a client (worker) disconnect surface as
    // `aborted` → E_BUDGET_TIME (ADR-003 D7); otherwise a structured upstream code.
    if (abortSignal.aborted) {
      if (abortSignal.reason === 'E_RUN_STOPPED') {
        return withCost({
          ok: false,
          outcome: 'error',
          sessionId,
          steps: await resolveSteps(run.result),
          error: { code: 'E_RUN_STOPPED', message: 'Agent run stopped' }
        })
      }
      return withCost(budgetTimeError(await resolveSteps(run.result)))
    }
    const { code, message } = normalizeAgentError(err)
    return withCost({
      ok: false,
      outcome: 'error',
      sessionId,
      steps: await resolveSteps(run.result),
      error: { code, message }
    })
  }

  const steps = await resolveSteps(run.result)
  // Abort (budget deadline / client cancel) is often SWALLOWED by streamText (marks isAborted, doesn't
  // throw). Detect it here so an aborted run is never mislabeled 'completed'. The endpoint's
  // AbortSignal.timeout(maxRunSeconds) fires before the worker's http timeout (+margin), so an abort
  // here is dominantly budget exhaustion.
  if (abortSignal.aborted || aborted) {
    if (abortSignal.reason === 'E_RUN_STOPPED') {
      return withCost({
        ok: false,
        outcome: 'error',
        sessionId,
        steps,
        error: { code: 'E_RUN_STOPPED', message: 'Agent run stopped' }
      })
    }
    return withCost(budgetTimeError(steps))
  }
  // 8.3 — 预算条件命中过：有一步因为费用没有开始。按 costLimitCode 报错，带本轮费用。
  if (meter.stoppedByBudget) {
    return withCost({
      ok: false,
      outcome: 'error',
      sessionId,
      steps,
      error: { code: meter.costLimitCode, message: 'run stopped at the cost limit' }
    })
  }
  if (errorText !== null) {
    // Prefer the original error object (captured in onError) over the chunk's errorText so the code
    // stays structured (E_QUOTA / E_UPSTREAM) instead of collapsing everything into E_AGENT.
    const reported = reportedErrors.get(errorText)
    const { code, message } =
      reported != null ? normalizeAgentError(reported) : { code: 'E_AGENT', message: errorText }
    return withCost({ ok: false, outcome: 'error', sessionId, steps, error: { code, message } })
  }
  if (paused) {
    // paused_handoff — the turn stopped at an approval gate. NOT a success: the worker stamps
    // result_json.approval_state='pending' (island on → a card awaits; island off → it's effectively
    // void). The read side must never render this as "completed".
    const pending = sessionId == null ? null : cfg.approvalStash?.peekBySession(sessionId)
    return withCost({
      ok: true,
      outcome: 'paused_handoff',
      sessionId,
      steps,
      summary: clipSummary(assistantText),
      ...(cfg.approvalTtlResponseEnabled && pending
        ? {
            approvalTtlSec: Math.max(1, Math.ceil((pending.expiresAt - pending.createdAt) / 1000))
          }
        : {})
    })
  }
  const rawUsage = await Promise.resolve(run.result.usage).catch(() => undefined)
  const extracted = extractSdkUsage(rawUsage)
  return withCost({
    ok: true,
    outcome: 'completed',
    sessionId,
    steps,
    model: run.modelId,
    summary: clipSummary(assistantText) || undefined,
    usage: rawUsage
      ? {
          inputTokens: extracted?.inputTokens ?? null,
          outputTokens: extracted?.outputTokens ?? null,
          cacheReadTokens: extracted?.cacheReadTokens ?? null,
          cacheWriteTokens: extracted?.cacheWriteTokens ?? null,
          totalTokens: rawUsage.totalTokens ?? null
        }
      : undefined
  })
}

/** Abort-shaped or fail-closed privacy failures: never retried onto another model. */
const CHAIN_STOP_CODES = new Set(['E_BUDGET_TIME', 'E_RUN_STOPPED', 'E_PRIVACY_MASK_FAILED'])

/**
 * The public entrypoint: `runHeadlessAgentOnce` walked over the spec's model chain
 * (`spec.model` → `spec.fallbackModels[]`), 0813 dogfood r3 #10.
 *
 * 🔴 A retry is allowed ONLY when the attempt failed **having produced nothing** — no streamed
 * text (`onOutput` never fired), no completed step, not paused at an approval gate, not aborted
 * (budget / stop). Anything else is a turn the owner can already see, and re-running it would
 * double-charge, double-persist, and possibly repeat a tool call. Concretely this covers the
 * failures a backup model actually helps with: the model can't be resolved / that provider has no
 * credentials (prepareChatRun's typed 503, zero cost) and an immediate upstream refusal
 * (401 / 429 / 5xx before the first token).
 *
 * 🔴 No fallbacks configured (the default for every agent) → the chain is one entry long → exactly
 * one call, byte-identical to the pre-chain function. The abort signal stays the real bound: it is
 * re-checked between attempts and each attempt receives it, so the budget deadline can never be
 * extended by retrying.
 */
export async function runHeadlessAgent(
  cfg: AiGatewayConfig,
  opts: RunHeadlessAgentOpts,
  abortSignal: AbortSignal
): Promise<HeadlessAgentResult> {
  const primary =
    typeof opts.spec.model === 'string' && opts.spec.model.length > 0 ? opts.spec.model : cfg.model
  const chain: (string | undefined)[] = [undefined]
  for (const candidate of opts.spec.fallbackModels ?? []) {
    if (typeof candidate !== 'string' || candidate.length === 0) continue
    if (candidate === primary || chain.includes(candidate)) continue
    chain.push(candidate)
  }

  // 阶段 3 契约 8.3 — 每轮一个计量器，模型回退链的各次尝试共用（回包里的 costUsd 是整轮的）。
  const meter = new RunCostMeter(opts.spec.budget)
  let result: HeadlessAgentResult | null = null
  for (let i = 0; i < chain.length; i++) {
    let produced = false
    result = await runHeadlessAgentOnce(cfg, opts, abortSignal, meter, {
      modelOverride: chain[i],
      onOutput: () => {
        produced = true
      }
    })
    const retryable =
      !result.ok &&
      !produced &&
      result.steps === 0 &&
      !CHAIN_STOP_CODES.has(result.error?.code ?? '')
    if (!retryable || i === chain.length - 1 || abortSignal.aborted) break
    console.warn(
      `[ai-gateway] agent-run model ${chain[i] ?? primary} failed before producing anything ` +
        `(${result.error?.code}) — falling back to ${chain[i + 1]}`
    )
  }
  // chain is never empty (it always holds the primary), so result is always assigned.
  return result as HeadlessAgentResult
}
