// 服务商连接、拉取模型失败时的说法。后端在 HTTP 200 的 `error` 字段里给英文原文，前缀固定
// （src/api/routers/llm_providers.py 的 _probe_provider / _fetch_provider_models /
// _outbound_base_problem）；请求本身失败则是抛出来的错误，交给 describeError。

import type { TFunction } from 'i18next'

import { describeError } from '@shared/lib/describeError'
import { redactSecrets } from '@shared/lib/redactSecrets'

/** 一次连接测试的结果，`error` 是后端给的原文或抛出来的错误。 */
export type ProviderTestOutcome = { ok: true; latencyMs: number } | { ok: false; error: unknown }

const KNOWN: ReadonlyArray<[RegExp, string]> = [
  [/^authentication failed|^completion probe failed \(HTTP 401\)/, 'authFailed'],
  [/^connection failed/, 'unreachable'],
  [/^base_url not configured/, 'noBaseUrl'],
  [/^base_url /, 'badBaseUrl'],
  [/^models endpoint not available/, 'noModelList']
]

export interface ProviderErrorText {
  message: string
  /** 已去掉密钥的原始报错，没有则为空串。 */
  details: string
  /** 认不出来的原文，`message` 只说得出「失败了」，要把它一起显示出来。 */
  unknown: boolean
}

/** `known`：这次请求用到的密钥原文，从原始报错里去掉。 */
export function providerErrorText(
  error: unknown,
  t: TFunction,
  known: readonly string[] = []
): ProviderErrorText {
  if (error != null && typeof error !== 'string') {
    const { message, details } = describeError(error, t)
    return { message, details: redactSecrets(details, known), unknown: false }
  }
  const raw = error ?? ''
  const key = KNOWN.find(([pattern]) => pattern.test(raw))?.[1]
  return {
    message: t(`settings.providers.test.${key ?? 'fail'}`),
    details: redactSecrets(raw, known),
    unknown: key === undefined && raw !== ''
  }
}
