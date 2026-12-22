// Teams 发送失败的说法。错误码有两个来源：消息行上的 errorCode（桥接层的 BridgeErrorCode 和
// src/teams/outbound.py 自己写的码），以及点「发送」「重试」时接口返回的错误。
import type { TFunction } from 'i18next'

import type { TeamsOutboundItemDto } from '@shared/api/teams'
import { describeError, type DescribedError } from '@shared/lib/describeError'
import { asWriteError } from '@shared/lib/ipcErrors'

const RESULT_UNKNOWN = 'E_SEND_RESULT_UNKNOWN'

function textByCode(t: TFunction): Partial<Record<string, string>> {
  const signIn = t('teams.outbound.error.signIn')
  const tooFast = t('teams.outbound.error.tooFast')
  const unreachable = t('teams.outbound.error.unreachable')
  const attachment = t('teams.outbound.error.attachment')
  const bridge = t('teams.outbound.error.bridge')
  const gone = t('teams.outbound.error.gone')
  return {
    AUTH_REQUIRED: signIn,
    AUTH_EXPIRED: signIn,
    REAUTH_REQUIRED: signIn,
    FORBIDDEN: t('teams.outbound.error.refused'),
    THROTTLED: tooFast,
    CIRCUIT_OPEN: tooFast,
    E_RATE_LIMIT_EXCEEDED: tooFast,
    E_CONVERSATION_RATE_LIMIT: tooFast,
    SYNC_PAUSED: t('teams.outbound.error.paused'),
    NOT_FOUND: gone,
    E_CONVERSATION_NOT_FOUND: gone,
    INVALID_INPUT: t('teams.outbound.error.content'),
    // 发出请求之后才断的会记成「确认发送状态中」，落到「失败」的都是发之前就没连上。
    TIMEOUT: unreachable,
    NETWORK_ERROR: unreachable,
    UPSTREAM_ERROR: unreachable,
    BROWSER_ERROR: bridge,
    KEY_UNAVAILABLE: bridge,
    E_ACCOUNT_CHANGED: t('teams.outbound.error.account'),
    E_INVALID_ATTACHMENT_STAGE: attachment,
    E_ATTACHMENT_HASH_MISMATCH: attachment,
    E_CHANNEL_FILE_UNSUPPORTED: t('teams.composer.channelAttachUnsupported'),
    E_CONVERSATION_INITIALIZED_RETRY_REQUIRED: t('teams.outbound.error.chatReady'),
    E_MENTION_NOT_MEMBER: t('teams.outbound.error.mention'),
    E_DUPLICATE_CONTENT: t('teams.outbound.error.duplicate'),
    E_DISABLED: t('teams.outbound.error.disabled'),
    [RESULT_UNKNOWN]: t('teams.outbound.error.notSure')
  }
}

/** 点「发送」「重试」时接口报的错。 */
export function describeTeamsSendError(error: unknown, t: TFunction): DescribedError {
  const codeText = textByCode(t)
  // 同步暂停没有自己的码，和别的状态冲突共用 E_INVALID_STATE，靠 503 区分。
  if (asWriteError(error).code === 'E_INVALID_STATE') {
    codeText['503'] = t('teams.outbound.error.paused')
  }
  return describeError(error, t, { codeText })
}

/** 失败的消息行上写的原因。`uncertain`：后端查过会话，仍不能确定有没有发出。 */
export function describeFailedOutbound(
  outbound: Pick<TeamsOutboundItemDto, 'errorCode' | 'errorMessage'>,
  t: TFunction
): { message: string; details: string; uncertain: boolean } {
  const code = outbound.errorCode ?? undefined
  const { details } = describeError({ code, message: outbound.errorMessage ?? '' }, t)
  return {
    message:
      (code !== undefined ? textByCode(t)[code] : undefined) ?? t('teams.outbound.error.generic'),
    details,
    uncertain: code === RESULT_UNKNOWN
  }
}
