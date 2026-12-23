// 一个对话的操作菜单：列表行的「更多」、右键，以及内容操作条的「更多」都用这一份。

import type { TFunction } from 'i18next'

import {
  ArchiveIcon,
  ArchiveRestore,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  StarIcon,
  Trash2Icon
} from '@shared/components/icons'
import type { PopmenuItem } from '@shared/components/ui/Popmenu'
import type { ShortcutId } from '@shared/keymap'

export interface SessionMenuState {
  pinned: boolean
  starred: boolean
  archived: boolean
}

export interface SessionMenuActions {
  onRename: () => void
  onTogglePin: () => void
  onToggleStar: () => void
  /** 归档，或把归档的恢复回来。 */
  onToggleArchive: () => void
  onDelete: () => void
}

/** 键位按菜单在哪儿标：焦点在列表行上（list），或在打开的对话里（chat）。归档的对话不能置顶，
 *  这一项不出现。 */
export function sessionMenuItems(
  t: TFunction,
  where: 'list' | 'chat',
  { pinned, starred, archived }: SessionMenuState,
  actions: SessionMenuActions
): PopmenuItem[] {
  const inList = where === 'list'
  return [
    {
      kind: 'action',
      id: 'rename',
      label: t('agentView.rename'),
      icon: <PencilIcon size={14} />,
      shortcutId: (inList ? 'sessionsRename' : 'chatRename') as ShortcutId,
      onSelect: actions.onRename
    },
    ...(archived
      ? []
      : [
          {
            kind: 'action' as const,
            id: 'pin',
            label: t(pinned ? 'agentView.unpin' : 'agentView.pin'),
            icon: pinned ? <PinOffIcon size={14} /> : <PinIcon size={14} />,
            shortcutId: (inList ? 'sessionsPin' : 'chatPin') as ShortcutId,
            onSelect: actions.onTogglePin
          }
        ]),
    {
      kind: 'action',
      id: 'star',
      label: t(starred ? 'agentView.unstar' : 'agentView.star'),
      icon: <StarIcon size={14} />,
      onSelect: actions.onToggleStar
    },
    {
      kind: 'action',
      id: 'archive',
      label: t(archived ? 'agentView.restore' : 'agentView.archive'),
      icon: archived ? <ArchiveRestore size={14} /> : <ArchiveIcon size={14} />,
      shortcutId: (inList ? 'sessionsArchive' : 'chatArchive') as ShortcutId,
      onSelect: actions.onToggleArchive
    },
    { kind: 'separator', id: 'danger' },
    {
      kind: 'action',
      id: 'delete',
      label: t('agentView.delete'),
      icon: <Trash2Icon size={14} />,
      tone: 'danger',
      shortcutId: (inList ? 'sessionsDelete' : 'chatDelete') as ShortcutId,
      onSelect: actions.onDelete
    }
  ]
}
