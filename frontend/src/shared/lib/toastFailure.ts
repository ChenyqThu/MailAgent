// 动作失败的提示：正文是原因和下一步，错误码和原始报错只在「复制详情」里。

import type { TFunction } from 'i18next'

import {
  toastError,
  toastSuccess,
  useToastStore,
  type ToastAction,
  type ToastInput
} from '@shared/state/toast'

import { describeError } from './describeError'
import { redactSecrets } from './redactSecrets'

interface ToastFailureInput {
  /** 哪个动作失败。 */
  title: string
  /**
   * 抛出来的错误。没有 error 对象的汇总提示（一批里有几条没成功）传 null：这时不补原因，
   * 第二行只有调用方给的 `detail`。
   */
  error: unknown
  t: TFunction
  /** 默认用 describeError 的说法。标题已经写清原因和下一步时传 null。 */
  detail?: string | null
  /** 追加进「复制详情」的原文（逐条失败明细等）。密钥会先去掉。 */
  details?: string
  /** 能挽回时的主要动作（例如「重新打开」），「复制详情」退到第二个。这样的提示不会自动消失。 */
  action?: ToastAction
  /** 提示关掉时调用（同 ToastInput.onClose）。 */
  onClose?: ToastInput['onClose']
}

export function toastFailure({
  title,
  error,
  t,
  detail,
  details: extra,
  action,
  onClose
}: ToastFailureInput): number {
  const described = error === null ? null : describeError(error, t)
  const details = [described?.details, extra !== undefined ? redactSecrets(extra) : undefined]
    .filter((part) => part !== undefined && part !== '')
    .join('\n')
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
    detail: detail === null ? undefined : (detail ?? described?.message),
    ttlMs: action ? 0 : 8000,
    action: action ?? copyDetails,
    secondaryAction: action && copyDetails,
    onClose
  })
}
