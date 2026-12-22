// 联系人的操作菜单。列表行的右键菜单和档案页的「更多操作」用同一份，两边永远一致。

import type { TFunction } from 'i18next'

import type { ContactKind } from '@shared/api/types/contact'
import type { PopmenuItem } from '@shared/components/ui/Popmenu'
import { rowMenuShortcut } from '@shared/hooks/useKeymapShortcut'

interface ContactMenuOptions {
  contact: { kind: ContactKind; is_self: boolean; hidden_at: number | null }
  /** 单键（C / H / M）此刻作用在这个人身上：只有这时菜单上才标键位。 */
  isKeyTarget: boolean
  onCompose(): void
  /** 有上级才传。 */
  onComposeCc?: () => void
  onSetKind(kind: ContactKind): void
  onToggleSelf(): void
  onToggleHidden(): void
  onMerge?: () => void
}

const KIND_LABEL_KEY: Record<ContactKind, string> = {
  robot: 'contacts.action.kindRobot',
  list: 'contacts.action.kindList',
  person: 'contacts.action.kindPerson'
}

export function contactMenuItems(t: TFunction, options: ContactMenuOptions): PopmenuItem[] {
  const { contact, isKeyTarget, onComposeCc, onMerge } = options
  return [
    {
      kind: 'action',
      id: 'compose',
      label: t('contacts.action.compose'),
      shortcutId: rowMenuShortcut('contactsCompose', isKeyTarget),
      onSelect: options.onCompose
    },
    ...(onComposeCc
      ? ([
          {
            kind: 'action',
            id: 'compose-cc',
            label: t('contacts.org.composeCc'),
            onSelect: onComposeCc
          }
        ] satisfies PopmenuItem[])
      : []),
    { kind: 'separator', id: 'sep-compose' },
    ...(['robot', 'list', 'person'] as const)
      .filter((kind) => kind !== contact.kind)
      .map(
        (kind): PopmenuItem => ({
          kind: 'action',
          id: `kind-${kind}`,
          label: t(KIND_LABEL_KEY[kind]),
          onSelect: () => options.onSetKind(kind)
        })
      ),
    {
      kind: 'action',
      id: 'self',
      label: t(contact.is_self ? 'contacts.action.unmarkSelf' : 'contacts.action.markSelf'),
      onSelect: options.onToggleSelf
    },
    {
      kind: 'action',
      id: 'hide',
      label: t(contact.hidden_at != null ? 'contacts.action.unhide' : 'contacts.action.hide'),
      shortcutId: rowMenuShortcut('contactsHide', isKeyTarget),
      onSelect: options.onToggleHidden
    },
    ...(onMerge
      ? ([
          { kind: 'separator', id: 'sep-merge' },
          {
            kind: 'action',
            id: 'merge',
            label: t('contacts.action.merge'),
            shortcutId: rowMenuShortcut('contactsMerge', isKeyTarget),
            onSelect: onMerge
          }
        ] satisfies PopmenuItem[])
      : [])
  ]
}
