// 关注信号「为什么要留意」的一句话：后端给原因码和参数，句子按界面语言在这里组。

import type { TFunction } from 'i18next'

/** 与后端 ATTENTION_REASON_CODES（src/matters/attention.py）一致，文案键 matters.attention.reason.<code>。 */
export const ATTENTION_REASON_CODES = [
  'health_down_at_risk',
  'health_down_off_track',
  'deadline_near',
  'deadline_today',
  'wait_overdue',
  'action_overdue',
  'needs_review',
  'run_failed_manual',
  'run_failed_scheduled'
] as const

const KNOWN = new Set<string>(ATTENTION_REASON_CODES)

export interface AttentionReasonSource {
  kind: string
  reason?: { code: string; params?: Record<string, unknown> } | null
  /** 后端旧的整句原因。还没被重新计算过的老信号只有它。 */
  why?: string | null
}

/** 有认得的原因码就按码组句；否则回落旧的 why；都没有返回空串，由调用方不显示。 */
export function attentionReasonText(signal: AttentionReasonSource, t: TFunction): string {
  const reason = signal.reason
  if (reason && KNOWN.has(reason.code)) {
    return t(`matters.attention.reason.${reason.code}`, reason.params ?? {})
  }
  return signal.why?.trim() ?? ''
}
