// 打开一条搜索结果，以及预览底部的第二个动作。⌘K 面板和 /search 标签页去处相同。

import { useMemo } from 'react'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import type { SearchItem } from '@shared/api/types/search'
import { useContactNavigation } from '@shared/components/contacts/navigation'
import {
  isOverlayMode,
  readComposeTabDraft
} from '@shared/components/email/compose/composeTabDraft'
import { navigateToLibraryFile } from '@shared/components/library/deeplink'
import { toastLibraryFailure } from '@shared/components/library/failure'
import { revealLibraryTarget } from '@shared/components/library/libraryIpc'
import { useMatterNavigation } from '@shared/components/matters/navigation'
import { cleanTeamsHumanLabel } from '@shared/components/teams/teamsMessageHelpers'
import { viewForMailbox } from '@shared/lib/mailboxSemantics'
import { useActiveEmail } from '@shared/state/active-email'
import { openCompose } from '@shared/state/compose'
import { openNewCompose } from '@shared/state/compose-new'
import { useEmailFilter } from '@shared/state/email-filter'
import { useMailbox } from '@shared/state/mailbox'
import { getObjectTab } from '@shared/state/tab-workspace-bridge'
import { useTeamsWorkspace } from '@shared/state/teams'

export interface OpenSearchItem {
  open(item: SearchItem): void
  openMail(internalId: number, mailbox: string | null): void
  /** 预览里「打开」旁边的动作；事项没有。 */
  second(item: SearchItem): { label: string; run(): void } | null
}

/**
 * `onUse`：用了一条结果，包括不离开搜索的动作（在访达中显示）。
 * `onLeave`：真正打开之前先做的事（面板先关掉自己，焦点要交给目标页面）。
 */
export function useOpenSearchItem(onUse: () => void, onLeave?: () => void): OpenSearchItem {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const router = useRouter()

  return useMemo(() => {
    const before = (): void => {
      onUse()
      onLeave?.()
    }
    const openMail = (internalId: number, mailbox: string | null): void => {
      const view = viewForMailbox(mailbox)
      before()
      useEmailFilter.getState().setView(view)
      if (mailbox) useMailbox.getState().setActive(mailbox)
      useActiveEmail.getState().setActive(internalId, { navTarget: true })
      void navigate({ to: '/', search: { view } })
    }
    const open = (item: SearchItem): void => {
      switch (item.kind) {
        case 'mail':
          openMail(item.ref.internal_id, item.ref.mailbox)
          return
        case 'teams':
          before()
          useTeamsWorkspace.getState().selectConversation(item.ref.conversation_id, {
            title:
              cleanTeamsHumanLabel(item.chat_title || item.who) || t('search.unknownConversation'),
            focusMessageId: item.ref.message_id
          })
          void navigate({ to: '/teams' })
          return
        case 'matter':
          before()
          useMatterNavigation.getState().open(item.ref.public_id)
          void navigate({ to: '/matters' })
          return
        case 'person':
          before()
          useContactNavigation.getState().open(item.ref.contact_id)
          void navigate({ to: '/contacts' })
          return
        case 'file':
          before()
          navigateToLibraryFile(router, item.ref.file_id)
      }
    }
    return {
      open,
      openMail,
      second(item) {
        switch (item.kind) {
          case 'mail':
            return {
              label: t('search.second.mail'),
              run: () => {
                const id = item.ref.internal_id
                open(item)
                // 这封信的标签上可能有写了一半的内容；换一种方式打开，编辑器会整份放弃它。
                const draft = readComposeTabDraft(getObjectTab('email', id)?.draft)
                openCompose(id, draft !== null && isOverlayMode(draft.mode) ? draft.mode : 'reply')
              }
            }
          case 'teams':
            return { label: t('search.second.teams'), run: () => open(item) }
          case 'person': {
            const { email } = item
            return email
              ? {
                  label: t('search.second.person'),
                  run: () => {
                    before()
                    openNewCompose(email)
                  }
                }
              : null
          }
          case 'file':
            return {
              label: t('search.second.file'),
              run: () => {
                onUse()
                void revealLibraryTarget({ kind: 'file', fileId: item.ref.file_id }).then(
                  (result) => {
                    if (!result.ok) toastLibraryFailure(t('library.toast.openFailed'), result, t)
                  }
                )
              }
            }
          case 'matter':
            return null
        }
      }
    }
  }, [onUse, onLeave, navigate, router, t])
}
