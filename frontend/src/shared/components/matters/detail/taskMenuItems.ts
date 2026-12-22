import type { TFunction } from 'i18next'

import type { MatterItem } from '@shared/api/types/matter'
import type { PopmenuItem } from '@shared/components/ui/Popmenu'

/** 任务行「更多」和右键共用的菜单。 */
export function taskMenuItems(
  t: TFunction,
  {
    item,
    busy,
    move,
    onToggle,
    onRename,
    onDelete
  }: {
    item: MatterItem
    busy: boolean
    /** 归档和废纸篓里的事项，任务不能移走，传 null */
    move: {
      /** 这一条不能移的原因 */
      blocked: string | null
      pending: boolean
      canSelect: boolean
      onMove(): void
      onSelect(): void
    } | null
    onToggle(): void
    onRename(): void
    onDelete(): void
  }
): PopmenuItem[] {
  return [
    ...(move
      ? ([
          {
            kind: 'action',
            id: 'move',
            label: t('matters.move.action'),
            disabled: move.blocked !== null || move.pending,
            description: move.blocked ?? undefined,
            onSelect: move.onMove
          },
          {
            kind: 'action',
            id: 'select',
            label: t('matters.move.selectMany'),
            disabled: !move.canSelect,
            onSelect: move.onSelect
          },
          { kind: 'separator', id: 'move-end' }
        ] as const)
      : []),
    ...(item.kind === 'action'
      ? ([
          {
            kind: 'action',
            id: 'toggle',
            label: t(item.status === 'done' ? 'matters.tasks.reopen' : 'matters.page.markDone'),
            disabled: busy,
            onSelect: onToggle
          }
        ] as const)
      : []),
    {
      kind: 'action',
      id: 'rename',
      label: t('matters.item.editTitle'),
      disabled: busy,
      onSelect: onRename
    },
    {
      kind: 'action',
      id: 'delete',
      label: t('matters.item.deleteItem'),
      tone: 'danger',
      disabled: busy,
      onSelect: onDelete
    }
  ]
}
