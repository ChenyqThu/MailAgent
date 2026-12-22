// 邮件行的右键菜单，作用于被点的那一行。行第一次右键时才挂载，免得虚拟列表的每一行都背着
// 这些 hook。

import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'

import {
  ArchiveIcon,
  CircleCheckIcon,
  FlagIcon,
  FolderInputIcon,
  ListChecksIcon,
  MailIcon,
  MailOpenIcon,
  PinIcon,
  PinOffIcon,
  RefreshCcwIcon
} from '@shared/components/icons'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { useArchiveEmail } from '@shared/hooks/useArchiveEmail'
import {
  FLAG_NEXT_LABEL_KEY,
  useEmailFlagMutation,
  useMarkEmailDone,
  type FlagState
} from '@shared/hooks/useEmailFlagMutation'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useMailBackendKind } from '@shared/hooks/useMailBackendKind'
import { rowMenuShortcut } from '@shared/hooks/useKeymapShortcut'
import { isDraftsMailbox } from '@shared/lib/mailboxSemantics'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { useBatch } from '@shared/state/batch'
import { useComposeStore } from '@shared/state/compose'
import { toastSuccess } from '@shared/state/toast'
import type { EnrichedEmailMeta } from '@shared/api/types'

interface EmailRowMenuProps {
  email: EnrichedEmailMeta
  flagState: FlagState
  pinned: boolean
  open: boolean
  onClose: () => void
  triggerRef: RefObject<HTMLElement | null>
  onOpenInNewTab: () => void
  /** 这一行就是按键的作用对象（高亮的那一行）：只有这时菜单上才标键位。 */
  isKeyTarget: boolean
  /** 与行内的旗标、置顶按钮是同一个动作。 */
  onCycleFlag: () => void
  onTogglePin: () => void
  /** 打开「移到…」菜单（锚在这一行上）。 */
  onMoveTo: () => void
  /** 这封没写进 Notion：菜单里给「重新写入 Notion」。 */
  notionFailed: boolean
}

export function EmailRowMenu({
  email,
  flagState,
  pinned,
  open,
  onClose,
  triggerRef,
  onOpenInNewTab,
  isKeyTarget,
  onCycleFlag,
  onTogglePin,
  onMoveTo,
  notionFailed
}: EmailRowMenuProps): React.ReactElement {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const queryClient = useQueryClient()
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
      icon: email.is_read ? <MailIcon size={13} /> : <MailOpenIcon size={13} />,
      shortcutId: rowMenuShortcut('toggleRead', isKeyTarget),
      onSelect: () => write({ ids: [email.internal_id], opts: { isRead: !email.is_read } })
    },
    {
      kind: 'action',
      id: 'toggle-flag',
      label: t(FLAG_NEXT_LABEL_KEY[flagState]),
      icon: <FlagIcon size={13} />,
      shortcutId: rowMenuShortcut('toggleFlag', isKeyTarget),
      onSelect: onCycleFlag
    },
    // 已标旗时上一项就是「标记完成」，不重复列。
    ...(flagState === 'none'
      ? [
          {
            kind: 'action' as const,
            id: 'mark-done',
            label: t('toolbar.markDone'),
            icon: <CircleCheckIcon size={13} />,
            shortcutId: rowMenuShortcut('markDone', isKeyTarget),
            disabled: composing,
            onSelect: () => markDone(email.internal_id)
          }
        ]
      : []),
    {
      kind: 'action',
      id: 'toggle-pin',
      label: pinned ? t('palette.commands.unpin') : t('palette.commands.pin'),
      icon: pinned ? <PinOffIcon size={13} /> : <PinIcon size={13} />,
      shortcutId: rowMenuShortcut('togglePin', isKeyTarget),
      onSelect: onTogglePin
    },
    ...(canArchive
      ? [
          {
            kind: 'action' as const,
            id: 'archive',
            label: t('toolbar.archive'),
            icon: <ArchiveIcon size={13} />,
            shortcutId: rowMenuShortcut('archiveEmail', isKeyTarget),
            disabled: composing,
            onSelect: () => void archive(email.internal_id)
          },
          {
            kind: 'action' as const,
            id: 'move-to',
            label: t('batchbar.moveTo'),
            icon: <FolderInputIcon size={13} />,
            disabled: composing,
            onSelect: onMoveTo
          }
        ]
      : []),
    { kind: 'separator', id: 'triage-end' }
  ]

  // 只补写缺的那一页，不覆盖 Notion 里已有的页面。
  const rewriteNotion = async (): Promise<void> => {
    try {
      await mailApi.email.resync(email.internal_id, { dryRun: false, replaceExisting: false })
      toastSuccess(t('toolbarToast.rewriteNotionOk'))
      await queryClient.invalidateQueries({ queryKey: qk.emails.all() })
    } catch (err) {
      toastFailure({ title: t('toolbarToast.rewriteNotionFail'), error: err, t })
    }
  }

  const items: PopmenuItem[] = [
    // 草稿打开就是编辑状态，没有这些处理动作。
    ...(isDraftsMailbox(email.mailbox) ? [] : triage),
    ...(notionFailed
      ? [
          {
            kind: 'action' as const,
            id: 'rewrite-notion',
            label: t('emailRow.rewriteNotion'),
            icon: <RefreshCcwIcon size={13} />,
            onSelect: () => void rewriteNotion()
          },
          { kind: 'separator' as const, id: 'notion-end' }
        ]
      : []),
    { kind: 'action', id: 'retain-email', label: t('tabs.openInNewTab'), onSelect: onOpenInNewTab },
    {
      kind: 'action',
      id: 'add-to-batch',
      label: t('emailRow.addToBatch'),
      icon: <ListChecksIcon size={13} />,
      shortcutId: rowMenuShortcut('toggleBatchSelect', isKeyTarget),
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
