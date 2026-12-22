// 一条任务名下的各次对话，和打开某一轮派发那次对话的办法。

import { useCallback, useMemo } from 'react'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'

import type { MatterItemDispatch } from '@shared/api/types/matter'
import type { ChatSessionListItem } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { qk } from '@shared/lib/queryKeys'
import { requestOpenAgentSession } from '@shared/state/ai-chat-panel'

export function useItemRunSessions(
  itemId: number,
  /** 一屏可能有十几条任务，只在展开时查 */
  enabled: boolean
): {
  query: UseQueryResult<ChatSessionListItem[]>
  /** 配不到时为 null：还没建对话，或对话已经删了 */
  sessionIdOf(dispatch: MatterItemDispatch): number | null
  open(sessionId: number): void
} {
  const navigate = useNavigate()
  const mailApi = useMailApi()
  const query = useQuery({
    queryKey: qk.chat.itemSessions(itemId),
    queryFn: () => mailApi.chat.listAllSessions({ itemId }),
    enabled,
    staleTime: 10_000
  })
  // `agent_job_id` 存的是字符串，派发上的 `async_job_id` 是数字，比对前统一成字符串。
  const byJob = useMemo(
    () => new Map(query.data?.map((session) => [session.agent_job_id, session.id])),
    [query.data]
  )
  const open = useCallback(
    (sessionId: number) => {
      requestOpenAgentSession(sessionId)
      void navigate({ to: '/sessions' })
    },
    [navigate]
  )
  return {
    query,
    sessionIdOf: ({ async_job_id: job }) => (job == null ? null : (byJob.get(String(job)) ?? null)),
    open
  }
}
