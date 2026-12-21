// chat-panel P4 Phase 04b — high-risk outbound send tool (AI SDK Gateway, blocking HITL).
//
// email_prepare_send is the ONE tool that triggers a real, irreversible SMTP send. It is
// blocking-tier: it ALWAYS needs approval (a SendApprovalCard), and even after approval it only
// sends through the "double guard" (architecture §13.10.3 / phase-04 §6):
//   gateway:  approval exists · not expired · approved/edited · idempotency consumed once ·
//             content hash computed over the EFFECTIVE (post-edit) payload + HMAC-signed token;
//   Python:   token signature valid · token not expired · payload hash matches · idempotency not
//             in the send ledger · backend supports send  → then a real send.
// Any failure on either side → the email is NOT sent (tool-error + audit error code).
//
// 🔴 Gated behind MAILAGENT_AI_SDK_SEND_TOOL (buildGatewayTools sendToolEnabled) — an env-only
//    kill-switch, default ON since S3 (env false → no send tool; needs write tools too).
// 🔴 The tool is NOT named `email_send` (the R2 forbidden "bare send" name); it is a human-gated
//    prepare-then-send, distinct from any auto-send the eval safety floor forbids.

import type { Tool } from 'ai'

import { DomainError, type MailAgentDomainClient } from '../python/domainClient'
import type { DomainSendApprovedResult } from '../python/domainTypes'
import type { ApprovalGuard, ApprovalRecord } from '../security/approval'
import { hashOutbound, signSendApprovalToken } from '../security/sendToken'
import {
  createStandingRuleGate,
  riskyContentOf,
  taskGrantIntents,
  type GrantIntent,
  type StandingRuleCtx,
  type StandingRuleFacts,
  type StandingRuleRelease
} from '../standingRules'
import type { OutboundPayload } from '../../shared/assistant/tools/security/hashOutboundPayload'
import { SEND_UNDO_SECONDS } from '../../shared/lib/outbound'
import { auditedSendTool, type GatewayApprovalMode, type GatewayToolAuditCollector } from './types'
import type { AgentContextMode } from './policy'
import { emailPrepareSendSchema, type EmailPrepareSendInput } from './schemas'

/** Seconds an approved send waits in the backend send queue before it goes out — the same undo
 *  window as the composer. */
export { SEND_UNDO_SECONDS }

/** Name of the high-risk send tool the gateway exposes when MAILAGENT_AI_SDK_SEND_TOOL is on. */
export const GATEWAY_SEND_TOOL_NAMES = ['email_prepare_send'] as const

/** Trim + drop-empty an address list (the gateway's normalization; the canonical hash applies
 *  the SAME trim/compact, and Python mirrors it — so the hash is order-preserving + stable). */
function cleanList(xs: readonly string[] | undefined): string[] {
  return (xs ?? []).map((s) => s.trim()).filter((s) => s.length > 0)
}

/** The hashable outbound payload (only the fields that actually go out). 判定时的内容哈希
 *  （standingRules.ts 的 describeInput）必须和它规整得一样，测试钉住两边相等。 */
export function outboundFromInput(input: EmailPrepareSendInput): OutboundPayload {
  return {
    to: cleanList(input.to),
    cc: cleanList(input.cc),
    bcc: cleanList(input.bcc),
    subject: input.subject,
    body: input.body_markdown
  }
}

// ── 08-05 WP-11 (D2=a) — the send recipient whitelist, the ONE structured card-free shape ──────

/** Extract the bare address from a recipient string ("Name <a@b.c>" → "a@b.c"), lowercased.
 *  No angle bracket → the trimmed string itself. */
export function bareAddress(recipient: string): string {
  const m = /<([^<>]+)>\s*$/.exec(recipient)
  return (m ? m[1] : recipient).trim().toLowerCase()
}

/** Does one recipient match the owner's whitelist? Entries are server-normalized (lowercase):
 *  a full email matches exactly; an '@domain' entry matches any address AT that domain
 *  (suffix-anchored on the '@' so 'evil-corp.test' can never ride '@corp.test'). A recipient
 *  that does not parse as an address (no '@') matches NOTHING (fail-closed). */
export function recipientInWhitelist(recipient: string, whitelist: readonly string[]): boolean {
  const addr = bareAddress(recipient)
  if (!addr.includes('@')) return false
  for (const entry of whitelist) {
    if (entry.startsWith('@')) {
      if (addr.endsWith(entry)) return true
    } else if (addr === entry) {
      return true
    }
  }
  return false
}

/** The send free-pass predicate (auditedSendTool.sendAutoFree): true ⇔ the whitelist is
 *  non-empty AND there is at least one recipient AND every to/cc/bcc recipient matches.
 *  Empty whitelist (the factory default) → never passes → the send 恒 ask (D2=a: no bare auto). */
export function sendRecipientsAllWhitelisted(
  input: EmailPrepareSendInput,
  whitelist: readonly string[]
): boolean {
  if (whitelist.length === 0) return false
  const recipients = [...cleanList(input.to), ...cleanList(input.cc), ...cleanList(input.bcc)]
  if (recipients.length === 0) return false
  return recipients.every((r) => recipientInWhitelist(r, whitelist))
}

/** 契约 10.6 — 撤销窗口按回包算：排队行的 send_at 减去建立时刻；回包缺字段时用放行窗口或 10 秒。 */
function undoWindowSeconds(data: DomainSendApprovedResult, fallback: number): number {
  const sendAt = Date.parse(data.send_at ?? '')
  const createdAt = Date.parse(data.created_at ?? '')
  if (Number.isFinite(sendAt) && Number.isFinite(createdAt) && sendAt >= createdAt) {
    return Math.round((sendAt - createdAt) / 1000)
  }
  return fallback
}

function releaseLabel(release: StandingRuleRelease): 'standing_rule' | 'task_grant' {
  return release.basis === 'task_grant' ? 'task_grant' : 'standing_rule'
}

/** 契约 9.4 第 2 步的结局，随工具输出交给发送卡。 */
type TaskGrantOutcome =
  | { status: 'granted'; grant_id: number; expires_at: number }
  | { status: 'not_granted'; error_code: string }

function orFacts(a: StandingRuleFacts | null, b: Partial<StandingRuleFacts>): StandingRuleFacts {
  return {
    turnExternalContent: a?.turnExternalContent !== false || b.turnExternalContent === true,
    memoryPresent: a?.memoryPresent !== false || b.memoryPresent === true,
    compacted: a?.compacted !== false || b.compacted === true,
    riskyContent: a?.riskyContent !== false || b.riskyContent === true
  }
}

/** 契约 9.4 第 2 步 — 人批准、发送执行成功之后，卡上勾过「本任务内」的才建授权。收件人是实际
 *  发出的那组；事实取判定时记下的，再和当轮现取的、实际发出的内容取或。建不成不影响这次发送。 */
async function createTaskGrantAfterSend(
  domain: MailAgentDomainClient,
  intent: GrantIntent,
  record: ApprovalRecord,
  payload: OutboundPayload,
  effectiveInput: EmailPrepareSendInput,
  ctx: StandingRuleCtx | undefined,
  signal: AbortSignal | undefined
): Promise<TaskGrantOutcome> {
  if (intent.sessionId == null) return { status: 'not_granted', error_code: 'E_GRANT_NOT_ALLOWED' }
  let current: Partial<StandingRuleFacts> = {
    turnExternalContent: true,
    memoryPresent: true,
    compacted: true
  }
  if (ctx?.getFacts) {
    try {
      current = ctx.getFacts()
    } catch {
      /* 判断不了：保持全真，后端会拒 */
    }
  }
  const facts = orFacts(intent.facts, {
    ...current,
    riskyContent: riskyContentOf('email_prepare_send', effectiveInput)
  })
  try {
    const created = await domain.createTaskGrant(
      {
        sessionId: intent.sessionId,
        contextMode: intent.contextMode,
        sourceToolCallId: record.toolCallId,
        gatewayBootId: intent.gatewayBootId,
        payload: { to: payload.to, cc: payload.cc ?? [], bcc: payload.bcc ?? [] },
        facts
      },
      signal
    )
    return { status: 'granted', grant_id: created.grantId, expires_at: created.expiresAt }
  } catch (e) {
    const code = e instanceof DomainError ? e.code : 'E_INTERNAL'
    console.warn(`[standing-rules] task grant not created call=${record.toolCallId} code=${code}`)
    return { status: 'not_granted', error_code: code }
  }
}

const PREPARE_SEND_DESCRIPTION =
  'Prepare a real outbound email and send it ONLY after the user explicitly approves it in a ' +
  'send-confirmation card (blocking tier — it can never auto-send). Recipients are explicit: ' +
  'this composes a NEW message to the given to/cc/bcc with the given subject + markdown body — ' +
  'it does NOT reply to or quote a source email (use email_draft_reply for a reply draft). The ' +
  'user can edit every field (recipients / subject / body) on the card before approving. Once ' +
  'approved the message is queued and goes out after a short undo window (the result says ' +
  'scheduled: true, sent: false) — tell the user it is queued and can still be undone, not that ' +
  'it was already sent. internal_id is optional ' +
  'context (which email this relates to), not a reply target. Use this ONLY when the user has ' +
  'clearly asked to actually send an email. davmail-only.'

/**
 * Build the email_prepare_send tool bound to the domain client + audit collector + approval
 * guard. The HMAC signing secret is the per-session local API token (shared with the Python
 * serve-api via env) so the approval token Python verifies needs no new key distribution.
 */
export function createSendTools(
  domain: MailAgentDomainClient,
  collector: GatewayToolAuditCollector,
  guard: ApprovalGuard,
  opts: {
    signingSecret: string
    a2uiEnabled?: boolean
    contextMode?: AgentContextMode
    /** 07-16 approval-mode switcher — the run's effective approval mode. ONLY the exact 'bypass'
     *  literal has any effect here (narrowed below into auditedSendTool's `bypassMode` param);
     *  'always'/'auto-reversible' keep the hard always-ask floor byte-identical. */
    approvalMode?: GatewayApprovalMode
    /** 08-05 WP-11 (D2=a) — the owner's send recipient whitelist (server-resolved via
     *  GET /api/agent/tool-prefs, threaded by buildGatewayTools for MANUAL runs only). Entries
     *  are lowercase full emails or '@domain' shapes. Empty/absent → the send 恒 ask (the
     *  factory default; there is NO bare per-tool auto for the send). */
    sendRecipientWhitelist?: readonly string[]
    /** 阶段 4 契约 5.5 — 本次运行的常设规则判定语境（buildGatewayTools 转来）。 */
    standingRuleCtx?: StandingRuleCtx
  }
): Record<string, Tool> {
  const whitelist = opts.sendRecipientWhitelist ?? []
  const email_prepare_send = auditedSendTool<EmailPrepareSendInput>(
    {
      name: 'email_prepare_send',
      description: PREPARE_SEND_DESCRIPTION,
      inputSchema: emailPrepareSendSchema,
      // The user may edit recipients / subject / body on the SendApprovalCard; internal_id is
      // pinned (identity) so the side-channel can never retarget the send.
      editableFields: ['to', 'cc', 'bcc', 'subject', 'body_markdown'],
      a2uiEnabled: opts.a2uiEnabled,
      // S2 W0 — class outbound: outside manual_chat the send neither registers nor executes.
      contextMode: opts.contextMode,
      // 07-16 — bypass (owner-global, server-resolved, manual_chat-gated) skips the send card;
      // the double guard (consume + content hash + Python ledger) stays.
      bypassMode: opts.approvalMode === 'bypass' ? 'bypass' : undefined,
      // 08-05 WP-11 (D2=a) — the recipient-whitelist free pass: every to/cc/bcc recipient must
      // match an owner whitelist entry; empty whitelist never passes. The double guard stays.
      ...(whitelist.length > 0
        ? {
            sendAutoFree: (input: EmailPrepareSendInput) =>
              sendRecipientsAllWhitelisted(input, whitelist)
          }
        : {}),
      standingRuleGate: createStandingRuleGate({
        evaluator: domain,
        toolName: 'email_prepare_send',
        contextMode: opts.contextMode,
        ctx: opts.standingRuleCtx
      }),
      run: async (input, { signal, record, release, humanApproved }) => {
        const payload = outboundFromInput(input)
        if (payload.to.length === 0) {
          throw new DomainError('E_INVALID_ARG', 'at least one recipient (to) is required')
        }
        if (!record.idempotencyKey) {
          // A blocking record always carries one (register generates it) — defensive.
          throw new DomainError('E_INTERNAL', 'send approval is missing its idempotency key')
        }
        const contentHash = hashOutbound(payload)
        const idempotencyKey = record.idempotencyKey
        const expiresAt = record.expiresAt
        const approvalToken = signSendApprovalToken(opts.signingSecret, {
          contentHash,
          idempotencyKey,
          expiresAt
        })
        const internalId = typeof input.internal_id === 'number' ? input.internal_id : -1
        let data: DomainSendApprovedResult
        try {
          data = await domain.sendApproved(
            {
              to: payload.to,
              cc: payload.cc ?? [],
              bcc: payload.bcc ?? [],
              subject: payload.subject,
              bodyText: payload.body,
              internalId,
              contentHash,
              idempotencyKey,
              approvalToken,
              expiresAt,
              delaySeconds: SEND_UNDO_SECONDS,
              // 契约 10.6 — 因放行免卡的发送必带命中编号；人批准的不带，后端照现状走。
              ...(release ? { releaseHitId: release.hitId } : {})
            },
            signal
          )
        } catch (e) {
          taskGrantIntents.discard(record.toolCallId)
          throw e
        }
        const scheduled = data.scheduled === true
        // 意图一律取走；只有出了卡、人批准的发送才建授权。
        const intent = taskGrantIntents.take(record.toolCallId)
        const taskGrant =
          intent && humanApproved && !release
            ? await createTaskGrantAfterSend(
                domain,
                intent,
                record,
                payload,
                input,
                opts.standingRuleCtx,
                signal
              )
            : undefined
        const output = {
          internal_id: internalId,
          sent: data.sent ?? !scheduled,
          scheduled,
          schedule_id: data.schedule_id ?? null,
          send_at: data.send_at ?? null,
          undo_window_seconds: scheduled
            ? undoWindowSeconds(data, release?.windowSeconds ?? SEND_UNDO_SECONDS)
            : 0,
          message_id: data.message_id ?? null,
          archived_to_sent: data.archived_to_sent ?? false,
          method: data.method ?? null,
          to_count: data.to_count ?? payload.to.length,
          cc_count: data.cc_count ?? payload.cc?.length ?? 0,
          // Surface exactly what went out so the LLM next-turn states the truth.
          to: payload.to,
          cc: payload.cc ?? [],
          bcc: payload.bcc ?? [],
          bcc_count: payload.bcc?.length ?? 0,
          subject: payload.subject,
          // The approved (possibly edited) body: undo puts exactly this back into the composer.
          body_markdown: payload.body,
          ...(release ? { released_by: releaseLabel(release), release_hit_id: release.hitId } : {}),
          ...(taskGrant ? { task_grant: taskGrant } : {})
        }
        return { output, contentHash }
      }
    },
    collector,
    guard
  )
  return { email_prepare_send }
}
