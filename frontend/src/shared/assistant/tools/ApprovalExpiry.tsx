import { useTranslation } from 'react-i18next'

/** 发送卡上的到期提示：快到期时倒数，到期后说明没有发出。`remainingMs` 见 useSendApprovalGate。 */
export function ApprovalExpiry({
  remainingMs,
  expiredText
}: {
  remainingMs: number | null
  expiredText: string
}): React.JSX.Element | null {
  const { t } = useTranslation()
  if (remainingMs === null) return null
  if (remainingMs <= 0) return <span className="text-aux text-fail">{expiredText}</span>
  const total = Math.ceil(remainingMs / 1000)
  const mm = Math.floor(total / 60)
  const ss = String(total % 60).padStart(2, '0')
  return (
    <span className="text-aux text-ink-fg-3">
      {t('chat.approvalShell.countdown', { time: `${mm}:${ss}` })}
    </span>
  )
}
