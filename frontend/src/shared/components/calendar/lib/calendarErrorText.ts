// 日历写操作和同步失败时给用户看的话：原因加下一步。原始报错只进 console 和「复制详情」。

import type { useNavigate } from '@tanstack/react-router'
import type { TFunction } from 'i18next'

import { describeError } from '@shared/lib/describeError'
import { asWriteError } from '@shared/lib/ipcErrors'
import { toastFailure } from '@shared/lib/toastFailure'

export function calendarErrorText(err: unknown, t: TFunction): string {
  switch (asWriteError(err).code) {
    case 'E_CALDAV':
    case 'E_UPSTREAM':
      return t('calendar.writeErrors.unreachable', '连不上 Exchange 日历，请检查网络后重试')
    case 'E_NOT_FOUND':
      return t('calendar.writeErrors.notFound', '这场会已被组织者删除或改动，请刷新日历')
    case 'E_INVALID_ARG':
      return t('calendar.writeErrors.invalid', '内容不完整或格式不对，请检查后再试')
    case 'E_OCCURRENCE_NOT_ISOLATED':
      return t(
        'calendar.writeErrors.notIsolated',
        '这个周期会议的相邻场次日期有重叠，单独删除可能误删别的场次，请到 Outlook 里删除'
      )
    default:
      return describeError(err, t).message
  }
}

const AUTH_TEXT =
  /\b40[13]\b|unauthori[sz]ed|forbidden|authenticat|invalid_grant|AADSTS|token (has )?expired/i
const TIMEOUT_TEXT = /timed?[ -]?out/i
const UNREACHABLE_TEXT =
  /connect|refused|unreachable|resolve|getaddrinfo|max retries|reset by peer|\b50[234]\b/i

/** auth：邮箱登录失效，再同步一次也会失败，下一步是去「设置 → 账户与同步」重新登录。 */
export type CalendarErrorKind = 'auth' | 'network' | 'other'

/** 后台同步留下的原始异常文字归类，与 `calendarSyncErrorText` 同一套判断。 */
export function calendarSyncErrorKind(lastError: string): CalendarErrorKind {
  if (AUTH_TEXT.test(lastError)) return 'auth'
  if (TIMEOUT_TEXT.test(lastError) || UNREACHABLE_TEXT.test(lastError)) return 'network'
  return 'other'
}

/** 抛出来的错误归类。E_AUTH 一类是本机接口的身份校验，重新登录邮箱解决不了，不算 auth。 */
export function calendarErrorKind(err: unknown): CalendarErrorKind {
  const { code, message } = asWriteError(err)
  if (code === undefined || code === 'E_CALDAV' || code === 'E_UPSTREAM') {
    return calendarSyncErrorKind(message)
  }
  return code === 'E_NETWORK' || code === 'E_TIMEOUT' ? 'network' : 'other'
}

/** 后台同步留下的是原始异常文字（`str(e)`），没有错误码，只能按字面归成几类原因。返回的是
 *  半句话，嵌在「同步失败：{cause}」这类句子里用。 */
export function calendarSyncErrorText(lastError: string, t: TFunction): string {
  if (AUTH_TEXT.test(lastError)) {
    return t('calendar.syncErrors.auth', '邮箱登录已失效，请到「设置 → 账户与同步」重新登录')
  }
  if (TIMEOUT_TEXT.test(lastError)) {
    return t('calendar.syncErrors.timeout', '服务器太久没有响应')
  }
  if (UNREACHABLE_TEXT.test(lastError)) {
    return t('calendar.syncErrors.unreachable', '连不上 Exchange 日历')
  }
  return t('calendar.syncErrors.other', '服务器返回了意外的结果')
}

/** 重发同一个请求也不会成功的错误，不给「重试」。 */
const NOT_RETRYABLE = new Set([
  'E_NOT_FOUND',
  'E_INVALID_ARG',
  'E_OCCURRENCE_NOT_ISOLATED',
  'E_AUTH',
  'E_AUTH_FAILED'
])

/** 「去重新登录」：日历同步依赖邮箱账户的登录，重新登录在「设置 → 账户与同步」。 */
export function openAccountSettings(navigate: ReturnType<typeof useNavigate>): void {
  void navigate({ to: '/settings', search: { tab: 'accounts' } })
}

/** 日历操作失败的提示。原因由调用方用 `calendarErrorText` 写进 `title` 或 `detail`，这里不再补
 *  第二行，免得同一句原因出现两遍。`onRetry` 重发同一个请求，带了它的提示不会自动消失；超时的
 *  写入可能已经生效，重复执行会产生副作用的操作（新建日程）不要传。邮箱登录失效时重发没有用，
 *  不给「重试」；传了 `onReauth` 就换成「去重新登录」。 */
export function toastCalendarFailure(input: {
  title: string
  detail?: string
  error: unknown
  t: TFunction
  onRetry?: () => void
  onReauth?: () => void
}): void {
  const { title, detail, error, t, onRetry, onReauth } = input
  console.error('[calendar]', title, error)
  const code = asWriteError(error).code
  const auth = calendarErrorKind(error) === 'auth'
  toastFailure({
    title,
    error,
    t,
    detail: detail ?? null,
    action: auth
      ? onReauth && { label: t('calendar.error.reauth', '去重新登录'), onClick: onReauth }
      : onRetry && !(code && NOT_RETRYABLE.has(code))
        ? { label: t('calendar.error.retry', '重试'), onClick: onRetry }
        : undefined
  })
}
