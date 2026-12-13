// 「移到…」菜单：批量栏、行右键菜单、详情工具栏的「更多」和 ⌘K 共用。列出收件箱和同步列表里的
// 自定义文件夹，要移的邮件已经都在里面的除外。移动本身见 useMoveToFolder（走 useMoveEmails：
// 先拿掉、相邻补选、失败放回、成功给撤销）。

import type { RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import { useMailApi } from '@shared/hooks/useMailApi'
import { decodeImapUtf7 } from '@shared/lib/imapUtf7'
import { qk } from '@shared/lib/queryKeys'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { useEmailFilter } from '@shared/state/email-filter'

import { isInFolder, readMailboxes } from './useMoveToFolder'

interface MoveToMenuProps {
  open: boolean
  onClose: () => void
  /** 菜单锚在这个元素上，关闭后焦点回到它。 */
  triggerRef: RefObject<HTMLElement | null>
  /** 要移的邮件，用来排除它们已经都在里面的文件夹。 */
  ids: ReadonlyArray<number>
  onMove: (imapName: string, label: string) => void
}

export function MoveToMenu({
  open,
  onClose,
  triggerRef,
  ids,
  onMove
}: MoveToMenuProps): React.ReactElement {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const queryClient = useQueryClient()
  const customMailbox = useEmailFilter((s) => s.customMailbox)
  const view = useEmailFilter((s) => s.view)
  const foldersQ = useQuery({
    queryKey: qk.folder.whitelist(),
    queryFn: () => mailApi.folder.getWhitelist(),
    staleTime: 30_000,
    meta: { optional: '读不到同步列表时菜单只列收件箱，移动本身不受影响' }
  })
  const here = customMailbox ?? (view === 'inbox' ? 'INBOX' : null)
  // 「全部」「已标旗」里混着各个文件夹的邮件，按每封所在的文件夹排除。
  const mailboxes = open ? [...readMailboxes(queryClient, ids).values()] : []
  const allIn = (f: { imap: string; label: string }): boolean =>
    mailboxes.length === ids.length &&
    mailboxes.every((mailbox) => isInFolder(mailbox, f.imap, f.label))
  const items: PopmenuItem[] = [
    { imap: 'INBOX', label: t('batchbar.moveInbox') },
    ...(foldersQ.data?.folders ?? []).map((imap) => ({ imap, label: decodeImapUtf7(imap) }))
  ]
    .filter((f) => f.imap !== here && f.label !== here && !allIn(f))
    .map((f) => ({
      kind: 'action' as const,
      id: `move-${f.imap}`,
      label: f.label,
      onSelect: () => onMove(f.imap, f.label)
    }))
  return (
    <Popmenu
      open={open}
      onClose={onClose}
      ariaLabel={t('batchbar.moveTo')}
      items={
        items.length > 0
          ? items
          : [{ kind: 'label', id: 'none', label: t('batchbar.moveNoFolders') }]
      }
      triggerRef={triggerRef}
      portal
      width={220}
    />
  )
}
