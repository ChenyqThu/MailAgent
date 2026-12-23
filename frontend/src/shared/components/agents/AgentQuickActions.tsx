// redesign Phase 3 — MailAgent welcome quick-actions: two wrapping rows of light buttons (a category
// row → an expanded sub-option row). Rendered inside the AssistantThread empty state (so it sits in the runtime context); each
// sub-option is a ThreadPrimitive.Suggestion, so a click sends that prompt through whichever runtime is
// active (ai-sdk gateway OR the legacy degrade engine) — one uniform path. Content lives in i18n.

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ThreadPrimitive } from '@assistant-ui/react'
import {
  FileText,
  Languages,
  ListChecks,
  PenLine,
  Reply,
  Search,
  type LucideIcon
} from 'lucide-react'

import { cn } from '@shared/lib/cn'
import { useChatComposerControls } from '@shared/assistant/components/composerControlsContext'

interface Category {
  key: string
  icon: LucideIcon
  options: readonly string[]
}

const CATEGORIES: readonly Category[] = [
  { key: 'summarize', icon: FileText, options: ['unread', 'weekly', 'sender'] },
  { key: 'draft', icon: Reply, options: ['followup', 'decline', 'thanks'] },
  { key: 'search', icon: Search, options: ['invoice', 'unanswered', 'attachments'] },
  { key: 'todo', icon: ListChecks, options: ['needReply', 'waiting', 'thisWeek'] },
  { key: 'write', icon: PenLine, options: ['meeting', 'report', 'intro'] }
]

/** 围绕已带上的那封邮件。文案在 chat.quickActions.*，提问是同名的 `*Prompt`。 */
const EMAIL_ACTIONS: ReadonlyArray<{ key: string; icon: LucideIcon }> = [
  { key: 'summarize', icon: FileText },
  { key: 'draft', icon: Reply },
  { key: 'extract', icon: ListChecks },
  { key: 'translate', icon: Languages }
]

/** 围绕这件事项。文案在 agentView.matterQuickActions.*；选中只填进输入框，由用户补充后再发。 */
const MATTER_ACTIONS: ReadonlyArray<{ key: string; icon: LucideIcon }> = [
  { key: 'progress', icon: FileText },
  { key: 'todos', icon: ListChecks },
  { key: 'followup', icon: Reply },
  { key: 'emails', icon: Search }
]

/** 围绕当前 Teams 对话。文案在 agentView.teamsQuickActions.*，点击直接自动发送。 */
const TEAMS_ACTIONS: ReadonlyArray<{ key: string; icon: LucideIcon }> = [
  { key: 'summarize', icon: FileText },
  { key: 'draftReply', icon: Reply },
  { key: 'todos', icon: ListChecks }
]

// 居中显示时是一排轻按钮，放不下换行；固定成右侧一栏时地方窄，是几行文字链接。
const rowClass =
  'flex flex-wrap items-center justify-center gap-1.5 [[data-chat-dock=column]_&]:flex-col [[data-chat-dock=column]_&]:items-start [[data-chat-dock=column]_&]:gap-0'
const chipClass = cn(
  'inline-flex min-h-7 items-center gap-1.5 rounded-[var(--r-ctl)] bg-ink-fg/[0.06] px-2.5 py-1 text-left text-aux text-ink-fg-1',
  'transition-colors duration-fast hover:bg-ink-fg/10 hover:text-ink-fg',
  '[[data-chat-dock=column]_&]:bg-transparent [[data-chat-dock=column]_&]:px-0.5 [[data-chat-dock=column]_&]:hover:bg-transparent'
)
const iconClass = 'shrink-0 text-ink-fg-3'

export function AgentQuickActions({
  variant
}: {
  /** 'email' | 'matter' | 'teams'；省略 = 通用的五类。 */
  variant?: 'email' | 'matter' | 'teams'
}): React.JSX.Element {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState<string | null>(null)
  const active = CATEGORIES.find((c) => c.key === expanded) ?? null
  const controls = useChatComposerControls()
  const sendDisabled = controls?.sendDisabled === true

  if (variant === 'matter') {
    return (
      <div className={rowClass}>
        {MATTER_ACTIONS.map(({ key, icon: Icon }) => (
          <ThreadPrimitive.Suggestion
            key={key}
            prompt={t(`agentView.matterQuickActions.${key}.prompt`)}
            className={chipClass}
          >
            <Icon size={14} strokeWidth={1.75} className={iconClass} />
            {t(`agentView.matterQuickActions.${key}.label`)}
          </ThreadPrimitive.Suggestion>
        ))}
      </div>
    )
  }

  if (variant === 'email') {
    return (
      <div className={rowClass}>
        {EMAIL_ACTIONS.map(({ key, icon: Icon }) => (
          <ThreadPrimitive.Suggestion
            key={key}
            prompt={t(`chat.quickActions.${key}Prompt`)}
            autoSend
            disabled={sendDisabled}
            className={cn(chipClass, sendDisabled && 'cursor-not-allowed opacity-50')}
          >
            <Icon size={14} strokeWidth={1.75} className={iconClass} />
            {t(`chat.quickActions.${key}`)}
          </ThreadPrimitive.Suggestion>
        ))}
      </div>
    )
  }

  if (variant === 'teams') {
    return (
      <div className={rowClass}>
        {TEAMS_ACTIONS.map(({ key, icon: Icon }) => (
          <ThreadPrimitive.Suggestion
            key={key}
            prompt={t(`agentView.teamsQuickActions.${key}.prompt`)}
            autoSend
            disabled={sendDisabled}
            className={cn(chipClass, sendDisabled && 'cursor-not-allowed opacity-50')}
          >
            <Icon size={14} strokeWidth={1.75} className={iconClass} />
            {t(`agentView.teamsQuickActions.${key}.label`)}
          </ThreadPrimitive.Suggestion>
        ))}
      </div>
    )
  }

  return (
    <div className="flex w-full flex-col gap-2">
      <div className={rowClass}>
        {CATEGORIES.map((cat) => {
          const Icon = cat.icon
          const isActive = cat.key === expanded
          return (
            <button
              key={cat.key}
              type="button"
              onClick={() => setExpanded(isActive ? null : cat.key)}
              aria-expanded={isActive}
              className={cn(chipClass, isActive && 'bg-ink-fg/10 text-ink-fg')}
            >
              <Icon size={14} strokeWidth={1.75} className={iconClass} />
              {t(`agentView.quickActions.${cat.key}.label`)}
            </button>
          )
        })}
      </div>

      {active && (
        <div
          key={active.key}
          className={cn(
            rowClass,
            'animate-in fade-in slide-in-from-top-1 duration-200 motion-reduce:animate-none'
          )}
        >
          {active.options.map((optKey) => {
            const text = t(`agentView.quickActions.${active.key}.options.${optKey}`)
            return (
              <ThreadPrimitive.Suggestion
                key={optKey}
                prompt={text}
                autoSend
                disabled={sendDisabled}
                className={cn(chipClass, sendDisabled && 'cursor-not-allowed opacity-50')}
              >
                {text}
              </ThreadPrimitive.Suggestion>
            )
          })}
        </div>
      )}
    </div>
  )
}
