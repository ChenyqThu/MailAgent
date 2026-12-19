// 右栏「改后」用的版面件。版面、字号、间距逐项取自聊天侧同一处的 class，只改动效的归属：
// 回合头像行、思考块、工具组头这几处原先各自流光，改后同一时刻只有一处在流光。
// 这里不改产品里的任何组件，也不改 ShimmerText.tsx。

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight } from 'lucide-react'

import { BotAvatar } from '@shared/bot-avatar/BotAvatar'
import { turnStageToBotState } from '@shared/bot-avatar/states'
import { ShimmerText } from '@shared/components/ShimmerText'
import { CollapsibleRegion } from '@shared/components/ui/collapsible'
import { OFFICIAL_ASSISTANT_AVATAR } from '@shared/components/agents/agentAvatarIdentity'
import { avatarShellClass } from '@shared/components/agents/avatarShell'
import { cn } from '@shared/lib/cn'
import { extractReasoningHeading } from '@shared/assistant/runtime/reasoningSummary'
import type { TurnStage } from '@shared/assistant/runtime/useTurnStage'
import { formatToolDuration, useToolElapsed } from '@shared/assistant/tools/generic/useToolElapsed'

import { useLabMotion } from '../../lab'

/** 一句进行中的话：轮到它流光就流光，否则是同样内容的静态文字。减少动效时一律静态。 */
export function Shim({
  on,
  text,
  shiny = false,
  className
}: {
  on: boolean
  text: string
  shiny?: boolean
  className?: string
}): React.JSX.Element {
  const m = useLabMotion()
  if (on && !m.reduced) return <ShimmerText text={text} shiny={shiny} className={className} />
  return <span className={cn('shimmer-text-static', className)}>{text}</span>
}

/** 回合秒表读数，和聊天侧同一个钩子、同一套样式 */
export function Stopwatch({
  live,
  keepAfterSettle = false,
  title
}: {
  live: boolean
  /** 结束后保留冻结的读数（工具卡行的做法）；回合头像行结束后不显示 */
  keepAfterSettle?: boolean
  title?: string
}): React.JSX.Element | null {
  const elapsed = useToolElapsed(live)
  if ((!live && !keepAfterSettle) || elapsed === null) return null
  return (
    <span className="shrink-0 font-mono text-meta tabular-nums text-ink-fg-3" title={title}>
      {formatToolDuration(elapsed)}
    </span>
  )
}

/** 回合头像行（28 px 头像加一句话加秒表），版面同 TurnPresence 的展示壳 */
export function PresenceReplica({
  stage,
  text,
  shimmer,
  className
}: {
  stage: TurnStage
  /** 头像右侧的话；null = 不写字（等待批准） */
  text: string | null
  shimmer: boolean
  className?: string
}): React.JSX.Element {
  return (
    <div
      data-testid="turn-presence-after"
      data-bot-state={turnStageToBotState(stage)}
      className={cn('flex items-center gap-2 text-ink-fg-3', className)}
    >
      <span className={avatarShellClass(28)}>
        <BotAvatar
          animated
          size={28}
          state={turnStageToBotState(stage)}
          config={OFFICIAL_ASSISTANT_AVATAR}
        />
      </span>
      {text !== null && (
        <span className="min-w-0 truncate">
          <Shim on={shimmer} shiny text={text} />
        </span>
      )}
      <Stopwatch live={stage !== 'idle' && stage !== 'awaiting-approval' && stage !== 'error'} />
    </div>
  )
}

/** 思考块：版面同 ReasoningText 的独立卡片（正在思考时展开，思考完收起） */
export function ThinkReplica({
  text,
  active,
  shimmer
}: {
  text: string
  active: boolean
  shimmer: boolean
}): React.JSX.Element {
  const { t } = useTranslation()
  const elapsed = useToolElapsed(active)
  const heading = active ? extractReasoningHeading(text) : null
  const [open, setOpen] = useState(active)
  const [prevActive, setPrevActive] = useState(active)
  if (prevActive !== active) {
    setPrevActive(active)
    setOpen(active)
  }
  const shown = open || active
  return (
    <div className="my-1.5 min-w-0 overflow-hidden rounded-lg border border-[var(--hairline)] bg-ink-2">
      <button
        type="button"
        onClick={() => {
          if (!active) setOpen((o) => !o)
        }}
        aria-expanded={shown}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left transition-colors duration-fast hover:bg-ink-3"
      >
        <ChevronRight
          size={13}
          className={cn(
            'shrink-0 text-ink-fg-3 transition-transform duration-fast',
            shown && 'rotate-90'
          )}
        />
        {active ? (
          <>
            <Shim on={shimmer} text={t('chat.thinking.streaming')} className="shrink-0 text-aux" />
            {heading && (
              <span className="min-w-0 flex-1 truncate text-aux text-ink-fg-2">· {heading}</span>
            )}
          </>
        ) : (
          <span className="text-aux text-ink-fg-2">
            {elapsed === null
              ? t('chat.thinking.label')
              : t('chat.thinking.duration', { duration: formatToolDuration(elapsed) })}
          </span>
        )}
      </button>
      <CollapsibleRegion expanded={shown}>
        <pre className="scrollbar-thin whitespace-pre-wrap break-words border-t border-[var(--hairline)] px-2.5 py-2 font-sans text-aux leading-relaxed text-ink-fg-1">
          {text}
        </pre>
      </CollapsibleRegion>
    </div>
  )
}

/** 工具组：版面同 ToolGroupCard。running 时头上是「正在使用工具…」 */
export function GroupReplica({
  running,
  shimmer,
  summary,
  count,
  children
}: {
  running: boolean
  shimmer: boolean
  summary: string
  count: number
  children: React.ReactNode
}): React.JSX.Element {
  const { t } = useTranslation()
  const [open, setOpen] = useState(running)
  const [prevRunning, setPrevRunning] = useState(running)
  if (prevRunning !== running) {
    setPrevRunning(running)
    setOpen(running)
  }
  const headerText = running ? t('chat.toolGroup.running') : t('chat.toolGroup.using', { n: count })
  return (
    <div className="my-1.5 min-w-0 overflow-hidden rounded-lg border border-[var(--hairline)] bg-ink-2">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left transition-colors duration-fast hover:bg-ink-3"
      >
        <ChevronRight
          size={13}
          className={cn(
            'shrink-0 text-ink-fg-3 transition-transform duration-fast',
            open && 'rotate-90'
          )}
        />
        {running ? (
          <Shim on={shimmer} text={headerText} className="text-aux" />
        ) : (
          <span className="text-aux text-ink-fg-2">{headerText}</span>
        )}
        {summary && (
          <span className="min-w-0 flex-1 truncate text-aux text-ink-fg-3" title={summary}>
            {summary}
          </span>
        )}
      </button>
      <CollapsibleRegion
        expanded={open}
        bodyClassName="space-y-1.5 border-t border-[var(--hairline)] px-2.5 py-1.5"
      >
        {children}
      </CollapsibleRegion>
    </div>
  )
}

/** 助手气泡：class 同 AssistantMessage 的气泡 */
export const BUBBLE_CLASS =
  'min-w-0 max-w-[85%] space-y-1.5 rounded-2xl rounded-bl-md border border-[var(--hairline)] bg-ink-3 px-3.5 py-2 text-body leading-relaxed text-ink-fg'
