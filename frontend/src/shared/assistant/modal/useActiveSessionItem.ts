// 正开着的那场对话的会话行：优先用历史列表里的，列表里没有就按 id 直取。列表没读到、首轮
// 还没写完（列表只收有消息的对话）、对话已被删除，都靠这次直取分清。

import { useQuery } from '@tanstack/react-query'

import type { ChatSession, ChatSessionListItem } from '@shared/api/types'
import type { SessionLookup } from '@shared/components/agents/AgentConversation'
import type { UseGeneralChatReturn } from '@shared/hooks/useGeneralChat'
import { useMailApi } from '@shared/hooks/useMailApi'

export function useActiveSessionItem(
  chat: Pick<UseGeneralChatReturn, 'activeSessionId' | 'sessions'>,
  items: readonly ChatSessionListItem[]
): { activeItem: ChatSession | null; listed: boolean; lookup: SessionLookup } {
  const mailApi = useMailApi()
  const id = chat.activeSessionId
  const listedItem = items.find((s) => s.id === id) ?? null
  const lookup = useQuery({
    queryKey: ['chat', 'session', id],
    queryFn: () => mailApi.chat.getSession(id as number),
    enabled: id !== null && listedItem === null && !chat.sessions.some((s) => s.id === id),
    staleTime: 10_000
  })
  return { activeItem: listedItem ?? lookup.data ?? null, listed: listedItem !== null, lookup }
}
