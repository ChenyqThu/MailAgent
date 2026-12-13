// 日历写操作和同步失败时给用户看的话：原因加下一步。原始报错只进 console 和「复制详情」。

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

/** 后台同步留下的是原始异常文字（`str(e)`），没有错误码，只能按字面归成几类原因。返回的是
 *  半句话，嵌在「同步失败：{cause}」这类句子里用。 */
export function calendarSyncErrorText(lastError: string, t: TFunction): string {
  if (/\b40[13]\b|unauthori[sz]ed|forbidden|authenticat|invalid_grant|AADSTS|token (has )?expired/i.test(lastError)) {
    return t('calendar.syncErrors.auth', '邮箱登录已失效，请到「设置 → 账户与同步」重新登录')
  }
  if (/timed?[ -]?out/i.test(lastError)) {
    return t('calendar.syncErrors.timeout', '服务器太久没有响应')
  }
  if (
    /connect|refused|unreachable|resolve|getaddrinfo|max retries|reset by peer|\b50[234]\b/i.test(
      lastError
    )
  ) {
    return t('calendar.syncErrors.unreachable', '连不上 Exchange 日历')
  }
  return t('calendar.syncErrors.other', '服务器返回了意外的结果')
}

/** 重发同一个请求也不会成功的错误，不给「重试」。 */
const NOT_RETRYABLE = new Set(['E_NOT_FOUND', 'E_INVALID_ARG', 'E_OCCURRENCE_NOT_ISOLATED'])

/** 日历操作失败的提示。原因由调用方用 `calendarErrorText` 写进 `title` 或 `detail`，这里不再补
 *  第二行，免得同一句原因出现两遍。`onRetry` 重发同一个请求，带了它的提示不会自动消失；超时的
 *  写入可能已经生效，重复执行会产生副作用的操作（新建日程）不要传。 */
export function toastCalendarFailure(input: {
  title: string
  detail?: string
  error: unknown
  t: TFunction
  onRetry?: () => void
}): void {
  const { title, detail, error, t, onRetry } = input
  console.error('[calendar]', title, error)
  const code = asWriteError(error).code
  toastFailure({
    title,
    error,
    t,
    detail: detail ?? null,
    action:
      onRetry && !(code && NOT_RETRYABLE.has(code))
        ? { label: t('calendar.error.retry', '重试'), onClick: onRetry }
        : undefined
  })
}
