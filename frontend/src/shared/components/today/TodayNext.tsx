// 「接下来」：今天还没结束的会，加上今天到期和已逾期的。

import { LeavingRow } from '@shared/components/ui/LeavingRow'
import { useExitingRows } from '@shared/hooks/useExitingRows'
import { cn } from '@shared/lib/cn'

import type { TodayNextLink, TodayNextRow } from './todaySections'

export function TodayNext({
  rows,
  onOpen
}: {
  rows: readonly TodayNextRow[]
  onOpen(link: TodayNextLink): void
}): React.ReactElement {
  const shown = useExitingRows(rows, (row) => row.id)
  return (
    <>
      {shown.map(({ key, item, leaving }) => {
        const row = <NextRow key={key} row={item} onOpen={onOpen} />
        return leaving ? <LeavingRow key={key}>{row}</LeavingRow> : row
      })}
    </>
  )
}

function NextRow({
  row,
  onOpen
}: {
  row: TodayNextRow
  onOpen(link: TodayNextLink): void
}): React.ReactElement {
  return (
    // eslint-disable-next-line mailagent/no-raw-control -- 时间、标题、备注排在同一行，ListRow 的备注在第二行
    <button
      type="button"
      data-testid="today-next-item"
      data-today-row={row.id}
      onClick={() => onOpen(row.link)}
      className="-mx-2.5 flex min-h-7 w-[calc(100%+20px)] items-center gap-3 rounded-[var(--r-ctl)] px-2.5 text-left text-aux transition-colors duration-fast hover:bg-ink-fg/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70"
    >
      <span className="w-[60px] shrink-0 whitespace-nowrap tabular-nums text-ink-fg-3">
        {row.time}
      </span>
      <span
        className={cn('min-w-0 truncate text-ink-fg', row.note !== '' && 'max-w-[55%] shrink-0')}
      >
        {row.text}
      </span>
      {row.note !== '' && <span className="min-w-0 flex-1 truncate text-ink-fg-3">{row.note}</span>}
    </button>
  )
}
