// task 08-27 P3 —— 月视图重做 (design §七 / r2 calmon)。
//
// 形态: 每周一行 (不是一整块 42 格 grid —— 跨天色带要在行内绝对定位横跨若干列)。
// 数据: 三源聚合 GET /api/calendar/agenda (邮箱 / 事项 / Agent), 布局纯函数在
// lib/monthGrid.ts。日期数字在格子左上角, 今天 accent 方块; 单日事件是一行字
// (来源色竖条 + 时间 + 标题), 全天和跨天是横跨列的色带; 每格放几行按量到的格子
// 高度算, 放不下的写「还有 N 项」, 点开 AgendaPop。
//
// 点击一律开 EventDetailDrawer (P4d 起三源同此, 见 useAgendaEntryClick):
// mail 从同窗口 events 缓存解析成 occurrence (未命中兜底合成); matter / agent 走
// 投影槽位, 在抽屉里渲染投影形态, 「去事项」「去 Agent」在抽屉内。

import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CalendarQueryError } from '../CalendarQueryError'
import { agendaSrc, resolveMailOccurrence } from '../lib/agendaLayout'
import { agendaPopAt, type AgendaPopState } from '../lib/agendaPop'
import { isTodayLocal, ymd } from '../lib/format'
import { respStateOf, respStateText } from '../lib/respState'
import { MONTH_COLUMN_DAYS, weekdayShort } from '../lib/weekdays'
import {
  isAgendaEntrySelected,
  layoutMonthWeeks,
  MONTH_DEFAULT_ROWS,
  MONTH_WEEK_COUNT
} from '../lib/monthGrid'
import {
  useCalendarEventsInWindow,
  startOfMonth,
  startOfWeek,
  addDays
} from '../hooks/useCalendarEvents'
import { useAgendaEntryClick } from '../hooks/useAgendaEntryClick'
import { useCalendarAgenda } from '../hooks/useCalendarAgenda'
import { useMeasured } from '../hooks/useMeasured'
import { newEventOnDay, type NewEventDefaults } from '../lib/newEventDefaults'
import type { AgendaEntry, CalendarEventOccurrence } from '@shared/api/types'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'
import { useCalendarView } from '@shared/state/calendar-view'

import { AgendaChip, AgendaPop } from './AgendaPop'
import { CalendarViewEmpty } from './CalendarViewEmpty'

interface Props {
  date?: Date
  calendarName?: string
  /** F5 — view 上提选中事件给 CalendarLayout (仅 mail 源)。 */
  onSelect: (occ: CalendarEventOccurrence) => void
  /** F4/Q13 — selected event key (= ``${id}-${occurrence_start_iso}``)。 */
  selectedKey?: string | null
  /** 打开新建弹窗；`at` 是双击的那一天，不给就用正在看的日期。不传 = 不能新建。 */
  onCreate?: (at?: NewEventDefaults) => void
}

/** 一行条目的高度加间距；色带和单日条目同一套行。 */
const ROW_PX = 20
/** 日期数字占的高度，条目从它下面开始。 */
const CELL_TOP_PX = 28

function rowsPerCell(weeks: HTMLElement): number {
  if (weeks.clientHeight === 0) return 0
  const cell = weeks.clientHeight / MONTH_WEEK_COUNT
  return Math.max(1, Math.floor((cell - CELL_TOP_PX) / ROW_PX))
}

export function MonthView({
  date,
  calendarName: _calendarName,
  onSelect,
  selectedKey = null,
  onCreate
}: Props): React.ReactElement {
  const { t } = useTranslation()
  const sources = useCalendarView((s) => s.sources)
  const excluded = useCalendarView((s) => s.excluded)
  const [pop, setPop] = useState<AgendaPopState | null>(null)
  const [weeksRef, rows] = useMeasured(rowsPerCell)

  const monthStart = useMemo(() => startOfMonth(date ?? new Date()), [date])
  const gridStart = useMemo(() => startOfWeek(monthStart), [monthStart])
  const gridEnd = useMemo(() => addDays(gridStart, MONTH_WEEK_COUNT * 7), [gridStart])
  const currentMonth = monthStart.getMonth()

  const { data, hiddenCount, isLoading, isError, error, dataUpdatedAt, refetch } =
    useCalendarAgenda(
      { fromIso: gridStart.toISOString(), toIso: gridEnd.toISOString() },
      sources,
      true,
      excluded
    )
  // mail 条目点击解析用的同窗口 occurrences — 与 Layout j/k 巡航同 queryKey,
  // react-query 缓存命中, 零额外 IPC。
  const { data: windowEvents } = useCalendarEventsInWindow({
    fromIso: gridStart.toISOString(),
    toIso: gridEnd.toISOString()
  })

  const handleEntryClick = useAgendaEntryClick(onSelect, windowEvents)

  const dowRow = (
    <div className="m-dow">
      {MONTH_COLUMN_DAYS.map((day) => (
        <div key={day}>{weekdayShort(t, day)}</div>
      ))}
    </div>
  )

  // 首次加载 (无 keepPreviousData 旧数据) 才显网格骨架; 切月时旧月格留屏不闪。
  if (isLoading) {
    return (
      <div className="cal-month" aria-busy="true">
        {dowRow}
        <div className="m-weeks">
          {Array.from({ length: MONTH_WEEK_COUNT }, (_, w) => (
            <div key={`skel-week-${w}`} className="m-week">
              {Array.from({ length: 7 }, (_, i) => (
                <div key={`skel-cell-${w}-${i}`} className="m-cell">
                  <span className="absolute left-[9px] top-2 h-3.5 w-5 rounded-[var(--r-small)] bg-ink-3 animate-pulse motion-reduce:animate-none" />
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    )
  }

  // F21 — query reject 不伪装成空态; 手里没有任何数据时才换错误屏。
  if (isError && data === undefined) {
    return (
      <div className="cal-month">
        <CalendarQueryError onRetry={refetch} error={error} />
      </div>
    )
  }
  const entries = data ?? []

  const weeks = layoutMonthWeeks(entries, gridStart, MONTH_WEEK_COUNT, rows ?? MONTH_DEFAULT_ROWS)
  const occs = windowEvents ?? []
  const occOf = (entry: AgendaEntry): CalendarEventOccurrence | null =>
    entry.source === 'mail' ? resolveMailOccurrence(entry, occs) : null

  return (
    <div className="cal-month">
      {/* 没有日程时格子照常画, 双击照样新建; 空态和刷新失败浮在周几表头下方, 不占格子的
          高度, 出现或消失时格子不上下跳。 */}
      <div className="relative">
        {dowRow}
        {(isError || entries.length === 0) && (
          <div data-calendar-notice className="absolute inset-x-0 top-full z-20 bg-ink-1">
            {isError && (
              <StaleDataNotice
                updatedAt={dataUpdatedAt}
                onRetry={refetch}
                className="mx-2 my-1.5"
              />
            )}
            {entries.length === 0 && (
              <CalendarViewEmpty
                variant="strip"
                emptyTitle={t('calendar.empty.month', '这个月没有日程')}
                hiddenCount={hiddenCount}
                onCreate={onCreate}
              />
            )}
          </div>
        )}
      </div>
      <div ref={weeksRef} className="m-weeks">
        {weeks.map((week) => (
          <div key={ymd(week.start)} className="m-week">
            {/* 跨天色带 — 行内绝对定位横跨若干列, top 按 lane 序号叠 */}
            {week.bands.map((band) => {
              const occ = occOf(band.entry)
              const resp = respStateOf(occ)
              const bandLabel = [band.entry.title, resp && respStateText(resp, t)]
                .filter(Boolean)
                .join(' · ')
              return (
                <HoverTip key={`band-${band.entry.id}-${band.startCol}`} asChild text={bandLabel}>
                  {/* eslint-disable-next-line mailagent/no-raw-control -- 日程色带：位置和宽度按日期算，底色按来源和回复状态变 */}
                  <button
                    type="button"
                    className={cn(
                      'm-band',
                      isAgendaEntrySelected(band.entry, selectedKey) && 'is-selected'
                    )}
                    data-src={agendaSrc(band.entry)}
                    data-resp={(occ?.response_status || '').toUpperCase() || undefined}
                    data-status={(occ?.status || '').toUpperCase() || undefined}
                    style={{
                      left: `calc(${(band.startCol * 100) / 7}% + 4px)`,
                      width: `calc(${(band.span * 100) / 7}% - 8px)`,
                      top: CELL_TOP_PX + band.lane * ROW_PX
                    }}
                    onClick={() => handleEntryClick(band.entry)}
                    aria-label={bandLabel}
                  >
                    {band.entry.title}
                  </button>
                </HoverTip>
              )
            })}
            {week.days.map((cell) => {
              const isOther = cell.date.getMonth() !== currentMonth
              const today = isTodayLocal(cell.date)
              const hidesSelected = cell.items.some(
                (entry) =>
                  isAgendaEntrySelected(entry, selectedKey) &&
                  !cell.visible.includes(entry) &&
                  !week.bands.some((band) => band.entry === entry)
              )
              return (
                <div
                  key={cell.key}
                  className={cn('m-cell', isOther && 'is-other', today && 'is-today')}
                  style={{ paddingTop: CELL_TOP_PX + cell.bandRows * ROW_PX }}
                  title={
                    onCreate ? t('calendar.shared.dblClickToCreate', '双击新建日程') : undefined
                  }
                  onDoubleClick={(e) => {
                    if ((e.target as Element).closest('button')) return
                    onCreate?.(newEventOnDay(cell.date, new Date()))
                  }}
                >
                  <span className="m-daynum">{cell.date.getDate()}</span>
                  {cell.visible.map((entry) => (
                    <AgendaChip
                      key={entry.id}
                      entry={entry}
                      occ={occOf(entry)}
                      selected={isAgendaEntrySelected(entry, selectedKey)}
                      onClick={() => handleEntryClick(entry)}
                    />
                  ))}
                  {cell.moreCount > 0 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className={cn(
                        'm-more h-[18px] shrink-0 justify-start overflow-hidden rounded-[var(--r-small)] px-[5px] font-normal text-ink-fg-2',
                        hidesSelected && 'is-selected'
                      )}
                      onClick={(ev) => {
                        ev.stopPropagation()
                        setPop(
                          agendaPopAt(
                            ev.currentTarget,
                            cell.items,
                            t('calendar.view.month.popDayLabel', '{m} 月 {d} 日', {
                              m: cell.date.getMonth() + 1,
                              d: cell.date.getDate()
                            })
                          )
                        )
                      }}
                    >
                      {t('calendar.view.month.moreItems', '还有 {n} 项', { n: cell.moreCount })}
                    </Button>
                  )}
                </div>
              )
            })}
          </div>
        ))}
      </div>

      <AgendaPop
        pop={pop}
        occOf={occOf}
        selectedKey={selectedKey}
        onPick={handleEntryClick}
        onClose={() => setPop(null)}
      />
    </div>
  )
}
