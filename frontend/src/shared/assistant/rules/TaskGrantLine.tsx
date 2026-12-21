// 发送卡上「本任务内」授权的一行：登记没成功的说明、已授权加「撤销」、撤销后的结果。
// 收件人等不在这里出现；没有动画。

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { revokeStandingTaskGrant } from '@shared/api/standingRules'
import { toastFailure } from '@shared/lib/toastFailure'

import type { TaskGrantResult } from './taskGrant'

export function TaskGrantLine({
  grant,
  intentRejected
}: {
  grant: TaskGrantResult | null
  /** 批准前登记意图被拒（409 或请求失败）：这次没有设为本任务内 */
  intentRejected: boolean
}): React.JSX.Element | null {
  const { t } = useTranslation()
  const [state, setState] = React.useState<'idle' | 'revoking' | 'revoked'>('idle')

  if (grant?.status === 'granted') {
    if (state === 'revoked') {
      return <p className="text-aux text-ink-fg-2">{t('chat.standingRules.taskGrant.revoked')}</p>
    }
    const revoke = async (): Promise<void> => {
      setState('revoking')
      try {
        await revokeStandingTaskGrant(grant.grantId)
        setState('revoked')
      } catch (error) {
        setState('idle')
        toastFailure({ title: t('chat.standingRules.taskGrant.revokeFailed'), error, t })
      }
    }
    return (
      <p className="flex items-center gap-1.5 text-aux text-ink-fg-2">
        <span>{t('chat.standingRules.taskGrant.granted')}</span>
        <button
          type="button"
          disabled={state === 'revoking'}
          onClick={() => void revoke()}
          className="rounded-md px-1.5 py-0.5 font-medium text-coral hover:bg-coral/10 disabled:opacity-50"
        >
          {t('common.undo')}
        </button>
      </p>
    )
  }
  if (grant?.status === 'not_granted') {
    return <p className="text-aux text-ink-fg-2">{t('chat.standingRules.taskGrant.notGranted')}</p>
  }
  if (intentRejected) {
    return (
      <p className="text-aux text-ink-fg-2">{t('chat.standingRules.taskGrant.intentRejected')}</p>
    )
  }
  return null
}
