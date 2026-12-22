import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { getTeamsApi, type TeamsChannelListResponse } from '@shared/api/teams'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Check, Loader2, RefreshCwIcon, X } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { ListRow } from '@shared/components/ui/ListRow'
import { Surface } from '@shared/components/ui/Surface'
import { enumLabel } from '@shared/lib/enumLabel'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastSuccess } from '@shared/state/toast'

export interface TeamsChannelsPopoverProps {
  onClose: () => void
  onSelectChannel?: (conversationId: string, title: string) => void
}

export function TeamsChannelsPopover({
  onClose,
  onSelectChannel
}: TeamsChannelsPopoverProps): React.ReactElement {
  const { t } = useTranslation()
  const api = getTeamsApi()
  const qc = useQueryClient()
  const [syncRemote, setSyncRemote] = useState(false)

  const channelsQ = useQuery<TeamsChannelListResponse>({
    queryKey: ['teams', 'channels', syncRemote],
    queryFn: () => api.listChannels({ syncRemote, limit: 200 }),
    staleTime: 15_000
  })

  const followMutation = useMutation({
    mutationFn: (args: { conversationId: string; followed: boolean }) =>
      api.followChannel(args.conversationId, args.followed),
    onSuccess: (res) => {
      toastSuccess(
        res.followed ? t('teams.channels.followedToast') : t('teams.channels.unfollowedToast')
      )
      void qc.invalidateQueries({ queryKey: ['teams', 'channels'] })
      void qc.invalidateQueries({ queryKey: qk.teams.all() })
    },
    onError: (error) => {
      toastFailure({ title: t('teams.channels.followFailed'), error, t })
    }
  })

  const channels = channelsQ.data?.items ?? []

  return (
    <Surface padding="none" data-testid="teams-channels-popover" className="mx-2 mb-2.5 shrink-0">
      <div className="flex items-center justify-between gap-2 py-1.5 pl-3 pr-1.5">
        <span className="min-w-0 truncate text-aux font-medium text-ink-fg">
          {t('teams.channels.title')}
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            data-testid="teams-channels-sync-remote-btn"
            disabled={channelsQ.isFetching}
            onClick={() => {
              if (syncRemote) void channelsQ.refetch()
              else setSyncRemote(true)
            }}
            className="px-2 text-ink-fg-2"
          >
            {channelsQ.isFetching ? (
              <Loader2 className="animate-spin" aria-hidden="true" />
            ) : (
              <RefreshCwIcon />
            )}
            {t('teams.channels.refreshRemote')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t('common.close')}
            onClick={onClose}
            className="w-7 px-0 text-ink-fg-2"
          >
            <X aria-hidden />
          </Button>
        </div>
      </div>

      {channelsQ.isPending ? (
        <p className="px-3 pb-3 text-aux text-ink-fg-2">{t('common.loading')}</p>
      ) : channelsQ.isError ? (
        <QueryErrorState
          title={t('teams.channels.title')}
          error={channelsQ.error}
          onRetry={() => void channelsQ.refetch()}
        />
      ) : channels.length === 0 ? (
        <p className="px-3 pb-3 text-aux text-ink-fg-2">{t('teams.channels.empty')}</p>
      ) : (
        <div className="max-h-56 overflow-y-auto border-t scrollbar-thin [border-color:var(--hairline)]">
          {channels.map((ch) => {
            const policy = enumLabel(t, 'teams.policy', ch.syncPolicyEffective, {
              onUnknown: 'generic'
            })
            const isToggling =
              followMutation.isPending &&
              followMutation.variables?.conversationId === ch.conversationId
            return (
              <ListRow
                key={ch.conversationId}
                data-testid="teams-channel-row"
                title={ch.teamName ? `${ch.teamName} / ${ch.displayName}` : ch.displayName}
                description={policy.text}
                onOpen={() =>
                  onSelectChannel?.(ch.conversationId, ch.displayName || ch.conversationId)
                }
                trailing={
                  <Button
                    type="button"
                    size="sm"
                    variant={ch.followed ? 'ghost' : 'secondary'}
                    data-testid="teams-channel-follow-toggle"
                    pending={isToggling}
                    onClick={() =>
                      followMutation.mutate({
                        conversationId: ch.conversationId,
                        followed: !ch.followed
                      })
                    }
                    className={ch.followed ? 'text-ink-fg-2' : undefined}
                  >
                    {ch.followed && <Check aria-hidden="true" />}
                    {ch.followed ? t('teams.channels.following') : t('teams.channels.follow')}
                  </Button>
                }
                className="px-3 py-1.5"
              />
            )
          })}
        </div>
      )}
    </Surface>
  )
}
