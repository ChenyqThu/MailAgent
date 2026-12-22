// 「已替你做的」：默认收成一行件数，展开逐条列出。

import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { Button } from '@shared/components/ui/button'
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
      <Button
        type="button"
        variant="ghost"
        size="sm"
        data-today-row="done"
        aria-expanded={open}
        aria-controls={regionId}
        onClick={() => setOpen(!open)}
        className="-ml-2.5"
      >
        {t('today.done.summary', { count: rows.length, undoable, undone })}
        <CollapseChevron expanded={open} size={14} />
      </Button>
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
          // eslint-disable-next-line mailagent/no-raw-control -- 一句话的链接，最多两行；Button 不换行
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
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t('today.done.undoLabel', { text: row.text })}
            onClick={(event) => {
              const li = event.currentTarget.closest('li')
              onUndo(row)
              // 按钮这就没了，焦点留在这一行，接着按 Tab 走到下一条。
              requestAnimationFrame(() =>
                li?.querySelector<HTMLElement>('[data-undone]')?.focus({ preventScroll: true })
              )
            }}
            className="-mr-2 h-6 shrink-0 px-2"
          >
            {t('today.done.undo')}
          </Button>
        )
      )}
    </li>
  )
}
