// 把抛出来的错误翻成给人看的一句话（原因 + 下一步，core.json 的 errors.*）。
//
// 约定（D10）：读接口失败一律抛错，只有 404 仍按「空」返回。界面按 isPending → isError →
// 空 → 有数据 的顺序判断，失败落 QueryErrorState（已有旧数据时落 StaleDataNotice），
// 不要落进空态 —— 空态那句话会被读成「你没有数据」。
//
// 错误码、HTTP 状态和原始报错只放进 `details`，供「复制详情」用，不进正文。标题由调用方写
// 「哪个动作失败」。领域 helper（runErrorText 等）只处理本领域特有的码，其余交给这里。

import type { TFunction } from 'i18next'

import { asWriteError } from './ipcErrors'
import { redactSecrets } from './redactSecrets'

export type ErrorKind =
  | 'network'
  /** 邮件账户登录失败：去账户设置处理。 */
  | 'auth'
  /** 本机后台服务没认出这次请求（令牌失效、写入没带身份）：重新打开应用，与邮件账户无关。 */
  | 'session'
  /** 后台按规则拒绝这个操作（功能关闭、只读、越界）：重新打开应用也没用。 */
  | 'forbidden'
  | 'conflict'
  | 'notFound'
  | 'invalid'
  | 'upstream'
  | 'rateLimited'
  | 'timeout'
  | 'server'
  | 'generic'

export interface DescribedError {
  kind: ErrorKind
  /** errors.<kind>：直接给用户看的原因和下一步。 */
  message: string
  /** 「复制详情」的内容：错误码、HTTP 状态、原始报错、hint，一行一项；密钥和请求头的值已去掉。 */
  details: string
}

const KIND_BY_CODE: Readonly<Record<string, ErrorKind>> = {
  E_NETWORK: 'network',
  E_AUTH: 'session',
  E_AUTH_FAILED: 'session',
  // 服务端：功能开关关着时端点拒绝（403）。
  E_DISABLED: 'forbidden',
  E_VERSION_CONFLICT: 'conflict',
  E_CONFLICT: 'conflict',
  E_NOT_FOUND: 'notFound',
  E_INVALID_ARG: 'invalid',
  E_UPSTREAM: 'upstream',
  E_RATE_LIMITED: 'rateLimited',
  E_TIMEOUT: 'timeout',
  E_INTERNAL: 'server'
}

/** 登录邮件账户失败没有自己的错误码，和其他上游失败一起报 E_UPSTREAM，只能认后端自己写的这两句
 *  前缀（src/mail/backend/imap_client.py）。 */
const MAIL_LOGIN_FAILED = /SMTP AUTH failed|IMAP LOGIN (?:failed|error)/

/** 后端「没认出身份」和「这个操作不允许」都报 E_AUTH_FAILED 403，只能按原文区分。身份类的原文见
 *  src/api/auth.py 和 src/cli/auth.py。 */
const IDENTITY_REJECTED = /\bJWT\b|local token|API[ _]key|email (?:allowlist|not allowed)/i

interface ErrorFields {
  code?: string
  message: string
  hint?: string
  httpStatus?: number
}

function readFields(err: unknown): ErrorFields {
  if (err instanceof Error) {
    const extra = err as Error & { hint?: unknown; httpStatus?: unknown }
    return {
      ...asWriteError(err),
      hint: typeof extra.hint === 'string' ? extra.hint : undefined,
      httpStatus: typeof extra.httpStatus === 'number' ? extra.httpStatus : undefined
    }
  }
  // 服务端 JSON 里的 `{ code, message }`（run.error、dispatch.error 等）不是 Error 实例。
  if (typeof err === 'object' && err !== null) {
    const obj = err as Record<string, unknown>
    return {
      code: typeof obj.code === 'string' ? obj.code : undefined,
      message: typeof obj.message === 'string' ? obj.message : '',
      hint: typeof obj.hint === 'string' ? obj.hint : undefined,
      httpStatus: typeof obj.httpStatus === 'number' ? obj.httpStatus : undefined
    }
  }
  return { message: String(err) }
}

function kindOfStatus(status: number | undefined): ErrorKind {
  if (status === undefined) return 'generic'
  if (status === 401) return 'session'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'notFound'
  if (status === 409) return 'conflict'
  if (status === 422) return 'invalid'
  if (status === 429) return 'rateLimited'
  if (status >= 500) return 'server'
  return 'generic'
}

/** 只要归类、不要文案时用（例如判断是不是连不上后台）。 */
export function errorKindOf(err: unknown): ErrorKind {
  const { code, httpStatus, message } = readFields(err)
  if (MAIL_LOGIN_FAILED.test(message)) return 'auth'
  const kind = (code !== undefined ? KIND_BY_CODE[code] : undefined) ?? kindOfStatus(httpStatus)
  return kind === 'session' && httpStatus === 403 && !IDENTITY_REJECTED.test(message)
    ? 'forbidden'
    : kind
}

export interface DescribeErrorOptions {
  /**
   * 本领域特有的失败原因，按错误码（`E_CONFLICT`）或 HTTP 状态（`409`、`422`）给出整句文案，
   * 同时命中时错误码优先。通用说法对不上这个场景时用（例如 409 在这里是「ID 已被占用」，不是
   * 「内容已在别处被修改」）。文案由调用方用 t() 取好，写清原因和下一步。
   */
  codeText?: Partial<Record<string, string>>
}

export function describeError(
  err: unknown,
  t: TFunction,
  opts?: DescribeErrorOptions
): DescribedError {
  const fields = readFields(err)
  const kind = errorKindOf(err)
  const details = [
    fields.code !== undefined ? `code: ${fields.code}` : null,
    fields.httpStatus !== undefined ? `HTTP: ${fields.httpStatus}` : null,
    fields.message !== '' ? `message: ${fields.message}` : null,
    fields.hint !== undefined ? `hint: ${fields.hint}` : null
  ]
    .filter((line): line is string => line !== null)
    .join('\n')
  const override =
    (fields.code !== undefined ? opts?.codeText?.[fields.code] : undefined) ??
    (fields.httpStatus !== undefined ? opts?.codeText?.[String(fields.httpStatus)] : undefined)
  return { kind, message: override ?? t(`errors.${kind}`), details: redactSecrets(details) }
}
