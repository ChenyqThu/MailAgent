// 邮件标记 / 归档 / 置顶是对哪封邮件做的。
// 主题和发件人按编号现查，不用模型给的说法；查不到就说没查到。

import { useQuery } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { HoverTip } from '@shared/components/ui/HoverTip'
import { useMailApi } from '@shared/hooks/useMailApi'
import { qk } from '@shared/lib/queryKeys'
import { useActiveEmail } from '@shared/state/active-email'

export function EmailActionTarget({
  internalId
}: {
  internalId: number | null
}): React.JSX.Element {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  // 对话也会渲染在没有 router 的地方。
  const router = useRouter({ warn: false })
  const { data: email, isLoading } = useQuery({
    queryKey: qk.email.detail(internalId),
    queryFn: () => mailApi.email.get(internalId as number),
    enabled: internalId !== null,
    staleTime: 30_000
  })

  if (isLoading) {
    return (
      <span className="text-aux text-ink-fg-3">{t('chat.approvalActionCard.emailLoading')}</span>
    )
  }
  if (!email) {
    return (
      <span className="text-aux text-ink-fg-2">
        {internalId === null
          ? t('chat.approvalActionCard.emailUnspecified')
          : t('chat.approvalActionCard.emailRefFallback', { id: internalId })}
      </span>
    )
  }
  const subject = email.subject?.trim() || t('chat.approvalActionCard.noSubject')
  const sender = email.sender_name?.trim() || email.sender
  const label = sender
    ? t('chat.approvalActionCard.emailRef', { subject, sender })
    : t('chat.approvalActionCard.emailRefNoSender', { subject })
  if (!router) return <span className="text-aux text-ink-fg-2">{label}</span>
  return (
    <HoverTip asChild text={t('chat.approvalActionCard.openEmail')}>
      <button
        type="button"
        onClick={() => {
          useActiveEmail.getState().setActive(email.internal_id, { navTarget: true })
          void router.navigate({ to: '/' })
        }}
        className="max-w-full break-words text-left text-aux text-ink-fg-2 underline decoration-ink-border underline-offset-2 transition-colors duration-fast hover:text-ink-fg"
      >
        {label}
      </button>
    </HoverTip>
  )
}
