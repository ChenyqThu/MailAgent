// 发送卡上「本任务内」授权要用的纯逻辑和对 Gateway 的两个请求（阶段 4 契约 9.4）。
// 请求方式照 `_cardShell.lib.ts` 的 `postApprovalEdit`：基址取 `resolveAiGatewayBaseUrl()`，
// 空串（同源代理）是合法基址，只对 null 判空。

import { resolveAiGatewayBaseUrl } from '../runtime/flags'

/** 放行依据：规则，或「本任务内」授权。 */
export type ReleasedBy = 'standing_rule' | 'task_grant'

/** 发送工具输出里 `task_grant` 的两种形状。 */
export type TaskGrantResult = { status: 'granted'; grantId: number } | { status: 'not_granted' }

/** 后台在人没动手的情况下撤回排队邮件的原因（契约 10.3）；`user` 不在其中。 */
const SYSTEM_CANCEL_REASONS = [
  'rule_revoked',
  'grant_revoked',
  'restart',
  'app_quit',
  'stale'
] as const

export type SystemCancelReason = (typeof SYSTEM_CANCEL_REASONS)[number]

export function asSystemCancelReason(value: unknown): SystemCancelReason | null {
  return SYSTEM_CANCEL_REASONS.find((r) => r === value) ?? null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

/** 从发送工具的输出里取放行依据；没有或不认识的值按没被放行处理。 */
export function releasedByOf(result: unknown): ReleasedBy | null {
  const by = asRecord(result)?.released_by
  return by === 'standing_rule' || by === 'task_grant' ? by : null
}

export function taskGrantOf(result: unknown): TaskGrantResult | null {
  const grant = asRecord(asRecord(result)?.task_grant)
  if (grant === null) return null
  if (grant.status === 'granted' && typeof grant.grant_id === 'number') {
    return { status: 'granted', grantId: grant.grant_id }
  }
  return grant.status === 'not_granted' ? { status: 'not_granted' } : null
}

function grantIntentUrl(): string | null {
  const base = resolveAiGatewayBaseUrl()
  return base == null ? null : `${base}/api/ai/approval/grant-intent`
}

export interface SendApprovalGate {
  /** 这次调用能不能设为本任务内。 */
  grantable: boolean
  /** 离这次批准到期还有多少毫秒；Gateway 说不出来时是 null。 */
  expiresInMs: number | null
}

/** 只读：发送卡等人决定期间要问 Gateway 的两件事。读不到一律当不能设、到期时间未知。 */
export async function querySendApproval(
  toolCallId: string,
  signal?: AbortSignal
): Promise<SendApprovalGate> {
  const unknown: SendApprovalGate = { grantable: false, expiresInMs: null }
  const url = grantIntentUrl()
  if (url === null) return unknown
  try {
    const res = await fetch(`${url}?toolCallId=${encodeURIComponent(toolCallId)}`, { signal })
    if (!res.ok) return unknown
    const body = (await res.json()) as { grantable?: unknown; expiresInMs?: unknown }
    return {
      grantable: body.grantable === true,
      expiresInMs: typeof body.expiresInMs === 'number' ? body.expiresInMs : null
    }
  } catch {
    return unknown
  }
}

/** 批准之前登记授权意图。请求体只有调用编号。false = 没登记上（409 或请求失败）。 */
export async function registerGrantIntent(toolCallId: string): Promise<boolean> {
  const url = grantIntentUrl()
  if (url === null) return false
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolCallId })
    })
    return res.ok
  } catch {
    return false
  }
}
