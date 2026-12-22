import {
  resolveTeamsAvatarUrl,
  type TeamsAvatarMemberDto,
  type TeamsChatType
} from '@shared/api/teams'
import { BookMarked, Calendar, Hash, Users } from '@shared/components/icons'
import { Avatar } from '@shared/components/ui/Avatar'

import { cleanTeamsHumanLabel } from './teamsMessageHelpers'

const SIZE = { xs: 24, sm: 32, md: 36, lg: 40 } as const

const TYPE_ICON: Record<string, React.ReactNode> = {
  channel: <Hash />,
  meeting: <Calendar />,
  notes: <BookMarked />,
  group: <Users />
}

/** 会话接口只在头像地址里带了对方的编号；取出来才能和消息里的同一个人同色。 */
function mriOfAvatarUrl(url: string | null | undefined): string | null {
  return url ? new URLSearchParams(url.split('?')[1]).get('mri') : null
}

export function TeamsAvatar({
  name,
  seed,
  chatType = 'oneOnOne',
  size = 'md',
  avatarUrl,
  mri,
  members = [],
  refreshNonce = 0,
  className
}: {
  name: string
  seed?: string
  chatType?: TeamsChatType | string
  size?: keyof typeof SIZE
  avatarUrl?: string | null
  mri?: string | null
  members?: readonly TeamsAvatarMemberDto[]
  refreshNonce?: number
  className?: string
}): React.ReactElement {
  return (
    <Avatar
      name={name}
      id={mri || mriOfAvatarUrl(avatarUrl) || seed}
      src={resolveTeamsAvatarUrl({ avatarUrl, mri, refreshNonce })}
      size={SIZE[size]}
      members={
        chatType === 'group'
          ? members.map((member) => ({
              name: cleanTeamsHumanLabel(member.displayName) || '?',
              id: member.mri,
              src: resolveTeamsAvatarUrl({
                avatarUrl: member.avatarUrl,
                mri: member.mri,
                refreshNonce
              })
            }))
          : undefined
      }
      icon={TYPE_ICON[chatType]}
      className={className}
    />
  )
}
