// 动作失败的提示：正文是原因和下一步，错误码和原始报错只在「复制详情」里。

import type { TFunction } from 'i18next'

import { toastError, toastSuccess, useToastStore, type ToastAction } from '@shared/state/toast'

import { describeError } from './describeError'

interface ToastFailureInput {
  /** 哪个动作失败。 */
  title: string
  error: unknown
  t: TFunction
  /** 默认用 describeError 的说法。标题已经写清原因和下一步时传 null。 */
  detail?: string | null
  /** 能挽回时的主要动作（例如「重新打开」），「复制详情」退到第二个。这样的提示不会自动消失。 */
  action?: ToastAction
}

export function toastFailure({ title, error, t, detail, action }: ToastFailureInput): number {
  const { message, details } = describeError(error, t)
  const copyDetails: ToastAction | undefined =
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
  return useToastStore.getState().push({
    variant: 'error',
    title,
    detail: detail === null ? undefined : (detail ?? message),
    ttlMs: action ? 0 : 8000,
    action: action ?? copyDetails,
    secondaryAction: action && copyDetails
  })
}
