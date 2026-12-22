import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Archive,
  ChevronDown,
  ChevronUp,
  Clock,
  Hourglass,
  RotateCcw,
  Save,
  Trash2,
  X
} from 'lucide-react'

import {
  MATTER_HEALTH_VALUES,
  MATTER_PRIORITIES,
  MATTER_STATUSES
} from '@shared/api/types/matter'
import type {
  Matter,
  MatterHealth,
  MatterPriority,
  MatterStakeholder,
  MatterStatus
} from '@shared/api/types/matter'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import type { ShortcutId } from '@shared/keymap'
import { cn } from '@shared/lib/cn'
import {
  formatMatterAgo,
  formatMatterDate,
  trashDaysRemaining
} from '@shared/lib/matterDerive'

import { MatterDatePicker } from '../MatterDatePicker'
import { isEnterKey, isEscapeKey } from '../matterKeys'
import {
  MATTER_HEALTH_ICONS,
  MATTER_HEALTH_TEXT_CLASS,
  MATTER_PRIORITY_TONES,
  MATTER_STATUS_ICONS,
  MATTER_STATUS_TONES,
  MATTER_TONE_CHIP_CLASS,
  MATTER_TONE_DOT_CLASS,
  MATTER_TONE_OUTLINE_CLASS,
  MATTER_TONE_TEXT_CLASS,
  matterDueTone
} from '../matterVocab'
import { waitingContextText, withWaitingText } from './waitingContext'

export interface MatterPrevNextProps {
  current: number
  total: number
  previousLabel: string
  nextLabel: string
  canPrevious: boolean
  canNext: boolean
  onPrevious(): void
  onNext(): void
}

export function MatterPrevNext({
  current,
  total,
  previousLabel,
  nextLabel,
  canPrevious,
  canNext,
  onPrevious,
  onNext
}: MatterPrevNextProps): React.ReactElement {
  return (
    <div className="inline-flex shrink-0 items-center overflow-hidden rounded-[var(--r-ctl)] border border-ink-border bg-ink-1 text-ink-fg-1">
      {/* E10④（dogfood 轮 2）—— 高度改 `h-8`（32px）对齐相邻的「在对话中跟进」按钮
          （它 `py-1.5` + `text-aux` 20px 行高 = 32px）：这两颗按钮共处 header 的
          `items-start` 一行，原来的 `size-7`（28px）比邻居矮 4px，顶边对齐、底边错位。 */}
      <HoverTip asChild text={previousLabel} shortcut="mattersNavUp" side="bottom">
        <button
          type="button"
          aria-label={previousLabel}
          disabled={!canPrevious}
          onClick={onPrevious}
          className="grid h-8 w-7 place-items-center transition-colors duration-fast ease-standard hover:bg-ink-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:pointer-events-none disabled:opacity-40"
        >
          <ChevronUp size={14} />
        </button>
      </HoverTip>
      <span className="w-16 text-center font-mono text-meta tabular-nums text-ink-fg-2">
        {current} / {total}
      </span>
      <HoverTip asChild text={nextLabel} shortcut="mattersNavDown" side="bottom">
        <button
          type="button"
          aria-label={nextLabel}
          disabled={!canNext}
          onClick={onNext}
          className="grid h-8 w-7 place-items-center transition-colors duration-fast ease-standard hover:bg-ink-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:pointer-events-none disabled:opacity-40"
        >
          <ChevronDown size={14} />
        </button>
      </HoverTip>
    </div>
  )
}

interface FieldMenuProps<T extends string> {
  label: string
  title?: string
  description?: string
  value: T
  options: readonly { value: T; label: string; icon: React.ReactNode }[]
  width: number
  triggerClassName: string
  /** 触发按钮的悬停提示里带上这个快捷键。写成对象是为了让键位可见性扫描认得出来。 */
  hint?: { shortcutId: ShortcutId }
  /** 不传时由菜单自己管开合。 */
  open?: boolean
  onOpenChange?(open: boolean): void
  onChange(value: T): void
  children: React.ReactNode
}

/** 状态、健康度、优先级三个选择器共用的交互：在按钮下方展开，方向键移动，Esc 收起。 */
function FieldMenu<T extends string>({
  label,
  title,
  description,
  value,
  options,
  width,
  triggerClassName,
  hint,
  open: controlledOpen,
  onOpenChange,
  onChange,
  children
}: FieldMenuProps<T>): React.ReactElement {
  const [innerOpen, setInnerOpen] = useState(false)
  const open = controlledOpen ?? innerOpen
  const setOpen = onOpenChange ?? setInnerOpen
  const triggerRef = useRef<HTMLButtonElement>(null)
  const items: PopmenuItem[] = [
    ...(description
      ? [
          {
            kind: 'custom' as const,
            id: 'description',
            content: <p className="text-meta text-ink-fg-2">{description}</p>
          }
        ]
      : []),
    ...options.map((option) => ({
      kind: 'radio' as const,
      id: option.value,
      label: option.label,
      icon: option.icon,
      checked: option.value === value,
      closeOnSelect: true,
      onSelect: () => {
        if (option.value !== value) onChange(option.value)
      }
    }))
  ]
  return (
    <span className="relative inline-flex">
      <HoverTip asChild text={label} shortcut={hint?.shortcutId}>
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen(!open)}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={label}
          className={cn(
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
            triggerClassName
          )}
        >
          {children}
        </button>
      </HoverTip>
      <Popmenu
        open={open}
        onClose={() => setOpen(false)}
        ariaLabel={label}
        title={title}
        items={items}
        triggerRef={triggerRef}
        align="start"
        width={width}
        maxHeight={420}
        portal
      />
    </span>
  )
}

/** 状态：触发器是裸 `StatusChip`（设计 detail.jsx:190-192，每档一个 icon，无下拉箭头）。 */
export function StatusMenu({
  value,
  open,
  onOpenChange,
  onChange
}: {
  value: MatterStatus
  open: boolean
  onOpenChange(open: boolean): void
  onChange(value: MatterStatus): void
}): React.ReactElement {
  const { t } = useTranslation()
  const Icon = MATTER_STATUS_ICONS[value]
  return (
    <FieldMenu
      label={t('matters.detail.status')}
      title={t('matters.detail.statusModalTitle')}
      description={t('matters.detail.statusModalSub')}
      value={value}
      options={MATTER_STATUSES.map((status) => {
        const ItemIcon = MATTER_STATUS_ICONS[status]
        return {
          value: status,
          label: t(`matters.status.${status}`),
          icon: (
            <ItemIcon size={14} className={MATTER_TONE_TEXT_CLASS[MATTER_STATUS_TONES[status]]} />
          )
        }
      })}
      width={272}
      hint={{ shortcutId: 'mattersStatus' }}
      triggerClassName={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-[var(--r-ctl)] border px-[7px] py-[3px] text-meta leading-none',
        'transition-opacity duration-fast ease-standard hover:opacity-80',
        MATTER_TONE_CHIP_CLASS[MATTER_STATUS_TONES[value]]
      )}
      open={open}
      onOpenChange={onOpenChange}
      onChange={onChange}
    >
      <Icon size={11} className="shrink-0" />
      {t(`matters.status.${value}`)}
    </FieldMenu>
  )
}

/** 健康度（设计 detail.jsx:145 → `HealthChip`）：裸文本无边框无底，icon 与文字同色。 */
export function HealthMenu({
  value,
  onChange
}: {
  value: MatterHealth
  onChange(value: MatterHealth): void
}): React.ReactElement {
  const { t } = useTranslation()
  const Icon = MATTER_HEALTH_ICONS[value]
  return (
    <FieldMenu
      label={t('matters.detail.health')}
      value={value}
      options={MATTER_HEALTH_VALUES.map((health) => {
        const ItemIcon = MATTER_HEALTH_ICONS[health]
        return {
          value: health,
          label: t(`matters.health.${health}`),
          icon: (
            <ItemIcon size={12} strokeWidth={2.4} className={MATTER_HEALTH_TEXT_CLASS[health]} />
          )
        }
      })}
      width={168}
      triggerClassName={cn(
        'inline-flex items-center gap-1 whitespace-nowrap rounded-[var(--r-ctl)] px-1.5 py-1 text-meta',
        'transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.05]',
        MATTER_HEALTH_TEXT_CLASS[value]
      )}
      onChange={onChange}
    >
      <Icon size={11} strokeWidth={2.4} className="shrink-0" />
      {t(`matters.health.${value}`)}
      <ChevronDown size={8} className="shrink-0 text-ink-fg-3" />
    </FieldMenu>
  )
}

/** 优先级：触发器 = `PriorityTag` mono 小标签 + 标签外 8px chevron（设计 detail.jsx:194-203）。 */
export function PriorityMenu({
  value,
  onChange
}: {
  value: MatterPriority
  onChange(value: MatterPriority): void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <FieldMenu
      label={t('matters.detail.priority')}
      value={value}
      options={MATTER_PRIORITIES.map((priority) => ({
        value: priority,
        label: priority.toUpperCase(),
        icon: (
          <span
            className={cn(
              'size-[7px] rounded-full',
              MATTER_TONE_DOT_CLASS[MATTER_PRIORITY_TONES[priority]]
            )}
          />
        )
      }))}
      width={132}
      triggerClassName={cn(
        'inline-flex items-center gap-[3px] rounded-[var(--r-ctl)]',
        'transition-opacity duration-fast ease-standard hover:opacity-80'
      )}
      onChange={onChange}
    >
      <span
        className={cn(
          'rounded-[var(--r-ctl)] border px-[5px] py-[2px] font-mono text-[10.5px] font-semibold uppercase leading-none tracking-[0.02em]',
          MATTER_TONE_CHIP_CLASS[MATTER_PRIORITY_TONES[value]]
        )}
      >
        {value.toUpperCase()}
      </span>
      <ChevronDown size={8} className="shrink-0 text-ink-fg-3" />
    </FieldMenu>
  )
}

export function DueDateControl({
  value,
  saving = false,
  now,
  portal,
  onChange
}: {
  value: number | null
  saving?: boolean
  now: number
  /** 放在会裁切的滚动区里时打开。 */
  portal?: boolean
  onChange(value: number | null): void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  // 0813 dogfood #21：原来点开是个裸 `<input type="date">`，现在换成日历 popover
  // （`MatterDatePicker`，默认落当月 + 标记今天 + 今天/本周/下周/本月快捷键）。
  // 写入语义一字未变 —— 仍是**本地零点的 epoch 毫秒**（服务端 `_require_epoch_ms` 硬闸）。
  const [pickerOpen, setPickerOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const label =
    value == null
      ? t('matters.detail.noDue')
      : t('matters.detail.due', { date: formatMatterDate(value, i18n.language) })
  // 设计 detail.jsx:50 `DueButton`：未设置 = 虚线边框 + fg-3；已设置 = 按 due tone 上色的实线。
  const tone = matterDueTone(value, now)

  return (
    <span className="relative inline-flex items-center gap-1 text-meta text-ink-fg-2">
      <button
        ref={triggerRef}
        type="button"
        disabled={saving}
        onClick={() => setPickerOpen((current) => !current)}
        aria-haspopup="dialog"
        aria-expanded={pickerOpen}
        className={cn(
          'inline-flex items-center gap-1 rounded-[var(--r-ctl)] border px-2 py-1 transition-colors duration-fast ease-standard focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-50',
          tone === null
            ? 'border-dashed border-ink-border text-ink-fg-3 hover:text-ink-fg'
            : MATTER_TONE_OUTLINE_CLASS[tone]
        )}
      >
        <Clock size={11} />
        {label}
      </button>
      <MatterDatePicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        value={value}
        now={now}
        triggerRef={triggerRef}
        ariaLabel={t('matters.datePicker.label')}
        portal={portal}
        onSelect={(next) => {
          onChange(next)
          setPickerOpen(false)
        }}
      />
      {value != null ? (
        <HoverTip asChild text={t('matters.detail.clearDue')}>
          <button
            type="button"
            disabled={saving}
            onClick={() => onChange(null)}
            aria-label={t('matters.detail.clearDue')}
            className="rounded-[var(--r-ctl)] p-1 text-ink-fg-3 transition-colors duration-fast ease-standard hover:bg-ink-3 hover:text-fail focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-50"
          >
            <X size={12} />
          </button>
        </HoverTip>
      ) : null}
    </span>
  )
}

/**
 * 归档 / 回收站状态条（设计 detail.jsx:230-244）。删除态用 crit 色调并写明保留期与
 * 「关联的邮件与外部文档不受影响」；归档态是中性条 + 「归档不改变业务状态」。
 * 两个动作与「更多」菜单里的同名项**共用同一个 mutation**，不另起一条写路径。
 */
export function MatterLifecycleBanner({
  matter,
  busy,
  now,
  locale,
  onRestore
}: {
  matter: Matter
  busy: boolean
  now: number
  locale: string
  onRestore(): void
}): React.ReactElement | null {
  const { t } = useTranslation()
  const trashed = matter.deleted_at !== null
  if (!trashed && matter.archived_at === null) return null
  const BannerIcon = trashed ? Trash2 : Archive
  return (
    <div
      className={cn(
        'mb-5 flex items-center gap-3 rounded-[var(--r-card)] border px-4 py-3',
        trashed ? 'border-crit/25 bg-crit/[0.07]' : 'border-ink-border bg-ink-fg/[0.04]'
      )}
    >
      <BannerIcon size={14} className={cn('shrink-0', trashed ? 'text-crit' : 'text-ink-fg-2')} />
      <p className="min-w-0 flex-1 text-body text-ink-fg-1">
        {trashed
          ? t('matters.detail.trashedBanner', { count: trashDaysRemaining(matter, now) ?? 0 })
          : t('matters.detail.archivedBanner', {
              time: formatMatterAgo(matter.archived_at as number, now, locale)
            })}
      </p>
      <button
        type="button"
        disabled={busy}
        onClick={onRestore}
        className="inline-flex shrink-0 items-center gap-1.5 rounded-[var(--r-ctl)] border border-ink-border px-2.5 py-1.5 text-aux text-ink-fg-1 transition-colors duration-fast ease-standard hover:bg-ink-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-50"
      >
        <RotateCcw size={13} />
        {t(trashed ? 'matters.actions.restore' : 'matters.actions.restoreArchive')}
      </button>
    </div>
  )
}

/**
 * G-08 等待条（设计 detail.jsx:205-209 的 `m.waiting` 行，按真实数据微调）：真实数据是
 * 无 schema 的 `waiting_context` dict + `stakeholder.is_waiting_on`，不是设计的结构化
 * `{who,what,since}` —— 显示投影文本 + 等待中干系人名；「等了多久」没有起始时间戳可依据，
 * 不渲染。点击就地编辑（保存为 `{note: 文本}`）/ 清除（DIRECT_PATCH_FIELDS 既有通道）。
 */
export function MatterWaitingBar({
  waitingContext,
  stakeholders,
  saving,
  editing,
  onEditingChange,
  onSave
}: {
  waitingContext: Record<string, unknown> | null
  stakeholders: readonly MatterStakeholder[]
  saving: boolean
  /** 编辑态由详情页持有：「更多」菜单、⌘K 和改成「等待中」都要能直接打开它。 */
  editing: boolean
  onEditingChange(editing: boolean): void
  onSave(waitingContext: Record<string, unknown> | null, onSaved?: () => void): void
}): React.ReactElement | null {
  const { t } = useTranslation()
  const setEditing = onEditingChange
  const [draft, setDraft] = useState('')
  const waitingNames = stakeholders
    .filter((stakeholder) => stakeholder.is_waiting_on && stakeholder.deleted_at === null)
    .map((stakeholder) => stakeholder.display_name ?? stakeholder.email_normalized ?? '—')
  const contextText = waitingContextText(waitingContext)
  // 每次进入编辑都从已保存的等待原因开始，不管是从哪个入口打开的。
  const [prevEditing, setPrevEditing] = useState(editing)
  if (prevEditing !== editing) {
    setPrevEditing(editing)
    if (editing) setDraft(contextText ?? '')
  }
  if (!editing && contextText === null && waitingNames.length === 0) return null

  const label =
    contextText !== null && waitingNames.length > 0
      ? t('matters.detail.waitingBoth', { names: waitingNames.join('、'), context: contextText })
      : contextText !== null
        ? t('matters.detail.waitingContext', { context: contextText })
        : t('matters.detail.waitingNames', { names: waitingNames.join('、') })

  const save = (): void => {
    if (saving) return
    const text = draft.trim()
    if (text === (contextText ?? '')) {
      setEditing(false)
      return
    }
    onSave(text ? withWaitingText(waitingContext, text) : null, () => setEditing(false))
  }

  if (editing) {
    return (
      <span className="inline-flex items-center gap-1">
        <Hourglass size={11} className="shrink-0 text-warn" />
        <Input
          autoFocus
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (isEnterKey(event)) save()
            if (isEscapeKey(event)) setEditing(false)
          }}
          placeholder={t('matters.detail.waitingPlaceholder')}
          aria-label={t('matters.detail.waitingEdit')}
          className="h-7 w-52 px-2 text-meta"
        />
        <HoverTip asChild text={t('matters.actions.save')}>
          <button
            type="button"
            disabled={saving}
            onClick={save}
            aria-label={t('matters.actions.save')}
            className="rounded-[var(--r-ctl)] p-1 text-ok transition-colors duration-fast ease-standard hover:bg-ink-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-50"
          >
            <Save size={12} />
          </button>
        </HoverTip>
        <button
          type="button"
          onClick={() => setEditing(false)}
          aria-label={t('matters.actions.cancel')}
          className="rounded-[var(--r-ctl)] p-1 text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-3 hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
        >
          <X size={12} />
        </button>
      </span>
    )
  }

  return (
    <span className="inline-flex items-center gap-0.5">
      <HoverTip asChild text={t('matters.detail.waitingEdit')}>
        <button
          type="button"
          disabled={saving}
          onClick={() => setEditing(true)}
          className="inline-flex items-center gap-1 rounded-[var(--r-ctl)] px-1 py-0.5 text-meta text-warn transition-colors duration-fast ease-standard hover:bg-warn/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-50"
        >
          <Hourglass size={11} className="shrink-0" />
          <span className="max-w-72 truncate">{label}</span>
        </button>
      </HoverTip>
      {contextText !== null ? (
        <button
          type="button"
          disabled={saving}
          onClick={() => onSave(null)}
          aria-label={t('matters.detail.waitingClear')}
          className="rounded-[var(--r-ctl)] p-1 text-ink-fg-3 transition-colors duration-fast ease-standard hover:bg-ink-3 hover:text-fail focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-50"
        >
          <X size={11} />
        </button>
      ) : null}
    </span>
  )
}
