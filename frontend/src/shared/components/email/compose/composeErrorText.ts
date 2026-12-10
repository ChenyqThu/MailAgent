// 发送、存草稿、传附件失败时的原因和下一步。只按错误归类，不匹配服务端的消息文本。

import type { TFunction } from 'i18next'

import { errorKindOf } from '@shared/lib/describeError'

/** 撰写有更准的说法时返回它；undefined = 用 describeError 的通用说法。 */
export function composeErrorDetail(error: unknown, t: TFunction): string | undefined {
  switch (errorKindOf(error)) {
    case 'auth':
      return t('compose.error.auth')
    case 'upstream':
      return t('compose.error.upstream')
    default:
      return undefined
  }
}

/** 发送和存草稿提交的是整封信：内容不合规时，能改的只有收件人和附件。 */
export function composeSubmitErrorDetail(error: unknown, t: TFunction): string | undefined {
  // 本地拦下的，原因已经写成了给用户看的话。
  if ((error as { code?: string } | null)?.code === 'E_FORWARD_ATTACH') {
    return (error as Error).message
  }
  return errorKindOf(error) === 'invalid'
    ? t('compose.error.invalid')
    : composeErrorDetail(error, t)
}
