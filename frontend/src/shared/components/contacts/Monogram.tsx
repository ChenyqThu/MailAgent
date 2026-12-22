// 联系人头像：真人是首字圆标，机器人和群发列表是带图标的圆角方块。颜色按主邮箱算，
// 改名、合并都不变色，和邮件里同一个人同色。

import type { ContactKind } from '@shared/api/types/contact'
import { BotIcon, MegaphoneIcon } from '@shared/components/icons'
import { Avatar } from '@shared/components/ui/Avatar'
import { cn } from '@shared/lib/cn'

interface MonogramProps {
  displayName: string | null
  /** 主邮箱，颜色的依据。 */
  primaryEmail: string | null
  kind: ContactKind
  /** 直径，px。 */
  size?: number
  /** 已隐藏的记录压暗。 */
  dim?: boolean
  className?: string
}

export function Monogram({
  displayName,
  primaryEmail,
  kind,
  size = 32,
  dim,
  className
}: MonogramProps): React.ReactElement {
  return (
    <Avatar
      name={displayName ?? primaryEmail ?? '?'}
      id={primaryEmail}
      size={size}
      icon={
        kind === 'person' ? undefined : kind === 'robot' ? (
          <BotIcon active={false} />
        ) : (
          <MegaphoneIcon active={false} />
        )
      }
      className={cn(dim && 'opacity-60', className)}
    />
  )
}
