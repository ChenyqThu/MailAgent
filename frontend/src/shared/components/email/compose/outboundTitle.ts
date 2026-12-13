// 一封外发邮件在各个阶段的提示标题：排队、发出、失败、结果未知用同一种写法，都写明主题和
// 收件人。连着发几封，或者失败提示隔了一阵才出现时，才对得上是哪一封。

import type { TFunction } from 'i18next'

export interface OutboundMessage {
  subject: string
  to: readonly string[]
  cc?: readonly string[]
  bcc?: readonly string[]
}

/** queued：还在撤销窗口里。sent：已发出。failed：确定没有发出。unknown：后台在发出的当口
 *  退出过，不知道发没发出去（不能说成「没有发出」，否则用户会再发一遍）。 */
export type OutboundState = 'queued' | 'sent' | 'failed' | 'unknown'

export function outboundTitle(
  message: OutboundMessage,
  state: 'queued',
  t: TFunction,
  /** 还有多少秒发出。 */
  seconds: number
): string
export function outboundTitle(
  message: OutboundMessage,
  state: Exclude<OutboundState, 'queued'>,
  t: TFunction
): string
export function outboundTitle(
  message: OutboundMessage,
  state: OutboundState,
  t: TFunction,
  seconds?: number
): string {
  const recipients = [...message.to, ...(message.cc ?? []), ...(message.bcc ?? [])]
  const name =
    recipients.length === 0
      ? t('outbound.noRecipient')
      : recipients.length === 1
        ? recipients[0]
        : t('outbound.recipients', { name: recipients[0], others: recipients.length - 1 })
  const subject = message.subject.trim()
  return subject === ''
    ? t(`outbound.${state}NoSubject`, { name, n: seconds })
    : t(`outbound.${state}`, { subject, name, n: seconds })
}
