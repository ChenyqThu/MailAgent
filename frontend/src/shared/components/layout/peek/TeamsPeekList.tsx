import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { MessageSquareMore } from 'lucide-react'

import { getTeamsApi } from '@shared/api/teams'
import { useTeamsEnabled } from '@shared/components/teams/hooks'
import { registerTeamsIdentity } from '@shared/components/teams/teamsTabIdentity'
import { formatRelativeTime } from '@shared/format'
import { cn } from '@shared/lib/cn'
import { qk } from '@shared/lib/queryKeys'
import { navigateToDomain } from '@shared/navigation/domain-location'
import { useTeamsWorkspace } from '@shared/state/teams'

import { PeekEmpty, PeekError, PeekHeader, PeekSkeleton, type PeekListProps } from './PeekChrome'

export default function TeamsPeekList({ onNavigate }: PeekListProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const teamsEnabled = useTeamsEnabled()
  const selectConversation = useTeamsWorkspace((s) => s.selectConversation)

  const q = useQuery({
    queryKey: qk.teams.conversations('all', ''),
    queryFn: () => getTeamsApi().listConversations({ filter: 'all', limit: 30 }),
    enabled: teamsEnabled,
    staleTime: 10_000
  })

  const items = q.data?.items ?? []

  return (
    <>
      <PeekHeader title={t('nav.domain.teams')} />
      <div
        className="flex-1 min-h-0 overflow-y-auto scrollbar-thin px-1.5 py-1.5 space-y-px"
        data-nav-peek-list="teams"
      >
        {q.isPending ? (
          <PeekSkeleton />
        ) : q.isError && q.data === undefined ? (
          <PeekError onReload={() => void q.refetch()} />
        ) : items.length === 0 ? (
          <PeekEmpty text={t('teams.list.emptyTitle')} />
        ) : (
          items.map((conv) => (
            <button
              key={conv.conversationId}
              type="button"
              onClick={() => {
                registerTeamsIdentity(conv.conversationId)
                selectConversation(conv.conversationId, {
                  title: conv.displayName || conv.topic || conv.conversationId
                })
                navigateToDomain(navigate, 'teams')
                onNavigate()
              }}
              className={cn(
                'row flex h-[30px] w-full items-center gap-2 rounded-[var(--r-ctl)] px-2 text-left text-body',
                'text-ink-fg-1 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg'
              )}
            >
              <MessageSquareMore size={14} strokeWidth={1.75} className="shrink-0 text-ink-fg-3" />
              <span
                className={cn(
                  'flex-1 truncate',
                  (conv.isUnread || conv.openAttentionCount > 0) && 'font-medium text-ink-fg'
                )}
              >
                {conv.displayName || conv.topic || conv.conversationId}
              </span>
              {conv.openAttentionCount > 0 ? (
                <span className="shrink-0 rounded bg-coral/15 px-1 text-micro font-medium text-coral">
                  {conv.openAttentionCount}
                </span>
              ) : conv.isUnread ? (
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-coral/100" />
              ) : null}
              {conv.lastMessageAtMs && (
                <span className="shrink-0 font-mono text-micro text-ink-fg-3">
                  {formatRelativeTime(new Date(conv.lastMessageAtMs).toISOString(), i18n.language)}
                </span>
              )}
            </button>
          ))
        )}
      </div>
    </>
  )
}
