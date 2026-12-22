import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CONTACT_GENDER_VALUES } from '@shared/api/types/contact'
import type {
  ContactEmailDto,
  ContactGender,
  ContactLockableField
} from '@shared/api/types/contact'
import { EllipsisIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Input } from '@shared/components/ui/input'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { cn } from '@shared/lib/cn'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { toastError, toastSuccess } from '@shared/state/toast'

import { Mars, Minus, Venus } from 'lucide-react'

import { useContactDraft } from '../contactDrafts'
import { FIELD_LABEL_KEY, fmtContactMonth } from '../contactFields'
import { ContactPip, LockPill, UnsavedMark } from '../parts'

const LABEL_CLASS = 'w-16 shrink-0 text-aux text-ink-fg-2'
/** 平时是文字，指针移上去才看得出能点。文字和上面的分区标题同一条左边线。 */
const VALUE_CLASS =
  '-ml-1.5 h-7 min-w-0 flex-1 justify-start px-1.5 text-left font-normal text-ink-fg'

// ── 字段行（点击即编辑 → PATCH 落锁；行尾锁 pill 可切换）──────────────────────

export function FieldRow({
  contactId,
  field,
  value,
  locked,
  editedElsewhere = false,
  onSave,
  onToggleLock
}: {
  contactId: number
  field: ContactLockableField
  value: string | null
  locked: boolean
  /** 这个字段的草稿正在别处编辑（档案头的姓名），本行只显示值。 */
  editedElsewhere?: boolean
  /** 失败时 reject，草稿会留着。 */
  onSave(next: string): Promise<unknown>
  onToggleLock(): void
}): React.ReactElement {
  const { t } = useTranslation()
  const { draft, edit, discard, commit } = useContactDraft(contactId, field, value, onSave)
  const editing = draft !== null && draft.status !== 'saving' && !editedElsewhere
  const valueRef = useRef<HTMLButtonElement>(null)
  // 用键盘结束编辑时，输入框消失，焦点还给这一格，接着能 Tab 到下一个字段。
  const returnFocus = useRef(false)
  useEffect(() => {
    if (editing || !returnFocus.current) return
    returnFocus.current = false
    valueRef.current?.focus()
  }, [editing])
  return (
    <div className="flex min-h-8 items-center gap-2">
      <span className={LABEL_CLASS}>{t(FIELD_LABEL_KEY[field])}</span>
      {editing ? (
        <Input
          // 保存失败后输入框会自己回来，那时不抢焦点。
          autoFocus={draft.status === 'editing'}
          aria-label={t(FIELD_LABEL_KEY[field])}
          value={draft.text}
          onChange={(event) => edit(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              // 焦点马上回到按钮上，不拦下来，同一次回车会把它再点开。
              event.preventDefault()
              returnFocus.current = true
              commit()
            }
            if (event.key === 'Escape') {
              returnFocus.current = true
              discard()
            }
          }}
          className="-ml-1.5 h-7 min-w-0 flex-1 px-1.5"
        />
      ) : (
        <HoverTip asChild text={t('contacts.detail.editHint')}>
          <Button
            ref={valueRef}
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => edit(value ?? '')}
            className={VALUE_CLASS}
          >
            <span className={cn('truncate', !value && 'text-ink-fg-3')}>{value || '—'}</span>
          </Button>
        </HoverTip>
      )}
      {editing && draft.status === 'failed' ? <UnsavedMark onRetry={commit} /> : null}
      <LockPill locked={locked} onToggle={onToggleLock} />
    </div>
  )
}

// ── 枚举行（职能 / 职级 = chips 选择）─────────────────────────────────────────

export function EnumRow({
  field,
  value,
  values,
  locked,
  labelOf,
  onSave,
  onToggleLock
}: {
  field: ContactLockableField
  value: string | null
  values: readonly string[]
  locked: boolean
  labelOf(value: string): string
  onSave(next: string | null): void
  onToggleLock(): void
}): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const items: PopmenuItem[] = [
    ...values.map(
      (candidate): PopmenuItem => ({
        kind: 'radio',
        id: candidate,
        label: labelOf(candidate),
        checked: candidate === value,
        onSelect: () => {
          if (candidate !== value) onSave(candidate)
        }
      })
    ),
    ...(value
      ? ([
          { kind: 'separator', id: 'sep-clear' },
          {
            kind: 'action',
            id: 'clear',
            label: t('contacts.enum.clear'),
            onSelect: () => onSave(null)
          }
        ] satisfies PopmenuItem[])
      : [])
  ]
  return (
    <div className="flex min-h-8 items-center gap-2">
      <span className={LABEL_CLASS}>{t(FIELD_LABEL_KEY[field])}</span>
      <div className="relative flex min-w-0 flex-1">
        <Button
          ref={triggerRef}
          type="button"
          variant="ghost"
          size="sm"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((next) => !next)}
          className={cn(VALUE_CLASS, open && 'bg-ink-3')}
        >
          <span className={cn('truncate', !value && 'text-ink-fg-3')}>
            {value ? labelOf(value) : '—'}
          </span>
        </Button>
        <Popmenu
          open={open}
          onClose={() => setOpen(false)}
          ariaLabel={t(FIELD_LABEL_KEY[field])}
          items={items}
          triggerRef={triggerRef}
          portal
          width={180}
        />
      </div>
      <LockPill locked={locked} onToggle={onToggleLock} />
    </div>
  )
}

// ── 性别行（三态图标 segmented）─────────────────────────────────────────────

/** `null`（未知）在 SegmentedControl 里没法当值 —— 它是 `T extends string` 的泛型。
 *  用一个只活在控件里的哨兵段，进出各转一次。 */
const GENDER_SEGMENTS = ['unset', ...CONTACT_GENDER_VALUES] as const
type GenderSegment = (typeof GENDER_SEGMENTS)[number]

const GENDER_SEGMENT_ICON: Record<GenderSegment, typeof Minus> = {
  unset: Minus,
  male: Mars,
  female: Venus
}

/** 性别行。owner 拍板要**图标按钮切换**而不是下拉 → 复用仓库统一的 SegmentedControl
 *  （v0.7.2 dogfood 收敛出来的那一个），三段 = 未设置 / 男 / 女，点一下就 PATCH。
 *
 *  🔴 gender **不参与字段锁**（后端 `CONTACT_LOCKABLE_FIELDS` 里没有它，已豁免）
 *  → 本行不渲染 LockPill；对应地 patch 的 onSuccess 也不能把它算进「已保存并锁定」。
 *  🔴 图标是唯一的可见内容 → 每段都带 `ariaLabel`（SegmentedControl 会落到按钮的
 *  aria-label 上），否则读屏念出来是三个空按钮。 */
export function GenderRow({
  value,
  onChange
}: {
  value: ContactGender | null
  onChange(next: ContactGender | null): void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div className="flex min-h-8 items-center gap-2">
      <span className={LABEL_CLASS}>{t('contacts.field.gender')}</span>
      <SegmentedControl<GenderSegment>
        ariaLabel={t('contacts.field.gender')}
        value={value ?? 'unset'}
        onChange={(next) => onChange(next === 'unset' ? null : next)}
        options={GENDER_SEGMENTS.map((segment) => {
          const Icon = GENDER_SEGMENT_ICON[segment]
          return {
            value: segment,
            label: <Icon size={13} aria-hidden />,
            ariaLabel: t(`contacts.gender.${segment}`)
          }
        })}
      />
    </div>
  )
}

// ── 邮箱锚点行 ────────────────────────────────────────────────────────────────

export function EmailAnchorRow({
  email,
  locale,
  onSetPrimary,
  onSetFormer
}: {
  email: ContactEmailDto
  locale: string
  onSetPrimary(address: string): void
  onSetFormer(address: string, former: boolean): void
}): React.ReactElement {
  const { t } = useTranslation()
  const [menuOpen, setMenuOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const former = email.former_at != null
  const range =
    email.first_seen_at != null && email.last_seen_at != null
      ? t('contacts.email.meta', {
          n: email.mail_count,
          from: fmtContactMonth(email.first_seen_at, locale),
          to: fmtContactMonth(email.last_seen_at, locale)
        })
      : undefined
  const items: PopmenuItem[] = [
    // 主邮箱不能再设为主邮箱，也不能标曾用。
    ...(email.is_primary
      ? []
      : ([
          {
            kind: 'action',
            id: 'primary',
            label: t(former ? 'contacts.email.setPrimaryRestore' : 'contacts.email.setPrimary'),
            onSelect: () => onSetPrimary(email.address)
          },
          {
            kind: 'action',
            id: 'former',
            label: t(former ? 'contacts.email.unformer' : 'contacts.email.former'),
            onSelect: () => onSetFormer(email.address, !former)
          }
        ] satisfies PopmenuItem[])),
    {
      kind: 'action',
      id: 'copy',
      label: t('contacts.email.copy'),
      onSelect: () => {
        Promise.resolve()
          .then(() => navigator.clipboard.writeText(email.address))
          .then(
            () => toastSuccess(t('contacts.email.copied', { email: email.address })),
            () => toastError(t('common.copyFailed'))
          )
      }
    }
  ]
  return (
    <div className="flex min-h-8 items-center gap-2 text-aux" title={range}>
      <span
        className={cn(
          'min-w-0 flex-1 truncate text-ink-fg',
          former && 'text-ink-fg-2 line-through decoration-ink-fg-3'
        )}
      >
        {email.address}
      </span>
      {email.is_primary ? <ContactPip>{t('contacts.email.primary')}</ContactPip> : null}
      {former ? <ContactPip>{t('contacts.email.formerPip')}</ContactPip> : null}
      <span className="shrink-0 tabular-nums text-ink-fg-2">
        {t('contacts.email.count', { n: email.mail_count })}
      </span>
      <div className="relative">
        <HoverTip asChild text={t('contacts.row.more')}>
          <Button
            ref={triggerRef}
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t('contacts.row.more')}
            onClick={() => setMenuOpen((open) => !open)}
            className="size-6 shrink-0 px-0 text-ink-fg-2 [&_svg]:size-3.5"
          >
            <EllipsisIcon />
          </Button>
        </HoverTip>
        <Popmenu
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          ariaLabel={t('contacts.row.more')}
          items={items}
          triggerRef={triggerRef}
          align="end"
          width={240}
        />
      </div>
    </div>
  )
}
