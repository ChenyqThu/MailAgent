// 邮件行的右键菜单，作用于被点的那一行。行第一次右键时才挂载，免得虚拟列表的每一行都背着
// 这些 hook。

import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Archive, CircleCheck, Flag, Mail, MailOpen, Pin, PinOff, SquareCheck } from 'lucide-react'

import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { useArchiveEmail } from '@shared/hooks/useArchiveEmail'
import {
  FLAG_NEXT_LABEL_KEY,
  useEmailFlagMutation,
  useMarkEmailDone,
  type FlagState
} from '@shared/hooks/useEmailFlagMutation'
import { useMailBackendKind } from '@shared/hooks/useMailBackendKind'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { isDraftsMailbox } from '@shared/lib/mailboxSemantics'
import { useBatch } from '@shared/state/batch'
import { useComposeStore } from '@shared/state/compose'
import type { EnrichedEmailMeta } from '@shared/api/types'

interface EmailRowMenuProps {
  email: EnrichedEmailMeta
  flagState: FlagState
  pinned: boolean
  open: boolean
  onClose: () => void
  triggerRef: RefObject<HTMLElement | null>
  onOpenInNewTab: () => void
  /** 与行内的旗标、置顶按钮是同一个动作。 */
  onCycleFlag: () => void
  onTogglePin: () => void
}

export function EmailRowMenu({
  email,
  flagState,
  pinned,
  open,
  onClose,
  triggerRef,
  onOpenInNewTab,
  onCycleFlag,
  onTogglePin
}: EmailRowMenuProps): React.ReactElement {
  const { t } = useTranslation()
  const { write } = useEmailFlagMutation()
  const markDone = useMarkEmailDone()
  const archive = useArchiveEmail()
  const canArchive = useMailBackendKind() !== 'applescript'
  // 正在回复这封时，归档和标记完成会换到下一封，把写信面板收掉。
  const composing = useComposeStore((s) => s.open && s.internalId === email.internal_id)

  const triage: PopmenuItem[] = [
    {
      kind: 'action',
      id: 'toggle-read',
      label: email.is_read ? t('toolbar.markUnread') : t('toolbar.markRead'),
      icon: email.is_read ? <Mail size={13} /> : <MailOpen size={13} />,
      shortcut: shortcutDisplay('toggleRead'),
      onSelect: () => write({ ids: [email.internal_id], opts: { isRead: !email.is_read } })
    },
    {
      kind: 'action',
      id: 'toggle-flag',
      label: t(FLAG_NEXT_LABEL_KEY[flagState]),
      icon: <Flag size={13} />,
      shortcut: shortcutDisplay('toggleFlag'),
      onSelect: onCycleFlag
    },
    // 已标旗时上一项就是「标记完成」，不重复列。
    ...(flagState === 'none'
      ? [
          {
            kind: 'action' as const,
            id: 'mark-done',
            label: t('toolbar.markDone'),
            icon: <CircleCheck size={13} />,
            shortcut: shortcutDisplay('markDone'),
            disabled: composing,
            onSelect: () => markDone(email.internal_id)
          }
        ]
      : []),
    {
      kind: 'action',
      id: 'toggle-pin',
      label: pinned ? t('palette.commands.unpin') : t('palette.commands.pin'),
      icon: pinned ? <PinOff size={13} /> : <Pin size={13} />,
      onSelect: onTogglePin
    },
    ...(canArchive
      ? [
          {
            kind: 'action' as const,
            id: 'archive',
            label: t('toolbar.archive'),
            icon: <Archive size={13} />,
            shortcut: shortcutDisplay('archiveEmail'),
            disabled: composing,
            onSelect: () => void archive(email.internal_id)
          }
        ]
      : []),
    { kind: 'separator', id: 'triage-end' }
  ]

  const items: PopmenuItem[] = [
    // 草稿打开就是编辑状态，没有这些处理动作。
    ...(isDraftsMailbox(email.mailbox) ? [] : triage),
    { kind: 'action', id: 'retain-email', label: t('tabs.openInNewTab'), onSelect: onOpenInNewTab },
    {
      kind: 'action',
      id: 'add-to-batch',
      label: t('emailRow.addToBatch'),
      icon: <SquareCheck size={13} />,
      shortcut: shortcutDisplay('toggleBatchSelect'),
      onSelect: () => {
        const batch = useBatch.getState()
        batch.enter()
        batch.toggle(email.internal_id)
      }
    }
  ]

  return (
    <Popmenu
      open={open}
      onClose={onClose}
      ariaLabel={t('emailRow.menu')}
      triggerRef={triggerRef}
      portal
      items={items}
    />
  )
}
