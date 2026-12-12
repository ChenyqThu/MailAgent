// 独立的对话窗口：一封邮件的 AI 对话占满整窗，可以摆在 Mail.app 旁边。
//
// 主进程经 `?popout=1&email=N[&session=S]` 打开它，renderer/main.tsx 在首次渲染前写进
// usePopoutMode。带 session 就接着那场聊，不带则新开一场并把这封邮件作为上下文。
//
// 正文与主窗口的 dock 是同一个 AgentConversation。这个窗口没有应用路由（没有侧栏、列表、设置页），
// 而对话里有些按钮会跳到那些页面：给它们一个只会提示「请到主窗口打开」的路由。

import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
  type AnyRouter
} from '@tanstack/react-router'
import { PenSquare } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { InspectorProvider } from '@shared/assistant/inspector/InspectorProvider'
import { InspectorTogglePill } from '@shared/assistant/inspector/InspectorTogglePill'
import { SessionInspectorPane } from '@shared/assistant/inspector/SessionInspectorPane'
import { ChatModalHistoryDropdown } from '@shared/assistant/modal/ChatModalHistoryDropdown'
import { useActiveSessionItem } from '@shared/assistant/modal/useActiveSessionItem'
import { AgentConversation } from '@shared/components/agents/AgentConversation'
import { titleOf } from '@shared/components/agents/sessionTitle'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useGeneralChat } from '@shared/hooks/useGeneralChat'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { useMailApi } from '@shared/hooks/useMailApi'
import i18n from '@shared/i18n'
import { listStatusOf } from '@shared/lib/listStatus'
import { qk } from '@shared/lib/queryKeys'
import { useActiveEmail } from '@shared/state/active-email'
import { usePopoutMode } from '@shared/state/popout-mode'
import { toastInfo } from '@shared/state/toast'

import { ChatPanelBoundary } from './ChatPanelBoundary'

function createMainWindowOnlyRouter(): AnyRouter {
  const router: AnyRouter = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory()
  })
  router.navigate = async () => {
    toastInfo(i18n.t('chat.popout.mainWindowOnly'))
  }
  return router
}

export function PopoutShell(): React.ReactElement {
  const { t } = useTranslation()
  const [router] = useState(createMainWindowOnlyRouter)
  const mailApi = useMailApi()
  const emailId = usePopoutMode((s) => s.emailId)
  const sessionId = usePopoutMode((s) => s.sessionId)
  const setActive = useActiveEmail((s) => s.setActive)
  const chat = useGeneralChat()

  useEffect(() => {
    if (emailId !== null) setActive(emailId)
  }, [emailId, setActive])

  useKeymapShortcut('chatNew', chat.newSession, { allowInEditable: true })

  const selectSession = chat.selectSession
  useEffect(() => {
    if (sessionId !== null) void selectSession(sessionId)
  }, [sessionId, selectSession])

  const sessionsQ = useQuery({
    queryKey: [...qk.chat.allSessions(), 'interactive'] as const,
    queryFn: () => mailApi.chat.listAllSessions({ includeArchived: true, origin: 'interactive' }),
    staleTime: 10_000
  })
  const items = sessionsQ.data ?? []
  const { activeItem, lookup } = useActiveSessionItem(chat, items)

  return (
    <RouterContextProvider router={router}>
      <InspectorProvider sessionKey={`popout:${chat.activeSessionId ?? 'new'}`} shortcutEnabled>
        {/* 主题 v2 — 不给不透明底：独立窗口同样走「一块玻璃」，基底 tint 由 body::before 提供。 */}
        <div className="flex h-screen w-screen flex-col">
          {/* 无边框窗口靠这一条拖动；左侧 78px 给系统的红绿灯让位。 */}
          <div
            className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--hairline)] pl-[78px] pr-3"
            style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
          >
            <div className="min-w-0 flex-1">
              <div
                className="inline-block max-w-full align-middle"
                style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
              >
                <ChatModalHistoryDropdown
                  title={activeItem ? titleOf(activeItem, t) : t('chat.modal.newChat')}
                  items={items}
                  status={listStatusOf(sessionsQ)}
                  onRetry={() => void sessionsQ.refetch()}
                  activeSessionId={chat.activeSessionId}
                  onSelect={(id) => void chat.selectSession(id)}
                />
              </div>
            </div>
            <div
              className="flex shrink-0 items-center gap-0.5"
              style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
            >
              <InspectorTogglePill compact />
              <HoverTip text={t('chat.modal.newSession')} shortcut="chatNew" side="bottom" portal>
                <button
                  type="button"
                  onClick={chat.newSession}
                  aria-label={t('chat.modal.newSession')}
                  className="grid size-7 shrink-0 place-items-center rounded-md text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
                >
                  <PenSquare size={15} strokeWidth={2} />
                </button>
              </HoverTip>
            </div>
          </div>
          <div className="relative flex min-h-0 flex-1 flex-col">
            <ChatPanelBoundary resetKeys={[chat.activeSessionId]}>
              <AgentConversation
                chat={chat}
                activeItem={activeItem}
                itemLookup={lookup}
                welcomeAlign="left"
                initialMentionEmailId={emailId ?? undefined}
                denseControls
                onNewChat={chat.newSession}
              />
            </ChatPanelBoundary>
            <SessionInspectorPane presentation="overlay" />
          </div>
        </div>
      </InspectorProvider>
    </RouterContextProvider>
  )
}
