// 对话放在别处时的标题栏：邮件页侧栏、浮窗、独立窗口、事项页和任务页的右栏共用。
// 左边是标题，右边依次是 工作区、历史对话、新建，再接各处自己的按钮（children）。

import type { CSSProperties, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { cn } from '@shared/lib/cn'
import { InspectorTogglePill } from '@shared/assistant/inspector/InspectorTogglePill'
import { SquarePenIcon } from '@shared/components/icons'
import { Button, type ButtonProps } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import type { ShortcutId } from '@shared/keymap'

import { ChatModalHistoryDropdown, type ChatHistoryProps } from './ChatModalHistoryDropdown'

const NO_DRAG = { WebkitAppRegion: 'no-drag' } as CSSProperties

export function ChatHeaderButton({
  label,
  shortcut,
  ...props
}: { label: string; shortcut?: ShortcutId } & ButtonProps): React.JSX.Element {
  return (
    <HoverTip asChild text={label} shortcut={shortcut} side="bottom">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label={label}
        className="w-7 shrink-0 px-0 text-ink-fg-2"
        {...props}
      />
    </HoverTip>
  )
}

export function ChatSurfaceHeader({
  title,
  history,
  onNew,
  windowDrag = false,
  children
}: {
  /** 选了历史对话时是它的标题；null = 一场新对话，写「问 AI」。 */
  title: string | null
  history: ChatHistoryProps
  onNew: () => void
  /** 无边框窗口：这一条用来拖动窗口，左侧给系统的红绿灯让位。 */
  windowDrag?: boolean
  children?: ReactNode
}): React.JSX.Element {
  const { t } = useTranslation()
  const heading = title ?? t('titleBar.askAi.label')
  return (
    <div
      className={cn(
        'flex h-11 shrink-0 items-center gap-2 pr-2.5',
        windowDrag ? 'pl-[78px]' : 'pl-4'
      )}
      style={windowDrag ? ({ WebkitAppRegion: 'drag' } as CSSProperties) : undefined}
    >
      <HoverTip asChild side="bottom" text={heading}>
        <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-ink-fg">{heading}</h2>
      </HoverTip>
      <div className="flex shrink-0 items-center gap-0.5" style={windowDrag ? NO_DRAG : undefined}>
        <InspectorTogglePill compact />
        <ChatModalHistoryDropdown {...history} />
        <ChatHeaderButton label={t('chat.modal.newSession')} shortcut="chatNew" onClick={onNew}>
          <SquarePenIcon />
        </ChatHeaderButton>
        {children}
      </div>
    </div>
  )
}
