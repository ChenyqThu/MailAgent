// 标题栏上的「历史对话」：浮窗 / 侧栏的 dock 和独立窗口共用。
//
// 分组与 AgentThreadList 一致（今天 / 昨天 / 更早），但不列已归档的 —— 这里只用来快速切换。邮件
// 锚定的和通用的对话切换方式相同（AgentConversation 按选中那一项的 backend_kind 决定 runtime）。

import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Mail, Maximize2, MessagesSquare } from 'lucide-react'

import type { ChatSessionListItem } from '@shared/api/types'
import { cn } from '@shared/lib/cn'
import { isSessionUnread } from '@shared/lib/chatUnread'
import type { ListStatus } from '@shared/lib/listStatus'
import { SkeletonRow } from '@shared/components/feedback/LoadingSkeleton'
import { HistoryIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'

import { titleOf } from './sessionTitle'

type ActiveGroupKey = 'today' | 'yesterday' | 'earlier'
const ACTIVE_GROUP_ORDER: readonly ActiveGroupKey[] = ['today', 'yesterday', 'earlier']

function groupOf(updatedAtMs: number, todayStartMs: number): ActiveGroupKey {
  if (updatedAtMs >= todayStartMs) return 'today'
  if (updatedAtMs >= todayStartMs - 86_400_000) return 'yesterday'
  return 'earlier'
}

export interface ChatHistoryProps {
  items: ChatSessionListItem[]
  status: ListStatus
  onRetry: () => void
  activeSessionId: number | null
  onSelect: (id: number) => void
  /** 打开「全部对话」并展开已归档的分组。独立窗口里没有那一页，不传。 */
  onViewArchived?: () => void
  /** 到 AI 对话页接着看这一场。独立窗口同样不传。 */
  onOpenPage?: () => void
}

export function ChatModalHistoryDropdown({
  items,
  status,
  onRetry,
  activeSessionId,
  onSelect,
  onViewArchived,
  onOpenPage
}: ChatHistoryProps): React.JSX.Element {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const note = (text: string): PopmenuItem => ({
    kind: 'custom',
    id: 'note',
    content: <div className="px-2 py-4 text-center text-aux text-ink-fg-2">{text}</div>
  })

  const buildItems = (): PopmenuItem[] => {
    if (status === 'pending') {
      return [
        {
          kind: 'custom',
          id: 'loading',
          content: (
            <div role="status" aria-label={t('common.loading')}>
              {Array.from({ length: 3 }, (_, i) => (
                <SkeletonRow key={`history-skeleton-${i}`} />
              ))}
            </div>
          )
        }
      ]
    }
    if (status === 'error') {
      return [
        note(t('agentView.historyLoadFailed')),
        {
          kind: 'action',
          id: 'reload',
          label: t('common.reload'),
          keepOpen: true,
          onSelect: onRetry
        }
      ]
    }
    const openPage: PopmenuItem[] =
      onOpenPage === undefined
        ? []
        : [
            { kind: 'separator', id: 'page' },
            {
              kind: 'action',
              id: 'open-page',
              label: t('chat.modal.openPage'),
              icon: <Maximize2 size={14} />,
              onSelect: onOpenPage
            }
          ]
    const active = items.filter((s) => !s.archived)
    if (active.length === 0) {
      if (items.length === 0) return [note(t('agentView.emptyHistory')), ...openPage]
      return [
        note(t('agentView.emptyActiveHistory')),
        ...(onViewArchived === undefined
          ? []
          : [
              {
                kind: 'action' as const,
                id: 'archived',
                label: t('agentView.viewArchived'),
                onSelect: onViewArchived
              }
            ]),
        ...openPage
      ]
    }
    const todayStart = new Date()
    todayStart.setHours(0, 0, 0, 0)
    const grouped: Record<ActiveGroupKey, ChatSessionListItem[]> = {
      today: [],
      yesterday: [],
      earlier: []
    }
    for (const s of active) grouped[groupOf(s.updated_at, todayStart.getTime())].push(s)
    const rows = ACTIVE_GROUP_ORDER.flatMap((g): PopmenuItem[] =>
      grouped[g].length === 0
        ? []
        : [
            { kind: 'label', id: `group-${g}`, label: t(`agentView.group.${g}`) },
            ...grouped[g].map((s): PopmenuItem => {
              const Icon = s.anchor_type === 'email' ? Mail : MessagesSquare
              const checked = s.id === activeSessionId
              return {
                kind: 'radio',
                id: String(s.id),
                label: titleOf(s, t),
                icon: <Icon size={14} />,
                checked,
                // 正看着的这场不标未读。
                hint: !checked && isSessionUnread(s) ? t('chat.sidebar.unread') : undefined,
                closeOnSelect: true,
                onSelect: () => onSelect(s.id)
              }
            })
          ]
    )
    return [...rows, ...openPage]
  }

  return (
    <>
      <HoverTip asChild side="bottom" text={t('chat.modal.history')}>
        <Button
          ref={triggerRef}
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setOpen((o) => !o)}
          aria-label={t('chat.modal.history')}
          aria-haspopup="menu"
          aria-expanded={open}
          className={cn('w-7 shrink-0 px-0 text-ink-fg-2', open && 'bg-ink-fg/[0.08] text-ink-fg')}
        >
          <HistoryIcon />
        </Button>
      </HoverTip>
      <Popmenu
        open={open}
        onClose={() => setOpen(false)}
        ariaLabel={t('chat.modal.history')}
        items={open ? buildItems() : []}
        triggerRef={triggerRef}
        align="end"
        portal
        width={288}
        maxHeight={440}
      />
    </>
  )
}
