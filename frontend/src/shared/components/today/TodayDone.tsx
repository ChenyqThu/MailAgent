// 「已替你做的」：默认收成一行件数，展开逐条列出。

import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { cn } from '@shared/lib/cn'

import type { TodayDoneLink, TodayDoneRow } from './todayDoneRows'
import type { DoneRowView } from './useDoneUndo'

const LINK_CLASS =
  'rounded-[var(--r-ctl)] transition-colors duration-fast hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70'

export function TodayDone({
  rows,
  onOpen,
  onUndo
}: {
  rows: readonly DoneRowView[]
  onOpen(link: TodayDoneLink): void
  onUndo(row: TodayDoneRow): void
}): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const regionId = useId()
  const undone = rows.filter((row) => row.undone).length
  const undoable = rows.filter((row) => row.undo !== null && !row.undone).length
  return (
    <>
      <button
        type="button"
        data-today-row="done"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={() => setOpen(!open)}
        className={cn(LINK_CLASS, 'flex min-h-7 items-center gap-1 text-aux text-ink-fg-2')}
      >
        {t('today.done.summary', { count: rows.length, undoable, undone })}
        <CollapseChevron expanded={open} size={14} />
      </button>
      <CollapsibleRegion id={regionId} expanded={open} unmountOnExit>
        <ul className="text-aux">
          {rows.map((row) => (
            <DoneRow key={`${row.key}@${row.atMs}`} row={row} onOpen={onOpen} onUndo={onUndo} />
          ))}
        </ul>
      </CollapsibleRegion>
    </>
  )
}

function DoneRow({
  row,
  onOpen,
  onUndo
}: {
  row: DoneRowView
  onOpen(link: TodayDoneLink): void
  onUndo(row: TodayDoneRow): void
}): React.ReactElement {
  const { t } = useTranslation()
  const { undo } = row
  // 撤销了助手加的任务，任务就没了，没有东西可以打开。
  const link = row.undone && undo?.target.type === 'suggestion' ? null : row.link
  const text = row.undone ? <s className="text-ink-fg-3">{row.text}</s> : row.text
  return (
    <li data-testid="today-done-item" className="flex min-h-[30px] items-center gap-3 py-1">
      <div className="min-w-0 flex-1">
        {link === null ? (
          <span className="line-clamp-2 break-words text-ink-fg">{text}</span>
        ) : (
          <button
            type="button"
            data-today-row={`${row.key}@${row.atMs}`}
            onClick={() => onOpen(link)}
            className={cn(LINK_CLASS, 'line-clamp-2 break-words text-left text-ink-fg')}
          >
            {text}
          </button>
        )}
        {row.kept !== undefined && <span className="block text-ink-fg-3">{row.kept}</span>}
      </div>
      {row.undone ? (
        <span
          data-undone
          role="status"
          tabIndex={-1}
          className="shrink-0 text-ink-fg-3 outline-none"
        >
          {t('today.done.undone')}
        </span>
      ) : (
        undo !== null && (
          <button
            type="button"
            aria-label={t('today.done.undoLabel', { text: row.text })}
            onClick={(event) => {
              const li = event.currentTarget.closest('li')
              onUndo(row)
              // 按钮这就没了，焦点留在这一行，接着按 Tab 走到下一条。
              requestAnimationFrame(() =>
                li?.querySelector<HTMLElement>('[data-undone]')?.focus({ preventScroll: true })
              )
            }}
            className={cn(LINK_CLASS, '-mr-1 shrink-0 px-1 py-0.5 text-ink-fg-3')}
          >
            {t('today.done.undo')}
          </button>
        )
      )}
    </li>
  )
}
