// Teams M3 outbound-send content hash (`teams-v1`), URL extraction, and Floors #5/#8 helpers.
//
// 🔴 Pure TS, ZERO crypto import — safe to load in BOTH the renderer (TeamsSendApprovalCard)
//    and the AI Gateway core (which injects node:crypto sha256hex).
//
// 🔴 Cross-language contract: `canonicalizeTeamsOutbound` MUST produce the exact byte-identical
//    UTF-8 string as `src/teams/send_guard.py::canonicalize_teams_outbound`.
//    Line format (\n-joined):
//      0: "teams-v1"
//      1: conversation_id.trim()
//      2: reply_root_id != null ? String(Math.trunc(reply_root_id)) : ""
//      3: quoted_message_id != null ? String(Math.trunc(quoted_message_id)) : ""
//      4: utf8_hex(body_markdown)
//      5: mentions joined by "," as `${mtype}:${mri}:${utf8_hex(display)}`
//      6: attachments joined by "," as `${stage_id}:${sha256}`

export const TEAMS_OUTBOUND_CANONICAL_VERSION = 'teams-v1' as const

export const FORBIDDEN_AGENT_TEAMS_MENTION_TYPES = new Set(['everyone', 'team', 'channel', 'tag'])
export const MAX_AGENT_TEAMS_MENTIONS = 10
export const LARGE_TEAMS_AUDIENCE_THRESHOLD = 10

export interface TeamsOutboundMentionInput {
  mentionType?: string
  mention_type?: string
  mri?: string
  target_mri?: string
  displayName?: string
  display_text?: string
}

export interface TeamsOutboundAttachmentInput {
  stageId?: string
  stage_id?: string
  sha256?: string
}

export interface TeamsOutboundPayload {
  conversationId: string
  replyRootId?: number | null
  quotedMessageId?: number | null
  bodyMarkdown: string
  mentions?: readonly TeamsOutboundMentionInput[]
  attachments?: readonly TeamsOutboundAttachmentInput[]
}

const utf8Encoder = new TextEncoder()

function utf8Hex(value: string | null | undefined): string {
  const bytes = utf8Encoder.encode(value ?? '')
  let hex = ''
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0')
  }
  return hex
}

function extractMentionFields(m: TeamsOutboundMentionInput): [string, string, string] {
  const mtypeRaw = m.mentionType || m.mention_type || 'person'
  const mtype = String(mtypeRaw).trim().toLowerCase() || 'person'
  const mri = String(m.mri ?? m.target_mri ?? '')
    .trim()
    .toLowerCase()
  const display = String(m.displayName || m.display_text || mri)
  return [mtype, mri, display]
}

function extractAttachmentFields(a: TeamsOutboundAttachmentInput): [string, string] {
  const stageId = String(a.stageId ?? a.stage_id ?? '').trim()
  const sha256 = String(a.sha256 ?? '')
    .trim()
    .toLowerCase()
  return [stageId, sha256]
}

export function canonicalizeTeamsOutbound(payload: TeamsOutboundPayload): string {
  const line0 = TEAMS_OUTBOUND_CANONICAL_VERSION
  const line1 = (payload.conversationId ?? '').trim()
  const line2 =
    payload.replyRootId !== null &&
    payload.replyRootId !== undefined &&
    Number.isFinite(payload.replyRootId)
      ? String(Math.trunc(payload.replyRootId))
      : ''
  const line3 =
    payload.quotedMessageId !== null &&
    payload.quotedMessageId !== undefined &&
    Number.isFinite(payload.quotedMessageId)
      ? String(Math.trunc(payload.quotedMessageId))
      : ''
  const line4 = utf8Hex(payload.bodyMarkdown ?? '')

  const mentionParts: string[] = []
  if (payload.mentions) {
    for (const m of payload.mentions) {
      const [mtype, mri, display] = extractMentionFields(m)
      mentionParts.push(`${mtype}:${mri}:${utf8Hex(display)}`)
    }
  }
  const line5 = mentionParts.join(',')

  const attParts: string[] = []
  if (payload.attachments) {
    for (const a of payload.attachments) {
      const [stageId, sha256] = extractAttachmentFields(a)
      attParts.push(`${stageId}:${sha256}`)
    }
  }
  const line6 = attParts.join(',')

  return [line0, line1, line2, line3, line4, line5, line6].join('\n')
}

export function hashTeamsOutboundPayload(
  payload: TeamsOutboundPayload,
  sha256hex: (input: string) => string
): string {
  return sha256hex(canonicalizeTeamsOutbound(payload))
}

const URL_REGEX = /https?:\/\/[^\s<>"')\]]+/gi

/** Extract deduplicated http(s) URLs in appearance order (mirrors `send_guard.py::extract_urls`, Floor #6). */
export function extractUrlsFromMarkdown(bodyMarkdown: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  const text = bodyMarkdown ?? ''
  for (const match of text.matchAll(URL_REGEX)) {
    const url = match[0].replace(/[.,;:!?]+$/, '')
    if (url && !seen.has(url)) {
      seen.add(url)
      out.push(url)
    }
  }
  return out
}

/** Validate agent-originated Teams mentions (Floor #5). */
export function validateTeamsAgentMentions(
  mentions: readonly TeamsOutboundMentionInput[] | undefined
): { ok: true } | { ok: false; code: 'E_MENTION_LIMIT_EXCEEDED' | 'E_AGENT_MENTION_FORBIDDEN'; message: string } {
  if (!mentions || mentions.length === 0) return { ok: true }
  if (mentions.length > MAX_AGENT_TEAMS_MENTIONS) {
    return {
      ok: false,
      code: 'E_MENTION_LIMIT_EXCEEDED',
      message: `agent mentions capped at ${MAX_AGENT_TEAMS_MENTIONS}`
    }
  }
  for (const m of mentions) {
    const [mtype] = extractMentionFields(m)
    if (FORBIDDEN_AGENT_TEAMS_MENTION_TYPES.has(mtype)) {
      return {
        ok: false,
        code: 'E_AGENT_MENTION_FORBIDDEN',
        message: `agent messages cannot use @${mtype} mentions`
      }
    }
  }
  return { ok: true }
}

export const TEAMS_APPROVAL_CONTEXT_VERSION = 'teams-ctx-v1' as const

export interface TeamsApprovalContextPayload {
  accountId: string
  conversationId: string
  readSources?: readonly string[]
  requiresAudienceConfirm: boolean
  audienceConfirmed: boolean
  crossConversationWarning: boolean
  crossConversationConfirmed: boolean
}

/** Canonical approval-context string mirroring ``send_guard.py::canonicalize_teams_approval_context``. */
export function canonicalizeTeamsApprovalContext(payload: TeamsApprovalContextPayload): string {
  const uniqueSources = Array.from(
    new Set(
      (payload.readSources ?? [])
        .map((s) => String(s ?? '').trim().replace(/;messageid=\d+$/i, ''))
        .filter(Boolean)
    )
  ).sort()
  return [
    TEAMS_APPROVAL_CONTEXT_VERSION,
    (payload.accountId ?? '').trim(),
    (payload.conversationId ?? '').trim().replace(/;messageid=\d+$/i, ''),
    uniqueSources.join(','),
    payload.requiresAudienceConfirm ? '1' : '0',
    payload.audienceConfirmed ? '1' : '0',
    payload.crossConversationWarning ? '1' : '0',
    payload.crossConversationConfirmed ? '1' : '0'
  ].join('\n')
}

export function hashTeamsApprovalContextPayload(
  payload: TeamsApprovalContextPayload,
  sha256hex: (input: string) => string
): string {
  return sha256hex(canonicalizeTeamsApprovalContext(payload))
}
