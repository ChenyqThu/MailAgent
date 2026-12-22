// 搜人列表：搜索框加一列人。数据由父组件取，这里只管显示和选中，合并联系人（单选）、
// 指定上级（单选）和事项干系人（多选）共用。

import { useTranslation } from 'react-i18next'

import type { ContactRowDto } from '@shared/api/types/contact'
import { Check, Loader2, SearchIcon } from '@shared/components/icons'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { ListRow } from '@shared/components/ui/ListRow'
import { cn } from '@shared/lib/cn'

import { stripEvidenceRefs } from './evidenceRefs'
import { Monogram } from './Monogram'
import { ContactPip } from './parts'

export interface PersonPickerProps {
  items: readonly ContactRowDto[]
  loading?: boolean
  search: string
  onSearchChange(value: string): void
  searchPlaceholder: string
  /** 单选（merge 步骤 1）：点行即 onPick。多选：checkbox 语义走 onToggle。 */
  mode: 'single' | 'multi'
  selectedIds?: ReadonlySet<number>
  onToggle?(row: ContactRowDto): void
  onPick?(row: ContactRowDto): void
  /** 置灰打勾禁选（已在事项中）。 */
  takenIds?: ReadonlySet<number>
  takenLabel?: string
  /** 列表上方插槽（虚线占位 / 「以这个邮箱新建」行）。 */
  aboveList?: React.ReactNode
  belowList?: React.ReactNode
  empty?: React.ReactNode
}

export function PersonPicker({
  items,
  loading = false,
  search,
  onSearchChange,
  searchPlaceholder,
  mode,
  selectedIds,
  onToggle,
  onPick,
  takenIds,
  takenLabel,
  aboveList,
  belowList,
  empty
}: PersonPickerProps): React.ReactElement {
  return (
    <div className="flex min-h-0 flex-col gap-2.5">
      <div className="relative shrink-0">
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-ink-fg-3"
        >
          <SearchIcon size={14} active={false} />
        </span>
        <Input
          autoFocus
          value={search}
          onChange={(event) => onSearchChange(event.target.value)}
          placeholder={searchPlaceholder}
          aria-label={searchPlaceholder}
          className="pl-8"
        />
      </div>
      {aboveList}
      {loading && items.length === 0 ? (
        <div className="flex h-10 items-center justify-center text-ink-fg-3">
          <Loader2 size={16} className="animate-spin" />
        </div>
      ) : items.length === 0 ? (
        (empty ?? null)
      ) : (
        <div className="min-h-0 overflow-y-auto scrollbar-thin">
          {items.map((row) => {
            const taken = takenIds?.has(row.id) ?? false
            const picked = selectedIds?.has(row.id) ?? false
            return (
              <PersonPickerRow
                key={row.id}
                row={row}
                mode={mode}
                picked={picked}
                taken={taken}
                takenLabel={takenLabel}
                onSelect={() => {
                  if (taken) return
                  if (mode === 'single') onPick?.(row)
                  else onToggle?.(row)
                }}
              />
            )
          })}
        </div>
      )}
      {belowList}
    </div>
  )
}

function PersonPickerRow({
  row,
  mode,
  picked,
  taken,
  takenLabel,
  onSelect
}: {
  row: ContactRowDto
  mode: 'single' | 'multi'
  picked: boolean
  taken: boolean
  takenLabel?: string
  onSelect(): void
}): React.ReactElement {
  const { t } = useTranslation()
  const extraEmails = Math.max(0, row.email_count - 1)
  const orgLine = [row.organization, row.role_title].filter(Boolean).join(' · ')
  const avatar = (size: number): React.ReactElement => (
    <Monogram
      displayName={row.display_name}
      primaryEmail={row.primary_email}
      kind={row.kind}
      size={size}
    />
  )
  const multi = mode === 'multi'
  const takenMark = <Check size={14} strokeWidth={2.5} aria-hidden className="text-ink-fg-2" />
  return (
    <ListRow
      // 多选时左侧是勾选框，头像挪到名字前面。
      checked={multi && !taken ? picked : undefined}
      leading={
        multi ? (
          taken ? (
            takenMark
          ) : undefined
        ) : taken ? (
          <span className="grid size-8 place-items-center">{takenMark}</span>
        ) : (
          avatar(32)
        )
      }
      title={
        <span className="flex min-w-0 items-center gap-1.5">
          {multi ? avatar(20) : null}
          <span className="truncate font-medium">
            {row.display_name ?? row.primary_email?.split('@')[0] ?? '—'}
          </span>
          {taken && takenLabel ? <ContactPip>{takenLabel}</ContactPip> : null}
        </span>
      }
      meta={
        <HoverTip
          portal
          side="left"
          text={t('contacts.stat.exchange', { n: row.mail_count, sent: row.sent_to_count })}
        >
          {t('contacts.email.count', { n: row.mail_count })}
        </HoverTip>
      }
      description={orgLine || undefined}
      onOpen={onSelect}
      buttonProps={{ disabled: taken }}
      className={cn('px-3', taken && 'opacity-60 hover:bg-transparent')}
    >
      <span className="flex min-w-0 items-baseline gap-1.5 text-ink-fg-2">
        <span className="truncate">{row.primary_email ?? '—'}</span>
        {extraEmails > 0 ? <span className="shrink-0 tabular-nums">+{extraEmails}</span> : null}
      </span>
      {row.profile_summary ? (
        <span className="block truncate text-ink-fg-2">
          {stripEvidenceRefs(row.profile_summary)}
        </span>
      ) : null}
    </ListRow>
  )
}
