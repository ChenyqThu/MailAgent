import { useState } from 'react'
import { BookMarked, Calendar, Hash, Users } from 'lucide-react'

import {
  resolveTeamsAvatarUrl,
  type TeamsAvatarMemberDto,
  type TeamsChatType
} from '@shared/api/teams'
import { cn } from '@shared/lib/cn'
import { failedTeamsAvatarUrls } from '@shared/state/teams'

import { cleanTeamsHumanLabel } from './teamsMessageHelpers'

const AVATAR_TONES = [
  'bg-coral/15 text-coral border-coral/25',
  'bg-info/15 text-info border-info/25',
  'bg-ok/15 text-ok border-ok/25',
  'bg-warn/15 text-warn border-warn/25',
  'bg-ink-4 text-ink-fg-1 border-ink-border-soft'
] as const

function toneForSeed(seed: string): string {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return AVATAR_TONES[(h >>> 0) % AVATAR_TONES.length]
}

function initialsOf(name: string): string {
  const cleaned = name.trim()
  if (!cleaned) return '?'
  if (/[\u4e00-\u9fff]/.test(cleaned)) {
    return cleaned.slice(0, 1)
  }
  const parts = cleaned.split(/\s+/).filter(Boolean)
  if (parts.length >= 2) {
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
  }
  return cleaned.slice(0, 2).toUpperCase()
}

function AvatarImageOrFallback({
  src,
  fallback,
  className
}: {
  src: string | null
  fallback: React.ReactNode
  className?: string
}): React.ReactElement {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const canTry = src !== null && failedSrc !== src && !failedTeamsAvatarUrls.has(src)
  if (canTry) {
    return (
      <img
        src={src}
        alt=""
        loading="lazy"
        onError={() => {
          failedTeamsAvatarUrls.add(src)
          setFailedSrc(src)
        }}
        className={cn('size-full object-cover', className)}
      />
    )
  }
  return <>{fallback}</>
}

export function TeamsAvatar({
  name,
  seed,
  chatType = 'oneOnOne',
  size = 'md',
  avatarUrl,
  mri,
  members,
  refreshNonce = 0,
  className
}: {
  name: string
  seed?: string
  chatType?: TeamsChatType | string
  size?: 'xs' | 'sm' | 'md' | 'lg'
  avatarUrl?: string | null
  mri?: string | null
  members?: readonly TeamsAvatarMemberDto[]
  refreshNonce?: number
  className?: string
}): React.ReactElement {
  const isOneOnOne = chatType === 'oneOnOne'
  const tone = toneForSeed(seed || name || chatType)
  const sizeCls =
    size === 'xs'
      ? 'size-6 text-micro'
      : size === 'sm'
        ? 'size-8 text-aux'
        : size === 'lg'
          ? 'size-10 text-body'
          : 'size-9 text-aux'

  const radiusCls = isOneOnOne ? 'rounded-full' : 'rounded-[var(--r-ctl)]'
  const iconSize = size === 'xs' ? 12 : size === 'sm' ? 14 : 16

  const directSrc = resolveTeamsAvatarUrl({ avatarUrl, mri, refreshNonce })
  const [directFailedUrl, setDirectFailedUrl] = useState<string | null>(null)
  const showDirectImg =
    directSrc !== null && directFailedUrl !== directSrc && !failedTeamsAvatarUrls.has(directSrc)

  const showGroupCollage =
    !showDirectImg &&
    chatType === 'group' &&
    Array.isArray(members) &&
    members.length >= 2

  const fallbackGlyph =
    chatType === 'channel' ? (
      <Hash size={iconSize} strokeWidth={2} />
    ) : chatType === 'meeting' ? (
      <Calendar size={iconSize} strokeWidth={1.9} />
    ) : chatType === 'notes' ? (
      <BookMarked size={iconSize} strokeWidth={1.9} />
    ) : chatType === 'group' ? (
      <Users size={iconSize} strokeWidth={1.9} />
    ) : (
      initialsOf(name)
    )

  return (
    <span
      aria-hidden="true"
      className={cn(
        'inline-flex shrink-0 select-none items-center justify-center overflow-hidden border font-semibold',
        sizeCls,
        radiusCls,
        tone,
        className
      )}
    >
      {showDirectImg ? (
        <img
          src={directSrc}
          alt=""
          loading="lazy"
          onError={() => {
            failedTeamsAvatarUrls.add(directSrc)
            setDirectFailedUrl(directSrc)
          }}
          className="size-full object-cover"
        />
      ) : showGroupCollage ? (
        <span
          className={cn(
            'grid size-full gap-px bg-ink-border-soft/40',
            members.length === 2 ? 'grid-cols-2 grid-rows-1' : 'grid-cols-2 grid-rows-2'
          )}
        >
          {members.slice(0, 4).map((member) => {
            const tileName = cleanTeamsHumanLabel(member.displayName) || '?'
            const tileSrc = resolveTeamsAvatarUrl({
              avatarUrl: member.avatarUrl,
              mri: member.mri,
              refreshNonce
            })
            return (
              <span
                key={member.mri}
                className={cn(
                  'flex size-full items-center justify-center overflow-hidden text-[9px] font-semibold leading-none',
                  toneForSeed(member.mri)
                )}
              >
                <AvatarImageOrFallback src={tileSrc} fallback={initialsOf(tileName).slice(0, 1)} />
              </span>
            )
          })}
        </span>
      ) : (
        fallbackGlyph
      )}
    </span>
  )
}
