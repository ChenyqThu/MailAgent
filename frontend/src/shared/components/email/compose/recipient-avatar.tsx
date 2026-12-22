// 收件人小头像：写信的收件人、日历参会人、事项里的相关人共用。

import { Avatar } from '@shared/components/ui/Avatar'

interface Props {
  name: string
  email: string
  /** 直径，px。 */
  size?: number
}

export function RecipientAvatar({ name, email, size = 18 }: Props): React.ReactElement {
  return <Avatar name={name} id={email || undefined} size={size} />
}
