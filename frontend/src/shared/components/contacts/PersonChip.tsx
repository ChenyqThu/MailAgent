// 邮件里的一个人（通讯录 WP4 · wiki 互链入口）。两态：
//   · 在库 = 可点的 Chip：头像 + 姓名，点击打开人物页（onOpen 由调用方接
//     useContactNavigation + navigate）。
//   · 不在库 = 不可点的灰字地址；title 明说「不为它建占位记录」（WP4 红线：不建 stub）。

import { useTranslation } from 'react-i18next'

import type { ContactKind } from '@shared/api/types/contact'
import { BotIcon, MegaphoneIcon } from '@shared/components/icons'
import { Avatar } from '@shared/components/ui/Avatar'
import { Chip } from '@shared/components/ui/Chip'
import { HoverTip } from '@shared/components/ui/HoverTip'

interface PersonChipContact {
  id: number
  displayName: string | null
  formalName: string | null
  primaryEmail: string | null
  kind: ContactKind
}

interface PersonChipProps {
  /** null = 地址不在通讯录（渲染不可点态）。 */
  contact: PersonChipContact | null
  /** 原始地址：不在库时的展示文本，也是头像颜色的依据，和邮件列表里同一个人同色。 */
  addr: string
  /** 发件人：姓名用正文色加粗一档。 */
  big?: boolean
  onOpen?(id: number): void
}

export function PersonChip({ contact, addr, big, onOpen }: PersonChipProps): React.ReactElement {
  const { t } = useTranslation()
  if (contact === null) {
    return (
      <span
        title={t('contacts.chip.notInDirectory')}
        className="min-w-0 text-ink-fg-2 [overflow-wrap:anywhere]"
      >
        {addr}
      </span>
    )
  }
  const name = contact.displayName || contact.formalName || contact.primaryEmail || addr
  return (
    <HoverTip asChild text={t('contacts.chip.open', { name })}>
      <Chip
        onClick={() => onOpen?.(contact.id)}
        className={big ? 'font-medium text-ink-fg' : undefined}
        leading={
          <Avatar
            name={name}
            id={addr}
            size={18}
            icon={
              contact.kind === 'person' ? undefined : contact.kind === 'robot' ? (
                <BotIcon active={false} />
              ) : (
                <MegaphoneIcon active={false} />
              )
            }
          />
        }
      >
        {name}
      </Chip>
    </HoverTip>
  )
}
