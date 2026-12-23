// L4 群聊 UX 批 — 群头：标题 + 用途副标题 + 成员头像行（在写者脉冲环 / 排队者半透明）+ 链进度
// + 停止钮 + 详情开合钮。「N 名成员」文字去掉（头像行已表达；design Q7）。
// 在场态两态 + 排队，不做五态（服务端无 waiting / resting 语义，红线 1）。

import { useTranslation } from 'react-i18next'
import { PanelRight, X } from 'lucide-react'

import { cn } from '@shared/lib/cn'
import { StopIcon } from '@shared/components/icons'
import { HoverTip } from '@shared/components/ui/HoverTip'

import { AgentAvatar } from '../AgentAvatar'
import type { GroupMemberMeta } from './members'

export function GroupHeader({
  title,
  topic,
  memberIds,
  memberMeta,
  inFlight,
  queued,
  chainProgress,
  showChain,
  runAlive,
  stopping,
  onStop,
  detailsOpen,
  onToggleDetails,
  onClose
}: {
  title: string
  topic: string | null
  memberIds: readonly string[]
  memberMeta: Map<string, GroupMemberMeta>
  inFlight: string | null
  queued: readonly string[]
  chainProgress: { counted: number; cap: number } | null
  showChain: boolean
  runAlive: boolean
  stopping: boolean
  onStop: () => void
  detailsOpen?: boolean
  onToggleDetails?: () => void
  /** T3 — 话题面用同一个群头（标题 = 话题摘要、头像行 = 参与者、停止钮照旧），多一个关闭钮。 */
  onClose?: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const nearCap =
    chainProgress != null &&
    chainProgress.cap > 0 &&
    chainProgress.counted / chainProgress.cap >= 0.8
  const detailsLabel = t(detailsOpen ? 'groupChat.details.close' : 'groupChat.details.open')
  return (
    <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-ink-border px-4">
      <span className="min-w-0 shrink truncate text-body font-semibold text-ink-fg">{title}</span>
      {topic != null && topic.length > 0 && (
        <span className="min-w-0 shrink truncate text-meta text-ink-fg-3" title={topic}>
          {topic}
        </span>
      )}
      <span className="flex shrink-0 items-center -space-x-1.5">
        {memberIds.slice(0, 8).map((id) => {
          const speaking = inFlight === id
          const waiting = !speaking && queued.includes(id)
          return (
            <span
              key={id}
              data-presence={speaking ? 'speaking' : waiting ? 'queued' : undefined}
              className={cn(
                'rounded-[var(--r-ctl)]',
                speaking &&
                  'animate-pulse ring-2 ring-[rgb(var(--c-ai))] motion-reduce:animate-none',
                waiting && 'opacity-60'
              )}
            >
              <AgentAvatar
                agentId={id}
                config={memberMeta.get(id)?.avatar}
                size={22}
                title={memberMeta.get(id)?.title?.trim() || id}
              />
            </span>
          )
        })}
      </span>
      <span className="ml-auto flex shrink-0 items-center gap-2">
        {showChain && chainProgress != null && (
          <HoverTip text={t('groupChat.chainProgressHint')} side="bottom" portal>
            <span
              className={cn(
                'whitespace-nowrap rounded-full bg-ink-3 px-2 py-px text-meta tabular-nums',
                nearCap ? 'text-warn' : 'text-ink-fg-2'
              )}
            >
              {t('groupChat.chainProgress', {
                counted: chainProgress.counted,
                cap: chainProgress.cap
              })}
            </span>
          </HoverTip>
        )}
        {runAlive && (
          <HoverTip text={t('groupChat.stopHint')} shortcut="groupStop" side="bottom" portal>
            <button
              type="button"
              onClick={onStop}
              disabled={stopping}
              aria-label={t('groupChat.stop')}
              className="grid size-7 place-items-center rounded-md text-ink-fg-1 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg disabled:opacity-40"
            >
              <StopIcon size={16} />
            </button>
          </HoverTip>
        )}
        {onToggleDetails && (
          <HoverTip text={detailsLabel} side="bottom" portal>
            <button
              type="button"
              onClick={onToggleDetails}
              aria-pressed={detailsOpen === true}
              aria-label={detailsLabel}
              className={cn(
                'grid size-7 place-items-center rounded-md transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg',
                detailsOpen ? 'bg-ink-3 text-ink-fg' : 'text-ink-fg-1'
              )}
            >
              <PanelRight size={15} strokeWidth={2} />
            </button>
          </HoverTip>
        )}
        {onClose && (
          <HoverTip text={t('groupChat.thread.close')} side="bottom" portal>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('groupChat.thread.close')}
              className="grid size-7 place-items-center rounded-md text-ink-fg-1 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
            >
              <X size={15} strokeWidth={2} />
            </button>
          </HoverTip>
        )}
      </span>
    </div>
  )
}
