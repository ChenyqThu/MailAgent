import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Check, Hash, RefreshCw, X } from 'lucide-react'

import { getTeamsApi, type TeamsChannelListResponse } from '@shared/api/teams'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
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
    <div
      data-testid="teams-channels-popover"
      className="border-b border-ink-border-soft bg-ink-1/70 px-3 py-2.5"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-aux font-semibold text-ink-fg">
          <Hash size={13} className="text-coral" aria-hidden="true" />
          <span>{t('teams.channels.title')}</span>
        </span>
        <div className="flex items-center gap-1">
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
            className="h-6 gap-1 px-2 text-aux text-ink-fg-2"
          >
            <RefreshCw
              size={11}
              className={channelsQ.isFetching ? 'animate-spin' : undefined}
              aria-hidden="true"
            />
            <span>{t('teams.channels.refreshRemote')}</span>
          </Button>
          <button
            type="button"
            aria-label={t('common.close')}
            onClick={onClose}
            className="rounded p-1 text-ink-fg-3 hover:bg-ink-3 hover:text-ink-fg"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {channelsQ.isPending ? (
        <p className="py-2 text-center text-aux text-ink-fg-3">{t('common.loading')}</p>
      ) : channelsQ.isError ? (
        <QueryErrorState
          title={t('teams.channels.title')}
          error={channelsQ.error}
          onRetry={() => void channelsQ.refetch()}
        />
      ) : channels.length === 0 ? (
        <p className="py-2 text-center text-aux text-ink-fg-3">{t('teams.channels.empty')}</p>
      ) : (
        <div className="max-h-56 space-y-1 overflow-y-auto scrollbar-thin">
          {channels.map((ch) => {
            const policy = enumLabel(t, 'teams.policy', ch.syncPolicyEffective, {
              onUnknown: 'generic'
            })
            const isToggling =
              followMutation.isPending &&
              followMutation.variables?.conversationId === ch.conversationId
            return (
              <div
                key={ch.conversationId}
                data-testid="teams-channel-row"
                className="flex items-center justify-between gap-2 rounded-[var(--r-ctl)] border border-ink-border-soft bg-ink-2 px-2.5 py-1.5"
              >
                <button
                  type="button"
                  onClick={() =>
                    onSelectChannel?.(ch.conversationId, ch.displayName || ch.conversationId)
                  }
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="truncate text-aux font-medium text-ink-fg">
                    {ch.teamName ? `${ch.teamName} / ${ch.displayName}` : ch.displayName}
                  </div>
                  <div className="text-aux text-ink-fg-3">{policy.text}</div>
                </button>

                <Button
                  type="button"
                  size="sm"
                  variant={ch.followed ? 'default' : 'secondary'}
                  data-testid="teams-channel-follow-toggle"
                  pending={isToggling}
                  onClick={() =>
                    followMutation.mutate({
                      conversationId: ch.conversationId,
                      followed: !ch.followed
                    })
                  }
                  className="h-6 shrink-0 gap-1 px-2 text-aux"
                >
                  {ch.followed && <Check size={11} aria-hidden="true" />}
                  <span>
                    {ch.followed ? t('teams.channels.following') : t('teams.channels.follow')}
                  </span>
                </Button>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
