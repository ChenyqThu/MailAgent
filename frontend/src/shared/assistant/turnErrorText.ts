/** 消息 status.error → 文本：字符串原样，Error 和 assistant-ui 包的 `{code, message}` 取 message，
 *  其余 JSON。直接 `JSON.stringify` 一个 Error 得到的是 `{}`，真正的原因会被吞掉。 */
export function turnErrorText(error: unknown): string | undefined {
  if (error == null) return undefined
  if (typeof error === 'string') return error
  if (typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message
  }
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}

export type TurnErrorKind = 'auth' | 'quota' | 'network' | 'busy' | 'unknown'

const BUSY = /E_RUN_ACTIVE/
const QUOTA =
  /insufficient[_ ](?:quota|balance)|credit balance is too low|CreditsError|rate[_ ]limit|too many requests|overloaded/i
const AUTH = /api[_ ]?key is missing|(?:invalid|incorrect)[^.]{0,20}api[_ -]?key/i
const NETWORK =
  /fetch failed|failed to fetch|network ?error|cannot connect|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|socket hang up/i

/** 按 streamError.ts 给的「HTTP {status} …」前缀和关键字归类，认不准就是 unknown。 */
export function classifyTurnError(detail: string): TurnErrorKind {
  if (BUSY.test(detail)) return 'busy'
  // 先看额度：有的服务把余额不足报成 400 或 401。
  if (QUOTA.test(detail)) return 'quota'
  const status = Number(/^HTTP (\d{3})\b/.exec(detail)?.[1] ?? 0)
  if (status === 401 || status === 403) return 'auth'
  if (status === 402 || status === 429) return 'quota'
  if (status >= 500) return 'network'
  // 其余 4xx 的正文里常带请求内容，关键字不可信。
  if (status !== 0) return 'unknown'
  if (AUTH.test(detail)) return 'auth'
  if (NETWORK.test(detail)) return 'network'
  return 'unknown'
}
