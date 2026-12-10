// 日历写操作和同步失败时给用户看的话：原因加下一步。原始报错只进 console，不上界面。

import type { TFunction } from 'i18next'

import { describeError } from '@shared/lib/describeError'
import { asWriteError } from '@shared/lib/ipcErrors'
import { useToastStore } from '@shared/state/toast'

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

/** 重发同一个请求也不会成功的错误，不给「重试」。 */
const NOT_RETRYABLE = new Set(['E_NOT_FOUND', 'E_INVALID_ARG', 'E_OCCURRENCE_NOT_ISOLATED'])

/** 日历操作失败的提示，停留 8 秒。`onRetry` 重发同一个请求；超时的写入可能已经生效，重复执行
 *  会产生副作用的操作（新建日程）不要传。 */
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
  useToastStore.getState().push({
    variant: 'error',
    title,
    detail,
    ttlMs: 8000,
    action:
      onRetry && !(code && NOT_RETRYABLE.has(code))
        ? { label: t('calendar.error.retry', '重试'), onClick: onRetry }
        : undefined
  })
}
