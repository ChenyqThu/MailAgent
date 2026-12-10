// 动作失败的提示：正文是原因和下一步，错误码和原始报错只在「复制详情」里。

import type { TFunction } from 'i18next'

import { toastError, toastSuccess, useToastStore } from '@shared/state/toast'

import { describeError } from './describeError'

interface ToastFailureInput {
  /** 哪个动作失败。 */
  title: string
  error: unknown
  t: TFunction
  /** 默认用 describeError 的说法。标题已经写清原因和下一步时传 null。 */
  detail?: string | null
}

export function toastFailure({ title, error, t, detail }: ToastFailureInput): number {
  const { message, details } = describeError(error, t)
  return useToastStore.getState().push({
    variant: 'error',
    title,
    detail: detail === null ? undefined : (detail ?? message),
    ttlMs: 8000,
    action:
      details === ''
        ? undefined
        : {
            label: t('common.copyDetails'),
            onClick: () => {
              Promise.resolve()
                .then(() => navigator.clipboard.writeText(details))
                .then(
                  () => toastSuccess(t('common.copied')),
                  () => toastError(t('common.copyFailed'))
                )
            }
          }
  })
}
