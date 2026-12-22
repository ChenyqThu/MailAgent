import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { getTeamsApi } from '@shared/api/teams'
import { MessageSquareMoreIcon } from '@shared/components/icons'
import { useTeamsEnabled } from '@shared/components/teams/hooks'
import { Button } from '@shared/components/ui/button'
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
          items.map((conv) => {
            const title = conv.displayName || conv.topic || conv.conversationId
            return (
              <Button
                key={conv.conversationId}
                type="button"
                variant="ghost"
                onClick={() => {
                  selectConversation(conv.conversationId, { title })
                  navigateToDomain(navigate, 'teams')
                  onNavigate()
                }}
                className="h-[30px] w-full justify-start px-2 text-body font-normal"
              >
                <MessageSquareMoreIcon className="text-ink-fg-2" />
                <span
                  className={cn(
                    'min-w-0 flex-1 truncate text-left',
                    (conv.isUnread || conv.openAttentionCount > 0) && 'font-semibold text-ink-fg'
                  )}
                >
                  {title}
                </span>
                {conv.openAttentionCount > 0 ? (
                  <span className="text-aux font-medium tabular-nums text-coral">
                    {conv.openAttentionCount}
                  </span>
                ) : conv.isUnread ? (
                  <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-coral/100" />
                ) : null}
                {conv.lastMessageAtMs && (
                  <span className="shrink-0 text-aux tabular-nums text-ink-fg-2">
                    {formatRelativeTime(
                      new Date(conv.lastMessageAtMs).toISOString(),
                      i18n.language
                    )}
                  </span>
                )}
              </Button>
            )
          })
        )}
      </div>
    </>
  )
}
