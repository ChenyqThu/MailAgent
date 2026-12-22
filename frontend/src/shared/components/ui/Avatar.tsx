// 真人、群组和没有人格的账号（频道、机器人、群发列表）的头像。Agent 用 agents/AgentAvatar。
//
// 颜色按 `id` 算，同一个 id 在任何页面同色。id 传邮箱，拿不到邮箱时传该来源里稳定的编号；
// 不传就按名字算，改名会变色。首字取法见 `contactInitials`。
// 圆形是人，圆角方形是一群人或一个账号。

import { useState, type CSSProperties, type ReactNode } from 'react'

import { cn } from '@shared/lib/cn'
import { contactInitials } from '@shared/lib/personName'

import { avatarHue } from './avatarHue'

/** 加载失败过的图片地址。虚拟列表里的行会反复挂载，不能每次都再请求一遍。 */
const failedSrc = new Set<string>()

export interface AvatarPerson {
  name: string
  id?: string | null
  src?: string | null
}

export interface AvatarProps extends AvatarPerson {
  /** 直径，px。 */
  size?: number
  /** 群组成员，两个以上时拼成一格一人，最多取四个。 */
  members?: readonly AvatarPerson[]
  /** 没有人格的对象显示这个图标，不显示首字。 */
  icon?: ReactNode
  /** 旁边没有写名字时传，读屏靠它。默认不念，免得把名字念两遍。 */
  label?: string
  className?: string
}

function usePhoto(src: string | null | undefined): [string | null, () => void] {
  const [, setFailures] = useState(0)
  const usable = src && !failedSrc.has(src) ? src : null
  return [
    usable,
    () => {
      if (usable) failedSrc.add(usable)
      setFailures((n) => n + 1)
    }
  ]
}

function Photo({ src, onError }: { src: string; onError: () => void }): React.ReactElement {
  return (
    <img
      src={src}
      alt=""
      loading="lazy"
      draggable={false}
      onError={onError}
      className="size-full object-cover"
    />
  )
}

function Initials({ id, name, text }: AvatarPerson & { text: string }): React.ReactElement {
  return (
    <span
      className="grid size-full place-items-center [background:hsl(var(--avatar-hue)_var(--avatar-bg-sl))] [color:hsl(var(--avatar-hue)_var(--avatar-fg-sl))]"
      style={{ '--avatar-hue': avatarHue(id || name) } as CSSProperties}
    >
      {text}
    </span>
  )
}

function Tile({ member, size }: { member: AvatarPerson; size: number }): React.ReactElement {
  const [photo, onError] = usePhoto(member.src)
  if (photo) return <Photo src={photo} onError={onError} />
  // 一格太小，只放得下一个字。
  const [first = ''] = contactInitials(member.name, member.id ?? '', size)
  return <Initials {...member} text={first} />
}

export function Avatar({
  name,
  id,
  src,
  size = 32,
  members = [],
  icon,
  label,
  className
}: AvatarProps): React.ReactElement {
  const [photo, onError] = usePhoto(src)
  const group = members.length > 1
  const tiles = group && !photo ? members.slice(0, 4) : null
  let face: ReactNode
  if (photo) face = <Photo src={photo} onError={onError} />
  else if (tiles)
    face = tiles.map((member, i) => (
      <span
        key={member.id ?? `${member.name}-${i}`}
        className={cn(
          'min-h-0 min-w-0 overflow-hidden',
          tiles.length === 3 && i === 0 && 'row-span-2'
        )}
      >
        <Tile member={member} size={size / 2} />
      </span>
    ))
  else if (icon !== undefined)
    face = (
      <span className="grid size-full place-items-center bg-ink-fg/[0.07] text-ink-fg-2 [&_svg]:size-1/2">
        {icon}
      </span>
    )
  else face = <Initials name={name} id={id} text={contactInitials(name, id ?? '', size)} />

  return (
    <span
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(9, Math.round(size * (tiles ? 0.28 : 0.38)))
      }}
      className={cn(
        'inline-grid shrink-0 select-none overflow-hidden font-medium leading-none',
        !group && icon === undefined
          ? 'rounded-full'
          : size < 28
            ? 'rounded-[var(--r-tag)]'
            : 'rounded-[var(--r-ctl)]',
        tiles && 'grid-cols-2 gap-px',
        className
      )}
    >
      {face}
    </span>
  )
}
