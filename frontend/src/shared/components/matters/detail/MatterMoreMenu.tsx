// 标题栏的「更多」：这件事的其余字段和操作，每项直接改。

import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Archive,
  CalendarClock,
  Copy,
  Flag,
  Gauge,
  Hourglass,
  MoreHorizontal,
  RotateCcw,
  Shapes,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2
} from 'lucide-react'

import { BUILTIN_MATTER_TYPES, MATTER_PRIORITIES, MATTER_STATUSES } from '@shared/api/types/matter'
import type { Matter, MatterPriority, MatterStatus } from '@shared/api/types/matter'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { cn } from '@shared/lib/cn'
import {
  formatMatterAgo,
  formatMatterDate,
  formatMatterDateTime,
  matterTypeLabel
} from '@shared/lib/matterDerive'

import { MatterDatePicker } from '../MatterDatePicker'
import { isEnterKey } from '../matterKeys'
import type { MatterLifecycleOperation } from '../useMatterLifecycle'
import {
  MATTER_PRIORITY_TONES,
  MATTER_STATUS_ICONS,
  MATTER_STATUS_TONES,
  MATTER_TONE_DOT_CLASS,
  MATTER_TONE_TEXT_CLASS
} from '../matterVocab'

export interface MatterMoreMenuProps {
  matter: Matter
  now: number
  /** 状态那一层由详情页持有：S 和命令面板要能直接打开它 */
  statusOpen: boolean
  onStatusOpenChange(open: boolean): void
  onStatus(status: MatterStatus): void
  onPriority(priority: MatterPriority): void
  onType(type: string | null): void
  onDue(dueAt: number | null): void
  /** 标签面板，参数是「关掉菜单」 */
  renderTags(close: () => void): React.ReactNode
  onWaiting(): void
  /** 事项助手开着时才有 */
  assistant: {
    rulesLabel: string
    running: boolean
    onFollowUpChat(): void
    onRun(): void
    onRules(): void
  } | null
  onLifecycle(operation: MatterLifecycleOperation): void
  onPermanentDelete(): void
  onCopyId(): void
}

export function MatterMoreMenu({
  matter,
  now,
  statusOpen,
  onStatusOpenChange,
  onStatus,
  onPriority,
  onType,
  onDue,
  renderTags,
  onWaiting,
  assistant,
  onLifecycle,
  onPermanentDelete,
  onCopyId
}: MatterMoreMenuProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const locale = i18n.language || 'zh-CN'
  const [open, setOpen] = useState(false)
  const [dueOpen, setDueOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const live = matter.archived_at === null && matter.deleted_at === null
  const close = (): void => setOpen(false)

  const statusItems: PopmenuItem[] = MATTER_STATUSES.map((status) => {
    const Icon = MATTER_STATUS_ICONS[status]
    return {
      kind: 'radio',
      id: `status-${status}`,
      label: t(`matters.status.${status}`),
      icon: <Icon size={14} className={MATTER_TONE_TEXT_CLASS[MATTER_STATUS_TONES[status]]} />,
      checked: status === matter.status,
      closeOnSelect: true,
      onSelect: () => {
        if (status !== matter.status) onStatus(status)
      }
    }
  })
  const types = [
    ...(matter.matter_type !== null &&
    !(BUILTIN_MATTER_TYPES as readonly string[]).includes(matter.matter_type)
      ? [matter.matter_type]
      : []),
    ...BUILTIN_MATTER_TYPES
  ]
  const pickType = (type: string | null): void => {
    if (type !== matter.matter_type) onType(type)
  }

  const fieldItems: PopmenuItem[] = [
    {
      kind: 'submenu',
      id: 'status',
      icon: <Gauge size={14} />,
      label: t('matters.more.status'),
      hint: t(`matters.status.${matter.status}`),
      items: statusItems
    },
    {
      kind: 'submenu',
      id: 'priority',
      icon: <Flag size={14} />,
      label: t('matters.more.priority'),
      hint: matter.priority.toUpperCase(),
      items: MATTER_PRIORITIES.map((priority) => ({
        kind: 'radio',
        id: `priority-${priority}`,
        label: priority.toUpperCase(),
        icon: (
          <span
            className={cn(
              'size-[7px] rounded-full',
              MATTER_TONE_DOT_CLASS[MATTER_PRIORITY_TONES[priority]]
            )}
          />
        ),
        checked: priority === matter.priority,
        closeOnSelect: true,
        onSelect: () => {
          if (priority !== matter.priority) onPriority(priority)
        }
      }))
    },
    {
      kind: 'action',
      id: 'due',
      icon: <CalendarClock size={14} />,
      label: t('matters.more.due'),
      hint:
        matter.due_at === null
          ? t('matters.more.noDue')
          : formatMatterDate(matter.due_at, i18n.language),
      onSelect: () => setDueOpen(true)
    },
    {
      kind: 'submenu',
      id: 'tags',
      icon: <Tag size={14} />,
      label: t('matters.more.tags'),
      hint: matter.tags.length > 0 ? matter.tags.join('、') : t('matters.more.tagsNone'),
      items: [
        {
          kind: 'custom',
          id: 'tags-panel',
          // 面板里有输入框：菜单自己的方向键、退格、回车不能抢走打字。
          content: (
            <div
              onKeyDown={(event) => {
                if (event.key !== 'Tab') event.stopPropagation()
              }}
            >
              {renderTags(close)}
            </div>
          )
        }
      ]
    },
    {
      kind: 'submenu',
      id: 'type',
      icon: <Shapes size={14} />,
      label: t('matters.more.type'),
      hint:
        matter.matter_type === null
          ? t('matters.detail.typeUnset')
          : matterTypeLabel(t, matter.matter_type),
      items: [
        {
          kind: 'radio',
          id: 'type-unset',
          label: t('matters.detail.typeUnset'),
          checked: matter.matter_type === null,
          closeOnSelect: true,
          onSelect: () => pickType(null)
        },
        ...types.map((type) => ({
          kind: 'radio' as const,
          id: `type-${type}`,
          label: matterTypeLabel(t, type),
          checked: matter.matter_type === type,
          closeOnSelect: true,
          onSelect: () => pickType(type)
        })),
        {
          kind: 'custom',
          id: 'type-new',
          content: (
            <NewTypeInput
              onSubmit={(name) => {
                // 英文界面输入「Presales」指的是内置的那一种，不另建。
                pickType(
                  types.find((type) => type === name || matterTypeLabel(t, type) === name) ?? name
                )
                close()
              }}
            />
          )
        }
      ]
    }
  ]

  const items: PopmenuItem[] = [
    ...(live ? fieldItems : []),
    ...(live
      ? [
          {
            kind: 'action' as const,
            id: 'noteWaiting',
            icon: <Hourglass size={14} />,
            label: t('matters.detail.waitingAdd'),
            onSelect: onWaiting
          }
        ]
      : []),
    ...(live && assistant
      ? [
          { kind: 'separator' as const, id: 'sep-assistant' },
          {
            kind: 'action' as const,
            id: 'followUpChat',
            icon: <Sparkles size={14} />,
            label: t('matters.runs.runNow'),
            onSelect: assistant.onFollowUpChat
          },
          {
            kind: 'action' as const,
            id: 'run',
            icon: <RotateCcw size={14} />,
            label: t('matters.more.runNow'),
            disabled: assistant.running,
            onSelect: assistant.onRun
          },
          {
            kind: 'action' as const,
            id: 'rules',
            icon: <SlidersHorizontal size={14} />,
            label: t('matters.more.rules'),
            description: assistant.rulesLabel,
            onSelect: assistant.onRules
          }
        ]
      : []),
    ...(live ? [{ kind: 'separator' as const, id: 'sep-lifecycle' }] : []),
    ...(matter.deleted_at !== null
      ? [
          {
            kind: 'action' as const,
            id: 'restore',
            icon: <RotateCcw size={14} />,
            label: t('matters.actions.restore'),
            onSelect: () => onLifecycle('restore')
          },
          {
            kind: 'action' as const,
            id: 'permanentDelete',
            icon: <Trash2 size={14} />,
            label: t('matters.actions.permanentDelete'),
            tone: 'danger' as const,
            onSelect: onPermanentDelete
          }
        ]
      : [
          matter.archived_at === null
            ? {
                kind: 'action' as const,
                id: 'archive',
                icon: <Archive size={14} />,
                label: t('matters.actions.archive'),
                shortcutId: 'mattersArchive' as const,
                onSelect: () => onLifecycle('archive')
              }
            : {
                kind: 'action' as const,
                id: 'reopen',
                icon: <RotateCcw size={14} />,
                label: t('matters.actions.restoreArchive'),
                onSelect: () => onLifecycle('reopen')
              },
          {
            kind: 'action' as const,
            id: 'trash',
            icon: <Trash2 size={14} />,
            label: t('matters.actions.trash'),
            shortcutId: 'mattersTrash' as const,
            tone: 'danger' as const,
            onSelect: () => onLifecycle('trash')
          }
        ]),
    { kind: 'separator', id: 'sep-info' },
    {
      kind: 'action',
      id: 'copyId',
      icon: <Copy size={14} />,
      label: t('matters.more.copyId'),
      hint: matter.public_id,
      onSelect: onCopyId
    },
    {
      kind: 'custom',
      id: 'info',
      content: (
        <p
          title={formatMatterDateTime(matter.created_at, i18n.language)}
          className="text-meta text-ink-fg-3"
        >
          {t('matters.detail.created', { date: formatMatterAgo(matter.created_at, now, locale) })}
        </p>
      )
    }
  ]

  return (
    <span className="relative inline-flex">
      <HoverTip asChild text={t('matters.detail.more')} side="bottom">
        <button
          ref={triggerRef}
          type="button"
          aria-label={t('matters.detail.more')}
          aria-haspopup="menu"
          aria-expanded={open || statusOpen}
          onClick={() => {
            if (statusOpen) onStatusOpenChange(false)
            else setOpen(!open)
          }}
          className={cn(
            'inline-flex size-8 items-center justify-center rounded-[var(--r-ctl)] text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06] hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
            (open || statusOpen) && 'bg-ink-fg/[0.06] text-ink-fg'
          )}
        >
          <MoreHorizontal size={16} aria-hidden />
        </button>
      </HoverTip>
      <Popmenu
        open={open}
        onClose={close}
        ariaLabel={t('matters.detail.more')}
        items={items}
        triggerRef={triggerRef}
        align="end"
        width={264}
        maxHeight={560}
        portal
      />
      <Popmenu
        open={statusOpen}
        onClose={() => onStatusOpenChange(false)}
        ariaLabel={t('matters.detail.status')}
        title={t('matters.detail.statusModalTitle')}
        items={statusItems}
        triggerRef={triggerRef}
        align="end"
        width={232}
        maxHeight={420}
        portal
      />
      <MatterDatePicker
        open={dueOpen}
        onClose={() => setDueOpen(false)}
        value={matter.due_at}
        now={now}
        triggerRef={triggerRef}
        ariaLabel={t('matters.datePicker.label')}
        align="end"
        portal
        onSelect={(next) => {
          if (next !== matter.due_at) onDue(next)
          setDueOpen(false)
        }}
      />
    </span>
  )
}

function NewTypeInput({ onSubmit }: { onSubmit(name: string): void }): React.ReactElement {
  const { t } = useTranslation()
  const [name, setName] = useState('')
  return (
    <Input
      value={name}
      onChange={(event) => setName(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Tab') return
        event.stopPropagation()
        if (isEnterKey(event) && name.trim()) onSubmit(name.trim())
      }}
      aria-label={t('matters.more.typeNew')}
      placeholder={t('matters.more.typeNew')}
      className="h-7 w-full px-2 text-meta"
    />
  )
}
