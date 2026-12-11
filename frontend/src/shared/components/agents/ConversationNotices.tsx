// 对话正文读取失败、AI 引擎没连上时的提示：有正文可看时是顶部横条，没有时占满正文区。

import { useTranslation } from 'react-i18next'
import { PlugZap, RefreshCw, X } from 'lucide-react'

import type { ChatError } from '@shared/hooks/useGeneralChat'
import { CopyDetailsButton, QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { describeError } from '@shared/lib/describeError'

function titleKeyOf(error: ChatError): string {
  if (error.code !== 'E_LOAD') return 'chat.error.upstream'
  if (error.op === 'list') return 'agentView.historyLoadFailed'
  if (error.op === 'older') return 'chat.error.olderLoadFailed'
  return 'agentView.messagesLoadFailed'
}

export function ConversationErrorNotice({
  error,
  retrying,
  disabledReason,
  onRetry,
  onDismiss
}: {
  error: ChatError
  retrying: boolean
  /** 现在不能重试的原因；undefined = 可以。 */
  disabledReason?: string
  onRetry: () => void
  onDismiss: () => void
}): React.JSX.Element {
  const { t } = useTranslation()
  const { message, details } = describeError(error.cause ?? error, t)
  const reload = (
    <Button
      variant="secondary"
      size="sm"
      disabled={retrying || disabledReason !== undefined}
      onClick={onRetry}
    >
      <RefreshCw strokeWidth={2} />
      {t(retrying ? 'chat.pagination.loadingOlder' : 'common.reload')}
    </Button>
  )
  return (
    <div
      role="alert"
      data-chat-error-notice
      className="mx-3 my-2 flex flex-wrap items-center gap-2 rounded-md border border-fail/30 bg-fail/10 px-3 py-2 text-aux text-fail"
    >
      <span className="min-w-[8rem] flex-1">
        {t(titleKeyOf(error))}
        {error.code === 'E_LOAD' && (
          <span className="block text-meta text-ink-fg-2">{message}</span>
        )}
      </span>
      {error.op !== undefined &&
        (disabledReason !== undefined ? (
          <HoverTip text={disabledReason} side="bottom">
            {reload}
          </HoverTip>
        ) : (
          reload
        ))}
      <CopyDetailsButton details={details} />
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t('common.close')}
        className="grid size-6 shrink-0 place-items-center rounded-md text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg-1"
      >
        <X size={14} strokeWidth={2} />
      </button>
    </div>
  )
}

export function ConversationLoadFailed({
  error,
  retrying,
  onRetry
}: {
  error: ChatError
  retrying: boolean
  onRetry: () => void
}): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <QueryErrorState
      fill
      title={t(titleKeyOf(error))}
      retryLabel={t(retrying ? 'chat.pagination.loadingOlder' : 'common.reload')}
      retrying={retrying}
      onRetry={onRetry}
      error={error.cause ?? error}
    />
  )
}

/** 没有历史消息可看、AI 引擎也没连上。 */
export function EngineUnavailable({
  onRetry,
  retrying
}: {
  /** undefined = 引擎没有启动，重新探测没有用。 */
  onRetry?: () => void
  retrying: boolean
}): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <div data-gateway-error-notice className="flex min-h-0 flex-1 flex-col">
      <EmptyState
        fill
        icon={<PlugZap size={20} strokeWidth={1.75} className="text-coral" />}
        title={t(onRetry ? 'chat.aiSdk.unavailableEmpty' : 'chat.aiSdk.notStarted')}
        action={
          onRetry && (
            <Button variant="secondary" size="sm" disabled={retrying} onClick={onRetry}>
              <RefreshCw strokeWidth={2} />
              {t('chat.aiSdk.retryProbe')}
            </Button>
          )
        }
      />
    </div>
  )
}
