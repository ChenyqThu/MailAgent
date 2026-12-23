// AI 对话页内容区顶上的操作条：右边三个图标（内置浏览器、工作区、更多），其余操作在「更多」里。
// 对话的名字在顶栏标签和左侧列表上；窄窗两处都看不到，才显示标题。

import { useCallback, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Archive, ArchiveRestore, Pencil, Pin, PinOff, Trash2 } from 'lucide-react'

import { cn } from '@shared/lib/cn'
import { InspectorTogglePill } from '@shared/assistant/inspector/InspectorTogglePill'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import {
  ChevronLeft,
  CopyIcon,
  ExternalLink,
  GlobeIcon,
  SquarePenIcon
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import type { PopmenuItem } from '@shared/components/ui/Popmenu'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'

import { sessionMenuItems } from './sessionMenu'
import { SessionRenameInput } from './SessionRenameInput'

export interface AgentChatHeaderBarProps {
  readonly sessionId: number | null
  readonly sessionTitle: string | null
  /** 对话属于某个自定义 Agent 时它的名字。 */
  readonly agentName?: string | null
  readonly isPinned: boolean
  readonly isStarred: boolean
  readonly isArchived: boolean
  readonly browserOpen: boolean
  readonly browserActive: boolean
  readonly narrow?: boolean
  readonly onBack?: () => void
  /** 这个对话所在的区域；焦点在里面（不在输入框）时 P / E / F2 / ⌫ 作用于这个对话。 */
  readonly panelRef?: RefObject<HTMLElement | null>
  readonly onNew: () => void
  readonly onShare: () => void
  /** 不传 = 这个对话不能在独立窗口打开。 */
  readonly onPopout?: () => void
  readonly onToggleBrowser: () => void
  readonly onTogglePin: () => void
  readonly onToggleStar: () => void
  readonly onRename: (nextTitle: string) => void
  readonly onArchive: () => void
  readonly onRestore: () => void
  readonly onDelete: () => void
}

export function AgentChatHeaderBar({
  sessionId,
  sessionTitle,
  agentName = null,
  isPinned,
  isStarred,
  isArchived,
  browserOpen,
  browserActive,
  narrow = false,
  onBack,
  panelRef,
  onNew,
  onShare,
  onPopout,
  onToggleBrowser,
  onTogglePin,
  onToggleStar,
  onRename,
  onArchive,
  onRestore,
  onDelete
}: AgentChatHeaderBarProps): React.JSX.Element {
  const { t } = useTranslation()

  const displayTitle = sessionTitle?.trim() || t('chat.tabs.newChat')
  const hasPersistedSession = sessionId != null && sessionId > 0
  const toggleArchived = isArchived ? onRestore : onArchive

  const [editing, setEditing] = useState(false)
  const sessionKey = `${sessionId ?? 'new'}:${displayTitle}`
  const [prevSessionKey, setPrevSessionKey] = useState(sessionKey)
  if (prevSessionKey !== sessionKey) {
    setPrevSessionKey(sessionKey)
    setEditing(false)
  }
  const startRename = (): void => setEditing(true)
  const endRename = (keyed: boolean): void => {
    setEditing(false)
    if (keyed) panelRef?.current?.focus({ preventScroll: true })
  }

  const panelKeys = { enabled: hasPersistedSession && !editing }
  const actInPanel = useCallback(
    (evt: KeyboardEvent, run: () => void): boolean => {
      if (evt.repeat || !(evt.target instanceof Node)) return false
      if (panelRef?.current?.contains(evt.target) !== true) return false
      // 待批准卡出现时会自己拿焦点，它的拒绝是 ⌘⌫：这时按 ⌫ / E / P 不能落到整个对话上。
      if (evt.target instanceof Element && evt.target.closest('[data-approval-card]')) return false
      evt.preventDefault()
      run()
      return true
    },
    [panelRef]
  )
  useKeymapShortcut('chatRename', (evt) => actInPanel(evt, startRename), panelKeys)
  useKeymapShortcut('chatDelete', (evt) => actInPanel(evt, onDelete), panelKeys)
  useKeymapShortcut('chatArchive', (evt) => actInPanel(evt, toggleArchived), panelKeys)
  // 归档的对话不能置顶，和菜单、列表一致。
  useKeymapShortcut('chatPin', (evt) => !isArchived && actInPanel(evt, onTogglePin), panelKeys)

  useKeymapShortcut(
    'chatPopout',
    () => {
      onPopout?.()
      return true
    },
    { enabled: onPopout !== undefined, allowInEditable: true }
  )

  useRegisterPaletteCommands(
    'chat',
    [
      {
        id: 'chatRename',
        label: t('agentView.rename'),
        keywords: ['rename chat', '改名 重命名对话'],
        icon: Pencil,
        shortcut: 'chatRename',
        run: startRename
      },
      {
        id: 'chatPin',
        label: t(isPinned ? 'agentView.unpin' : 'agentView.pin'),
        keywords: ['pin unpin chat', '置顶对话'],
        icon: isPinned ? PinOff : Pin,
        shortcut: 'chatPin',
        enabled: !isArchived,
        run: onTogglePin
      },
      {
        id: 'chatArchive',
        label: t(isArchived ? 'agentView.restore' : 'agentView.archive'),
        keywords: ['archive restore chat', '归档 恢复对话'],
        icon: isArchived ? ArchiveRestore : Archive,
        shortcut: 'chatArchive',
        run: toggleArchived
      },
      {
        id: 'chatDelete',
        label: t('agentView.delete'),
        keywords: ['delete chat', '删除对话'],
        icon: Trash2,
        shortcut: 'chatDelete',
        run: onDelete
      }
    ],
    { title: t('palette.context.chat', { title: displayTitle }), enabled: hasPersistedSession }
  )

  const menu: PopmenuItem[] = [
    ...(agentName === null ? [] : [{ kind: 'label' as const, id: 'agent', label: agentName }]),
    {
      kind: 'action',
      id: 'new',
      label: t('agentView.newSession'),
      icon: <SquarePenIcon size={14} />,
      shortcutId: 'chatNew',
      onSelect: onNew
    },
    ...(hasPersistedSession
      ? [
          {
            kind: 'action' as const,
            id: 'copy',
            label: t('agentView.share'),
            icon: <CopyIcon size={14} />,
            onSelect: onShare
          },
          ...(onPopout === undefined
            ? []
            : [
                {
                  kind: 'action' as const,
                  id: 'popout',
                  label: t('chat.modal.modePopout'),
                  icon: <ExternalLink size={14} />,
                  shortcutId: 'chatPopout' as const,
                  onSelect: onPopout
                }
              ]),
          { kind: 'separator' as const, id: 'session' },
          ...sessionMenuItems(
            t,
            'chat',
            { pinned: isPinned, starred: isStarred, archived: isArchived },
            {
              onRename: startRename,
              onTogglePin,
              onToggleStar,
              onToggleArchive: toggleArchived,
              onDelete
            }
          )
        ]
      : [])
  ]

  return (
    <header
      data-testid="agent-chat-header"
      className="flex h-11 shrink-0 items-center gap-1 pl-4 pr-2.5"
    >
      {narrow && onBack && (
        <HoverTip asChild side="bottom" text={t('agents.reports.backToList')}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onBack}
            aria-label={t('agents.reports.backToList')}
            className="-ml-2 w-7 shrink-0 px-0 text-ink-fg-2"
          >
            <ChevronLeft aria-hidden />
          </Button>
        </HoverTip>
      )}
      <div className="flex min-w-0 flex-1 items-center">
        {editing ? (
          <SessionRenameInput
            title={displayTitle}
            onSubmit={(next, keyed) => {
              endRename(keyed)
              onRename(next)
            }}
            onCancel={endRename}
            className="input-surface h-7 max-w-[360px] rounded-[var(--r-ctl)] border border-ink-border px-2"
          />
        ) : (
          narrow && (
            <span className="truncate text-body font-semibold text-ink-fg">{displayTitle}</span>
          )
        )}
      </div>

      <HoverTip asChild side="bottom" text={t('browserPane.toggleButton')}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onToggleBrowser}
          aria-label={t('browserPane.toggleButton')}
          aria-expanded={browserOpen}
          className={cn(
            'relative w-7 shrink-0 px-0 text-ink-fg-2',
            browserOpen && 'bg-ink-fg/[0.08] text-ink-fg'
          )}
        >
          <GlobeIcon />
          {browserActive && (
            <span
              aria-hidden
              className="absolute right-1 top-1 size-1.5 animate-pulse rounded-full bg-coral/100 motion-reduce:animate-none"
            />
          )}
        </Button>
      </HoverTip>
      <InspectorTogglePill compact always />
      <OverflowMenu label={t('agentView.more')} items={menu} width={260} maxHeight={440} />
    </header>
  )
}
