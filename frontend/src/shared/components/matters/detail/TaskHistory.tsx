// 一条任务的执行历史：每一轮的结果、时间、谁做的，能点进那一轮的对话。

import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight, Loader2, MessageSquare } from 'lucide-react'

import type { ReportAgentConfig } from '@shared/api/types'
import type { MatterItem, MatterItemDispatch } from '@shared/api/types/matter'
import { useMailApi } from '@shared/hooks/useMailApi'
import { formatMatterAgo } from '@shared/lib/matterDerive'
import { qk } from '@shared/lib/queryKeys'
import { runErrorText } from '@shared/lib/runErrorText'
import { requestOpenAgentSession } from '@shared/state/ai-chat-panel'

import { MatterDispatchStateBadge } from '../MatterDispatchStateBadge'
import { executorLabel } from './executors'

export function TaskHistory({
  item,
  dispatches,
  agents,
  now,
  locale
}: {
  item: MatterItem
  /** 从新到旧 */
  dispatches: readonly MatterItemDispatch[]
  agents: readonly ReportAgentConfig[]
  now: number
  locale: string
}): React.ReactElement | null {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const mailApi = useMailApi()
  const [historyOpen, setHistoryOpen] = useState(false)

  // 这条行动项名下的全部会话（`ai_chat_sessions.item_id` 反查，含 headless 执行 run）——
  // 用来给每一轮派发配一条能点进去的会话。
  // 🔴 只在展开执行历史时才查：一屏可能有十几条行动项，挂载即查 = 十几个请求换一个默认折叠的面。
  const sessionsQuery = useQuery({
    queryKey: qk.chat.itemSessions(item.id),
    queryFn: () => mailApi.chat.listAllSessions({ itemId: item.id }),
    enabled: historyOpen && dispatches.length > 0,
    staleTime: 10_000
  })
  // 配对判据 = job：`ai_chat_sessions.agent_job_id` 是 **TEXT**（async_jobs.job_id 存成字符串），
  // 派发行上的是 number —— 比对前统一成字符串，否则永远配不上、跳转钮永远不出现。
  const sessionByJob = useMemo(() => {
    const map = new Map<string, number>()
    for (const session of sessionsQuery.data ?? []) {
      const jobId = session.agent_job_id
      if (typeof jobId === 'string' && jobId.length > 0) map.set(jobId, session.id)
    }
    return map
  }, [sessionsQuery.data])
  const sessionIdFor = (dispatch: MatterItemDispatch): number | null =>
    dispatch.async_job_id == null ? null : (sessionByJob.get(String(dispatch.async_job_id)) ?? null)

  const openSession = (sessionId: number): void => {
    // 既有的「打开这次 run 的执行记录」路径：park sessionId → 去 /sessions，AgentViewLayout
    // 挂载时消费并选中（与例外面的 run 行、设置里的 run 历史同一条）。不另造第二个会话视图。
    requestOpenAgentSession(sessionId)
    void navigate({ to: '/sessions' })
  }

  if (dispatches.length === 0) return null
  return (
    <div>
      <button
        type="button"
        aria-expanded={historyOpen}
        onClick={() => setHistoryOpen((open) => !open)}
        className="inline-flex items-center gap-1 text-aux text-ink-fg-3 transition-colors duration-fast hover:text-ink-fg-2"
      >
        {historyOpen ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        {t('matters.dispatch.history', { count: dispatches.length })}
      </button>
      {historyOpen && (
        <ul data-testid="item-dispatch-history" className="mt-1 space-y-1 pl-4">
          {dispatches.map((dispatch) => {
            const sessionId = sessionIdFor(dispatch)
            return (
              <li key={dispatch.id} className="flex flex-wrap items-center gap-1.5">
                <MatterDispatchStateBadge state={dispatch.state} />
                <span className="text-aux text-ink-fg-3">
                  {t('matters.dispatch.attempt', { count: dispatch.attempt_count })}
                </span>
                <span className="text-aux text-ink-fg-3">
                  {formatMatterAgo(dispatch.dispatched_at, now, locale)}
                </span>
                <span className="text-aux text-ink-fg-3">
                  {executorLabel(dispatch.executor_id, agents, t)}
                </span>
                {/* 失败原因原样写在行上 —— 「挂了但不说为什么」是这一批要修的东西。 */}
                {typeof dispatch.error?.code === 'string' && (
                  <span className="text-aux text-fail">
                    {runErrorText(String(dispatch.error.code), t)}
                  </span>
                )}
                {/* 🔴 配不到会话的轮次**不画**这颗钮（还没建会话 / 老库没有 item_id / 会话已删）：
                        点了什么都不发生的入口比没有入口更糟。 */}
                {sessionId !== null && (
                  <button
                    type="button"
                    data-testid="item-dispatch-session"
                    data-session={sessionId}
                    onClick={() => openSession(sessionId)}
                    className="inline-flex items-center gap-1 rounded-[var(--r-ctl)] px-1.5 py-0.5 text-aux text-ink-fg-3 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
                  >
                    <MessageSquare size={11} />
                    {t('matters.dispatch.openSession')}
                  </button>
                )}
              </li>
            )
          })}
          {sessionsQuery.isLoading && (
            <li className="flex items-center gap-1.5 text-aux text-ink-fg-3">
              <Loader2 size={11} className="animate-spin" />
              {t('common.loading')}
            </li>
          )}
          {sessionsQuery.isLoadingError && (
            <li role="alert" className="flex items-center gap-1.5 text-aux text-fail">
              {t('matters.dispatch.sessionsLoadFailed')}
              <button
                type="button"
                disabled={sessionsQuery.isFetching}
                onClick={() => void sessionsQuery.refetch()}
                className="rounded-[var(--r-ctl)] px-1.5 py-0.5 text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg disabled:opacity-50"
              >
                {t('common.reload')}
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  )
}
