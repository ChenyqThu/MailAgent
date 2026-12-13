// S / U / E inbox action shortcuts (DESIGN.md §9.5). Act on the *currently
// active* email (批量模式里勾选了邮件时让给 BatchActionBar) — the same target J/K navigation moves through — and share the
// write path with the row flag and the detail toolbar, so click and keyboard
// stay behavior-identical.
//
//   S → flag 三态 cycle (none → flagged → done → none)
//   U → toggle read / unread
//   E → 标记完成，并换到相邻的一封

import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'

import type { EmailDetail } from '@shared/api/types'
import {
  readEmailFlags,
  threadFlagToggle,
  useEmailFlagMutation,
  useMarkEmailDone,
  type EmailFlagFields
} from '@shared/hooks/useEmailFlagMutation'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { isInsideOverlay } from '@shared/hooks/useShortcut'
import { isDraftsMailbox } from '@shared/lib/mailboxSemantics'
import { qk } from '@shared/lib/queryKeys'

import { useActiveEmail } from '../state/active-email'
import { useBatch } from '../state/batch'
import { isComposerActive } from '../state/compose'

export function useInboxActionShortcuts(): void {
  const { t } = useTranslation()
  const client = useQueryClient()
  const { write } = useEmailFlagMutation()
  const markDone = useMarkEmailDone()

  const onActive = useCallback(
    (evt: KeyboardEvent, act: (id: number, flags: EmailFlagFields) => void): boolean => {
      // 按住不放会连发：E 会一路标记下去。
      if (evt.repeat || isComposerActive() || isInsideOverlay(evt.target)) return false
      // 批量模式里勾选了邮件时，这几个键归批量栏，作用于勾选的邮件。
      const batch = useBatch.getState()
      if (batch.mode === 'on' && batch.selectedIds.length > 0) return false
      const id = useActiveEmail.getState().activeInternalId
      const flags = id === null ? undefined : readEmailFlags(client, [id]).get(id)
      if (id === null || flags === undefined) return false
      evt.preventDefault()
      act(id, flags)
      return true
    },
    [client]
  )

  // 折叠线程按列表上那一行（整条线程）算，与行内旗标一致。
  const toggleFlag = useCallback(
    (evt: KeyboardEvent) =>
      onActive(evt, (id) => {
        const next = threadFlagToggle(client, id, t('toolbarToast.markDoneOk'))
        if (next) write(next)
      }),
    [client, onActive, t, write]
  )
  const toggleRead = useCallback(
    (evt: KeyboardEvent) =>
      onActive(evt, (id, flags) => write({ ids: [id], opts: { isRead: !flags.is_read } })),
    [onActive, write]
  )
  const done = useCallback(
    (evt: KeyboardEvent): boolean => {
      const id = useActiveEmail.getState().activeInternalId
      const detail = client.getQueryData<EmailDetail | null>(qk.email.detail(id))
      // 草稿打开就是编辑状态，不是待处理的邮件。
      if (isDraftsMailbox(detail?.mailbox)) return false
      return onActive(evt, markDone)
    },
    [client, onActive, markDone]
  )
  useKeymapShortcut('toggleFlag', toggleFlag)
  useKeymapShortcut('toggleRead', toggleRead)
  useKeymapShortcut('markDone', done)
}
