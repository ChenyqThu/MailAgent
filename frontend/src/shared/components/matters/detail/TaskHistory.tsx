// 一条任务的执行历史：每一轮的结果、时间、谁做的，能点进那一轮的对话。

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight, Loader2, MessageSquare } from 'lucide-react'

import type { ReportAgentConfig } from '@shared/api/types'
import type { MatterItem, MatterItemDispatch } from '@shared/api/types/matter'
import { formatMatterAgo } from '@shared/lib/matterDerive'
import { runErrorText } from '@shared/lib/runErrorText'

import { MatterDispatchStateBadge } from '../MatterDispatchStateBadge'
import { executorLabel } from './executors'
import { useItemRunSessions } from './useItemRunSessions'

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
  const [historyOpen, setHistoryOpen] = useState(false)
  const sessions = useItemRunSessions(item.id, historyOpen && dispatches.length > 0)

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
            const sessionId = sessions.sessionIdOf(dispatch)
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
                    onClick={() => sessions.open(sessionId)}
                    className="inline-flex items-center gap-1 rounded-[var(--r-ctl)] px-1.5 py-0.5 text-aux text-ink-fg-3 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
                  >
                    <MessageSquare size={11} />
                    {t('matters.dispatch.openSession')}
                  </button>
                )}
              </li>
            )
          })}
          {sessions.query.isLoading && (
            <li className="flex items-center gap-1.5 text-aux text-ink-fg-3">
              <Loader2 size={11} className="animate-spin" />
              {t('common.loading')}
            </li>
          )}
          {sessions.query.isLoadingError && (
            <li role="alert" className="flex items-center gap-1.5 text-aux text-fail">
              {t('matters.dispatch.sessionsLoadFailed')}
              <button
                type="button"
                disabled={sessions.query.isFetching}
                onClick={() => void sessions.query.refetch()}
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
