// 运维的左列：上面是两个页面，下面常驻系统健康的每一项。

import { Fragment } from 'react'
import { useNavigate, useRouterState } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import { isNavEntryActive, navLabel, type NavEntry } from '@shared/navigation/registry'
import { useDavMailReauthStore } from '@shared/state/davmail-reauth'
import { useNavShell } from '@shared/state/nav-shell'
import { useTeamsReauthStore } from '@shared/state/teams-reauth'

import { NavButton } from '../layout/NavButton'
import type { HealthTone } from './channelHealth'
import { requestReveal } from './revealSection'
import { needsAttention, useSystemHealth, type HealthItem } from './useSystemHealth'

const DOT: Record<HealthTone, string> = {
  ok: 'bg-ink-fg/40',
  warn: 'bg-warn',
  fail: 'bg-fail',
  unknown: 'bg-ink-fg/20'
}

const VALUE: Record<HealthTone, string> = {
  ok: 'text-ink-fg-2',
  warn: 'text-warn',
  fail: 'text-fail',
  unknown: 'text-ink-fg-2'
}

const HEALTH_ROW = 'gap-2 px-2'

export interface OpsNavProps {
  rows: readonly NavEntry[]
  onEntryClick(entry: NavEntry): void
}

export function OpsNav({ rows, onEntryClick }: OpsNavProps): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const items = useSystemHealth()

  const syncIssues = items.filter(
    (item) => item.target?.to === '/admin/kanban' && needsAttention(item)
  )
  const syncDot = syncIssues.some((item) => item.tone === 'fail') ? DOT.fail : DOT.warn

  const openItem = (item: HealthItem): void => {
    // 窄屏的抽屉和收起时浮出的左列都盖在内容上，点完让出内容。
    useNavShell.getState().setDrawerOpen(false)
    useNavShell.getState().closePeek()
    const reauth = needsAttention(item) ? item.reauth : undefined
    if (reauth === 'davmail') {
      useDavMailReauthStore.getState().openDialog()
      return
    }
    const { target } = item
    if (!target) return
    if (target.to === '/today') void navigate({ to: '/today' })
    else if (target.to === pathname) requestReveal(target.focus)
    else if (target.to === '/admin/llm') {
      void navigate({ to: target.to, search: { focus: target.focus } })
    } else {
      void navigate({ to: target.to, search: { focus: target.focus } })
    }
    if (reauth === 'teams') useTeamsReauthStore.getState().openDialog()
  }

  const healthRow = (item: HealthItem): React.ReactElement => {
    const content = (
      <>
        <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', DOT[item.tone])} />
        <span className="min-w-0 flex-1 truncate">{item.label}</span>
        <span
          className={cn('max-w-[65%] shrink-0 truncate text-aux tabular-nums', VALUE[item.tone])}
        >
          {item.value}
        </span>
      </>
    )
    const row = item.target ? (
      <NavButton
        selected={false}
        onClick={() => openItem(item)}
        aria-label={t(
          needsAttention(item) ? 'admin.healthRow.openAction' : 'admin.healthRow.viewAction',
          { label: item.label, value: item.value }
        )}
        data-testid={`health-${item.key}`}
        className={HEALTH_ROW}
      >
        {content}
      </NavButton>
    ) : (
      <div
        data-testid={`health-${item.key}`}
        className={cn('flex h-[30px] items-center text-body text-ink-fg-1', HEALTH_ROW)}
      >
        {content}
      </div>
    )
    return item.hint ? (
      <HoverTip key={item.key} asChild side="right" text={item.hint}>
        {row}
      </HoverTip>
    ) : (
      <Fragment key={item.key}>{row}</Fragment>
    )
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin px-1.5 pb-2 pt-1.5">
      <nav aria-label={t('nav.domain.ops')} className="space-y-px">
        {rows.map((entry) => (
          <NavButton
            key={entry.id}
            selected={isNavEntryActive(entry, pathname)}
            onClick={() => onEntryClick(entry)}
          >
            {entry.icon()}
            <span className="min-w-0 flex-1 truncate">{navLabel(entry, t)}</span>
            {entry.id === 'kanban' && syncIssues.length > 0 ? (
              <span
                role="img"
                aria-label={t('admin.healthRow.needsAttention')}
                className={cn('size-1.5 shrink-0 rounded-full', syncDot)}
              />
            ) : null}
          </NavButton>
        ))}
      </nav>
      <section
        aria-label={t('admin.healthRow.title')}
        data-testid="system-health"
        className="mt-2 space-y-px"
      >
        <div aria-hidden className="px-2 pb-1 pt-2 text-aux text-ink-fg-2">
          {t('admin.healthRow.title')}
        </div>
        {items.map(healthRow)}
      </section>
    </div>
  )
}
