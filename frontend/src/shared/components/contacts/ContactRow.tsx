// 通讯录列表行。点行打开这个人的档案，右键是和档案页「更多操作」相同的菜单。

import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { RowComponentProps } from 'react-window'

import { CollapseChevron } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { ListRow } from '@shared/components/ui/ListRow'
import { Popmenu } from '@shared/components/ui/Popmenu'
import type { ContactRowDto } from '@shared/api/types/contact'
import { formatMatterAgo } from '@shared/lib/matterDerive'

import { contactMenuItems } from './contactMenu'
import type { ContactDensity, ContactListRow } from './contactListModel'
import { stripEvidenceRefs } from './evidenceRefs'
import { Monogram } from './Monogram'
import { HiddenPip, KindPip, SelfPip } from './parts'

/** 治理动作的最小目标形状 —— ContactRowDto 与档案页的 detail 投影都满足它，
 *  档案头「更多操作」按它调 handler（同一份 toast 与失效）。 */
export interface ContactGovernanceTarget {
  id: number
  display_name: string | null
  primary_email: string | null
  is_self: boolean
  hidden_at: number | null
  kind: 'person' | 'robot' | 'list'
}

export interface ContactRowActions {
  onOpen(item: ContactGovernanceTarget): void
  onSetKind(item: ContactGovernanceTarget, kind: 'person' | 'robot' | 'list'): void
  onToggleSelf(item: ContactGovernanceTarget): void
  onToggleHidden(item: ContactGovernanceTarget): void
  onCompose(item: ContactGovernanceTarget): void
  onComposeCc(item: ContactRowDto): void
  onMerge(item: ContactGovernanceTarget): void
}

export interface ContactRowsProps extends ContactRowActions {
  rows: ContactListRow[]
  density: ContactDensity
  selectedId: number | null
  /** 列表统一走时的「此刻」（useNowTick），各行的「X 分钟前」一起更新。 */
  now: number
  onToggleGroup(groupKey: string): void
}

function emailDomain(email: string | null): string | null {
  const at = (email ?? '').indexOf('@')
  return at >= 0 ? (email as string).slice(at + 1) : null
}

export function ContactVirtualRow({
  index,
  style,
  rows,
  onToggleGroup,
  ...rest
}: RowComponentProps<ContactRowsProps>): React.ReactElement {
  const row = rows[index]
  if (!row) return <div style={style} />

  if (row.type === 'header') {
    return (
      <div style={style} className="flex items-end">
        <button
          type="button"
          aria-expanded={!row.collapsed}
          onClick={() => onToggleGroup(row.key)}
          className="flex h-7 w-full items-center gap-1.5 border-b border-[var(--hairline)] px-3.5 text-left text-aux text-ink-fg-1 transition-colors duration-fast ease-standard hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70"
        >
          <CollapseChevron expanded={!row.collapsed} />
          <span className="min-w-0 flex-1 truncate">{row.label}</span>
          <span className="shrink-0 tabular-nums text-ink-fg-2">{row.count}</span>
        </button>
      </div>
    )
  }
  return (
    <div style={style}>
      <ContactItemRow item={row.item} {...rest} />
    </div>
  )
}

function ContactItemRow({
  item,
  density,
  selectedId,
  now,
  ...actions
}: { item: ContactRowDto } & Omit<ContactRowsProps, 'rows' | 'onToggleGroup'>): React.ReactElement {
  const { t, i18n } = useTranslation()
  const rowRef = useRef<HTMLButtonElement>(null)
  // null：还没右键过，不挂菜单，免得每一行都背着它。
  const [menuOpen, setMenuOpen] = useState<boolean | null>(null)
  const hidden = item.hidden_at != null
  const selected = selectedId === item.id
  const exchange = t('contacts.stat.exchange', { n: item.mail_count, sent: item.sent_to_count })
  const stats =
    item.email_count > 1
      ? `${exchange} · ${t('contacts.badge.emails', { n: item.email_count })}`
      : exchange

  return (
    <>
      <ListRow
        ref={rowRef}
        selected={selected}
        className={hidden ? 'h-full opacity-60' : 'h-full'}
        buttonProps={
          { 'data-contact-id': item.id } as React.ButtonHTMLAttributes<HTMLButtonElement>
        }
        onOpen={() => actions.onOpen(item)}
        onMenu={() => setMenuOpen(true)}
        leading={
          <Monogram
            displayName={item.display_name}
            primaryEmail={item.primary_email}
            kind={item.kind}
            size={32}
          />
        }
        title={
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-medium">
              {item.display_name ?? item.primary_email?.split('@')[0] ?? '—'}
            </span>
            {item.is_self ? <SelfPip /> : null}
            <KindPip kind={item.kind} />
            {hidden ? <HiddenPip /> : null}
          </span>
        }
        meta={
          <HoverTip portal side="left" text={stats}>
            {item.last_seen_at != null
              ? formatMatterAgo(item.last_seen_at, now, i18n.language || 'zh-CN')
              : ''}
          </HoverTip>
        }
        description={
          [item.organization, item.role_title].filter(Boolean).join(' · ') ||
          emailDomain(item.primary_email)
        }
      >
        {density === 'comfortable' ? (
          <>
            <span className="block truncate tabular-nums text-ink-fg-2">{stats}</span>
            {item.profile_summary ? (
              <span className="block truncate text-ink-fg-2">
                {stripEvidenceRefs(item.profile_summary)}
              </span>
            ) : null}
          </>
        ) : null}
      </ListRow>
      {menuOpen !== null && (
        <Popmenu
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          ariaLabel={t('contacts.row.more')}
          triggerRef={rowRef}
          portal
          width={220}
          maxHeight={320}
          items={contactMenuItems(t, {
            contact: item,
            isKeyTarget: selected,
            onCompose: () => actions.onCompose(item),
            onComposeCc:
              item.manager_contact_id != null ? () => actions.onComposeCc(item) : undefined,
            onSetKind: (kind) => actions.onSetKind(item, kind),
            onToggleSelf: () => actions.onToggleSelf(item),
            onToggleHidden: () => actions.onToggleHidden(item),
            onMerge: () => actions.onMerge(item)
          })}
        />
      )}
    </>
  )
}
