// 月视图的一行条目，以及「还有 N 项」「+N」点开的浮层：浮层里一行就是月视图的一行。

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { AgendaEntry, CalendarEventOccurrence } from '@shared/api/types'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useFocusTrap } from '@shared/hooks/useFocusTrap'
import { cn } from '@shared/lib/cn'
import { DUR } from '@shared/lib/gsap'

import { useBlockCalendarKeys } from '../hooks/useCalendarShortcuts'
import { agendaSrc } from '../lib/agendaLayout'
import { AGENDA_POP_WIDTH, type AgendaPopState } from '../lib/agendaPop'
import { clockTime } from '../lib/format'
import { isAgendaEntrySelected } from '../lib/monthGrid'
import { respStateOf, respStateText } from '../lib/respState'
import { RespMark } from '../RespMark'

export function AgendaChip({
  entry,
  occ,
  selected,
  onClick
}: {
  entry: AgendaEntry
  /** 邮箱日程解析回来的那一场，带回复状态；事项和 Agent 条目为 null。 */
  occ: CalendarEventOccurrence | null
  selected: boolean
  onClick: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const resp = respStateOf(occ)
  const respText = resp && respStateText(resp, t)
  return (
    <HoverTip asChild text={[entry.title, respText].filter(Boolean).join(' · ')}>
      {/* eslint-disable-next-line mailagent/no-raw-control -- 日程行：高度跟着月网格的格子，形态按来源和回复状态变 */}
      <button
        type="button"
        className={cn('m-evt', selected && 'is-selected')}
        data-src={agendaSrc(entry)}
        data-resp={(occ?.response_status || '').toUpperCase() || undefined}
        data-status={(occ?.status || '').toUpperCase() || undefined}
        onClick={onClick}
      >
        <span className="m-evt-bar" aria-hidden />
        <span className={cn('m-evt-time', entry.allDay && 'is-text')}>
          {entry.allDay ? t('calendar.shared.allDay', '全天') : clockTime(entry.startIso)}
        </span>
        <span className="m-evt-title">{entry.title}</span>
        {resp && (
          <>
            <RespMark state={resp} />
            <span className="sr-only">{respText}</span>
          </>
        )}
      </button>
    </HoverTip>
  )
}

export function AgendaPop({
  pop,
  occOf,
  selectedKey,
  onPick,
  onClose
}: {
  /** null = 关着。 */
  pop: AgendaPopState | null
  occOf: (entry: AgendaEntry) => CalendarEventOccurrence | null
  selectedKey: string | null
  onPick: (entry: AgendaEntry) => void
  onClose: () => void
}): React.ReactElement | null {
  const { t } = useTranslation()
  const popRef = useRef<HTMLDivElement | null>(null)
  // 退场动画期间 pop 已经是 null，接着画最后一次的内容。
  const [last, setLast] = useState(pop)
  if (pop !== null && pop !== last) setLast(pop)
  const shown = pop ?? last

  const { shouldRender, scopeRef } = useExitAnimation<HTMLDivElement>(pop !== null, {
    backdrop: false,
    from: {
      autoAlpha: 0,
      y: shown?.flip ? 6 : -6,
      scale: 0.97,
      transformOrigin: `${shown?.originX ?? 0}px ${shown?.flip ? 'bottom' : 'top'}`
    },
    enterDuration: DUR.fast
  })
  const { dialogRef, handleTab } = useFocusTrap({ open: pop !== null })
  useBlockCalendarKeys(pop !== null)

  useEffect(() => {
    if (!pop) return
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    const onMouseDown = (e: MouseEvent): void => {
      const target = e.target
      if (!(target instanceof Element)) return
      if (popRef.current?.contains(target) || target.closest('[data-ui-drawer]')) return
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('mousedown', onMouseDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('mousedown', onMouseDown, true)
    }
  }, [pop, onClose])

  if (!shouldRender || !shown) return null
  return (
    <div
      ref={(el) => {
        popRef.current = el
        scopeRef.current = el
        dialogRef.current = el
      }}
      role="dialog"
      aria-label={shown.label}
      className="more-pop glass-pop scrollbar-thin"
      style={{
        top: shown.top,
        bottom: shown.bottom,
        left: shown.left,
        width: AGENDA_POP_WIDTH,
        maxHeight: shown.maxHeight
      }}
      onKeyDown={handleTab}
    >
      <div className="mp-head">
        <span>{shown.label}</span>
        <span className="mp-date">
          {t('calendar.view.month.popEventCount', '{n} 个日程', { n: shown.items.length })}
        </span>
      </div>
      {shown.items.map((entry) => (
        <AgendaChip
          key={entry.id}
          entry={entry}
          occ={occOf(entry)}
          selected={isAgendaEntrySelected(entry, selectedKey)}
          onClick={() => {
            onPick(entry)
            onClose()
          }}
        />
      ))}
    </div>
  )
}
