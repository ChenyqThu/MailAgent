// chat-panel P4 Phase 03a — AI SDK Gateway tool registry assembly.
//
// buildGatewayTools() composes the read-tool set (email / kos / report) bound to one
// MailAgentDomainClient, ready to hand to streamText({ tools }). The Electron wrapper
// builds this once and injects it as AiGatewayConfig.tools.
//
// 🔴 Phase 03a is READ-ONLY: write tools (email_flag/archive/draft, sync_to_notion,
//    high-risk send) are NOT built here — they land in phase-03b behind
//    MAILAGENT_AI_SDK_WRITE_TOOLS + approval. The `writeToolsEnabled` gate is wired
//    now so 03b only adds the write set; flag-off it stays read-only.

import type { ToolSet } from 'ai'

import type { MailAgentDomainClient } from '../python/domainClient'
import type { ApprovalGuard } from '../security/approval'
import type { StandingRuleCtx } from '../standingRules'
import { createEmailReadTools } from './email'
import { createFollowupTools } from './followups'
import { createPlanTools } from './plan'
import { createKosReadTools } from './kos'
import { createReportTools } from './report'
import { createWriteTools } from './write'
import { createSendTools } from './send'
import { applySkillGating } from './skill_gating'
import { applyToolDisplayNames } from './display_names'
import { createSelfMountTools } from './self_mount'
import { createSessionTools } from './sessions'
import { createSettingsTools } from './settings'
import { createProfileTools } from './profile'
import { createWebTools } from './web'
import { createExecTools } from './exec'
import { createSkillSupplyTools } from './skill_supply'
import { createSkillCreatorTools } from './skill_creator'
import { createCustomAgentTools } from './agents'
import { createAgentCatalogTools } from './agent_catalog'
import { createInternalAgentTools } from './internal_agents'
import { createAgentCallTools } from './agent_call'
import { createCalendarReadTools, createCalendarWriteTools } from './calendar'
import {
  createContactProposeTools,
  createContactReadTools,
  createContactWriteTools
} from './contacts'
import {
  createMatterItemRunTools,
  createMatterReadTools,
  createMatterRunTools,
  createMatterWriteTools
} from './matters'
import { createLibraryReadTools, createLibraryWriteTools } from './library'
import { createArtifactTools } from './artifact'
import { createNotionAgentTools } from './notion_agent'
import { createFeedbackTools, type FeedbackSubmitFn } from './feedback'
import { createImageTools, type ImageGenToolDeps } from './image'
import { createToolSearchTool } from './tool_search'
import { createComputerUseTools, type ComputerUseToolDeps } from './computer_use'
import { createTeamsProposeTools, createTeamsReadTools, createTeamsSendTools } from './teams'
import {
  admitDynamicTools,
  applyContextModePolicy,
  normalizeContextMode,
  type AgentContextMode,
  type AgentRunContext
} from './policy'
import {
  stripOwnerDeniedTools,
  type GatewayApprovalMode,
  type GatewayToolApprovalPrefs,
  type GatewayToolAuditCollector
} from './types'
import { createGroupTools, type GroupToolHooks } from './groups'
// D1 (connector dogfood batch) — catalog row shape (prompt-land canonical, skillCatalog 先例).
import type { ConnectorCatalogEntry } from '../prompts/stable_prompt'

export interface BuildGatewayToolsOpts {
  domain: MailAgentDomainClient
  /** kosConfig().timeDecayEnabled — gates kos_query recency rerank. */
  kosTimeDecayEnabled?: boolean
  /** MAILAGENT_PLAN_TOOL, read in Electron main only. Default ON because P0 fixes the bug where
   *  the prompt requires a tool that does not exist; default-off would preserve that bug. The
   *  flag is only an emergency rollback switch. Explicit false restores the pre-P0 ToolSet. */
  planToolsEnabled?: boolean
  /** MAILAGENT_AI_SDK_WRITE_TOOLS (phase-03b). When false (default) the registry is
   *  read-only. When true, the seven approval-gated write tools are added — but only
   *  if `approvalGuard` is also supplied (a write tool cannot exist without its guard). */
  writeToolsEnabled?: boolean
  /** The per-gateway ApprovalGuard the write tools bind to (id/hash/expiry domain guard).
   *  Required to build write tools; omitted → read-only even when writeToolsEnabled. */
  approvalGuard?: ApprovalGuard
  /** A2UI card stamping (phase-04a; always on since S3). When on, write tools stamp the A2UI render payload
   *  into their audit row (ui_payload_json). UI/audit only — does not change the model result
   *  (off → byte-identical to 03b). */
  a2uiEnabled?: boolean
  /** MAILAGENT_AI_SDK_SEND_TOOL (phase-04b). When true, the high-risk email_prepare_send tool is
   *  added — but only if writeToolsEnabled + approvalGuard + sendSigningSecret are also present
   *  (a send tool cannot exist without its guard + token secret). Off (default) → no send tool,
   *  byte-identical to 04a. */
  sendToolEnabled?: boolean
  /** HMAC secret for the send approval token (the per-session local API token, shared with the
   *  Python serve-api). Required to build the send tool; omitted → no send tool even if enabled. */
  sendSigningSecret?: string
  /** Auto-approval mode (body.approvalMode, default 'always'). 'auto-reversible' lets reversible
   *  preview-tier writes (flag/archive/pin/resync) execute without a card;
   *  edit-tier + the blocking send still ask. Threaded into the write tools' needsApproval.
   *  07-16 — may also carry the SERVER-injected owner-global 'bypass' overlay
   *  (prepareChatRun, manual_chat-gated); see types.ts GlobalApprovalMode. */
  approvalMode?: GatewayApprovalMode
  /** 08-05 WP-11 — the server-folded per-tool approval tiers + send whitelist of a MANUAL run
   *  (types.ts GatewayToolApprovalPrefs), resolved by prepareChatRun via
   *  cfg.resolveToolApprovalPrefs and passed ONLY for manual_chat runs. The tier map threads
   *  into every built-in write factory's needsApproval ladder; the send whitelist into
   *  createSendTools; an explicit owner 'deny' additionally strips the tool from the MANUAL
   *  ToolSet below (registration face — the model cannot see it). Absent (headless/im runs,
   *  resolver failure, tests) → every write keeps its ask semantics, byte-identical. */
  toolApprovalPrefs?: GatewayToolApprovalPrefs | null
  /** M4a (MAILAGENT_SKILL_SELF_MOUNT) — when true AND advertisedSkills is provided (non-null),
   *  drop the read tools of any email/search/report skill NOT in advertisedSkills (skill→tool
   *  gating, see skill_gating.ts). Off / advertisedSkills null → applySkillGating is NOT called →
   *  byte-identical to the cutover tool set. The gated set is read tools only; write/send
   *  (core) are never gated. (email_list_filter — the renamed former collision-exempt
   *  email_search — now gates with the email skill family like its siblings, PR-D.) */
  skillGatingEnabled?: boolean
  /** M4a — the advertised (enabled(override ?? default) && available) skill names from Python
   *  /chat/config.advertisedSkills. null/undefined = unknown (store/manifest hiccup) → fail OPEN
   *  (no gating; the gated set is harmless read tools, write/send keep flag+approval); [] = all
   *  skills disabled → gate every mapped skill tool. Only consulted when skillGatingEnabled. */
  advertisedSkills?: readonly string[] | null
  /** Part B (MAILAGENT_ISLAND_AGENT_ENABLED) — make the preview/edit write tools one-shot (execute
   *  consumes the approval) so an island-resumed approval and a renderer-resumed approval can never
   *  double-execute the same write. The blocking send has always consumed; this extends it to the
   *  other writes + self-mount writes. Off (default) → no consume, byte-identical to the pre-Part-B
   *  write path. */
  oneShotWrites?: boolean
  /** S1 R1 (MAILAGENT_OPENNESS_SESSION_TOOLS) — when true, the three chat-session read tools
   *  (chat_session_list / chat_session_search / chat_session_get) are added. Silent reads whose
   *  message content is CHAT_HISTORY-fenced (past sessions embed email bodies = second-order
   *  injection surface). Off (default) → not added → ToolSet byte-identical to the v1.2.0 set. */
  sessionToolsEnabled?: boolean
  sessionProvenanceEnabled?: boolean
  /** S1 R2 (MAILAGENT_OPENNESS_CONFIG_TOOLS) — when true AND approvalGuard is supplied, the four
   *  profile-config tools are added: agent_profile_read / agent_profile_history (silent reads;
   *  memory content comes back MEMORY-fenced) + agent_profile_restore / agent_memory_update
   *  (edit-tier writes, always ask — never auto-approved). Off (default) → not added → ToolSet
   *  byte-identical to the v1.2.0 set. */
  configToolsEnabled?: boolean
  /** S1 R3 (MAILAGENT_OPENNESS_WEB_TOOLS) — when true AND approvalGuard is supplied, the two web
   *  tools are added: web_fetch / web_search (both edit-tier writes — outbound network always asks,
   *  never auto-approved; returned content is WEB_CONTENT-fenced). Off (default) → not added →
   *  ToolSet byte-identical to the v1.2.0 set. */
  webToolsEnabled?: boolean
  /** Stage 2 PR-1 (grill Q19=A) — the im_chat web venue switch (MAILAGENT_IM_WEB_ENABLED, default
   *  off; 🔴 NOT a grant — it is a per-venue owner switch, deliberately outside AgentModeGrants).
   *  Consulted ONLY by the im_chat branch of the matrix: false → web tools are stripped from an
   *  im run's ToolSet (and their runtime modeDenied hard-rejects); true → they register in im_chat
   *  and stay 恒 HITL (mayAutoApprove is manual-only). Every other mode ignores it entirely, so a
   *  non-im assembly is byte-identical whatever this carries. */
  imWebEnabled?: boolean
  /** S2 W1 (MAILAGENT_OPENNESS_EXEC_TOOLS) — when true AND approvalGuard is supplied, the three exec
   *  tools are added: run_command / file_read / file_write (all edit-tier writes — local execution
   *  always asks unless a structured PolicyRule whitelist matches; never auto-approved). They are
   *  class 'exec' (manual_chat-only): applyContextModePolicy drops them outside a manual run. Off
   *  (default) → not added → ToolSet byte-identical to the v1.2.0 set. */
  execToolsEnabled?: boolean
  /** S2 W4 (MAILAGENT_OPENNESS_SKILL_INSTALL) — when true AND approvalGuard is supplied, the four
   *  skill-supply tools are added: skill_install / skill_install_confirm / skill_uninstall (all
   *  edit-tier writes + class capability_change — NEVER auto-approved, no whitelist hook, two HITL
   *  cards per install per ADR-002 §4) + skill_read (silent read, SKILL_DOC-fenced output). Off
   *  (default) → not added → ToolSet byte-identical to the v1.2.0 set. */
  skillInstallToolsEnabled?: boolean
  /** MAILAGENT_SKILL_CREATOR — six manual-only Skill draft tools. */
  skillCreatorToolsEnabled?: boolean
  /** S5 W3 (MAILAGENT_CUSTOM_AGENTS_ENABLED) — when true AND approvalGuard is supplied, the six
   *  custom-agent CRUD tools are added: custom_agent_list / custom_agent_get (silent reads) +
   *  custom_agent_create / custom_agent_update / custom_agent_delete / custom_agent_run_now
   *  (edit-tier writes + class capability_change — never auto-approved; the whole spec is pinned).
   *  The SAME flag gates the S4 headless kernel, so off (default) → not added → ToolSet byte-identical
   *  to the S4 set. */
  customAgentToolsEnabled?: boolean
  /** task 08-14 (MAILAGENT_INTERNAL_AGENT_TOOLS, default ON) — the BUILT-IN agent tool family:
   *  internal_agent_list / internal_agent_get (silent reads, class capability_change). It fixes
   *  "the main agent is blind to its own agents": custom_agent_list filters type==='custom', so a
   *  library with zero custom rows gets an empty list while five built-in agents really exist.
   *  Explicit false → not added → ToolSet byte-identical to the pre-08-14 set. */
  internalAgentToolsEnabled?: boolean
  customAgentCallEnabled?: boolean
  parentSessionId?: number | null
  /** P4b (task 08-27) — the session's TEAM agent id (origin='team' rows, server-resolved via
   *  cfg.resolveSessionAgent → prepareChatRun → cfg.buildTools' 7th slot; NEVER from the body).
   *  🔴 Recursion guard: non-null drops custom_agent_call from the assembly below. The existing
   *  protection (`contextMode === 'manual_chat'` venue gate + class capability_change matrix)
   *  no longer suffices on its own — a team session IS manual_chat, so without this condition
   *  agent X's conversation could delegate to agent Y (Custom Agent 递归禁止, ADR-003).
   *  Absent/null (every non-team run) → assembly byte-identical. */
  sessionAgentId?: string | null
  findSessionByParentToolCall?: (parentSessionId: number, parentToolCallId: string) => number | null
  createAgentCallSession?: (input: {
    agentId: string
    title: string
    parentSessionId: number
    parentToolCallId: string
    invokedBy: 'user' | 'main_agent'
  }) => number
  setAgentSessionJobId?: (sessionId: number, jobId: number) => void
  /** L4 群聊 g2 — the MAIN-agent group tools (group_history / group_members / group_post /
   *  group_create, tools/groups.ts). 三者缺一不注册：`enabled` = manual_chat AND labs
   *  labs_group_agents on (prepareChatRun 热读，失败 false)；`isGroupSession` = the session
   *  itself is origin='group' (prepareChatRun via cfg.resolveGroupSession, 🔴 fail-closed: a
   *  failed lookup counts as a group session → not registered — a group run must never hold the
   *  main-agent版 group tools, that is the recursion guard); `hooks` = the lifecycle-built
   *  GroupToolHooks; `sessionId` = the current session (user_requested 核验 + 投递行
   *  sourceSessionId; null → user_requested 恒退 ask). Absent (every non-manual entrypoint, the
   *  headless wrapper structurally never forwards it) → assembly byte-identical. */
  groupTools?: {
    enabled: boolean
    isGroupSession: boolean
    hooks: GroupToolHooks
    sessionId: number | null
  }
  /** task 09-02 — generate_image 的宿主依赖（图像模型 resolver + 落盘目录 + 当前会话 id +
   *  热读到的 IMAGE_GEN_MODEL）。给了它（且有 approvalGuard）才注册；缺任一 → 不注册 →
   *  ToolSet 与本批之前逐字节相同。🔴 没有 `*Enabled` flag（「确定要做的功能不搞灰度开关」）：
   *  它的开关面是设置-AI 有没有选图像模型（没选 = 工具在、调用返回 typed error 指去设置）+
   *  class outbound 的场地地板（manual_chat 之外结构性不注册，这就是 prd 的「headless 排除」）。 */
  imageGen?: ImageGenToolDeps
  /** calendar epic 4.1/4.2 (MAILAGENT_CALENDAR_AGENT_TOOLS) — when true AND approvalGuard is
   *  supplied, the five calendar tools are added: calendar_events_list / calendar_event_get
   *  (silent reads; event text comes back CALENDAR_EVENT-fenced) + calendar_event_reschedule /
   *  calendar_event_rsvp / calendar_event_delete (edit-tier writes, D4 恒 HITL — always ask, no
   *  whitelist/免卡 channel). Off → not added → ToolSet byte-identical to the pre-epic set. */
  calendarToolsEnabled?: boolean
  /** task 07-21 (MAILAGENT_NOTION_AGENT_TOOL) — when true AND approvalGuard is supplied, the
   *  notion_agent_chat tool is added: an edit-tier write (恒 HITL — external AI call to the
   *  notion-agent CLI, side effects on the Notion side, no whitelist/免卡 channel). Unlike the
   *  other tool families this one is SKILL-gated (skill_gating.GATEWAY_SKILL_TOOLS maps it to the
   *  notion_agent skill), so the Settings skill toggle (advertisedSkills) is the real on/off; the
   *  flag is the emergency kill-switch (explicit false → not added → byte-identical). */
  notionAgentToolsEnabled?: boolean
  /** task 08-27 P4a — submit_feedback 的提交实现（主进程注入：拼 UA、按 attach_diagnostics
   *  组诊断包、落本地对账台账）。给了它（且有 approvalGuard）才注册这个工具；缺任一 →
   *  不注册 → ToolSet 与本批之前逐字节相同。
   *  🔴 没有对应的 `*Enabled` flag —— 见 feedback.ts 顶部与 CLAUDE.md 的
   *  「确定要做的功能不搞灰度开关」：它的开关面是 class 'outbound' 的场地地板 + 恒 HITL。 */
  submitFeedback?: FeedbackSubmitFn
  /** S2 W0 (ADR-001 D1/D3) — the run's server-asserted context mode, threaded from
   *  prepareChatRun's trustedContextMode. Governs (a) the auto-approve predicate (a reversible
   *  domain write may only skip the card in manual_chat) and (b) the LAST assembly step
   *  (applyContextModePolicy): outside manual_chat every capability_change/exec/outbound tool is
   *  dropped from the ToolSet. 🔴 Fail-closed: absent/unknown → 'untrusted_trigger' (strictest).
   *  Every current entrypoint passes 'manual_chat', so production behaviour is byte-identical;
   *  tests must pass it explicitly. */
  contextMode?: AgentContextMode
  /** S5 W4 (ADR-004) — the per-agent run context of a headless custom-agent run, threaded from
   *  wrapCfgForAgentRun via cfg.buildTools' fourth parameter. Consumed three ways, all from this
   *  ONE object: (a) the write factory's headless-only policyEvaluate injection (agentId), (b) the
   *  exec factory's whitelist evaluate + audit annotation (agentId + modeGrants for the runtime
   *  modeDenied), (c) the LAST assembly step's matrix grants (applyContextModePolicy). Absent
   *  (every manual entrypoint) → assembly byte-identical to the pre-ADR-004 set. */
  agentRunContext?: AgentRunContext
  /** Stage 0b (harness-expansion epic) — DYNAMIC tools: runtime-discovered names (stage-1 MCP
   *  connector tools, `mcp__<connector>__<tool>`). Admitted AFTER both skill-gating passes (they
   *  belong to no GATEWAY_SKILL_TOOLS family — their business gating is the stage-1 seventh
   *  capability card) and BEFORE applyContextModePolicy (their runtime-registered class must be
   *  mode-filtered like any static tool). 🔴 Fail-closed: a dynamic tool with no
   *  registerRuntimeToolClass entry is NOT admitted (admitDynamicTools drops it), and a name
   *  colliding with an assembled static tool never clobbers it. Absent (every current caller) →
   *  assembly byte-identical. */
  dynamicTools?: ToolSet
  /** D1 (connector dogfood batch) — the run-scoped MCP connector catalog matching `dynamicTools`
   *  (lifecycle: connectorCatalogForRun over the manifest cache). Consumed ONLY by
   *  discover_skills' "External connectors" summary so the self-description tool stops being
   *  connector-blind. Absent / null → discover_skills output byte-identical. */
  connectorCatalog?: ConnectorCatalogEntry[] | null
  /** WS-2 Plane 1 — registers `tool_search` into the gateway ToolSet so
   *  `prepareChatRun` can defer long-tail MCP schemas behind `activeTools` + `prepareStep`.
   *  Absent / false → pre-lazy ToolSet byte-identical. */
  toolSearchEnabled?: boolean
  /** WS-4 — optional dependencies for registering `computer_use_run`.
   *  Decoupled from `customAgentCallEnabled` so `computer_use_run` runs an in-gateway child
   *  `streamText` loop over active `mcp__browser_use__*` / `mcp__desktop_use__*` tools with
   *  optional parent-child session creation (`createAgentCallSession`). */
  computerUse?: ComputerUseToolDeps
  /** Microsoft Teams M3 opt-in gate (default false -> zero Teams tools registered). */
  teamsToolsEnabled?: boolean
  /** Optional origin run id stamped on Teams proposals/sends. */
  teamsOriginRunId?: string | null
  /** Optional shared per-run readSources tracker for Teams Floor #4 cross-conversation checks. */
  teamsReadSources?: Set<string>
  /** 阶段 4 契约 5.5 — 本次运行的常设规则判定语境：手动对话由 prepareChatRun 组出，无界面运行由
   *  wrapCfgForAgentRun 从 agentRunContext 组出。只转给映射的七个工具的工厂，工厂再按工具名和
   *  模式决定建不建判定口。缺省（测试、没有启动编号）→ 不判定，装配逐字节不变。 */
  standingRuleCtx?: StandingRuleCtx
}

/** Names of the read tools exposed by the gateway (for tests / observability). */
export const GATEWAY_READ_TOOL_NAMES = [
  'email_list_filter',
  'email_search_fulltext',
  'email_get',
  'email_body',
  'email_list_thread',
  'email_search_attachments',
  'email_thread_attachments',
  'email_attachment_text',
  'kos_query',
  // issue #57 — extra KOS read tools (all silent reads, registered alongside kos_query; like it
  // they are registered unconditionally — kosConfigured gates the prompt guidance block, and an
  // unconfigured call surfaces E_KOS_NOT_CONFIGURED as a tool error).
  'kos_search',
  'kos_get_page',
  'kos_find_experts',
  'kos_list_pages',
  'kos_get_backlinks',
  'report_list',
  'report_get'
] as const

/** Tools present in the default manual gateway assembly. `report_write` and `plan_update` are
 * local, silent artifacts, so they are available without the approval-gated domain write families.
 * `suggest_followups` (W6) is the flag-free interactive follow-up supply and `settings_search`
 * tells the user where a setting is — both part of every MANUAL assembly of the main agent (the
 * venue-gated members: they do not register outside manual_chat, and every consumer of this const
 * asserts a manual assembly). */
export const GATEWAY_DEFAULT_TOOL_NAMES = [
  ...GATEWAY_READ_TOOL_NAMES,
  'report_write',
  'plan_update',
  'suggest_followups',
  'settings_search'
] as const

/** Exact pre-P0 manual default surface, used to pin the emergency flag-off rollback shape. */
export const GATEWAY_PLAN_TOOL_OFF_NAMES = [
  ...GATEWAY_READ_TOOL_NAMES,
  'report_write',
  'suggest_followups',
  'settings_search'
] as const

/** Compose the gateway tool set. 03a → read tools only. The optional `collector` is
 *  the per-request audit sink each tool's execute pushes into (closure-bound); the
 *  gateway (server.ts) creates one per /api/ai/chat request and drains it in onFinish. */
export function buildGatewayTools(
  opts: BuildGatewayToolsOpts,
  collector: GatewayToolAuditCollector = []
): ToolSet {
  // S2 W0 — the run's context mode, fail-closed (absent/unknown → 'untrusted_trigger'). Threaded
  // into every write/send factory (auto-approve predicate + runtime double-insurance) and applied
  // as the LAST assembly step below (registration-time filter).
  const contextMode = normalizeContextMode(opts.contextMode)
  // 08-05 WP-11 — per-tool approval tiers are a MANUAL-run concept: even if a caller threads the
  // prefs into a non-manual assembly they are dropped HERE (structural gate on top of types.ts'
  // consumption-side manual re-check) — headless stays grants-only, im stays matrix-only.
  const toolPrefs = contextMode === 'manual_chat' ? (opts.toolApprovalPrefs ?? null) : null
  const prefTiers = toolPrefs?.tools
  // P4 (D5) → 0812 owner拍板 — NO caller narrows the email reads to a Matter any more, in EITHER
  // venue: a follow-up run's whole point is discovering NEW evidence (the old anchor-derived
  // matterScopeFilter/matterGetScope locked it inside what was already linked — structurally
  // unable to see a new mail), and the manual panel's「本事项 / 全库」toggle was removed with the
  // same call (事项对话 reads the full library). The anchor (matterRun) now feeds ONLY the propose
  // tool's identity below, so both tool-side scoping options are gone rather than left null.
  const matterRun = opts.agentRunContext?.matterRun
  const tools: ToolSet = {
    ...createEmailReadTools(opts.domain, collector),
    ...createKosReadTools(opts.domain, collector, { timeDecayEnabled: opts.kosTimeDecayEnabled }),
    ...createReportTools(opts.domain, collector, opts.agentRunContext?.agentId)
  }
  if (opts.planToolsEnabled !== false) {
    Object.assign(tools, createPlanTools(collector))
  }
  // W6 — suggest_followups is interactive UI supply: registered ONLY in an owner-facing manual
  // chat (no flag — it is part of the manual default set). NOT registered headless/im/search:
  // follow-up chips have no meaning without a composer, and its hasToolCall stop condition
  // (prepareChatRun) must never be able to end an unattended run early. This is a VENUE gate on
  // top of its 'read' class (the class matrix alone would register reads everywhere;
  // policy.test.ts documents the carve-out).
  if (contextMode === 'manual_chat') {
    Object.assign(tools, createFollowupTools(collector))
  }
  // settings_search answers "where do I change X" for the person at the app, so it registers only
  // in the main agent's manual chat: unattended / im runs and team-member sessions do without it.
  if (contextMode === 'manual_chat' && opts.sessionAgentId == null) {
    Object.assign(tools, createSettingsTools(collector))
  }
  // S1 R1 — chat-session read tools behind MAILAGENT_OPENNESS_SESSION_TOOLS (default off →
  // not added, byte-identical to the v1.2.0 set). Silent reads with CHAT_HISTORY-fenced output;
  // CORE_UNGATED (no skill ownership — the flag is the on/off authority) so applySkillGating
  // below never drops them.
  if (opts.sessionToolsEnabled) {
    Object.assign(
      tools,
      createSessionTools(opts.domain, collector, {
        provenanceEnabled: opts.sessionProvenanceEnabled,
        currentAgentId: opts.agentRunContext?.agentId,
        // task 09-02 — the read radius is the grant_sessions key (spec-projected only when 'all',
        // parseSessionsGrant fail-closed), no longer "has the list tool in allowed_tools": that
        // conflated registering the tools with reading OTHER agents' history.
        allowAllHistory: opts.agentRunContext?.grantSessions === 'all'
      })
    )
  }
  // 09-02 — the catalog tools ride the knowledge card's own member (agent_catalog_list), not the
  // session tools (which left that card and register unconditionally for custom agents).
  if (
    opts.sessionProvenanceEnabled &&
    opts.agentRunContext &&
    opts.agentRunContext.allowedTools?.includes('agent_catalog_list')
  ) {
    Object.assign(tools, createAgentCatalogTools(opts.domain, collector))
  }
  // phase-03b — write tools only when the flag is on AND a guard is supplied. Off (or no
  // guard) → read-only, byte-identical to 03a. Approval is enforced two ways: ai@6's
  // needsApproval/signature (set at streamText) + the guard bound here (id/hash/expiry).
  if (opts.writeToolsEnabled && opts.approvalGuard) {
    Object.assign(
      tools,
      createWriteTools(opts.domain, collector, opts.approvalGuard, {
        a2uiEnabled: opts.a2uiEnabled,
        approvalMode: opts.approvalMode,
        // 08-05 WP-11 — the per-tool tier map (manual only; null-collapsed above).
        toolApprovalPrefs: prefTiers,
        oneShot: opts.oneShotWrites,
        contextMode,
        // S5 W4 (ADR-004 D1) — headless agent run only: the factory injects the per-agent
        // domain_write whitelist evaluate. Manual runs never carry a context → undefined →
        // the factory's policyEvaluate stays absent, byte-identical.
        agentRunContext: opts.agentRunContext
      })
    )
    // phase-04b — the high-risk send tool layers on top of the write tools (it needs the same
    // approval guard) and only when MAILAGENT_AI_SDK_SEND_TOOL is on AND a signing secret is
    // present. Off → no send tool, byte-identical to 04a.
    if (opts.sendToolEnabled && opts.sendSigningSecret) {
      Object.assign(
        tools,
        createSendTools(opts.domain, collector, opts.approvalGuard, {
          signingSecret: opts.sendSigningSecret,
          a2uiEnabled: opts.a2uiEnabled,
          contextMode,
          // 07-16 approval-mode switcher — only the exact 'bypass' literal relaxes the send card
          // (the factory narrows it into auditedSendTool's bypassMode); every other mode keeps
          // the hard always-ask floor byte-identical.
          approvalMode: opts.approvalMode,
          // 08-05 WP-11 (D2=a) — the send's ONE structured card-free shape: the owner's
          // recipient whitelist (manual only; empty/absent = the send 恒 ask). The send tool
          // deliberately gets NO per-tool tier map — a bare 'auto' is unrepresentable for it.
          sendRecipientWhitelist: toolPrefs?.sendRecipientWhitelist,
          standingRuleCtx: opts.standingRuleCtx
        })
      )
    }
  }
  // M4 (M4b/M4c) — self-mount tools (update_system_md / discover_skills / set_skill_enabled) behind
  // MAILAGENT_SKILL_SELF_MOUNT (skillGatingEnabled). The two writes (update_system_md edit-tier,
  // set_skill_enabled preview-tier) bind the approval guard; discover_skills is a silent read. They
  // are CORE (no skill ownership) so applySkillGating below never drops them. flag-off → not added →
  // byte-identical to the cutover set.
  if (opts.skillGatingEnabled && opts.approvalGuard) {
    Object.assign(
      tools,
      createSelfMountTools(opts.domain, collector, opts.approvalGuard, {
        a2uiEnabled: opts.a2uiEnabled,
        approvalMode: opts.approvalMode,
        // 08-05 WP-11 — the per-tool tier map (manual only; null-collapsed above).
        toolApprovalPrefs: prefTiers,
        oneShot: opts.oneShotWrites,
        contextMode,
        // D1 — run-scoped connector catalog for discover_skills' External connectors summary.
        connectorCatalog: opts.connectorCatalog
      })
    )
  }
  // S1 R2 — profile-config tools behind MAILAGENT_OPENNESS_CONFIG_TOOLS. Mixed set (2 silent
  // reads + 2 edit-tier writes) → all-or-nothing on flag + guard (self-mount 先例: a write tool
  // cannot exist without its guard, and registering only the reads would advertise a half
  // capability). CORE (no skill ownership) so applySkillGating below never drops them.
  // flag-off (default) → not added → byte-identical to the v1.2.0 set.
  if (opts.configToolsEnabled && opts.approvalGuard) {
    Object.assign(
      tools,
      createProfileTools(opts.domain, collector, opts.approvalGuard, {
        a2uiEnabled: opts.a2uiEnabled,
        approvalMode: opts.approvalMode,
        // 08-05 WP-11 — the per-tool tier map (manual only; null-collapsed above).
        toolApprovalPrefs: prefTiers,
        oneShot: opts.oneShotWrites,
        contextMode
      })
    )
  }
  // S1 R3 — web tools behind MAILAGENT_OPENNESS_WEB_TOOLS. Both edit-tier writes → need the
  // approval guard (all-or-nothing on flag + guard, same as the profile-config block). CORE (no
  // skill ownership) so applySkillGating below never drops them. flag-off (default) → not added →
  // byte-identical to the v1.2.0 set.
  if (opts.webToolsEnabled && opts.approvalGuard) {
    Object.assign(
      tools,
      createWebTools(opts.domain, collector, opts.approvalGuard, {
        a2uiEnabled: opts.a2uiEnabled,
        approvalMode: opts.approvalMode,
        // 08-05 WP-11 — the per-tool tier map (manual only; null-collapsed above).
        toolApprovalPrefs: prefTiers,
        oneShot: opts.oneShotWrites,
        contextMode,
        // S6 W3 (ADR-004 rev3.1 D2) — headless agent run only: the factory wires the grant-tier
        // 免卡 paths (gated origin-whitelist evaluate / open+search grant verdict) + the runtime
        // modeDenied grants. Manual runs never carry a context → undefined → byte-identical.
        agentRunContext: opts.agentRunContext,
        // Stage 2 PR-1 — the im web venue switch (Q19=A); only the im_chat matrix branch reads it.
        imWebEnabled: opts.imWebEnabled
      })
    )
  }
  // S2 W1 — exec tools behind MAILAGENT_OPENNESS_EXEC_TOOLS. All three edit-tier writes → need the
  // approval guard (all-or-nothing on flag + guard, same as the web block). CORE (no skill ownership)
  // so applySkillGating below never drops them; class 'exec' so applyContextModePolicy (LAST step)
  // drops them outside a manual run. flag-off (default) → not added → byte-identical to the v1.2.0 set.
  if (opts.execToolsEnabled && opts.approvalGuard) {
    Object.assign(
      tools,
      createExecTools(opts.domain, collector, opts.approvalGuard, {
        a2uiEnabled: opts.a2uiEnabled,
        approvalMode: opts.approvalMode,
        // 08-05 WP-11 — the per-tool tier map (manual only; null-collapsed above).
        toolApprovalPrefs: prefTiers,
        oneShot: opts.oneShotWrites,
        contextMode,
        // S5 W4 (ADR-004 D2) — per-agent grants + agentId for a headless run: the SAME grants
        // applyContextModePolicy consumes below reach the tools' runtime modeDenied, and the
        // whitelist evaluate + /exec/* audit annotation carry agentId/contextMode.
        agentRunContext: opts.agentRunContext
      })
    )
  }
  // S2 W4 — skill-supply tools behind MAILAGENT_OPENNESS_SKILL_INSTALL. Mixed set (3 edit-tier
  // capability_change writes + 1 silent read) → all-or-nothing on flag + guard (profile-config
  // 先例: registering only the read would advertise a half capability). CORE (no skill ownership)
  // so applySkillGating below never drops them; class capability_change so applyContextModePolicy
  // (LAST step) drops the writes outside a manual run. flag-off (default) → not added →
  // byte-identical to the v1.2.0 set.
  if (opts.skillInstallToolsEnabled && opts.approvalGuard) {
    Object.assign(
      tools,
      createSkillSupplyTools(opts.domain, collector, opts.approvalGuard, {
        a2uiEnabled: opts.a2uiEnabled,
        approvalMode: opts.approvalMode,
        // 08-05 WP-11 — the per-tool tier map (manual only; null-collapsed above).
        toolApprovalPrefs: prefTiers,
        oneShot: opts.oneShotWrites,
        contextMode
      })
    )
  }
  if (opts.skillCreatorToolsEnabled && opts.approvalGuard && contextMode === 'manual_chat') {
    Object.assign(
      tools,
      createSkillCreatorTools(opts.domain, collector, opts.approvalGuard, {
        a2uiEnabled: opts.a2uiEnabled,
        approvalMode: opts.approvalMode,
        toolApprovalPrefs: prefTiers,
        oneShot: opts.oneShotWrites,
        contextMode
      })
    )
  }
  // S5 W3 — custom-agent CRUD tools behind MAILAGENT_CUSTOM_AGENTS_ENABLED. Mixed set (2 silent
  // reads + 4 edit-tier capability_change writes) → all-or-nothing on flag + guard (skill-supply
  // 先例: registering only the reads would advertise a half capability). CORE (no skill ownership)
  // so applySkillGating below never drops them; class capability_change so applyContextModePolicy
  // (LAST step) drops the ENTIRE surface outside a manual run (a headless run can never build/edit/run
  // agents). flag-off (default) → not added → byte-identical to the S4 set.
  if (opts.customAgentToolsEnabled && opts.approvalGuard) {
    Object.assign(
      tools,
      createCustomAgentTools(opts.domain, collector, opts.approvalGuard, {
        a2uiEnabled: opts.a2uiEnabled,
        approvalMode: opts.approvalMode,
        // 08-05 WP-11 — the per-tool tier map (manual only; null-collapsed above).
        toolApprovalPrefs: prefTiers,
        oneShot: opts.oneShotWrites,
        contextMode
      })
    )
  }
  // task 08-14 — 内建 agent 面（MAILAGENT_INTERNAL_AGENT_TOOLS，默认开）。混合集（2 silent read
  // + 1 edit-tier capability_change write）→ flag + guard 上 all-or-nothing（custom_agent_* 先例：
  // 只注册读面等于广告半个能力）。class capability_change ⇒ applyContextModePolicy（最后一步）在
  // 非 manual run 里把整面剔除，无需额外场地门。显式 false → 不注册 → 字节级回 08-14 前。
  if (opts.internalAgentToolsEnabled && opts.approvalGuard) {
    Object.assign(
      tools,
      createInternalAgentTools(opts.domain, collector, opts.approvalGuard, {
        a2uiEnabled: opts.a2uiEnabled,
        approvalMode: opts.approvalMode,
        toolApprovalPrefs: prefTiers,
        oneShot: opts.oneShotWrites,
        contextMode
      })
    )
  }
  // P4b — `opts.sessionAgentId == null` is the team-session recursion guard: a session that
  // already runs AS an agent must not delegate to another agent (see the opts doc above).
  if (
    contextMode === 'manual_chat' &&
    opts.sessionAgentId == null &&
    opts.customAgentCallEnabled &&
    opts.customAgentToolsEnabled &&
    opts.approvalGuard &&
    opts.parentSessionId != null &&
    opts.findSessionByParentToolCall &&
    opts.createAgentCallSession &&
    opts.setAgentSessionJobId
  ) {
    Object.assign(
      tools,
      createAgentCallTools(opts.domain, collector, opts.approvalGuard, {
        contextMode,
        approvalMode: opts.approvalMode,
        toolApprovalPrefs: prefTiers,
        parentSessionId: opts.parentSessionId,
        findSessionByParentToolCall: opts.findSessionByParentToolCall,
        createAgentSession: opts.createAgentCallSession,
        setAgentSessionJobId: opts.setAgentSessionJobId
      })
    )
  }
  // g2 — the MAIN-agent版 group tools (group_history / group_members / group_post / group_create).
  // Three server facts gate it, all threaded from prepareChatRun: manual venue, no team identity
  // (a team session must not reach into groups — same recursion guard as custom_agent_call), and
  // 🔴 `isGroupSession !== true` — a group session's OWN run never holds this版 (its speaker turns
  // get the member / judge factories via cfg.buildGroupSpeakerTools instead). `enabled` is
  // labs.groupAgents; unlike custom_agent_call there is NO parentSessionId condition — a
  // session-less chat may still list / create groups (sessionId null only退 user_requested to ask).
  // Class capability_change (policy.ts) is the second lock for headless / im.
  if (
    contextMode === 'manual_chat' &&
    opts.sessionAgentId == null &&
    opts.groupTools?.enabled === true &&
    opts.groupTools.isGroupSession !== true &&
    opts.approvalGuard
  ) {
    Object.assign(
      tools,
      createGroupTools(collector, opts.approvalGuard, opts.groupTools.hooks, {
        sessionId: opts.groupTools.sessionId,
        contextMode,
        approvalMode: opts.approvalMode,
        toolApprovalPrefs: prefTiers,
        a2uiEnabled: opts.a2uiEnabled,
        oneShot: opts.oneShotWrites
      })
    )
  }
  // calendar epic 4.1/4.2 — calendar tools behind MAILAGENT_CALENDAR_AGENT_TOOLS. Mixed set
  // (2 silent reads + 3 edit-tier writes) → all-or-nothing on flag + guard (profile-config 先例:
  // a write tool cannot exist without its guard, and registering only the reads would advertise a
  // half capability). CORE (no skill ownership) so applySkillGating below never drops them; class
  // domain_write (policy.ts) so a headless run keeps them registered and the always-ask edit tier
  // stashes → paused_handoff. NO agentRunContext is threaded — the factory wires no policyEvaluate,
  // so no per-agent whitelist can ever免卡 a calendar write (D4 恒 HITL). flag-off → not added →
  // byte-identical to the pre-epic set.
  if (opts.calendarToolsEnabled && opts.approvalGuard) {
    Object.assign(tools, createCalendarReadTools(opts.domain, collector))
    Object.assign(
      tools,
      createCalendarWriteTools(opts.domain, collector, opts.approvalGuard, {
        a2uiEnabled: opts.a2uiEnabled,
        approvalMode: opts.approvalMode,
        // 08-05 WP-11 — the per-tool tier map (manual only; null-collapsed above).
        toolApprovalPrefs: prefTiers,
        oneShot: opts.oneShotWrites,
        contextMode,
        standingRuleCtx: opts.standingRuleCtx
      })
    )
  }
  // Matters MVP P3 (D6) + P4 (D8) + 0813 批 R — core Matter family. Mixed set (silent reads +
  // edit-tier writes) requires the guard. CORE_UNGATED (no skill ownership) so applySkillGating
  // never drops them; class
  // read/domain_write (policy.ts), so the LAST assembly step keeps the writes in owner-present and
  // headless venues alike — and strips EVERY write inside a matter_followup run (D5). No
  // agentRunContext is threaded into the write factory: no per-agent whitelist may 免卡 a Matter
  // write, and matter_review_update's own policyEvaluate is a SERVER-fact seam, not a grant.
  if (opts.approvalGuard) {
    Object.assign(tools, createMatterReadTools(opts.domain, collector))
    Object.assign(
      tools,
      createMatterWriteTools(opts.domain, collector, opts.approvalGuard, {
        a2uiEnabled: opts.a2uiEnabled,
        approvalMode: opts.approvalMode,
        toolApprovalPrefs: prefTiers,
        oneShot: opts.oneShotWrites,
        contextMode
      })
    )
    // P4 (D6) — matter_update_propose exists ONLY inside a follow-up run: its identity (which
    // Matter, which run) comes from the server-assembled anchor, so outside that context there is
    // nothing for it to address. Guard-free by design (class artifact, silent — report_write
    // 先例): it writes a PENDING proposal the owner still has to review.
    if (matterRun) {
      Object.assign(tools, createMatterRunTools(opts.domain, collector, matterRun))
    }
    // L4 批次3 — matter_item_report exists ONLY inside an item-dispatch run, mirroring the line
    // above: which Matter / 行动项 / dispatch it addresses comes from the server-assembled anchor,
    // so outside that context there is nothing for it to report to. The two anchors are mutually
    // exclusive by construction (a spec is stamped one runKind), which is what keeps each venue's
    // output channel out of the other's ToolSet.
    const matterItemRun = opts.agentRunContext?.matterItemRun
    if (matterItemRun) {
      Object.assign(tools, createMatterItemRunTools(opts.domain, collector, matterItemRun))
    }
  }
  // Contact Directory WP7 — core contact family. Mixed set (3 silent reads + 3 silent artifact
  // proposals + 3 domain_write) requires the guard. CORE_UNGATED (no skill ownership) so neither
  // applySkillGating
  // pass drops them; class read/artifact/domain_write (policy.ts), so the LAST assembly step keeps
  // the reads + proposals inside a contact_governance run and strips EVERY write there. 🔴 No
  // agentRunContext is threaded into the write factory: no per-agent whitelist may 免卡 a
  // directory write (calendar 先例 — the factory wires no policyEvaluate at all).
  if (opts.approvalGuard) {
    Object.assign(tools, createContactReadTools(opts.domain, collector))
    Object.assign(tools, createContactProposeTools(opts.domain, collector))
    Object.assign(
      tools,
      createContactWriteTools(opts.domain, collector, opts.approvalGuard, {
        a2uiEnabled: opts.a2uiEnabled,
        approvalMode: opts.approvalMode,
        toolApprovalPrefs: prefTiers,
        oneShot: opts.oneShotWrites,
        contextMode
      })
    )
  }
  // 资料库 P1-L7 — the library read face (design §5.1). Three silent reads, so the guard is not a
  // functional dependency but the family gate: it is what says "the tool面 is assembled", and P2's
  // library writes join this same `if`. CORE_UNGATED (no skill ownership) so neither applySkillGating
  // pass drops them; class `read` (policy.ts) so the last assembly step keeps them everywhere.
  // No flag: 确定要做的功能不搞灰度开关 —— rollback is reverting the lane.
  if (opts.approvalGuard) {
    Object.assign(tools, createLibraryReadTools(opts.domain, collector))
    // P2-L1 — the four edit-tier writes (design §5.1) under the SAME gate: the guard IS the write
    // gate. Class domain_write (policy.ts) → registered in every venue and stripped inside a
    // matter_followup / contact_governance run like every other write; factory tiers append /
    // write = auto, move / delete = ask (tool_prefs.py). agentRunContext is threaded ONLY for the
    // `caller` identity the server jails on (custom agent → agent-docs/) — NOT for a per-agent
    // 免卡 whitelist: the headless auto_allow rule (agent-docs/ + size cap) is P2-L3's
    // policyEvaluate seam, deliberately absent here.
    Object.assign(
      tools,
      createLibraryWriteTools(opts.domain, collector, opts.approvalGuard, {
        a2uiEnabled: opts.a2uiEnabled,
        approvalMode: opts.approvalMode,
        toolApprovalPrefs: prefTiers,
        oneShot: opts.oneShotWrites,
        contextMode,
        agentRunContext: opts.agentRunContext
      })
    )
    Object.assign(
      tools,
      createArtifactTools(opts.domain, collector, opts.approvalGuard, {
        a2uiEnabled: opts.a2uiEnabled,
        approvalMode: opts.approvalMode,
        toolApprovalPrefs: prefTiers,
        oneShot: opts.oneShotWrites,
        contextMode,
        agentRunContext: opts.agentRunContext
      })
    )
  }
  // task 07-21 — notion-agent tool behind MAILAGENT_NOTION_AGENT_TOOL. One edit-tier write (恒 HITL,
  // class 'outbound') → needs the approval guard (all-or-nothing on flag + guard). Registered here
  // BEFORE the skill-gating passes because — unlike the CORE_UNGATED web/calendar families — it is
  // SKILL-gated (mapped to the notion_agent skill in GATEWAY_SKILL_TOOLS), so applySkillGating below
  // drops it unless the notion_agent skill is advertised (Settings toggle). flag-off → not added →
  // byte-identical.
  if (opts.notionAgentToolsEnabled && opts.approvalGuard) {
    Object.assign(
      tools,
      createNotionAgentTools(opts.domain, collector, opts.approvalGuard, {
        a2uiEnabled: opts.a2uiEnabled,
        approvalMode: opts.approvalMode,
        // 08-05 WP-11 — the per-tool tier map (manual only; null-collapsed above).
        toolApprovalPrefs: prefTiers,
        oneShot: opts.oneShotWrites,
        contextMode,
        standingRuleCtx: opts.standingRuleCtx
      })
    )
  }
  // task 08-27 P4a — submit_feedback（对外发送一条产品反馈）。CORE_UNGATED（无 skill 归属），
  // 所以放在 skill-gating 之后、context-mode 过滤之前都一样；这里跟着 notion_agent 排，读起来
  // 是「outbound 两件挨着」。🔴 恒 HITL 且 tool_prefs configurable=False，故**有意不传**
  // toolApprovalPrefs —— per-tool 档对它无效，传进去只会给「以后都自动」留缝。
  if (opts.submitFeedback && opts.approvalGuard) {
    Object.assign(
      tools,
      createFeedbackTools(opts.submitFeedback, collector, opts.approvalGuard, {
        a2uiEnabled: opts.a2uiEnabled,
        approvalMode: opts.approvalMode,
        oneShot: opts.oneShotWrites,
        contextMode
      })
    )
  }
  // task 09-02 — generate_image（生成 / 编辑图片）。CORE_UNGATED（无 skill 归属），class
  // outbound（prompt + 用户贴的图出境到图像 provider）⇒ applyContextModePolicy 在 manual_chat 之外
  // 整个剔除。与 submit_feedback 不同：它**接** per-tool 档（tool_prefs 出厂 auto，owner 可调
  // ask / deny），因为产物是本地文件、可反复重做，出境面与 web_search 同型。
  if (opts.imageGen && opts.approvalGuard) {
    Object.assign(
      tools,
      // `library` 在这里补而不在 Electron main 的 deps 里给：main 那侧没有 domain client，
      // 装配面有。它只用来把生成的图片再落一份进资料库的「对话附件」（image.ts
      // archiveToLibrary），失败不影响工具返回。
      createImageTools(
        collector,
        opts.approvalGuard,
        { ...opts.imageGen, library: opts.domain },
        {
          a2uiEnabled: opts.a2uiEnabled,
          approvalMode: opts.approvalMode,
          toolApprovalPrefs: prefTiers,
          oneShot: opts.oneShotWrites,
          contextMode
        }
      )
    )
  }
  const computerUseToolsHolder: { current?: ToolSet } = {}
  // WS-4 — register `computer_use_run` independently of `customAgentCallEnabled`:
  // parent-child sessions reuse `createAgentCallSession`, while `class: 'exec'` +
  // `applyContextModePolicy` keep it restricted to `manual_chat` and authorized `matter_item_run`.
  if (opts.computerUse && opts.approvalGuard) {
    Object.assign(
      tools,
      createComputerUseTools(opts.domain, collector, opts.approvalGuard, {
        ...opts.computerUse,
        a2uiEnabled: opts.a2uiEnabled,
        approvalMode: opts.approvalMode,
        toolApprovalPrefs: prefTiers,
        oneShot: opts.oneShotWrites,
        contextMode,
        agentRunContext: opts.agentRunContext,
        parentSessionId: opts.computerUse.parentSessionId ?? opts.parentSessionId,
        findSessionByParentToolCall:
          opts.computerUse.findSessionByParentToolCall ?? opts.findSessionByParentToolCall,
        createAgentSession: opts.computerUse.createAgentSession ?? opts.createAgentCallSession,
        getChildToolsFromFinalSet: () => computerUseToolsHolder.current,
        standingRuleCtx: opts.standingRuleCtx
      })
    )
  }
  // WS-2 Plane 1 — register `tool_search` BEFORE skill-gating / mode /
  // display-name injection so CORE_UNGATED keeps it across modes, stripOwnerDeniedTools applies,
  // and applyToolDisplayNames prefixes 「检索扩展工具」 cleanly. `prepareChatRun` later binds
  // the post-admission deferred set and hides `tool_search` from `activeTools` when deferred = 0.
  if (opts.toolSearchEnabled) {
    tools.tool_search = createToolSearchTool({}, collector)
  }
  // Microsoft Teams M3 — opt-in only (`teamsToolsEnabled`). Reads (`read`) + propose (`artifact`)
  // register across runs when enabled; `teams_prepare_send` (`outbound`) registers ONLY in `manual_chat`
  // with approvalGuard + sendToolEnabled + sendSigningSecret (and NO bypass / NO recipient whitelist).
  if (opts.teamsToolsEnabled) {
    const teamsReadSources = opts.teamsReadSources ?? new Set<string>()
    Object.assign(
      tools,
      createTeamsReadTools(opts.domain, collector, teamsReadSources, { contextMode })
    )
    if (opts.approvalGuard) {
      Object.assign(
        tools,
        createTeamsProposeTools(opts.domain, collector, {
          readSources: teamsReadSources,
          originRunId: opts.teamsOriginRunId ?? null,
          contextMode
        })
      )
      if (
        contextMode === 'manual_chat' &&
        opts.writeToolsEnabled &&
        opts.sendToolEnabled &&
        opts.sendSigningSecret
      ) {
        Object.assign(
          tools,
          createTeamsSendTools(opts.domain, collector, opts.approvalGuard, {
            signingSecret: opts.sendSigningSecret,
            a2uiEnabled: opts.a2uiEnabled,
            contextMode,
            readSources: teamsReadSources,
            originRunId: opts.teamsOriginRunId ?? null,
            standingRuleCtx: opts.standingRuleCtx
          })
        )
      }
    }
  }
  // M4a — skill→tool gating after the full set is assembled, behind MAILAGENT_SKILL_SELF_MOUNT.
  // flag-off OR advertisedSkills null (Python hiccup → fail-open) → not called → byte-identical to the
  // cutover set. advertisedSkills=[] (all disabled) → gates every mapped skill read tool. The gated set
  // is read-only; write/send (core) are never dropped. (email_list_filter now gates with the
  // email skill family — the collision-exempt特例 retired with the PR-D rename.)
  const gated =
    opts.skillGatingEnabled && opts.advertisedSkills != null
      ? applySkillGating(tools, opts.advertisedSkills)
      : tools
  // S6 W3 (ADR-004 rev3.1 §5.1/D3) — per-agent skill MOUNT gating, headless agent runs only
  // (agentRunContext present). A SECOND applySkillGating pass stacked on the M4a business-state
  // gate above → the surviving skill tools are (mounted ∩ advertised): mounting can never revive a
  // globally-disabled skill. Deliberately independent of skillGatingEnabled AND of the
  // advertisedSkills null fail-open — those are manual business-state semantics; the mount list is
  // the owner's per-agent authorization, so it ALWAYS applies and a missing list is [] (zero
  // mounts, fail-closed), never a null passthrough into the fail-open branch. Pure reduction over
  // GATEWAY_SKILL_TOOLS only — CORE_UNGATED / collision-exempt floors are untouched (the mount
  // list is not a second switch for them). Manual entrypoints never carry a context → not called
  // → byte-identical.
  const mounted = opts.agentRunContext
    ? applySkillGating(gated, opts.agentRunContext.skills ?? [])
    : gated
  // task 08-25 — Matters MVP P6-A 的 `matter_suggest_related_resources` 曾在这里、两道
  // skill-gating 之后单独注册（manual-only 的供给工具）。整条关键词命中式的资料推荐随
  // owner 0825 拍板退役，于是这个注册点也没了 —— 现在两道 gating 之后只剩 dynamic tools。
  // Stage 0b — dynamic tools (none exist yet; stage 1 fills the input): admitted only with a
  // runtime class registration (fail-closed — an unregistered dynamic tool never enters the
  // ToolSet), after both skill-gating passes (no skill family) and BEFORE the context-mode
  // policy below so an admitted tool is mode-filtered by its registered class like any static
  // tool. Absent/empty input → identity pass-through (the same `mounted` object, byte-identical).
  const withDynamic = admitDynamicTools(mounted, opts.dynamicTools)
  // S2 W0 — context-mode policy LAST, after every create* block AND both skill-gating passes
  // (ADR-001 D3 / codex P2-2: no assembly path may leave a tool unfiltered). manual_chat (every
  // current production run) is an identity pass-through → byte-identical; non-manual modes drop
  // every capability_change/exec/outbound tool so the model structurally cannot see them — except
  // exec under an explicit per-agent grant (ADR-004 D2; the same grants object the exec tools'
  // runtime modeDenied consumed above, from the one agentRunContext), and web in im_chat under the
  // stage-2 PR-1 venue switch (the same imWebEnabled the web tools' runtime modeDenied consumed).
  const filtered = applyContextModePolicy(
    withDynamic,
    contextMode,
    opts.agentRunContext?.modeGrants,
    opts.imWebEnabled === true ? { imWebEnabled: true } : undefined
  )
  // 08-05 WP-11 — owner per-tool 'deny' strips the tool from the MANUAL ToolSet (prefTiers is
  // null outside manual_chat — headless/im matrices untouched). The filter itself lives in
  // types.ts (stripOwnerDeniedTools) so the g2 group factories share the exact same semantics;
  // no hit → the same `filtered` object, byte-identical.
  // 中文显示名注入 LAST —— 在最终 ToolSet（含 dynamic tools、两道 gating、mode 过滤、owner deny）
  // 上一次拼完，是唯一的注入点：任何新增工具族不用各自记得加前缀。只改 description，不改工具名 /
  // 入参 / execute，所以对上面每一道装配语义都是透明的。
  const finalTools = applyToolDisplayNames(stripOwnerDeniedTools(filtered, prefTiers))
  computerUseToolsHolder.current = finalTools
  return finalTools
}
