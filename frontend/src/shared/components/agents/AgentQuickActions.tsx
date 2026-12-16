// redesign Phase 3 — MailAgent welcome quick-actions: two horizontally-scrollable chip rows (a category
// row → an expanded sub-option row). Restyled from the assistant-ui base template with our coral/ink
// tokens. Rendered inside the AssistantThread empty state (so it sits in the runtime context); each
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

const chipClass =
  'inline-flex h-auto items-center gap-1.5 whitespace-nowrap rounded-full border border-ink-border-soft px-3.5 py-1.5 text-aux text-ink-fg-1 transition-colors duration-fast hover:bg-ink-3'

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
      <div className="scrollbar-none w-full overflow-x-auto">
        <div className="mx-auto flex w-max items-center gap-2">
          {MATTER_ACTIONS.map(({ key, icon: Icon }) => (
            <ThreadPrimitive.Suggestion
              key={key}
              prompt={t(`agentView.matterQuickActions.${key}.prompt`)}
              className={chipClass}
            >
              <Icon size={14} strokeWidth={1.75} className="text-coral" />
              {t(`agentView.matterQuickActions.${key}.label`)}
            </ThreadPrimitive.Suggestion>
          ))}
        </div>
      </div>
    )
  }

  if (variant === 'email') {
    return (
      <div className="scrollbar-none w-full overflow-x-auto">
        <div className="mx-auto flex w-max items-center gap-2">
          {EMAIL_ACTIONS.map(({ key, icon: Icon }) => (
            <ThreadPrimitive.Suggestion
              key={key}
              prompt={t(`chat.quickActions.${key}Prompt`)}
              autoSend
              disabled={sendDisabled}
              className={cn(chipClass, sendDisabled && 'cursor-not-allowed opacity-50')}
            >
              <Icon size={14} strokeWidth={1.75} className="text-coral" />
              {t(`chat.quickActions.${key}`)}
            </ThreadPrimitive.Suggestion>
          ))}
        </div>
      </div>
    )
  }

  if (variant === 'teams') {
    return (
      <div className="scrollbar-none w-full overflow-x-auto">
        <div className="mx-auto flex w-max items-center gap-2">
          {TEAMS_ACTIONS.map(({ key, icon: Icon }) => (
            <ThreadPrimitive.Suggestion
              key={key}
              prompt={t(`agentView.teamsQuickActions.${key}.prompt`)}
              autoSend
              disabled={sendDisabled}
              className={cn(chipClass, sendDisabled && 'cursor-not-allowed opacity-50')}
            >
              <Icon size={14} strokeWidth={1.75} className="text-coral" />
              {t(`agentView.teamsQuickActions.${key}.label`)}
            </ThreadPrimitive.Suggestion>
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="flex w-full flex-col gap-2">
      <div className="scrollbar-none w-full overflow-x-auto">
        <div className="mx-auto flex w-max items-center gap-2">
          {CATEGORIES.map((cat) => {
            const Icon = cat.icon
            const isActive = cat.key === expanded
            return (
              <button
                key={cat.key}
                type="button"
                onClick={() => setExpanded(isActive ? null : cat.key)}
                aria-expanded={isActive}
                className={cn(chipClass, isActive && 'border-ink-border bg-ink-3 text-ink-fg')}
              >
                <Icon size={14} strokeWidth={1.75} className="text-coral" />
                {t(`agentView.quickActions.${cat.key}.label`)}
              </button>
            )
          })}
        </div>
      </div>

      {active && (
        <div
          key={active.key}
          className="scrollbar-none w-full animate-in fade-in slide-in-from-top-1 overflow-x-auto duration-200 motion-reduce:animate-none"
        >
          <div className="mx-auto flex w-max items-center gap-2">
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
        </div>
      )}
    </div>
  )
}
