import { useCallback } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { MessageSquareMore, Settings } from 'lucide-react'

import { AssistantChatDock } from '@shared/assistant/modal/AssistantChatDock'
import { ChatModalFab } from '@shared/assistant/modal/ChatModalFab'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { Button } from '@shared/components/ui/button'
import { useIsBelowLg } from '@shared/hooks/useMediaQuery'
import { cn } from '@shared/lib/cn'
import { useDomainCollapsed, useDomainWidth } from '@shared/state/nav-shell'
import { setObjectTabTitle } from '@shared/state/tab-workspace-bridge'
import { useTeamsWorkspace } from '@shared/state/teams'

import { useTeamsEnabled } from '../teams/hooks'
import { TeamsConversationList } from '../teams/TeamsConversationList'
import { TeamsConversationView } from '../teams/TeamsConversationView'
import { teamsNumericId } from '../teams/teamsTabIdentity'

export function TeamsLayout(): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const belowLg = useIsBelowLg()
  const listCollapsed = useDomainCollapsed('teams')
  const listWidth = useDomainWidth('teams')
  const teamsEnabled = useTeamsEnabled()

  const selectedConversationId = useTeamsWorkspace((s) => s.selectedConversationId)
  const focusMessageId = useTeamsWorkspace((s) => s.focusMessageId)

  const handleTitleResolved = useCallback((conversationId: string, title: string): void => {
    const numericId = teamsNumericId(conversationId)
    if (numericId !== null) setObjectTabTitle('teams', numericId, title)
  }, [])

  if (!teamsEnabled) {
    return (
      <div className="flex flex-1 min-h-0 min-w-0 items-center justify-center bg-ink-3 p-6">
        <EmptyState
          icon={<MessageSquareMore size={26} />}
          title={t('teams.disabled.title')}
          hint={t('teams.disabled.hint')}
          action={
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => void navigate({ to: '/settings', search: { tab: 'accounts' } })}
              className="gap-1.5"
            >
              <Settings size={14} />
              <span>{t('teams.disabled.openSettings')}</span>
            </Button>
          }
        />
      </div>
    )
  }

  return (
    <>
      <div className="relative flex flex-1 min-h-0 min-w-0">
        <div
          className={cn('relative flex min-h-0', belowLg ? 'w-full' : 'nav-second-col')}
          data-nav-second
          data-collapsed={!belowLg && listCollapsed ? 'true' : 'false'}
        >
          <div
            className={belowLg ? 'flex min-h-0 w-full' : 'nav-second-col-inner'}
            style={belowLg ? undefined : { width: listWidth }}
          >
            <TeamsConversationList />
          </div>
        </div>

        <div
          className={cn(
            'flex min-h-0',
            belowLg
              ? selectedConversationId !== null
                ? 'absolute inset-0 z-30'
                : 'hidden'
              : 'flex-1 min-w-0'
          )}
        >
          {selectedConversationId ? (
            <TeamsConversationView
              host="tab"
              conversationId={selectedConversationId}
              focusMessageId={focusMessageId}
              onTitleResolved={handleTitleResolved}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center bg-ink-3 p-6">
              <EmptyState
                icon={<MessageSquareMore size={24} />}
                title={t('teams.emptySelection.title')}
                hint={t('teams.emptySelection.hint')}
              />
            </div>
          )}
        </div>
      </div>
      <AssistantChatDock />
      <ChatModalFab />
    </>
  )
}
