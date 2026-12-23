// 从 _cardShell.tsx 拆出（08-02 review F9）：react-refresh/only-export-components 要求一个文件
// 只导出组件。本文件是卡片外壳的**纯逻辑**面（phase 派生 / 错误抽取 / edit-tier 侧信道 POST），
// 零 JSX —— 组件仍在 _cardShell.tsx，两边合起来等于原来那一个文件。

import type { ToolCallMessagePartProps } from '@assistant-ui/react'
import type { TFunction } from 'i18next'

import { describeError, type DescribedError } from '@shared/lib/describeError'
import { DUR, EASE_OUT, MOTION_TOKENS } from '@shared/lib/motion-tokens'
import { resolveAiGatewayBaseUrl } from '../runtime/flags'
// 🔴 「没人决定」的 resolution 值域是**上游**定义的（`@assistant-ui/core` 的
// `resolution?: "cancelled" | "expired"`），此前这里和 runtime/toolPhase.ts 各手抄一份两个字面量。
// 单源在那个零依赖叶子里（反向 import 会把 motion-tokens / runtime flags 拉进叶子）。
import { isResolutionWithoutDecision } from '../runtime/toolPhase'

export type CardPhase =
  | 'pending' // approval-requested: the card asks the user to approve / edit / reject
  | 'authorized' // approved, executing or awaiting the result
  | 'done' // output-available: the write ran, show the result
  | 'rejected' // the user rejected (output-denied)
  | 'expired' // the approval was cancelled / expired without a decision
  | 'error' // output-error

/** 待批准的卡片自己能拿到焦点，样子和按钮的聚焦一致。 */
export const CARD_FOCUS =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70'

/** 灰底上的次要按钮，配 `<Button variant="ghost" size="sm">`。 */
export const CARD_BUTTON = 'bg-ink-fg/[0.07] hover:bg-ink-fg/10'

/** Derive the card phase from the assistant-ui tool part props. The `approval` gate (approved
 *  undefined + no resolution) is the pending signal; `result`/`isError`/`status` cover the
 *  terminal states. Robust to a reloaded part that carries only a result (no live approval). */
export function deriveCardPhase(
  props: Pick<ToolCallMessagePartProps, 'approval' | 'result' | 'isError' | 'status'>
): CardPhase {
  const { approval, result, isError, status } = props
  // 拒绝也以 isError 加一句英文结果的形式到达，要先于失败判断。
  if (approval?.approved === false) return 'rejected'
  if (isError === true || (status?.type === 'incomplete' && status.reason === 'error')) {
    return 'error'
  }
  if (isResolutionWithoutDecision(approval?.resolution)) return 'expired'
  if (result !== undefined && result !== null) return 'done'
  // approval gate still open (approved === undefined, no resolution) → ask the user.
  if (approval && approval.approved === undefined) return 'pending'
  // 🔴 免卡执行（完全授权模式 auto_bypass）的 part 上**根本没有 approval 对象**，于是执行中的
  // 那段时间会掉进下面那个「重载兜底」分支被判成 done —— 卡片显示「已完成」却空无一物（诊断包
  // 那 74 秒看起来就是卡死）。上游 `ToolCallMessagePartStatus` 的 union =
  // `requires-action | running | complete | incomplete`，其中只有 running 明确表示「还在跑」。
  if (status?.type === 'running') return 'authorized'
  // approved but no result yet (executing), or a reloaded part with neither — treat as
  // authorized/running so the card shows a calm "running" state rather than empty.
  return approval?.approved === true ? 'authorized' : 'done'
}

/** A5 (beUI tool-approval) — the approval action row's motion contract, returned as DATA so the
 *  reduced-motion branch is unit-testable: `whileTap` / `exit` are motion props, invisible in the
 *  rendered DOM, so a "reduce → no animation" assertion has nothing to query otherwise.
 *  reduce ⇒ no press scale AND a zero-duration exit (the row disappears at once, no fade). */
export function approvalActionsMotion(reduce: boolean): {
  whileTap: { scale: number } | undefined
  exit: { opacity: number }
  transition: { duration: number; ease: typeof EASE_OUT }
} {
  return {
    whileTap: reduce ? undefined : { scale: MOTION_TOKENS.press.scale },
    exit: { opacity: 0 },
    transition: { duration: reduce ? 0 : DUR.base, ease: EASE_OUT }
  }
}

/** L4 批次2 — max length of the optional rejection reason an approval surface may attach.
 *  🔴 MIRROR of `APPROVAL_REASON_MAX_CHARS` in `src/ai-gateway/approvalResume.ts` (canonical; the
 *  gateway can't import this leaf without pulling renderer-only modules in). The equality gate is
 *  `tests/ai-gateway/approval_decide.test.ts` — bump one side alone and it goes red. */
export const APPROVAL_REASON_MAX_CHARS = 2000

/** Normalize a typed rejection reason for the wire: trimmed, clipped to the shared limit, and
 *  `undefined` when the user left it empty — an empty box must produce the byte-identical
 *  reason-less body the pre-L4 reject sent, not `reason: ''`. */
export function normalizeApprovalReason(raw: string): string | undefined {
  const text = raw.trim()
  if (text.length === 0) return undefined
  return text.length > APPROVAL_REASON_MAX_CHARS ? text.slice(0, APPROVAL_REASON_MAX_CHARS) : text
}

/** Longest error detail a card will render — a schema-validation errorText embeds the whole
 *  rejected input, which for a draft is the entire body. */
const ERROR_DETAIL_MAX = 240

/** Pull a SHORT, actionable line out of a failed tool part, or null when there is nothing better
 *  than the card's generic sentence (issue #70 — 8 identical "草稿操作失败，请重试" cards told the
 *  user nothing, while the part carried the exact reason all along).
 *
 *  assistant-ui delivers a tool-error part as `result = { error: <errorText> }` (react-ai-sdk
 *  convertMessage). Two errorText shapes reach us:
 *    - a domain failure, already short and coded: `[E_KOS_NETWORK] MCP request failed: …`;
 *    - an ai@7 input-validation failure, where the useful part is the zod issue list buried
 *      after `Error message:` and behind a full JSON dump of the rejected input.
 *  The second is unwrapped to `field: message`; anything else is passed through and clamped. */
export function toolErrorDetail(result: unknown): string | null {
  const raw =
    typeof result === 'string'
      ? result
      : typeof (result as { error?: unknown } | null)?.error === 'string'
        ? (result as { error: string }).error
        : null
  if (raw == null) return null
  const text = raw.trim()
  if (text.length === 0) return null

  const marker = text.indexOf('Error message:')
  if (marker >= 0) {
    const tail = text.slice(marker + 'Error message:'.length).trim()
    try {
      const issues: unknown = JSON.parse(tail)
      if (Array.isArray(issues) && issues.length > 0) {
        const first = issues[0] as { path?: unknown; message?: unknown }
        const message = typeof first.message === 'string' ? first.message : null
        if (message != null) {
          const path = Array.isArray(first.path) ? first.path.join('.') : ''
          const one = path.length > 0 ? `${path}: ${message}` : message
          const more = issues.length > 1 ? ` (+${issues.length - 1})` : ''
          return clampDetail(one + more)
        }
      }
    } catch {
      /* not the zod shape — fall through to the raw text */
    }
  }
  return clampDetail(text)
}

/** 有的工具把整个 JSON 当报错交上来：取里面给人看的那一句，取不出来返回 null。 */
function messageInJson(text: string): string | null {
  try {
    let value: unknown = JSON.parse(text)
    for (let depth = 0; depth < 3; depth += 1) {
      if (typeof value === 'string') return value.trim() === '' ? null : clampDetail(value)
      if (value === null || typeof value !== 'object') return null
      const row = value as Record<string, unknown>
      value = row.message ?? row.error ?? row.detail
    }
  } catch {
    /* 截断过的 JSON 也读不出一句话 */
  }
  return null
}

/** 外部服务（MCP / 连接器）和工具本身的错误码 → chat.toolError.* 的人话。其余码交给 describeError。 */
const TOOL_ERROR_KEY_BY_CODE: Readonly<Record<string, string>> = {
  E_KOS_NETWORK: 'connectorUnreachable',
  E_KOS_TOKEN_NETWORK: 'connectorUnreachable',
  E_KOS_HEALTH: 'connectorUnreachable',
  E_KOS_UNAUTHORIZED: 'connectorAuth',
  E_KOS_TOKEN_INVALID: 'connectorAuth',
  E_KOS_TOKEN_HTTP: 'connectorAuth',
  E_KOS_NOT_CONFIGURED: 'toolUnavailable',
  E_CONNECTOR_UNAVAILABLE: 'toolUnavailable',
  E_TOOL_UNAVAILABLE: 'toolUnavailable',
  E_SCOPE_VIOLATION: 'outOfScope',
  E_CONTEXT_MODE_DENIED: 'outOfScope',
  E_TOOL_DENIED: 'outOfScope',
  E_APPROVAL_EXPIRED: 'approvalExpired'
}

const CODED_ERROR = /^\[(E_[A-Z0-9_]+)\]\s*([\s\S]*)$/

/** 工具失败结果 → 给人看的原因（message）和「复制详情」的原文（details）。认出开头的 `[E_XXX]`
 *  码：外部服务的码有自己的说法，其余按 describeError。没有码、describeError 也认不出的原文
 *  （参数校验、工具自己写的话）照旧用 toolErrorDetail 的摘要。不是失败结果时返回 null。 */
export function describeToolError(result: unknown, t: TFunction): DescribedError | null {
  const summary = toolErrorDetail(result)
  if (summary === null) return null
  const raw = (typeof result === 'string' ? result : (result as { error: string }).error).trim()
  const coded = CODED_ERROR.exec(raw)
  const code = coded?.[1]
  const base = describeError({ code, message: coded?.[2] ?? raw }, t)
  if (code === undefined) {
    if (base.kind !== 'generic') return base
    // 原始 JSON 不给人看，留在「复制详情」里。
    const message = /^(\{|\[\s*[{"])/.test(raw) ? messageInJson(raw) : summary
    return message === null ? { ...base, details: base.details || raw } : { ...base, message }
  }
  if (code === 'E_KOS_RATE_LIMIT') {
    return { ...base, kind: 'rateLimited', message: t('errors.rateLimited') }
  }
  const key = TOOL_ERROR_KEY_BY_CODE[code]
  return key !== undefined ? { ...base, message: t(`chat.toolError.${key}`) } : base
}

function clampDetail(s: string): string {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > ERROR_DETAIL_MAX ? `${one.slice(0, ERROR_DETAIL_MAX)}…` : one
}

/** POST the user's edited fields to the gateway resolve side-channel (edit-tier only). The
 *  gateway overlays them onto the pending approval's original input (identity pinned) so the
 *  next streamText call's execute runs the edit — WITHOUT changing the ai@6 history input, so
 *  the signed approval stays valid. Resolves on 2xx; throws with the typed error code on
 *  failure so the card can surface it and NOT proceed to approve. */
export async function postApprovalEdit(
  toolCallId: string,
  editedInput: Record<string, unknown>
): Promise<void> {
  const base = resolveAiGatewayBaseUrl()
  // `''` (same-origin web proxy) is a VALID base but falsy — null-check explicitly, never `!base`.
  if (base == null) throw new Error('E_NO_GATEWAY')
  const res = await fetch(`${base}/api/ai/approval/resolve`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ toolCallId, editedInput })
  })
  if (!res.ok) {
    let code = `E_HTTP_${res.status}`
    try {
      const body = (await res.json()) as { error?: string }
      if (body.error) code = body.error
    } catch {
      /* non-JSON error body — keep the status code */
    }
    throw new Error(code)
  }
}
