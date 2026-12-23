// chat-panel P4 Phase 01 — Thread shell (assistant-ui ThreadPrimitive).
//
// The viewport + message list of a read-only transcript. Messages route to the
// MailAgent-token renderers (message.tsx). `pendingSlot` lets the panel inject
// the legacy ConfirmToolDialog fallback inside the scroll area, after the
// messages — exactly where the legacy MessageList renders it (bottom of stream,
// "the AI wants to run X, authorize"). `emptyState` shows when there are no
// messages. assistant-ui's Viewport owns auto-scroll, matching legacy behavior.

import { ThreadPrimitive, useAuiState } from '@assistant-ui/react'
import { ArrowDown } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { cn } from '@shared/lib/cn'
import { ThreadReadOnlyContext } from './threadReadOnlyContext'
import { AssistantMessage, EditComposer, SystemMessage, UserMessage } from './message'
import { HoverTip } from '@shared/components/ui/HoverTip'

interface AssistantThreadProps {
  /** Rendered inside the viewport after the messages — the panel passes the
   *  pending-confirmation ConfirmToolDialog here so it scrolls with the stream. */
  pendingSlot?: React.ReactNode
  /** Shown by ThreadPrimitive.Empty when the thread has no messages. */
  emptyState?: React.ReactNode
}

const THREAD_MESSAGE_COMPONENTS = {
  UserMessage,
  AssistantMessage,
  EditComposer,
  SystemMessage
}

function AssistantScrollToBottom(): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <HoverTip asChild text={t('agentView.scrollToBottom')}>
      <ThreadPrimitive.ScrollToBottom asChild>
        <button
          type="button"
          aria-label={t('agentView.scrollToBottom')}
          className="absolute bottom-3 left-1/2 z-10 grid size-9 -translate-x-1/2 place-items-center rounded-full border border-[var(--hairline)] bg-ink-2 text-ink-fg-1 shadow-md transition-colors duration-fast hover:bg-ink-3 disabled:invisible"
        >
          <ArrowDown size={16} strokeWidth={2} />
        </button>
      </ThreadPrimitive.ScrollToBottom>
    </HoverTip>
  )
}

export function AssistantThread({
  pendingSlot,
  emptyState
}: AssistantThreadProps): React.JSX.Element {
  const isEmpty = useAuiState((s) => s.thread.messages.length === 0)
  return (
    // 每条消息里的追问建议（message.tsx）读它，只读的对话里不出。
    <ThreadReadOnlyContext.Provider value>
      {/* --aa-cutout：回合头像行圆点外那圈挖空的颜色，要等于这里的底色（ink-1）。 */}
      <ThreadPrimitive.Root className="relative flex min-h-0 flex-1 flex-col bg-ink-1 text-ink-fg [--aa-cutout:rgb(var(--ink-1))]">
        <ThreadPrimitive.ViewportProvider>
          <div className="relative flex min-h-0 flex-1 flex-col">
            <ThreadPrimitive.Viewport
              turnAnchor="top"
              className={cn(
                'scrollbar-thin flex min-h-0 flex-1 flex-col overflow-y-auto scroll-smooth px-4 py-4',
                !isEmpty && 'chat-viewport-fade'
              )}
            >
              <ThreadPrimitive.Empty>{emptyState}</ThreadPrimitive.Empty>
              <ThreadPrimitive.Messages components={THREAD_MESSAGE_COMPONENTS} />
              {pendingSlot}
              <ThreadPrimitive.If empty={false}>
                <div className="min-h-2 shrink-0" />
              </ThreadPrimitive.If>
            </ThreadPrimitive.Viewport>
            <AssistantScrollToBottom />
          </div>
        </ThreadPrimitive.ViewportProvider>
      </ThreadPrimitive.Root>
    </ThreadReadOnlyContext.Provider>
  )
}
