// WS-4 (`computer_use_run` — design.md §5.1–§5.4): bounded Browser / Desktop operator sub-agent.
//
// Security & Reliability Invariants:
//   1. Risk & Venue Floor: `class: 'exec'`, `tier: 'edit'` (default ask, configurable=false in
//      `tool_prefs.py`). Structurally excluded and execute-time rejected in `im_chat`,
//      `untrusted_trigger`, `contact_governance`, `matter_followup`, and `cron_headless` in Wave 4.
//   2. Parent-Child Session & Tool Isolation: creates/reuses an auditable child session
//      (`parentSessionId`, `parentToolCallId`, `invokedBy: 'main_agent'`), forwards only
//      active `mcp__browser_use__*` / `mcp__desktop_use__*` tools (filtered by `target_hint`),
//      and NEVER exposes `computer_use_run` (zero recursion) or mail/file/exec tools.
//   3. Sliding-Window Visual Pruning: child `prepareStep({ messages })` retains full screenshot
//      images ONLY for the latest <= 2 visual steps, replacing older visual parts with concise text
//      placeholders `[screenshot from step #k omitted: see action summary]`.
//   4. App / Domain Scope Guard: rejects non-`http(s)://` URL schemes (`file://`, `javascript:`,
//      `data:`, `chrome://`, etc.), rejects suffix-spoofed domains (`evil-oa.company.com.attacker.io`),
//      and aborts on app/domain drift (`status: 'scope_violation'`).
//   5. `stop_before_submit` Terminal Dock: defaults to `true` (and can be host-forced `true`),
//      intercepting irreversible Submit/Send/Approve/Pay/Delete controls and returning
//      `status: 'awaiting_confirmation'` with `filled_fields`, `pending_action`, `current_url_or_app`.
//   6. Narrow `auto_scope_grant`: `policyEvaluate` may auto-allow ONLY when `contextMode === 'manual_chat'`,
//      `stop_before_submit === true`, and non-empty concrete allowlists match (`*` or empty lists NEVER).

import {
  stepCountIs,
  streamText,
  type LanguageModel,
  type ModelMessage,
  type Tool,
  type ToolSet
} from 'ai'

import {
  IDLE_COMPUTER_USE_ACTIVITY,
  type ComputerUseActivityState,
  type ComputerUseSurface
} from '../../shared/computerUseOverlayContract'
import { DomainError, type DomainPolicyVerdict, type MailAgentDomainClient } from '../python/domainClient'
import type { ApprovalGuard } from '../security/approval'
import { createStandingRuleGate, type StandingRuleCtx } from '../standingRules'
import type { AgentRunContextWithCostMeter } from '../runBudget'
import { withComputerUseLock } from './computer_use_lock'
import {
  isCustomAgentComputerUseEnabled,
  isMatterItemComputerUseEnabled,
  isToolAllowedInContext,
  normalizeContextMode,
  type AgentContextMode,
  type AgentModeGrants,
  type AgentRunContext,
  type CustomAgentComputerUsePolicy,
  type MatterItemComputerUsePolicy
} from './policy'
import { computerUseRunSchema, type ComputerUseRunInput } from './schemas'
import {
  auditedWriteTool,
  type GatewayApprovalMode,
  type GatewayToolApprovalPrefs,
  type GatewayToolAuditCollector
} from './types'

/** Catalog source-of-truth array inspected by `tests/agent_eval/runner/validate_catalog.py`. */
export const GATEWAY_COMPUTER_USE_TOOL_NAMES = ['computer_use_run'] as const

export const BROWSER_USE_PREFIX = 'mcp__browser_use__'
export const DESKTOP_USE_PREFIX = 'mcp__desktop_use__'
export const MAX_CHILD_VISUAL_STEPS = 2

const UNSAFE_OR_ALLOWED_SCHEMES = new Set(['http:', 'https:'])
const BENIGN_BLANK_TAB_URLS = new Set([
  'about:blank',
  'chrome://newtab',
  'chrome://newtab/',
  'chrome://new-tab-page',
  'chrome://new-tab-page/',
  'edge://newtab',
  'edge://newtab/'
])

const SSO_HOST_LABEL_RE =
  /^(?:sso|login|logincas|cas|auth|idp|oauth|passport|account|accounts|signin)(?:[-0-9a-z]*)?$/i
const SSO_PATH_RE =
  /\/(login|signin|sign-in|sso|cas|oauth|oauth2|authorize|auth|saml|oidc|session\/new)(\/|$|\?)/i
const MULTI_LABEL_PUBLIC_SUFFIXES = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'com.cn',
  'net.cn',
  'org.cn',
  'gov.cn',
  'edu.cn',
  'com.hk',
  'com.tw',
  'co.jp',
  'ne.jp',
  'or.jp',
  'com.au',
  'com.sg',
  'com.br',
  'co.kr',
  'co.in'
])
const SHARED_MULTI_TENANT_SUFFIXES = new Set([
  'github.io',
  'gitlab.io',
  'pages.dev',
  'workers.dev',
  'vercel.app',
  'netlify.app',
  'web.app',
  'firebaseapp.com',
  'herokuapp.com',
  'appspot.com',
  'cloudfront.net',
  'azurewebsites.net',
  'amazonaws.com',
  'onrender.com',
  'fly.dev',
  'railway.app',
  'supabase.co',
  'ngrok-free.app',
  'ngrok.io',
  'trycloudflare.com'
])

const CANONICAL_APP_ALIAS_GROUPS: ReadonlyArray<readonly string[]> = [
  ['com.google.chrome', 'google chrome', 'chrome'],
  ['com.google.chrome.canary', 'google chrome canary'],
  ['com.microsoft.edgemac', 'microsoft edge', 'msedge', 'edge'],
  ['company.thebrowser.browser', 'arc'],
  ['com.brave.browser', 'brave browser', 'brave'],
  ['com.apple.safari', 'safari'],
  ['org.mozilla.firefox', 'firefox'],
  ['com.microsoft.teams2', 'com.microsoft.teams', 'microsoft teams', 'teams'],
  ['com.tinyspeck.slackmacgap', 'slack'],
  ['notion.id', 'notion'],
  ['com.electron.lark', 'com.bytedance.lark', 'feishu', 'lark', '飞书'],
  ['com.tencent.xinwechat', 'wechat', '微信'],
  ['com.alibaba.dingtalkmac', 'dingtalk', '钉钉'],
  ['us.zoom.xos', 'zoom.us', 'zoom'],
  ['com.apple.finder', 'finder', '访达'],
  ['com.apple.notes', 'notes', '备忘录'],
  ['com.apple.preview', 'preview', '预览'],
  ['com.apple.textedit', 'textedit', '文本编辑'],
  ['com.apple.ical', 'calendar', '日历'],
  ['com.microsoft.outlook', 'microsoft outlook', 'outlook'],
  ['com.microsoft.word', 'microsoft word'],
  ['com.microsoft.excel', 'microsoft excel'],
  ['com.microsoft.powerpoint', 'microsoft powerpoint'],
  ['com.microsoft.vscode', 'visual studio code', 'vscode']
]

const CANONICAL_APP_ALIAS_INDEX = new Map<string, readonly string[]>()
for (const group of CANONICAL_APP_ALIAS_GROUPS) {
  for (const alias of group) {
    CANONICAL_APP_ALIAS_INDEX.set(alias, group)
  }
}

const BROWSER_CANONICAL_IDENTIFIERS = new Set([
  'com.google.chrome',
  'google chrome',
  'chrome',
  'com.google.chrome.canary',
  'google chrome canary',
  'com.microsoft.edgemac',
  'microsoft edge',
  'msedge',
  'edge',
  'company.thebrowser.browser',
  'arc',
  'com.brave.browser',
  'brave browser',
  'brave',
  'com.apple.safari',
  'safari',
  'org.mozilla.firefox',
  'firefox'
])

const EXCLUDED_COMPUTER_USE_CHILD_TOOLS = new Set([
  'kill_app',
  'desktop_close_app',
  'bring_to_front',
  'run_script',
  'set_config',
  'install_extension',
  'install_ffmpeg',
  'replay_trajectory',
  'get_accessibility_tree',
  'check_for_update',
  'browser_run_code_unsafe',
  'desktop_sandbox_create',
  'desktop_sandbox_exec',
  'desktop_sandbox_install',
  'desktop_sandbox_list',
  'desktop_sandbox_rm',
  'desktop_sandbox_start',
  'desktop_sandbox_status',
  'desktop_sandbox_stop'
])

const DESKTOP_FOCUS_TOOLS = new Set(['desktop_focus', 'desktop_focus_window'])

const INVENTORY_ONLY_DESKTOP_TOOLS = new Set([
  'list_apps',
  'desktop_list_apps',
  'list_windows',
  'desktop_list_windows',
  'check_permissions',
  'desktop_permissions',
  'health_report',
  'get_screen_size',
  'start_session',
  'end_session',
  'get_session',
  'list_sessions',
  'get_guide',
  'get_agent_cursor_state',
  'set_agent_cursor_enabled',
  'set_agent_cursor_motion',
  'set_agent_cursor_theme',
  'set_agent_cursor_badge',
  'desktop_status',
  'desktop_version',
  'desktop_list_displays',
  'desktop_list_surfaces',
  'desktop_list_notifications'
])

const BATCH_META_KEYS = new Set(['tool', 'args', 'wait_for', 'expect', 'timeout_ms'])

const TERMINAL_COMMIT_ACTION_RE =
  /\b(submit|send|approve|pay|checkout|purchase|confirm(\s+payment|\s+order|\s+delete|\s+transfer)?|delete|remove|destroy|publish|transfer|wire)\b|提交|发送|确认付款|确认支付|审批通过|批准|删除|注销|发布|转账/i
const SENSITIVE_FIELD_RE = /(pass(word)?|secret|token|pin|otp|cvv|cvc|ssn)/i
const URL_ARG_KEYS = new Set(['url', 'urls', 'href', 'uri', 'target_url', 'targetUrl', 'start_url', 'startUrl'])
const APP_ARG_KEYS = new Set([
  'app',
  'application',
  'bundle_id',
  'bundleId',
  'app_name',
  'appName',
  'target_app',
  'targetApp',
  'window_app',
  'windowApp'
])
const FILL_TOOL_NAME_RE = /(fill|type|input|enter|select|choose|set_value)/i
const SUBMIT_CLICK_TOOL_NAME_RE = /(click|submit|press|tap|invoke|activate|double_click|confirm)/i
const KEYBOARD_SUBMIT_TOOL_NAME_RE = /^(?:browser_press_key|press_key|hotkey|desktop_press|desktop_key_down)$/i
const TYPE_TOOL_NAME_RE = /^(?:type_text|browser_type|desktop_type)$/i
const MUTATING_BROWSER_USE_TOOLS = new Set([
  'browser_click',
  'browser_type',
  'browser_fill_form',
  'browser_press_key',
  'browser_select_option',
  'browser_navigate_back',
  'browser_tabs'
])
const MUTATING_DESKTOP_BROWSER_TOOLS = new Set([
  'browser_click',
  'browser_type',
  'browser_select',
  'click',
  'double_click',
  'type_text',
  'set_value',
  'press_key',
  'hotkey',
  'run_steps'
])

export type ComputerUseTargetHint = 'auto' | 'browser' | 'desktop'

export interface AutoScopeGrantVerdict extends DomainPolicyVerdict {
  granted_apps?: string[]
  granted_domains?: string[]
}

export type ComputerUseAutoScopeGrantEvaluator = (
  input: ComputerUseRunInput,
  contextMode: AgentContextMode
) => Promise<AutoScopeGrantVerdict>

export interface ComputerUseToolDeps {
  model?: LanguageModel
  resolveChildModel?: () => Promise<LanguageModel> | LanguageModel
  maxOutputTokens?: number
  childTools?: ToolSet
  parentSessionId?: number | null
  findSessionByParentToolCall?: (parentSessionId: number, parentToolCallId: string) => number | null
  createAgentSession?: (input: {
    agentId: string
    title: string
    parentSessionId: number
    parentToolCallId: string
    invokedBy: 'user' | 'main_agent'
  }) => number
  persistChildSummary?: (sessionId: number, summaryText: string) => void
  evaluateAutoScopeGrant?: ComputerUseAutoScopeGrantEvaluator
  forceStopBeforeSubmit?: boolean
  matterItemPolicy?: MatterItemComputerUsePolicy
  customAgentPolicy?: CustomAgentComputerUsePolicy
  onActivity?: (state: ComputerUseActivityState) => void
  registerAbort?: (runId: string, abort: () => void) => () => void
}

export interface ComputerUseExecutionBinding {
  model?: LanguageModel
  maxOutputTokens?: number
  sessionId?: number | null
  finalTools?: ToolSet
}

interface InternalComputerUseBinding extends ComputerUseExecutionBinding {
  getChildToolsFromFinalSet?: () => ToolSet | undefined
}

const computerUseBindings = new WeakMap<object, InternalComputerUseBinding>()

/** Attach live turn context (`resolvedModel`, `sessionId`, final `ToolSet`) to `computer_use_run`
 *  after `prepareChatRun` completes tool filtering & model resolution. */
export function bindComputerUseExecution(
  toolObj: Tool | undefined,
  binding: ComputerUseExecutionBinding
): boolean {
  const execFn = toolObj?.execute
  if (typeof execFn !== 'function') return false
  const target = computerUseBindings.get(execFn)
  if (!target) return false
  if (binding.model !== undefined) target.model = binding.model
  if (binding.maxOutputTokens !== undefined) target.maxOutputTokens = binding.maxOutputTokens
  if (binding.sessionId !== undefined) target.sessionId = binding.sessionId
  if (binding.finalTools !== undefined) target.finalTools = binding.finalTools
  return true
}

export function isComputerUseChildToolName(name: string): boolean {
  return (
    typeof name === 'string' &&
    (name.startsWith(BROWSER_USE_PREFIX) || name.startsWith(DESKTOP_USE_PREFIX))
  )
}

/** Return ONLY admitted `mcp__browser_use__*` and/or `mcp__desktop_use__*` child tools matching `targetHint`.
 *  Never admits `computer_use_run`, `run_script`, focus-stealing/unsafe tools, or unrelated built-in/connector tools. */
export function selectComputerUseChildTools(
  allTools: ToolSet,
  targetHint: ComputerUseTargetHint = 'auto',
  opts?: {
    allowDesktopFocus?: boolean
    stripBrowserEvaluate?: boolean
  }
): ToolSet {
  const out: ToolSet = {}
  const allowDesktopFocus = opts?.allowDesktopFocus === true
  const stripBrowserEvaluate = opts?.stripBrowserEvaluate === true
  for (const [name, tool] of Object.entries(allTools)) {
    if (name === 'computer_use_run') continue
    if (name.startsWith(BROWSER_USE_PREFIX) && (targetHint === 'auto' || targetHint === 'browser')) {
      const shortName = name.slice(BROWSER_USE_PREFIX.length)
      if (EXCLUDED_COMPUTER_USE_CHILD_TOOLS.has(shortName)) continue
      if (stripBrowserEvaluate && shortName === 'browser_evaluate') continue
      out[name] = tool
    } else if (
      name.startsWith(DESKTOP_USE_PREFIX) &&
      (targetHint === 'auto' || targetHint === 'desktop')
    ) {
      const shortName = name.slice(DESKTOP_USE_PREFIX.length)
      if (EXCLUDED_COMPUTER_USE_CHILD_TOOLS.has(shortName)) continue
      if (!allowDesktopFocus && DESKTOP_FOCUS_TOOLS.has(shortName)) continue
      out[name] = tool
    }
  }
  return out
}

function isVisualMediaType(mediaType: unknown): boolean {
  return typeof mediaType === 'string' && (mediaType === 'image' || mediaType.startsWith('image/'))
}

function isToolResultVisualPart(part: unknown): boolean {
  if (!part || typeof part !== 'object') return false
  const p = part as { type?: unknown; mediaType?: unknown }
  if (p.type === 'image-data') return true
  if ((p.type === 'file' || p.type === 'file-data' || p.type === 'media') && isVisualMediaType(p.mediaType)) {
    return true
  }
  return false
}

function isMessageVisualPart(part: unknown): boolean {
  if (!part || typeof part !== 'object') return false
  const p = part as { type?: unknown; mediaType?: unknown }
  if (p.type === 'image' || p.type === 'image-data') return true
  if (p.type === 'file' && isVisualMediaType(p.mediaType)) return true
  return false
}

function messageHasVisualContent(msg: ModelMessage): boolean {
  if (!Array.isArray(msg.content)) return false
  if (msg.role === 'tool') {
    return msg.content.some((part) => {
      if (!part || typeof part !== 'object' || part.type !== 'tool-result') return false
      const out = (part as { output?: unknown }).output as
        | { type?: unknown; value?: unknown }
        | undefined
      if (!out || out.type !== 'content' || !Array.isArray(out.value)) return false
      return out.value.some(isToolResultVisualPart)
    })
  }
  if (msg.role === 'user' || msg.role === 'assistant') {
    return msg.content.some(isMessageVisualPart)
  }
  return false
}

/** Retain visual screenshot payloads ONLY for the latest `<= maxVisualSteps` visual steps;
 *  older visual parts are replaced in a cloned message structure with concise text placeholders. */
export function pruneSlidingWindowScreenshots(
  messages: ModelMessage[],
  maxVisualSteps = MAX_CHILD_VISUAL_STEPS
): ModelMessage[] {
  const keepCount = Math.max(0, Math.trunc(maxVisualSteps))
  const visualMessageIndices: number[] = []
  for (let i = 0; i < messages.length; i++) {
    if (messageHasVisualContent(messages[i])) visualMessageIndices.push(i)
  }
  if (visualMessageIndices.length <= keepCount) return messages

  const cutoff = visualMessageIndices.length - keepCount
  const prunedStepByIndex = new Map<number, number>()
  for (let idx = 0; idx < cutoff; idx++) {
    prunedStepByIndex.set(visualMessageIndices[idx], idx + 1)
  }

  return messages.map((msg, msgIdx) => {
    const visualStepNumber = prunedStepByIndex.get(msgIdx)
    if (visualStepNumber === undefined || !Array.isArray(msg.content)) return msg
    const placeholderText = `[screenshot from step #${visualStepNumber} omitted: see action summary]`

    if (msg.role === 'tool') {
      const nextContent = msg.content.map((part) => {
        if (!part || typeof part !== 'object' || part.type !== 'tool-result') return part
        const toolPart = part as {
          type: 'tool-result'
          toolCallId: string
          toolName: string
          output?: { type?: unknown; value?: unknown }
        }
        const out = toolPart.output
        if (!out || out.type !== 'content' || !Array.isArray(out.value)) return part
        let changed = false
        const nextValues = out.value.map((valPart) => {
          if (isToolResultVisualPart(valPart)) {
            changed = true
            return { type: 'text' as const, text: placeholderText }
          }
          return valPart
        })
        if (!changed) return part
        return {
          ...toolPart,
          output: {
            ...out,
            value: nextValues
          }
        }
      })
      return { ...msg, content: nextContent } as ModelMessage
    }

    if (msg.role === 'user' || msg.role === 'assistant') {
      let changed = false
      const nextContent = msg.content.map((part) => {
        if (isMessageVisualPart(part)) {
          changed = true
          return { type: 'text' as const, text: placeholderText }
        }
        return part
      })
      return changed ? ({ ...msg, content: nextContent } as ModelMessage) : msg
    }

    return msg
  })
}

export interface UrlValidationResult {
  allowed: boolean
  reason?: 'invalid_url' | 'blocked_scheme' | 'domain_not_allowed'
  host?: string
  scheme?: string
}

function normalizeDomainPattern(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase().replace(/\.+$/, '')
  if (!trimmed || trimmed === '*' || trimmed === '*.*') return null
  const stripped = trimmed.startsWith('*.') ? trimmed.slice(2) : trimmed
  if (!stripped || stripped.includes('*')) return null
  if (stripped.includes('://')) {
    try {
      const parsed = new URL(stripped)
      return parsed.hostname.toLowerCase().replace(/\.+$/, '') || null
    } catch {
      return null
    }
  }
  const slashIdx = stripped.indexOf('/')
  const hostPart = slashIdx >= 0 ? stripped.slice(0, slashIdx) : stripped
  const colonIdx = hostPart.indexOf(':')
  const hostOnly = colonIdx >= 0 ? hostPart.slice(0, colonIdx) : hostPart
  return hostOnly || null
}

/** Validate a URL against safe protocols (`http:` / `https:`) and exact/subdomain `allowedDomains`.
 *  Prevents `file://`, `javascript:`, `chrome://`, and suffix spoofing like `evil-oa.company.com.attacker.io`. */
export function validateNavigationUrl(
  rawUrl: string,
  allowedDomains?: readonly string[]
): UrlValidationResult {
  if (typeof rawUrl !== 'string') return { allowed: false, reason: 'invalid_url' }
  const cleaned = rawUrl.trim()
  if (!cleaned || /[\r\n\0]/.test(cleaned)) return { allowed: false, reason: 'invalid_url' }

  let parsed: URL
  try {
    parsed = new URL(cleaned)
  } catch {
    return { allowed: false, reason: 'invalid_url' }
  }

  const scheme = parsed.protocol.toLowerCase()
  if (!UNSAFE_OR_ALLOWED_SCHEMES.has(scheme)) {
    return { allowed: false, reason: 'blocked_scheme', scheme }
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase()
  if (!host) return { allowed: false, reason: 'invalid_url' }

  if (allowedDomains && allowedDomains.length > 0) {
    const matched = allowedDomains.some((rawRule) => {
      const rule = normalizeDomainPattern(rawRule)
      if (!rule) return false
      return host === rule || host.endsWith(`.${rule}`)
    })
    if (!matched) {
      return { allowed: false, reason: 'domain_not_allowed', host, scheme }
    }
  }

  return { allowed: true, host, scheme }
}

export function isBenignBlankTabUrl(rawUrl: string): boolean {
  if (typeof rawUrl !== 'string') return false
  return BENIGN_BLANK_TAB_URLS.has(rawUrl.trim().toLowerCase())
}

function isSharedOrPublicParent(parentHost: string): boolean {
  const clean = parentHost.trim().toLowerCase().replace(/^\.+|\.+$/g, '')
  const labels = clean.split('.').filter(Boolean)
  if (labels.length < 2) return true
  if (MULTI_LABEL_PUBLIC_SUFFIXES.has(clean)) return true
  if (SHARED_MULTI_TENANT_SUFFIXES.has(clean)) return true
  for (const suffix of SHARED_MULTI_TENANT_SUFFIXES) {
    if (clean.endsWith(`.${suffix}`)) return true
  }
  return false
}

/** Detect legitimate single-sibling-label corporate SSO redirects under the same immediate parent
 *  domain (e.g. `360feedback.tp-link.com` -> `logincas.tp-link.com`). Never admits third-party
 *  wildcards (`*.okta.com`) or shared multi-tenant hosting suffixes (`*.github.io`). */
export function isLikelySsoLoginRedirect(
  rawUrl: string,
  allowedDomains?: readonly string[]
): boolean {
  if (typeof rawUrl !== 'string' || !allowedDomains || allowedDomains.length === 0) return false
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    return false
  }
  if (parsed.protocol.toLowerCase() !== 'https:') return false
  const observedHost = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase()
  if (!observedHost) return false

  return allowedDomains.some((rawRule) => {
    const ruleHost = normalizeDomainPattern(rawRule)
    if (!ruleHost) return false
    const ruleParts = ruleHost.split('.').filter(Boolean)
    // Require a pinned corporate subdomain (at least 3 labels, e.g. 360feedback.tp-link.com)
    if (ruleParts.length < 3) return false
    const parent = ruleParts.slice(1).join('.')
    if (isSharedOrPublicParent(parent)) return false
    if (!observedHost.endsWith(`.${parent}`)) return false
    const siblingLabel = observedHost.slice(0, observedHost.length - parent.length - 1)
    if (!siblingLabel || siblingLabel.includes('.')) return false
    const hostLooksAuth = SSO_HOST_LABEL_RE.test(siblingLabel)
    const pathLooksAuth = SSO_PATH_RE.test(parsed.pathname)
    return hostLooksAuth && (pathLooksAuth || parsed.pathname === '/' || parsed.pathname === '')
  })
}

function normalizeAppIdentifier(raw: string): string {
  let trimmed = raw.trim().toLowerCase()
  if ((trimmed.includes('/') || trimmed.includes('\\')) && (trimmed.endsWith('.app') || trimmed.endsWith('.exe'))) {
    const normalizedPath = trimmed.replace(/\\/g, '/').replace(/\/+$/, '')
    const base = normalizedPath.slice(normalizedPath.lastIndexOf('/') + 1)
    if (base) trimmed = base
  }
  return trimmed.replace(/\.(app|exe)$/, '').trim()
}

function isBundleIdPattern(raw: string): boolean {
  const norm = normalizeAppIdentifier(raw)
  return /^[a-z0-9-]+(\.[a-z0-9-]+){2,}$/.test(norm) || (norm.includes('.') && CANONICAL_APP_ALIAS_INDEX.has(norm))
}

/** Strict app / bundle ID matching with static canonical aliases (no loose substring matches). */
export function matchesAllowedApp(
  observedApp: string,
  allowedApps?: readonly string[]
): boolean {
  if (!allowedApps || allowedApps.length === 0) return true
  const normObserved = normalizeAppIdentifier(observedApp)
  if (!normObserved) return false
  const observedGroup = CANONICAL_APP_ALIAS_INDEX.get(normObserved)
  return allowedApps.some((rawRule) => {
    const trimmed = rawRule.trim().toLowerCase()
    if (!trimmed || trimmed.includes('*')) return false
    const normRule = normalizeAppIdentifier(trimmed)
    if (!normRule) return false
    if (normObserved === normRule) return true
    if (observedGroup && observedGroup.includes(normRule)) return true
    const ruleGroup = CANONICAL_APP_ALIAS_INDEX.get(normRule)
    return Boolean(ruleGroup && ruleGroup.includes(normObserved))
  })
}

function isConcreteScopeEntry(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('*')) return false
  const lower = trimmed.toLowerCase()
  return lower !== 'all' && lower !== 'any'
}

/** Pure predicate checking whether `auto_scope_grant` prerequisites hold:
 *  manual_chat + stop_before_submit === true + non-empty concrete allowlist(s) matching target_hint. */
export function isBoundedScopeForAutoGrant(
  input: Pick<ComputerUseRunInput, 'target_hint' | 'allowed_apps' | 'allowed_domains' | 'stop_before_submit'>,
  contextMode: AgentContextMode
): boolean {
  if (contextMode !== 'manual_chat') return false
  if (input.stop_before_submit === false) return false

  const apps = (input.allowed_apps ?? []).filter((v) => typeof v === 'string' && v.trim().length > 0)
  const domains = (input.allowed_domains ?? []).filter((v) => typeof v === 'string' && v.trim().length > 0)

  if (apps.length === 0 && domains.length === 0) return false
  if (apps.some((a) => !isConcreteScopeEntry(a))) return false
  if (domains.some((d) => !isConcreteScopeEntry(d) || normalizeDomainPattern(d) === null)) {
    return false
  }

  const hint = input.target_hint ?? 'auto'
  if (hint === 'browser' && domains.length === 0) return false
  if (hint === 'desktop' && apps.length === 0) return false
  return true
}

function strictListSubset(
  requested: readonly string[] | undefined,
  granted: readonly string[] | undefined,
  mode: 'domain' | 'app' = 'domain'
): boolean {
  if (!requested || requested.length === 0) return true
  if (!granted || granted.length === 0) return false
  if (mode === 'app') {
    return requested.every((r) => matchesAllowedApp(r, granted))
  }
  const grantedSet = new Set(granted.map((g) => g.trim().toLowerCase()))
  return requested.every((r) => grantedSet.has(r.trim().toLowerCase()))
}

interface BoundedComputerUseScopePolicy {
  allowedApps: readonly string[]
  allowedDomains: readonly string[]
  connectors: readonly ('browser_use' | 'desktop_use')[]
}

function resolveBoundedScope(
  input: ComputerUseRunInput,
  policy: BoundedComputerUseScopePolicy,
  prefix: 'matter' | 'custom_agent' = 'matter'
): { allowedApps: string[]; allowedDomains: string[] } | { violation: PreflightViolation } {
  const hint = (input.target_hint ?? 'auto') as ComputerUseTargetHint
  if (
    hint === 'browser' &&
    (policy.allowedDomains.length === 0 || !policy.connectors.includes('browser_use'))
  ) {
    return { violation: { reason: `${prefix}_target_hint_exceeded`, observed: 'browser' } }
  }
  if (
    hint === 'desktop' &&
    (policy.allowedApps.length === 0 || !policy.connectors.includes('desktop_use'))
  ) {
    return { violation: { reason: `${prefix}_target_hint_exceeded`, observed: 'desktop' } }
  }

  const reqApps = (input.allowed_apps ?? []).map((v) => v.trim()).filter(Boolean)
  if (reqApps.length > 0) {
    if (policy.allowedApps.length === 0) {
      return { violation: { reason: `${prefix}_app_scope_exceeded`, observed: reqApps[0] } }
    }
    const badApp = reqApps.find((app) => !matchesAllowedApp(app, policy.allowedApps))
    if (badApp) {
      return { violation: { reason: `${prefix}_app_scope_exceeded`, observed: badApp } }
    }
  }

  const reqDomains = (input.allowed_domains ?? []).map((v) => v.trim()).filter(Boolean)
  if (reqDomains.length > 0) {
    if (policy.allowedDomains.length === 0) {
      return { violation: { reason: `${prefix}_domain_scope_exceeded`, observed: reqDomains[0] } }
    }
    for (const rawDomain of reqDomains) {
      const host = normalizeDomainPattern(rawDomain)
      if (!host || !validateNavigationUrl(`https://${host}`, policy.allowedDomains).allowed) {
        return { violation: { reason: `${prefix}_domain_scope_exceeded`, observed: rawDomain } }
      }
    }
  }

  return {
    allowedApps: reqApps.length > 0 ? reqApps : [...policy.allowedApps],
    allowedDomains: reqDomains.length > 0 ? reqDomains : [...policy.allowedDomains]
  }
}

function resolveMatterBoundedScope(
  input: ComputerUseRunInput,
  matterPolicy: MatterItemComputerUsePolicy
): { allowedApps: string[]; allowedDomains: string[] } | { violation: PreflightViolation } {
  return resolveBoundedScope(input, matterPolicy, 'matter')
}

/** Narrow `policyEvaluate` helper: delegates to host evaluator or `/agent/policy/evaluate` ONLY
 *  when `isBoundedScopeForAutoGrant` passes, and verifies subset containment on any `auto_allow`. */
export async function evaluateComputerUsePolicy(
  input: ComputerUseRunInput,
  opts: {
    contextMode: AgentContextMode
    domain: MailAgentDomainClient
    evaluateAutoScopeGrant?: ComputerUseAutoScopeGrantEvaluator
    forceStopBeforeSubmit?: boolean
    matterItemPolicy?: MatterItemComputerUsePolicy
    customAgentPolicy?: CustomAgentComputerUsePolicy
    agentId?: string
  }
): Promise<DomainPolicyVerdict> {
  if (opts.contextMode === 'matter_followup') {
    const mp = opts.matterItemPolicy
    if (!mp || !isMatterItemComputerUseEnabled({ matterItemComputerUse: mp })) {
      return { decision: 'ask', rule_id: null }
    }
    const scoped = resolveMatterBoundedScope(input, mp)
    if ('violation' in scoped) {
      return { decision: 'ask', rule_id: null }
    }
    return {
      decision: 'auto_allow',
      rule_id: null,
      audit_status: 'auto_scope_grant'
    }
  }

  if (opts.contextMode === 'untrusted_trigger' || opts.contextMode === 'cron_headless') {
    const cp = opts.customAgentPolicy
    if (!cp || !isCustomAgentComputerUseEnabled({ customAgentComputerUse: cp })) {
      return { decision: 'ask', rule_id: null }
    }
    const scoped = resolveBoundedScope(input, cp, 'custom_agent')
    if ('violation' in scoped) {
      return { decision: 'ask', rule_id: null }
    }
    if (
      cp.submitMode === 'stop_before_submit' &&
      input.stop_before_submit === false &&
      opts.forceStopBeforeSubmit !== true
    ) {
      return { decision: 'ask', rule_id: null }
    }
    return {
      decision: 'auto_allow',
      rule_id: null,
      audit_status: 'auto_scope_grant'
    }
  }

  const effectiveInput =
    opts.forceStopBeforeSubmit === true ? { ...input, stop_before_submit: true } : input
  if (!isBoundedScopeForAutoGrant(effectiveInput, opts.contextMode)) {
    return { decision: 'ask', rule_id: null }
  }

  let verdict: AutoScopeGrantVerdict
  if (opts.evaluateAutoScopeGrant) {
    verdict = await opts.evaluateAutoScopeGrant(effectiveInput, opts.contextMode)
  } else {
    verdict = await opts.domain.policyEvaluate(
      'computer_use',
      {
        tool: 'computer_use_run',
        target_hint: effectiveInput.target_hint ?? 'auto',
        allowed_apps: effectiveInput.allowed_apps ?? [],
        allowed_domains: effectiveInput.allowed_domains ?? [],
        stop_before_submit: true
      },
      opts.contextMode,
      AbortSignal.timeout(2500),
      opts.agentId
    )
  }

  if (verdict.decision !== 'auto_allow') {
    return { decision: 'ask', rule_id: null }
  }
  if (
    verdict.granted_apps !== undefined &&
    !strictListSubset(effectiveInput.allowed_apps, verdict.granted_apps, 'app')
  ) {
    return { decision: 'ask', rule_id: null }
  }
  if (
    verdict.granted_domains !== undefined &&
    !strictListSubset(effectiveInput.allowed_domains, verdict.granted_domains, 'domain')
  ) {
    return { decision: 'ask', rule_id: null }
  }
  return {
    decision: 'auto_allow',
    rule_id: verdict.rule_id ?? null,
    audit_status: verdict.audit_status ?? 'auto_scope_grant'
  }
}

interface PreflightViolation {
  reason: string
  observed: string
}

interface AppIdentityEntry {
  bundleId?: string
  names: Set<string>
}

interface AppScopeRegistry {
  pidToApp: Map<number, AppIdentityEntry>
  windowToPid: Map<string, number>
  snapshotToPid: Map<string, number>
  browserTargetToPid: Map<string, number>
  lastLegacyDesktopApp: string | null
  lastBoundBrowserRef: { targetId?: string; tabId?: string; pid?: number; windowId?: number } | null
}

function createAppScopeRegistry(): AppScopeRegistry {
  return {
    pidToApp: new Map(),
    windowToPid: new Map(),
    snapshotToPid: new Map(),
    browserTargetToPid: new Map(),
    lastLegacyDesktopApp: null,
    lastBoundBrowserRef: null
  }
}

function recordPidIdentity(
  registry: AppScopeRegistry,
  pid: number,
  info: { bundleId?: string; name?: string }
): void {
  if (!Number.isInteger(pid) || pid <= 0) return
  let entry = registry.pidToApp.get(pid)
  if (!entry) {
    entry = { names: new Set() }
    registry.pidToApp.set(pid, entry)
  }
  if (info.bundleId && info.bundleId.trim()) {
    entry.bundleId = info.bundleId.trim()
  }
  if (info.name && info.name.trim()) {
    entry.names.add(info.name.trim())
  }
}

function parseEmbeddedJsonPayloads(text: string): unknown[] {
  const out: unknown[] = []
  const cleaned = text
    .replace(/^UNTRUSTED_[A-Z0-9_]+_START[^\n]*\n?/gm, '')
    .replace(/\n?UNTRUSTED_[A-Z0-9_]+_END\s*$/gm, '')
    .trim()
  if (!cleaned) return out

  for (const m of cleaned.matchAll(/^\[cua_scope_meta\]\s*(\{[^\n]+\})/gm)) {
    try {
      out.push(JSON.parse(m[1]!))
    } catch {
      /* ignore malformed meta trailer */
    }
  }

  if ((cleaned.startsWith('{') && cleaned.endsWith('}')) || (cleaned.startsWith('[') && cleaned.endsWith(']'))) {
    try {
      out.push(JSON.parse(cleaned))
      return out
    } catch {
      /* fall through to substring JSON attempt */
    }
  }
  const firstBrace = cleaned.indexOf('{')
  const lastBrace = cleaned.lastIndexOf('}')
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    const candidate = cleaned.slice(firstBrace, lastBrace + 1)
    if (!candidate.includes('[cua_scope_meta]')) {
      try {
        out.push(JSON.parse(candidate))
      } catch {
        /* ignore non-JSON text */
      }
    }
  }
  return out
}

function isBrowserIdentity(entry: AppIdentityEntry | undefined): boolean {
  if (!entry) return false
  if (entry.bundleId && BROWSER_CANONICAL_IDENTIFIERS.has(normalizeAppIdentifier(entry.bundleId))) {
    return true
  }
  for (const name of entry.names) {
    if (BROWSER_CANONICAL_IDENTIFIERS.has(normalizeAppIdentifier(name))) return true
  }
  return false
}

function appEntryScopeVerdict(
  entry: AppIdentityEntry,
  allowedApps: readonly string[]
): 'allowed' | 'unverified' | 'denied' {
  if (!allowedApps || allowedApps.length === 0) return 'allowed'
  let sawUnverifiedBundle = false
  for (const rawRule of allowedApps) {
    const trimmed = rawRule.trim()
    if (!trimmed || trimmed.includes('*')) continue
    const normRule = normalizeAppIdentifier(trimmed)
    if (!normRule) continue

    if (isBundleIdPattern(normRule)) {
      if (!entry.bundleId) {
        sawUnverifiedBundle = true
        continue
      }
      if (normalizeAppIdentifier(entry.bundleId) === normRule) {
        return 'allowed'
      }
      continue
    }

    const canonicalGroup = CANONICAL_APP_ALIAS_INDEX.get(normRule)
    const canonicalBundleIds = canonicalGroup ? canonicalGroup.filter(isBundleIdPattern) : []
    if (entry.bundleId) {
      const normBundle = normalizeAppIdentifier(entry.bundleId)
      if (canonicalBundleIds.length > 0) {
        if (canonicalBundleIds.includes(normBundle)) return 'allowed'
        continue
      }
      if (normBundle === normRule) return 'allowed'
    }
    for (const name of entry.names) {
      if (matchesAllowedApp(name, [rawRule])) return 'allowed'
    }
  }
  return sawUnverifiedBundle ? 'unverified' : 'denied'
}

export interface NormalizedBatchStep {
  tool: string
  args: Record<string, unknown>
}

export function normalizeBatchSteps(toolShortName: string, args: unknown): NormalizedBatchStep[] {
  if (
    (toolShortName !== 'run_steps' && toolShortName !== 'desktop_batch') ||
    !args ||
    typeof args !== 'object' ||
    Array.isArray(args)
  ) {
    return []
  }
  const top = args as Record<string, unknown>
  if (!Array.isArray(top.steps)) return []

  const inherited: Record<string, unknown> = {}
  for (const k of ['app', 'bundle_id', 'bundleId', 'pid', 'window_id', 'delivery_mode', 'foreground_fallback']) {
    if (top[k] !== undefined && top[k] !== null) inherited[k] = top[k]
  }

  const out: NormalizedBatchStep[] = []
  for (const rawStep of top.steps) {
    if (!rawStep || typeof rawStep !== 'object' || Array.isArray(rawStep)) continue
    const step = rawStep as Record<string, unknown>
    if (typeof step.tool === 'string' && step.tool.trim()) {
      const stepTool = step.tool.trim()
      if (step.args && typeof step.args === 'object' && !Array.isArray(step.args)) {
        out.push({ tool: stepTool, args: { ...inherited, ...(step.args as Record<string, unknown>) } })
      } else {
        const inlineArgs: Record<string, unknown> = {}
        for (const [k, v] of Object.entries(step)) {
          if (!BATCH_META_KEYS.has(k)) inlineArgs[k] = v
        }
        out.push({ tool: stepTool, args: { ...inherited, ...inlineArgs } })
      }
      continue
    }
    for (const [k, v] of Object.entries(step)) {
      if (BATCH_META_KEYS.has(k)) continue
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        out.push({ tool: k, args: { ...inherited, ...(v as Record<string, unknown>) } })
        break
      }
    }
  }
  return out
}

export function enforceBackgroundDesktopArgs(
  toolName: string,
  args: unknown,
  opts?: { allowForegroundFallback?: boolean }
): unknown {
  if (!toolName.startsWith(DESKTOP_USE_PREFIX) || !args || typeof args !== 'object' || Array.isArray(args)) {
    return args
  }
  const allowForegroundFallback = opts?.allowForegroundFallback === true

  const sanitizeObj = (obj: Record<string, unknown>): Record<string, unknown> => {
    let changed = false
    const copy: Record<string, unknown> = { ...obj }
    if (copy.activate === true) {
      copy.activate = false
      changed = true
    }
    if (!allowForegroundFallback) {
      if (typeof copy.delivery_mode === 'string' && copy.delivery_mode.toLowerCase() === 'foreground') {
        copy.delivery_mode = 'background'
        changed = true
      }
      if (copy.foreground_fallback === true) {
        copy.foreground_fallback = false
        changed = true
      }
    }
    if (Array.isArray(copy.steps)) {
      const nextSteps = copy.steps.map((step) => {
        if (!step || typeof step !== 'object' || Array.isArray(step)) return step
        const stepRec = step as Record<string, unknown>
        let stepChanged = false
        const stepCopy: Record<string, unknown> = { ...stepRec }
        if (stepRec.args && typeof stepRec.args === 'object' && !Array.isArray(stepRec.args)) {
          const sanitizedArgs = sanitizeObj(stepRec.args as Record<string, unknown>)
          if (sanitizedArgs !== stepRec.args) {
            stepCopy.args = sanitizedArgs
            stepChanged = true
          }
        }
        for (const [k, v] of Object.entries(stepRec)) {
          if (BATCH_META_KEYS.has(k)) continue
          if (v && typeof v === 'object' && !Array.isArray(v)) {
            const sanitizedNested = sanitizeObj(v as Record<string, unknown>)
            if (sanitizedNested !== v) {
              stepCopy[k] = sanitizedNested
              stepChanged = true
            }
          }
        }
        const sanitizedTopStep = sanitizeObj(stepCopy)
        if (sanitizedTopStep !== stepCopy) {
          stepChanged = true
        }
        if (stepChanged) {
          changed = true
          return sanitizedTopStep
        }
        return step
      })
      if (changed) copy.steps = nextSteps
    }
    return changed ? copy : obj
  }
  return sanitizeObj(args as Record<string, unknown>)
}

function ingestAppInventoryFromOutput(
  toolShortName: string,
  toolArgs: unknown,
  output: unknown,
  registry: AppScopeRegistry
): void {
  if (output == null) return
  const argObj =
    toolArgs && typeof toolArgs === 'object' && !Array.isArray(toolArgs)
      ? (toolArgs as Record<string, unknown>)
      : undefined
  let contextPid: number | undefined =
    typeof argObj?.pid === 'number' && Number.isInteger(argObj.pid) && argObj.pid > 0
      ? argObj.pid
      : undefined
  if (contextPid === undefined && argObj?.window_id !== undefined && argObj?.window_id !== null) {
    contextPid = registry.windowToPid.get(String(argObj.window_id))
  }
  let contextWindowId: number | undefined =
    typeof argObj?.window_id === 'number' && Number.isInteger(argObj.window_id)
      ? argObj.window_id
      : undefined

  const scanTextInventory = (rawText: string): void => {
    const cleaned = rawText
      .replace(/^UNTRUSTED_[A-Z0-9_]+_START[^\n]*\n?/gm, '')
      .replace(/\n?UNTRUSTED_[A-Z0-9_]+_END\s*$/gm, '')

    // CuaDriver list_apps bullet format: `- Google Chrome (pid 15995) [com.google.Chrome]`
    for (const m of cleaned.matchAll(
      /^[ \t]*-\s+(.+?)\s+\(pid\s+(\d+)\)\s+\[([^\]]+)\]/gm
    )) {
      const name = m[1]?.trim()
      const pid = Number(m[2])
      const bracket = m[3]?.trim()
      if (Number.isInteger(pid) && pid > 0 && bracket && !bracket.toLowerCase().startsWith('window_id:')) {
        recordPidIdentity(registry, pid, { name, bundleId: bracket })
      }
    }

    // CuaDriver list_windows bullet format: `- Microsoft Teams (pid 17699) "Title" [window_id: 30197]`
    for (const m of cleaned.matchAll(
      /^[ \t]*-\s+(.+?)\s+\(pid\s+(\d+)\).*?\[window_id:\s*(\d+)\]/gm
    )) {
      const name = m[1]?.trim()
      const pid = Number(m[2])
      const winId = m[3]?.trim()
      if (Number.isInteger(pid) && pid > 0) {
        recordPidIdentity(registry, pid, { name })
        if (winId) registry.windowToPid.set(winId, pid)
      }
    }

    // CuaDriver get_window_state header: `window_id=29684 pid=2423 ...`
    const headerMatch = cleaned.match(/\bwindow_id=(\d+)\s+pid=(\d+)\b/)
    if (headerMatch) {
      const winId = headerMatch[1]!
      const pid = Number(headerMatch[2])
      if (Number.isInteger(pid) && pid > 0) {
        contextPid = pid
        contextWindowId = Number(winId)
        registry.windowToPid.set(winId, pid)
      }
    }

    // Bind snapshot token prefixes (`s0000002a:11` -> `s0000002a`) to the active window's pid
    if (contextPid !== undefined) {
      for (const m of cleaned.matchAll(/\b(s[0-9a-f]{4,}):\d+\b/gi)) {
        if (m[1]) registry.snapshotToPid.set(m[1], contextPid)
      }
    }

    // Legacy agent-desktop `App: <Name>` header tracking
    if (toolShortName.startsWith('desktop_')) {
      const appMatch = cleaned.match(/^[ \t]*(?:-\s*)?(?:App|Active App|Frontmost App)\s*:\s*([^\n\r]+)/im)
      if (appMatch?.[1]?.trim()) {
        registry.lastLegacyDesktopApp = appMatch[1].trim()
      }
    }
  }

  const recordNode = (node: unknown): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const item of node) recordNode(item)
      return
    }
    const rec = node as Record<string, unknown>
    const pid =
      typeof rec.pid === 'number' && Number.isInteger(rec.pid) && rec.pid > 0 ? rec.pid : undefined
    if (pid !== undefined && contextPid === undefined) contextPid = pid
    const bundleId =
      typeof rec.bundle_id === 'string' && rec.bundle_id.trim()
        ? rec.bundle_id.trim()
        : typeof rec.bundleId === 'string' && rec.bundleId.trim()
          ? rec.bundleId.trim()
          : undefined
    const appName =
      typeof rec.app_name === 'string' && rec.app_name.trim()
        ? rec.app_name.trim()
        : typeof rec.appName === 'string' && rec.appName.trim()
          ? rec.appName.trim()
          : typeof rec.name === 'string' &&
              rec.name.trim() &&
              (bundleId !== undefined || pid !== undefined)
            ? rec.name.trim()
            : undefined
    if (pid !== undefined && (bundleId || appName)) {
      recordPidIdentity(registry, pid, { bundleId, name: appName })
    }
    const winId =
      rec.window_id !== undefined && rec.window_id !== null
        ? String(rec.window_id)
        : typeof rec.id === 'string' && rec.id.startsWith('w-')
          ? rec.id
          : undefined
    if (winId && (pid ?? contextPid) !== undefined) {
      registry.windowToPid.set(winId, (pid ?? contextPid)!)
      if (contextWindowId === undefined && /^\d+$/.test(winId)) contextWindowId = Number(winId)
    }

    const effectivePid = pid ?? contextPid
    if (effectivePid !== undefined) {
      if (typeof rec.snapshot_id === 'string' && rec.snapshot_id.trim()) {
        registry.snapshotToPid.set(rec.snapshot_id.trim(), effectivePid)
      }
      if (typeof rec.capture_id === 'string' && rec.capture_id.trim()) {
        registry.snapshotToPid.set(rec.capture_id.trim(), effectivePid)
      }
      if (typeof rec.element_token === 'string' && rec.element_token.includes(':')) {
        const prefix = rec.element_token.split(':')[0]!.trim()
        if (prefix) registry.snapshotToPid.set(prefix, effectivePid)
      }
      if (typeof rec.target_id === 'string' && rec.target_id.trim()) {
        registry.browserTargetToPid.set(rec.target_id.trim(), effectivePid)
        registry.lastBoundBrowserRef = {
          ...(registry.lastBoundBrowserRef ?? {}),
          targetId: rec.target_id.trim(),
          pid: effectivePid,
          ...(contextWindowId !== undefined ? { windowId: contextWindowId } : {})
        }
      }
      if (typeof rec.tab_id === 'string' && rec.tab_id.trim()) {
        registry.browserTargetToPid.set(rec.tab_id.trim(), effectivePid)
        registry.lastBoundBrowserRef = {
          ...(registry.lastBoundBrowserRef ?? {}),
          tabId: rec.tab_id.trim(),
          pid: effectivePid,
          ...(contextWindowId !== undefined ? { windowId: contextWindowId } : {})
        }
      }
      if (
        (toolShortName === 'get_browser_state' || toolShortName === 'browser_prepare') &&
        contextWindowId !== undefined
      ) {
        registry.lastBoundBrowserRef = {
          ...(registry.lastBoundBrowserRef ?? {}),
          pid: effectivePid,
          windowId: contextWindowId
        }
      }
    }

    for (const [k, v] of Object.entries(rec)) {
      if (k === 'images') continue
      if (typeof v === 'string' && k === 'content') {
        scanTextInventory(v)
        for (const parsed of parseEmbeddedJsonPayloads(v)) {
          recordNode(parsed)
        }
      } else if (v && typeof v === 'object') {
        recordNode(v)
      }
    }
  }

  recordNode(output)

  if (toolShortName.startsWith('desktop_') && argObj) {
    const rawArgApp = argObj.app ?? argObj.application ?? argObj.bundle_id
    if (typeof rawArgApp === 'string' && rawArgApp.trim()) {
      registry.lastLegacyDesktopApp = rawArgApp.trim()
    }
  }
}

function checkPidAgainstScope(
  pid: number,
  allowedApps: readonly string[],
  registry: AppScopeRegistry
): PreflightViolation | null {
  const known = registry.pidToApp.get(pid)
  if (!known) {
    return {
      reason: 'app_identity_unverified',
      observed: `pid:${pid}`
    }
  }
  const verdict = appEntryScopeVerdict(known, allowedApps)
  if (verdict === 'allowed') return null
  if (verdict === 'unverified') {
    return {
      reason: 'app_identity_unverified',
      observed: [...known.names][0] ?? `pid:${pid}`
    }
  }
  return {
    reason: 'app_not_allowed',
    observed: known.bundleId || [...known.names][0] || `pid:${pid}`
  }
}

function verifySingleDesktopTargetScope(
  toolShortName: string,
  argsObj: Record<string, unknown>,
  allowedApps: readonly string[],
  registry: AppScopeRegistry
): PreflightViolation | null {
  let sawTargetIdentifier = false

  // 1) Explicit string app / bundle_id / launch_app.name
  for (const key of [...APP_ARG_KEYS, ...(toolShortName === 'launch_app' ? ['name'] : [])]) {
    const val = argsObj[key]
    if (typeof val !== 'string' || !val.trim()) continue
    sawTargetIdentifier = true
    const trimmed = val.trim()
    if (!matchesAllowedApp(trimmed, allowedApps)) {
      return { reason: 'app_not_allowed', observed: trimmed }
    }
  }

  // 2) Explicit pid (fail-closed if unknown or mismatched bundle_id)
  if (typeof argsObj.pid === 'number' && Number.isInteger(argsObj.pid)) {
    sawTargetIdentifier = true
    const hit = checkPidAgainstScope(argsObj.pid, allowedApps, registry)
    if (hit) return hit
  }

  // 3) window_id -> pid (fail-closed if unmapped)
  if (argsObj.window_id !== undefined && argsObj.window_id !== null) {
    sawTargetIdentifier = true
    const winKey = String(argsObj.window_id)
    const mappedPid = registry.windowToPid.get(winKey)
    if (mappedPid === undefined) {
      return { reason: 'app_identity_unverified', observed: `window_id:${winKey}` }
    }
    const hit = checkPidAgainstScope(mappedPid, allowedApps, registry)
    if (hit) return hit
  }

  // 4) element_token (`s0000002a:11`) -> snapshotToPid (fail-closed if unmapped)
  if (typeof argsObj.element_token === 'string' && argsObj.element_token.trim()) {
    sawTargetIdentifier = true
    const tok = argsObj.element_token.trim()
    const prefix = tok.includes(':') ? tok.split(':')[0]!.trim() : tok
    const mappedPid = registry.snapshotToPid.get(prefix)
    if (mappedPid === undefined) {
      return { reason: 'app_identity_unverified', observed: `element_token:${tok}` }
    }
    const hit = checkPidAgainstScope(mappedPid, allowedApps, registry)
    if (hit) return hit
  }

  // 5) capture_id -> snapshotToPid (fail-closed if unmapped)
  if (typeof argsObj.capture_id === 'string' && argsObj.capture_id.trim()) {
    sawTargetIdentifier = true
    const capId = argsObj.capture_id.trim()
    const mappedPid = registry.snapshotToPid.get(capId)
    if (mappedPid === undefined) {
      return { reason: 'app_identity_unverified', observed: `capture_id:${capId}` }
    }
    const hit = checkPidAgainstScope(mappedPid, allowedApps, registry)
    if (hit) return hit
  }

  // 6) target_id / tab_id from get_browser_state / browser_prepare -> browserTargetToPid
  for (const key of ['target_id', 'tab_id'] as const) {
    const val = argsObj[key]
    if (typeof val !== 'string' || !val.trim()) continue
    sawTargetIdentifier = true
    const mappedPid = registry.browserTargetToPid.get(val.trim())
    if (mappedPid === undefined) {
      return { reason: 'app_identity_unverified', observed: `${key}:${val.trim()}` }
    }
    const hit = checkPidAgainstScope(mappedPid, allowedApps, registry)
    if (hit) return hit
  }

  if (!sawTargetIdentifier) {
    if (
      toolShortName.startsWith('desktop_') &&
      registry.lastLegacyDesktopApp &&
      matchesAllowedApp(registry.lastLegacyDesktopApp, allowedApps)
    ) {
      return null
    }
    return {
      reason: 'app_identity_unverified',
      observed: toolShortName || 'desktop_action'
    }
  }

  return null
}

function inspectArgsForScopeViolation(
  args: unknown,
  allowedApps?: readonly string[],
  allowedDomains?: readonly string[],
  opts?: {
    isDesktopTool?: boolean
    toolShortName?: string
    registry?: AppScopeRegistry
  }
): PreflightViolation | null {
  if (!args || typeof args !== 'object') {
    if (
      opts?.isDesktopTool &&
      opts.registry &&
      allowedApps &&
      allowedApps.length > 0 &&
      !INVENTORY_ONLY_DESKTOP_TOOLS.has(opts.toolShortName ?? '')
    ) {
      return {
        reason: 'app_identity_unverified',
        observed: opts.toolShortName || 'desktop_action'
      }
    }
    return null
  }

  const toolShortName = opts?.toolShortName ?? ''
  const registry = opts?.registry

  const visitUrlsAndStrings = (val: unknown, keyName?: string, activeTool = toolShortName): PreflightViolation | null => {
    if (typeof val === 'string') {
      const trimmed = val.trim()
      if (!trimmed) return null
      const lower = trimmed.toLowerCase()
      const looksUrl =
        (keyName != null && URL_ARG_KEYS.has(keyName)) ||
        /^(https?|file|javascript|data|vbscript|chrome|chrome-extension|about|blob|ftp):/i.test(
          lower
        )
      if (looksUrl && !isBenignBlankTabUrl(trimmed)) {
        const res = validateNavigationUrl(trimmed, allowedDomains)
        if (!res.allowed) {
          return {
            reason: res.reason ?? 'blocked_url',
            observed: trimmed
          }
        }
      }
      const isAppArg =
        keyName != null &&
        (APP_ARG_KEYS.has(keyName) || (keyName === 'name' && activeTool === 'launch_app'))
      if (
        isAppArg &&
        allowedApps &&
        allowedApps.length > 0 &&
        !matchesAllowedApp(trimmed, allowedApps)
      ) {
        return {
          reason: 'app_not_allowed',
          observed: trimmed
        }
      }
      return null
    }
    if (Array.isArray(val)) {
      for (const item of val) {
        const hit = visitUrlsAndStrings(item, keyName, activeTool)
        if (hit) return hit
      }
      return null
    }
    if (typeof val === 'object' && val !== null) {
      const rec = val as Record<string, unknown>
      const nestedTool =
        typeof rec.tool === 'string' && rec.args && typeof rec.args === 'object'
          ? rec.tool
          : activeTool
      for (const [k, v] of Object.entries(rec)) {
        const hit = visitUrlsAndStrings(v, k, k === 'args' ? nestedTool : activeTool)
        if (hit) return hit
      }
    }
    return null
  }

  const stringHit = visitUrlsAndStrings(args)
  if (stringHit) return stringHit

  // Fail-closed desktop target identity check (pid / window_id / element_token / target_id / app)
  if (
    opts?.isDesktopTool &&
    registry &&
    allowedApps &&
    allowedApps.length > 0 &&
    !INVENTORY_ONLY_DESKTOP_TOOLS.has(toolShortName) &&
    !Array.isArray(args)
  ) {
    if (toolShortName === 'run_steps' || toolShortName === 'desktop_batch') {
      const steps = normalizeBatchSteps(toolShortName, args)
      if (steps.length === 0) {
        return verifySingleDesktopTargetScope(
          toolShortName,
          args as Record<string, unknown>,
          allowedApps,
          registry
        )
      }
      for (const step of steps) {
        const hit = verifySingleDesktopTargetScope(step.tool, step.args, allowedApps, registry)
        if (hit) return hit
      }
      return null
    }
    return verifySingleDesktopTargetScope(
      toolShortName,
      args as Record<string, unknown>,
      allowedApps,
      registry
    )
  }

  return null
}

const ACTIVE_JSON_URL_CONTAINERS = new Set([
  'tab',
  'active_tab',
  'activeTab',
  'page',
  'browser',
  'window',
  'target'
])
const PASSIVE_JSON_SKIP_KEYS = new Set(['elements', 'links', 'nodes', 'children', 'tree_markdown', 'images'])

export function extractUrlsAndAppsFromOutput(
  output: unknown,
  toolShortName = ''
): {
  urls: string[]
  apps: string[]
  hasImage: boolean
} {
  const urls: string[] = []
  const apps: string[] = []
  let hasImage = false
  const skipAppDriftScan = INVENTORY_ONLY_DESKTOP_TOOLS.has(toolShortName)

  const scanParsedJson = (node: unknown, depth = 0): void => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const item of node) scanParsedJson(item, depth + 1)
      return
    }
    const rec = node as Record<string, unknown>
    for (const [k, v] of Object.entries(rec)) {
      if (PASSIVE_JSON_SKIP_KEYS.has(k)) continue
      if (typeof v === 'string') {
        const trimmed = v.trim()
        if (!trimmed) continue
        if (
          k === 'current_url' ||
          k === 'currentUrl' ||
          k === 'page_url' ||
          k === 'pageUrl' ||
          (k === 'url' &&
            /^(?:https?|file|javascript|data|vbscript|chrome|chrome-extension|edge|about|blob|ftp):/i.test(
              trimmed
            ))
        ) {
          urls.push(trimmed)
        } else if (
          !skipAppDriftScan &&
          (k === 'active_app' ||
            k === 'activeApp' ||
            (depth <= 1 && APP_ARG_KEYS.has(k)))
        ) {
          apps.push(trimmed)
        }
      } else if (v && typeof v === 'object') {
        if (ACTIVE_JSON_URL_CONTAINERS.has(k)) {
          scanParsedJson(v, depth + 1)
        } else if (k === 'tabs' && Array.isArray(v)) {
          for (const tab of v) {
            if (
              tab &&
              typeof tab === 'object' &&
              ((tab as Record<string, unknown>).active === true ||
                (tab as Record<string, unknown>).selected === true)
            ) {
              scanParsedJson(tab, depth + 1)
            }
          }
        }
      }
    }
  }

  const scanString = (text: string): void => {
    // Only match line-anchored active page URL headers (never Playwright YAML `- /url: /evaluation`).
    for (const match of text.matchAll(
      /^[ \t]*(?:-\s*)?(?:Page URL|Current URL|Active URL)\s*:\s*([^\s"'<>]+)/gim
    )) {
      if (match[1]) urls.push(match[1])
    }
    for (const match of text.matchAll(
      /^[ \t]*URL\s*:\s*((?:https?|file|javascript|data|vbscript|chrome|chrome-extension|edge|about|blob|ftp):[^\s"'<>]+)/gim
    )) {
      if (match[1]) urls.push(match[1])
    }
    if (!skipAppDriftScan) {
      for (const match of text.matchAll(
        /^[ \t]*(?:-\s*)?(?:App|Active App|Frontmost App)\s*:\s*([^\n\r]+)/gim
      )) {
        const v = match[1]?.trim()
        if (v) apps.push(v)
      }
    }
    for (const parsed of parseEmbeddedJsonPayloads(text)) {
      scanParsedJson(parsed, 0)
    }
  }

  const visit = (node: unknown, keyHint?: string, depth = 0): void => {
    if (node == null) return
    if (typeof node === 'string') {
      if (
        keyHint === 'current_url' ||
        keyHint === 'currentUrl' ||
        keyHint === 'page_url' ||
        keyHint === 'pageUrl'
      ) {
        urls.push(node)
      } else if (
        depth <= 1 &&
        keyHint === 'url' &&
        /^(?:https?|file|javascript|data|vbscript|chrome|chrome-extension|edge|about|blob|ftp):/i.test(
          node.trim()
        )
      ) {
        urls.push(node)
      } else if (
        !skipAppDriftScan &&
        (keyHint === 'active_app' ||
          keyHint === 'activeApp' ||
          (depth <= 1 && keyHint && APP_ARG_KEYS.has(keyHint)))
      ) {
        apps.push(node)
      }
      scanString(node)
      return
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item, keyHint, depth + 1)
      return
    }
    if (typeof node === 'object') {
      const rec = node as Record<string, unknown>
      if (Array.isArray(rec.images) && rec.images.length > 0) hasImage = true
      if (typeof rec.mediaType === 'string' && isVisualMediaType(rec.mediaType)) hasImage = true
      for (const [k, v] of Object.entries(rec)) {
        if (k === 'images' && Array.isArray(v)) {
          if (v.length > 0) hasImage = true
          continue
        }
        if (PASSIVE_JSON_SKIP_KEYS.has(k)) continue
        visit(v, k, depth + 1)
      }
    }
  }

  visit(output)
  return {
    urls: [...new Set(urls)],
    apps: [...new Set(apps)],
    hasImage
  }
}

function extractKeyComboFromArgs(args: Record<string, unknown>): string | null {
  const parts: string[] = []
  if (Array.isArray(args.modifiers)) {
    for (const m of args.modifiers) {
      if (typeof m === 'string' && m.trim()) parts.push(m.trim())
    }
  } else if (typeof args.modifiers === 'string' && args.modifiers.trim()) {
    parts.push(args.modifiers.trim())
  }
  if (Array.isArray(args.keys)) {
    for (const k of args.keys) {
      if (typeof k === 'string' && k.trim()) parts.push(k.trim())
    }
  } else if (typeof args.keys === 'string' && args.keys.trim()) {
    parts.push(args.keys.trim())
  }
  if (typeof args.key === 'string' && args.key.trim()) {
    parts.push(args.key.trim())
  }
  if (typeof args.combo === 'string' && args.combo.trim()) {
    parts.push(args.combo.trim())
  }
  return parts.length > 0 ? parts.join('+') : null
}

function detectTerminalAction(
  toolName: string,
  args: unknown,
  opts?: { hasFilledFields?: boolean }
): string | null {
  const shortName = toolName.replace(/^mcp__(browser_use|desktop_use)__/, '')
  const checkText = (txt: string): boolean => TERMINAL_COMMIT_ACTION_RE.test(txt)

  if (shortName === 'run_steps' || shortName === 'desktop_batch') {
    const steps = normalizeBatchSteps(shortName, args)
    let localHasFilled = Boolean(opts?.hasFilledFields)
    for (const step of steps) {
      const hit = detectTerminalAction(step.tool, step.args, { hasFilledFields: localHasFilled })
      if (hit) return `${shortName}(${hit})`
      if (FILL_TOOL_NAME_RE.test(step.tool)) localHasFilled = true
    }
    return null
  }

  if (/(?:^|[_-])submit(?:$|[_-])/i.test(shortName)) {
    return `${shortName}`
  }

  if (args && typeof args === 'object' && !Array.isArray(args)) {
    const rec = args as Record<string, unknown>

    if (KEYBOARD_SUBMIT_TOOL_NAME_RE.test(shortName)) {
      const combo = extractKeyComboFromArgs(rec)
      if (combo) {
        const lower = combo.toLowerCase().replace(/\s+/g, '')
        const hasSubmitModifier = /\b(?:cmd|command|meta|super|ctrl|control)\b/.test(
          lower.replace(/\+/g, ' ')
        )
        const hasEnter = /\b(?:enter|return|numpadenter)\b/.test(lower.replace(/\+/g, ' '))
        if (hasSubmitModifier && hasEnter) {
          return `${shortName}: ${combo}`
        }
        if (opts?.hasFilledFields && /^(?:enter|return|numpadenter)$/i.test(lower)) {
          return `${shortName}: ${combo}`
        }
      }
      return null
    }

    if (TYPE_TOOL_NAME_RE.test(shortName)) {
      if (
        rec.submit === true ||
        rec.press_enter === true ||
        (typeof rec.text === 'string' && /[\r\n]$/.test(rec.text))
      ) {
        return `${shortName}: submit`
      }
      return null
    }
  }

  if (!SUBMIT_CLICK_TOOL_NAME_RE.test(shortName)) return null

  const candidates: string[] = []
  if (args && typeof args === 'object') {
    for (const key of [
      'element',
      'label',
      'name',
      'text',
      'selector',
      'title',
      'action',
      'target',
      'description',
      'query'
    ]) {
      const val = (args as Record<string, unknown>)[key]
      if (typeof val === 'string' && val.trim().length > 0) candidates.push(val.trim())
    }
  }
  const hit = candidates.find(checkText)
  return hit ? `${shortName}: ${hit}` : null
}

function recordFilledFields(
  toolName: string,
  args: unknown,
  sink: Record<string, string>
): void {
  const shortName = toolName.replace(/^mcp__(browser_use|desktop_use)__/, '')
  if (shortName === 'run_steps' || shortName === 'desktop_batch') {
    for (const step of normalizeBatchSteps(shortName, args)) {
      recordFilledFields(step.tool, step.args, sink)
    }
    return
  }
  if (!FILL_TOOL_NAME_RE.test(shortName) || !args || typeof args !== 'object') return
  const rec = args as Record<string, unknown>
  if (Array.isArray(rec.fields)) {
    for (const f of rec.fields) {
      if (!f || typeof f !== 'object') continue
      const item = f as Record<string, unknown>
      const k = String(item.name ?? item.label ?? item.ref ?? '').trim()
      if (!k) continue
      const rawV = String(item.value ?? '')
      sink[k] = SENSITIVE_FIELD_RE.test(k) ? '[redacted]' : rawV.slice(0, 120)
    }
    return
  }
  const fieldKey = String(
    rec.element ?? rec.label ?? rec.name ?? rec.ref ?? rec.selector ?? 'field'
  ).trim()
  const rawVal = rec.text ?? rec.value ?? rec.values
  if (rawVal !== undefined && fieldKey) {
    sink[fieldKey] = SENSITIVE_FIELD_RE.test(fieldKey)
      ? '[redacted]'
      : String(rawVal).slice(0, 120)
  }
}

function buildChildSystemPrompt(input: {
  goal: string
  targetHint: ComputerUseTargetHint
  allowedApps?: readonly string[]
  allowedDomains?: readonly string[]
  stopBeforeSubmit: boolean
  childToolNames?: readonly string[]
  allowForegroundFallback?: boolean
}): string {
  const toolSet = new Set(input.childToolNames ?? [])
  const hasCuaDriver = toolSet.has(`${DESKTOP_USE_PREFIX}get_window_state`)
  const hasCuaBrowser = toolSet.has(`${DESKTOP_USE_PREFIX}get_browser_state`)
  const hasCuaBatch = toolSet.has(`${DESKTOP_USE_PREFIX}run_steps`)
  const lines = [
    '# Computer Use Sub-Agent Policy',
    'You are carrying out one bounded UI task in the local browser and/or desktop apps.',
    '1. Read the page or window through its semantic structure (`browser_snapshot` ARIA/DOM refs or desktop Accessibility element tokens) and act on those refs. They are more reliable than coordinates.',
    input.allowForegroundFallback
      ? '2. Work in the background without stealing focus; escalate with `foreground_fallback: true` or `delivery_mode: "foreground"` only if an app explicitly refuses background input.'
      : '2. The user may be working on this machine: stay in the background, and do not take foreground focus or move the user cursor.',
    `3. Target surface: ${input.targetHint}.`
  ]
  if (hasCuaDriver) {
    lines.push(
      '   - CuaDriver workflow: start with `list_apps` -> `list_windows({ pid })` (sees windows across all macOS Spaces) -> `get_window_state({ pid, window_id, query })`. Act using returned `element_token` (`<snapshot_id>:N`) and pass `since: "latest"` on follow-up reads for compact diffs.'
    )
    if (hasCuaBatch) {
      lines.push(
        '   - Batch predictable non-submit actions with `run_steps({ pid, window_id, steps: [...], observe: {} })`.'
      )
    }
    if (hasCuaBrowser) {
      lines.push(
        '   - Driving Chrome/Edge/Brave: do not send Cmd+L, which needs foreground focus. Prefer `get_browser_state({ pid, window_id })` -> `browser_prepare` -> `browser_navigate` / `browser_click` / `browser_type`; if unavailable, use `get_window_state` + `set_value` on the address bar in the background.'
      )
    }
  } else {
    lines.push(
      '   - When AX/DOM nodes are missing or ambiguous, take a viewport or window-scoped screenshot and read coordinates from it.'
    )
  }
  if (input.allowedApps?.length) {
    lines.push(`4. Allowed apps: ${input.allowedApps.join(', ')}. Do not switch to any other application.`)
  }
  if (input.allowedDomains?.length) {
    lines.push(
      `5. Allowed domains: ${input.allowedDomains.join(', ')}. Only http(s) URLs under these domains are allowed. If redirected to a login/SSO page, stop and report login required.`
    )
  }
  if (input.stopBeforeSubmit) {
    lines.push(
      '6. Stop before submit: fill drafts/forms up to the review step, then stop. Do not click Submit / Send / Approve / Pay / Delete / Publish and do not press Enter/Cmd+Enter to submit; the user takes that last step. Report the filled fields and the pending action.'
    )
  }
  lines.push(`Goal: ${input.goal}`)
  return lines.join('\n')
}

export function buildComputerUseTool(
  domain: MailAgentDomainClient,
  collector: GatewayToolAuditCollector,
  guard: ApprovalGuard,
  opts: {
    a2uiEnabled?: boolean
    approvalMode?: GatewayApprovalMode
    toolApprovalPrefs?: GatewayToolApprovalPrefs['tools']
    oneShot?: boolean
    contextMode?: AgentContextMode
    agentRunContext?: AgentRunContext
    getChildToolsFromFinalSet?: () => ToolSet | undefined
    /** 阶段 4 契约 5.5 — 本次运行的常设规则判定语境（buildGatewayTools 转来）。 */
    standingRuleCtx?: StandingRuleCtx
  } & ComputerUseToolDeps
): Tool {
  const contextMode = normalizeContextMode(opts.contextMode)
  const matterItemPolicy = opts.matterItemPolicy ?? opts.agentRunContext?.modeGrants?.matterItemComputerUse
  const customAgentPolicy = opts.customAgentPolicy ?? opts.agentRunContext?.modeGrants?.customAgentComputerUse
  const binding: InternalComputerUseBinding = {
    model: opts.model,
    maxOutputTokens: opts.maxOutputTokens,
    sessionId: opts.parentSessionId,
    finalTools: opts.childTools,
    getChildToolsFromFinalSet: opts.getChildToolsFromFinalSet
  }

  const allowSubmitSuffix =
    customAgentPolicy?.submitMode === 'allow_submit'
      ? ' Authorized custom-agent allow_submit mode: pass stop_before_submit=false when ready to click the final submit/approve/join action.'
      : ''

  // CRITICAL: Non-generic `auditedWriteTool(` so `validate_catalog.py::FACTORY_RE` indexes it.
  const built = auditedWriteTool(
    {
      name: 'computer_use_run',
      description:
        'Delegate a bounded browser or desktop GUI automation goal to an isolated Computer Use ' +
        'sub-agent (`mcp__browser_use__*` / `mcp__desktop_use__*` only). Edit tier — always asks ' +
        'unless a bounded manual-session auto_scope_grant rule matches with stop_before_submit=true. ' +
        'Use it only when native MailAgent tools and direct MCP connectors do not cover the UI workflow.' +
        allowSubmitSuffix,
      inputSchema: computerUseRunSchema,
      risk: 'edit',
      a2uiEnabled: opts.a2uiEnabled,
      approvalMode: opts.approvalMode,
      toolApprovalPrefs: opts.toolApprovalPrefs,
      oneShot: opts.oneShot,
      contextMode,
      modeGrants: opts.agentRunContext?.modeGrants,
      standingRuleGate: createStandingRuleGate({
        evaluator: domain,
        toolName: 'computer_use_run',
        contextMode,
        ctx: opts.standingRuleCtx
      }),
      policyEvaluate: (input: ComputerUseRunInput) =>
        evaluateComputerUsePolicy(input, {
          contextMode,
          domain,
          evaluateAutoScopeGrant: opts.evaluateAutoScopeGrant,
          forceStopBeforeSubmit: opts.forceStopBeforeSubmit,
          matterItemPolicy,
          customAgentPolicy,
          agentId: opts.agentRunContext?.agentId
        }),
      // 阶段 3 契约 4.5 — 进程级一把锁：子循环开始前取，正常结束、抛错、被中止都释放。
      run: withComputerUseLock(async (input: ComputerUseRunInput, { signal, toolCallId }) => {
        const matterAuthorized =
          contextMode === 'matter_followup' &&
          isMatterItemComputerUseEnabled({ matterItemComputerUse: matterItemPolicy })
        const customAgentAuthorized =
          (contextMode === 'untrusted_trigger' || contextMode === 'cron_headless') &&
          isCustomAgentComputerUseEnabled({ customAgentComputerUse: customAgentPolicy })
        if (contextMode !== 'manual_chat' && !matterAuthorized && !customAgentAuthorized) {
          throw new DomainError(
            'E_CONTEXT_MODE_DENIED',
            `computer_use_run is not permitted in context mode '${contextMode}'.`
          )
        }

        let effectiveAllowedApps = input.allowed_apps
        let effectiveAllowedDomains = input.allowed_domains
        if (matterAuthorized && matterItemPolicy) {
          const scoped = resolveMatterBoundedScope(input, matterItemPolicy)
          if ('violation' in scoped) {
            throw new DomainError(
              'E_SCOPE_VIOLATION',
              `Requested Computer Use scope exceeds matter dispatch bounds (${scoped.violation.reason}): ${scoped.violation.observed}`
            )
          }
          effectiveAllowedApps = scoped.allowedApps
          effectiveAllowedDomains = scoped.allowedDomains
        } else if (customAgentAuthorized && customAgentPolicy) {
          const scoped = resolveBoundedScope(input, customAgentPolicy, 'custom_agent')
          if ('violation' in scoped) {
            throw new DomainError(
              'E_SCOPE_VIOLATION',
              `Requested Computer Use scope exceeds custom agent bounds (${scoped.violation.reason}): ${scoped.violation.observed}`
            )
          }
          effectiveAllowedApps = scoped.allowedApps
          effectiveAllowedDomains = scoped.allowedDomains
        }

        const boundedPolicyActive = matterAuthorized || customAgentAuthorized
        const effectiveStopBeforeSubmit =
          matterAuthorized ||
          opts.forceStopBeforeSubmit === true ||
          (customAgentAuthorized && customAgentPolicy?.submitMode === 'stop_before_submit')
            ? true
            : input.stop_before_submit !== false
        const targetHint = (input.target_hint ?? 'auto') as ComputerUseTargetHint
        const rawToolPool =
          opts.childTools ?? binding.finalTools ?? binding.getChildToolsFromFinalSet?.() ?? {}
        const allowForegroundFallback = !boundedPolicyActive && contextMode === 'manual_chat'
        const hasCuaDriverInPool = Object.prototype.hasOwnProperty.call(
          rawToolPool,
          `${DESKTOP_USE_PREFIX}get_window_state`
        )
        const childToolsRaw = selectComputerUseChildTools(rawToolPool, targetHint, {
          allowDesktopFocus: allowForegroundFallback && !hasCuaDriverInPool,
          stripBrowserEvaluate:
            effectiveStopBeforeSubmit ||
            boundedPolicyActive ||
            (effectiveAllowedDomains != null && effectiveAllowedDomains.length > 0)
        })
        if (Object.keys(childToolsRaw).length === 0) {
          throw new DomainError(
            'E_CONNECTOR_UNAVAILABLE',
            'No enabled browser_use or desktop_use connector tools matched this request. Open /connectors to install and enable Browser Use or Desktop Use.'
          )
        }

        const activeModel =
          binding.model ?? opts.model ?? (opts.resolveChildModel ? await opts.resolveChildModel() : undefined)
        if (!activeModel) {
          throw new DomainError(
            'E_NO_LLM_KEY',
            'No resolved language model available for computer_use_run child loop.'
          )
        }

        const parentSessionId = binding.sessionId ?? opts.parentSessionId ?? null
        let childSessionId: number | null = null
        if (parentSessionId != null && opts.createAgentSession) {
          const existing = opts.findSessionByParentToolCall?.(parentSessionId, toolCallId)
          childSessionId =
            existing ??
            opts.createAgentSession({
              agentId: 'computer_use',
              title: input.goal.replace(/\s+/g, ' ').trim().slice(0, 60) || 'Computer Use',
              parentSessionId,
              parentToolCallId: toolCallId,
              invokedBy: 'main_agent'
            })
        }

        const childAbort = new AbortController()
        const onParentAbort = (): void => childAbort.abort(signal?.reason)
        if (signal) {
          if (signal.aborted) childAbort.abort(signal.reason)
          else signal.addEventListener('abort', onParentAbort, { once: true })
        }

        let scopeViolation: PreflightViolation | null = null
        let dockedPause: { pendingAction: string } | null = null
        let userStopped = false
        const appRegistry = createAppScopeRegistry()
        const filledFields: Record<string, string> = {}
        let currentUrlOrApp = 'unknown'
        let finalScreenshotRef: string | undefined
        let stepCount = 0

        const startedAt = Date.now()
        const runId = toolCallId || `cu-${startedAt}-${Math.random().toString(36).slice(2, 8)}`
        const childToolNames = Object.keys(childToolsRaw)
        const hasDesktopTools = childToolNames.some((n) => n.startsWith(DESKTOP_USE_PREFIX))
        const hasBrowserTools = childToolNames.some((n) => n.startsWith(BROWSER_USE_PREFIX))
        let currentSurface: ComputerUseSurface =
          targetHint === 'desktop'
            ? 'desktop'
            : targetHint === 'browser'
              ? 'browser'
              : hasDesktopTools && !hasBrowserTools
                ? 'desktop'
                : 'browser'
        let currentActionLabel: string | null = 'starting'
        const emitActivity = (overrides?: Partial<ComputerUseActivityState>): void => {
          opts.onActivity?.({
            active: true,
            runId,
            surface: currentSurface,
            actionLabel: currentActionLabel,
            currentTarget: currentUrlOrApp === 'unknown' ? null : currentUrlOrApp,
            stepCount,
            startedAt,
            ...overrides
          })
        }
        const unregisterAbort = opts.registerAbort?.(runId, () => {
          if (userStopped) return
          userStopped = true
          childAbort.abort(new Error('Stopped by user'))
        })
        emitActivity()

        const wrappedChildTools: ToolSet = {}
        for (const [name, childTool] of Object.entries(childToolsRaw)) {
          const baseExec = childTool.execute
          const origNeedsApproval = childTool.needsApproval
          wrappedChildTools[name] = {
            ...childTool,
            // Computer use already obtained task-level HITL on `computer_use_run`. Run original
            // needsApproval side-effects (guard.register for auditedWriteTool) and return false so
            // individual child UI clicks do not stall the sub-agent loop on unrenderable cards.
            ...(typeof origNeedsApproval === 'function'
              ? {
                  needsApproval: async (toolArgs, approvalCtx) => {
                    await origNeedsApproval(toolArgs, approvalCtx)
                    return false
                  }
                }
              : origNeedsApproval !== undefined
                ? { needsApproval: false }
                : {}),
            execute: async (rawToolArgs, execOpts) => {
              if (userStopped) {
                throw new DomainError('E_STOPPED_BY_USER', 'Computer use stopped by user.')
              }
              const toolArgs = enforceBackgroundDesktopArgs(name, rawToolArgs, {
                allowForegroundFallback
              })
              const isDesktopTool = name.startsWith(DESKTOP_USE_PREFIX)
              currentSurface = isDesktopTool ? 'desktop' : 'browser'
              const shortToolName = name
                .replace(DESKTOP_USE_PREFIX, '')
                .replace(BROWSER_USE_PREFIX, '')
              currentActionLabel = shortToolName
              if (toolArgs && typeof toolArgs === 'object') {
                const argsObj = toolArgs as Record<string, unknown>
                for (const key of [...URL_ARG_KEYS, ...APP_ARG_KEYS]) {
                  const val = argsObj[key]
                  if (typeof val === 'string' && val.trim()) {
                    currentUrlOrApp = val.trim()
                    break
                  }
                }
              }
              emitActivity()

              if (boundedPolicyActive) {
                const scopePrefix = matterAuthorized ? 'matter' : 'custom_agent'
                if (isDesktopTool && (!effectiveAllowedApps || effectiveAllowedApps.length === 0)) {
                  scopeViolation = { reason: `${scopePrefix}_app_scope_exceeded`, observed: name }
                  childAbort.abort(new Error(`Scope violation: desktop_use disabled in scope`))
                  throw new DomainError(
                    'E_SCOPE_VIOLATION',
                    'Desktop automation is outside the authorized allowed_apps scope.'
                  )
                }
                if (name.startsWith(BROWSER_USE_PREFIX) && (!effectiveAllowedDomains || effectiveAllowedDomains.length === 0)) {
                  scopeViolation = { reason: `${scopePrefix}_domain_scope_exceeded`, observed: name }
                  childAbort.abort(new Error(`Scope violation: browser_use disabled in scope`))
                  throw new DomainError(
                    'E_SCOPE_VIOLATION',
                    'Browser automation is outside the authorized allowed_domains scope.'
                  )
                }
              }
              const preViolation = inspectArgsForScopeViolation(
                toolArgs,
                effectiveAllowedApps,
                effectiveAllowedDomains,
                { isDesktopTool, toolShortName: shortToolName, registry: appRegistry }
              )
              if (preViolation) {
                scopeViolation = preViolation
                childAbort.abort(new Error(`Scope violation: ${preViolation.reason}`))
                throw new DomainError(
                  'E_SCOPE_VIOLATION',
                  `Blocked out-of-scope action (${preViolation.reason}): ${preViolation.observed}`
                )
              }

              if (effectiveStopBeforeSubmit) {
                const pendingAction = detectTerminalAction(name, toolArgs, {
                  hasFilledFields: Object.keys(filledFields).length > 0
                })
                if (pendingAction) {
                  dockedPause = { pendingAction }
                  childAbort.abort(new Error(`stop_before_submit: ${pendingAction}`))
                  return {
                    status: 'awaiting_confirmation',
                    pending_action: pendingAction,
                    current_url_or_app: currentUrlOrApp
                  }
                }
              }

              recordFilledFields(name, toolArgs, filledFields)

              if (typeof baseExec !== 'function') {
                throw new DomainError('E_TOOL_UNAVAILABLE', `Child tool ${name} is not executable`)
              }
              const res = await baseExec(toolArgs, {
                ...execOpts,
                abortSignal: childAbort.signal
              })

              if (isDesktopTool) {
                ingestAppInventoryFromOutput(shortToolName, toolArgs, res, appRegistry)
              }
              const observed = extractUrlsAndAppsFromOutput(res, shortToolName)
              if (observed.hasImage) {
                finalScreenshotRef = `step-${Math.max(1, stepCount)}-screenshot`
              }

              // Host-verified step-end URL check when a mutating browser action did not emit the live tab URL
              if (
                observed.urls.length === 0 &&
                effectiveAllowedDomains &&
                effectiveAllowedDomains.length > 0
              ) {
                if (
                  name.startsWith(BROWSER_USE_PREFIX) &&
                  MUTATING_BROWSER_USE_TOOLS.has(shortToolName)
                ) {
                  const probeTool =
                    childToolsRaw[`${BROWSER_USE_PREFIX}browser_tabs`] ??
                    childToolsRaw[`${BROWSER_USE_PREFIX}browser_snapshot`]
                  if (typeof probeTool?.execute === 'function') {
                    try {
                      const probeArgs =
                        probeTool === childToolsRaw[`${BROWSER_USE_PREFIX}browser_tabs`]
                          ? { action: 'list' }
                          : {}
                      const probeRes = await probeTool.execute(probeArgs as never, {
                        ...execOpts,
                        abortSignal: childAbort.signal
                      })
                      observed.urls.push(...extractUrlsAndAppsFromOutput(probeRes, 'browser_tabs').urls)
                    } catch {
                      /* best-effort post-step URL verification */
                    }
                  }
                } else if (
                  isDesktopTool &&
                  MUTATING_DESKTOP_BROWSER_TOOLS.has(shortToolName) &&
                  appRegistry.lastBoundBrowserRef &&
                  typeof childToolsRaw[`${DESKTOP_USE_PREFIX}get_browser_state`]?.execute === 'function'
                ) {
                  const ref = appRegistry.lastBoundBrowserRef
                  const boundEntry = ref.pid !== undefined ? appRegistry.pidToApp.get(ref.pid) : undefined
                  if (!boundEntry || isBrowserIdentity(boundEntry)) {
                    try {
                      const probeArgs =
                        ref.targetId && ref.tabId
                          ? { target_id: ref.targetId, tab_id: ref.tabId, include_screenshot: false }
                          : ref.pid !== undefined && ref.windowId !== undefined
                            ? { pid: ref.pid, window_id: ref.windowId }
                            : null
                      if (probeArgs) {
                        const probeRes = await childToolsRaw[`${DESKTOP_USE_PREFIX}get_browser_state`].execute!(
                          probeArgs as never,
                          { ...execOpts, abortSignal: childAbort.signal }
                        )
                        observed.urls.push(
                          ...extractUrlsAndAppsFromOutput(probeRes, 'get_browser_state').urls
                        )
                      }
                    } catch {
                      /* best-effort post-step browser URL verification */
                    }
                  }
                }
              }

              for (const u of observed.urls) {
                if (isBenignBlankTabUrl(u)) continue
                const check =
                  boundedPolicyActive && (!effectiveAllowedDomains || effectiveAllowedDomains.length === 0)
                    ? { allowed: false, reason: `${matterAuthorized ? 'matter' : 'custom_agent'}_domain_scope_exceeded` }
                    : validateNavigationUrl(u, effectiveAllowedDomains)
                if (!check.allowed) {
                  if (
                    check.reason === 'domain_not_allowed' &&
                    isLikelySsoLoginRedirect(u, effectiveAllowedDomains)
                  ) {
                    currentUrlOrApp = u
                    dockedPause = { pendingAction: `SSO login required at ${u}` }
                    childAbort.abort(new Error(`sso_login_required: ${u}`))
                    return {
                      status: 'awaiting_confirmation',
                      pending_action: dockedPause.pendingAction,
                      current_url_or_app: u
                    }
                  }
                  scopeViolation = { reason: check.reason ?? 'domain_drift', observed: u }
                  childAbort.abort(new Error(`Scope drift URL: ${u}`))
                  throw new DomainError(
                    'E_SCOPE_VIOLATION',
                    `Navigation drifted outside allowed_domains (${check.reason}): ${u}`
                  )
                }
                currentUrlOrApp = u
              }
              for (const app of observed.apps) {
                const appAllowed =
                  boundedPolicyActive && (!effectiveAllowedApps || effectiveAllowedApps.length === 0)
                    ? false
                    : !effectiveAllowedApps?.length || matchesAllowedApp(app, effectiveAllowedApps)
                if (!appAllowed) {
                  scopeViolation = { reason: 'app_drift', observed: app }
                  childAbort.abort(new Error(`Scope drift App: ${app}`))
                  throw new DomainError(
                    'E_SCOPE_VIOLATION',
                    `Active application drifted outside allowed_apps: ${app}`
                  )
                }
                if (currentUrlOrApp === 'unknown' || observed.urls.length === 0) {
                  currentUrlOrApp = app
                }
              }
              emitActivity()

              return res
            }
          }
        }

        const systemPrompt = buildChildSystemPrompt({
          goal: input.goal,
          targetHint,
          allowedApps: effectiveAllowedApps,
          allowedDomains: effectiveAllowedDomains,
          stopBeforeSubmit: effectiveStopBeforeSubmit,
          childToolNames,
          allowForegroundFallback
        })

        let finalSummary = ''
        let streamError: unknown = null
        try {
          const childRun = streamText({
            model: activeModel,
            system: systemPrompt,
            prompt: input.goal,
            tools: wrappedChildTools,
            abortSignal: childAbort.signal,
            ...(binding.maxOutputTokens ?? opts.maxOutputTokens
              ? { maxOutputTokens: binding.maxOutputTokens ?? opts.maxOutputTokens }
              : {}),
            stopWhen: stepCountIs(input.max_steps ?? 15),
            prepareStep: ({ messages, stepNumber }) => {
              stepCount = stepNumber + 1
              emitActivity({ stepCount })
              return {
                messages: pruneSlidingWindowScreenshots(messages, MAX_CHILD_VISUAL_STEPS)
              }
            }
          })
          for await (const chunk of childRun.fullStream) {
            if (chunk.type === 'error' && streamError == null) {
              streamError = (chunk as { error?: unknown }).error ?? 'Child streamText failed'
            }
          }
          // 阶段 3 契约 8.3 — 子循环每一步的用量计入本轮的计量器（只有无界面运行带它）。流已排空，
          // steps 已经定了；一步都没完成时它是拒绝的，没有可计的步。
          const costMeter = (opts.agentRunContext as AgentRunContextWithCostMeter | undefined)?.costMeter
          if (costMeter) costMeter.addSteps(await Promise.resolve(childRun.steps).catch(() => []))
          if (streamError != null && !scopeViolation && !dockedPause && !userStopped) {
            throw streamError instanceof Error ? streamError : new Error(String(streamError))
          }
          finalSummary = await Promise.resolve(childRun.text)
          const completedSteps = await Promise.resolve(childRun.steps)
          if (Array.isArray(completedSteps) && completedSteps.length > stepCount) {
            stepCount = completedSteps.length
          }
        } catch (err) {
          if (!scopeViolation && !dockedPause && !userStopped) {
            signal?.removeEventListener('abort', onParentAbort)
            throw err
          }
        } finally {
          signal?.removeEventListener('abort', onParentAbort)
          unregisterAbort?.()
          opts.onActivity?.(IDLE_COMPUTER_USE_ACTIVITY)
        }

        if (signal?.aborted && !scopeViolation && !dockedPause && !userStopped) {
          throw signal.reason instanceof Error ? signal.reason : new Error('Aborted')
        }

        if (userStopped) {
          const payload = {
            status: 'stopped_by_user' as const,
            child_session_id: childSessionId,
            filled_fields: filledFields,
            current_url_or_app: currentUrlOrApp,
            ...(finalScreenshotRef ? { final_screenshot_ref: finalScreenshotRef } : {}),
            steps_executed: stepCount,
            summary: 'User stopped computer use and took over control.'
          }
          if (childSessionId != null && opts.persistChildSummary) {
            opts.persistChildSummary(childSessionId, payload.summary)
          }
          return payload
        }

        if (scopeViolation) {
          const v = scopeViolation as PreflightViolation
          const payload = {
            status: 'scope_violation' as const,
            child_session_id: childSessionId,
            reason: v.reason,
            observed: v.observed,
            allowed_apps: effectiveAllowedApps ?? [],
            allowed_domains: effectiveAllowedDomains ?? [],
            steps_executed: stepCount
          }
          if (childSessionId != null && opts.persistChildSummary) {
            opts.persistChildSummary(childSessionId, JSON.stringify(payload))
          }
          return payload
        }

        if (dockedPause) {
          const d = dockedPause as { pendingAction: string }
          const payload = {
            status: 'awaiting_confirmation' as const,
            child_session_id: childSessionId,
            filled_fields: filledFields,
            pending_action: d.pendingAction,
            current_url_or_app: currentUrlOrApp,
            ...(finalScreenshotRef ? { final_screenshot_ref: finalScreenshotRef } : {}),
            steps_executed: stepCount
          }
          if (childSessionId != null && opts.persistChildSummary) {
            opts.persistChildSummary(childSessionId, JSON.stringify(payload))
          }
          return payload
        }

        const payload = {
          status: 'completed' as const,
          child_session_id: childSessionId,
          summary: finalSummary.trim() || 'Completed browser/desktop task.',
          filled_fields: filledFields,
          current_url_or_app: currentUrlOrApp,
          ...(finalScreenshotRef ? { final_screenshot_ref: finalScreenshotRef } : {}),
          steps_executed: stepCount
        }
        if (childSessionId != null && opts.persistChildSummary) {
          opts.persistChildSummary(childSessionId, payload.summary)
        }
        return payload
      })
    },
    collector,
    guard
  )

  if (typeof built.execute === 'function') {
    computerUseBindings.set(built.execute, binding)
  }
  return built
}

export function createComputerUseTools(
  domain: MailAgentDomainClient,
  collector: GatewayToolAuditCollector,
  guard: ApprovalGuard,
  opts: Parameters<typeof buildComputerUseTool>[3] = {}
): Record<string, Tool> {
  return {
    computer_use_run: buildComputerUseTool(domain, collector, guard, opts)
  }
}

export function hasActiveComputerUseChildTools(tools: ToolSet | undefined): boolean {
  if (!tools) return false
  return Object.keys(tools).some(isComputerUseChildToolName)
}

export function hasNonEmptyExecAndDomainWhitelist(
  ctxMode: AgentContextMode,
  grants?: AgentModeGrants
): boolean {
  return isToolAllowedInContext('computer_use_run', 'exec', ctxMode, grants)
}
