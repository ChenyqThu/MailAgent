// task 08-27 P5 —— 日/周时间轴的共用壳 (月视图确立的三源语言延展到 timeline)。
//
// 形态: wk-headrow (表头) + 置顶条区 (全天/跨天色带, 月视图 .m-band 同语言,
// lane 堆叠) + wk-body (56px 时刻槽 + N 日列 × 24h 网格)。日视图 = dayCount 1,
// 周视图 = dayCount 7, 除列数外零分叉。
//
// 数据: 三源聚合 useCalendarAgenda (窗口 = 本地日/周);
//   - mail 定时条目 → 同窗口 events 缓存解析成 occurrence (与 Layout j/k 巡航
//     同 queryKey, 零额外 IPC) 交给 EventBlock —— 拖拽改期 / Join / 状态形态化
//     (斜纹=暂定 / 空心=待回复 / 删除线=拒绝取消) 全部保留;
//   - matter/agent 时间点 (endIso=null) → .evt-mark 时刻标记 (不撑假时长,
//     月视图胶囊件语言), 点击分流走 useAgendaEntryClick;
//   - 全天/跨天 → 置顶色带, 点击同分流。
// 组级开关与成员级勾选 (calendar-view store: sources + excluded) 经 hook select
// 生效, 切勾选不重发请求。二级栏日历源树与工具条「按日历筛选」写的是同一份
// store, 所以这里只读 store, 不再收 selectedCalendars prop。

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { CalendarQueryError } from '../CalendarQueryError'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { EventBlock, type EventRescheduleInput } from '../EventBlock'
import {
  agendaSrc,
  groupEntriesByLocalDay,
  layoutDayMoments,
  layoutTimelineBands,
  resolveMailOccurrence,
  splitTimelineEntries
} from '../lib/agendaLayout'
import { respStateOf, respStateText } from '../lib/respState'
import { candidateFromEntry, detectConflicts } from '../lib/conflict'
import { isTodayLocal, pad, shortTime, ymd } from '../lib/format'
import { occurrenceKey } from '../lib/key-nav'
import { isAgendaEntrySelected } from '../lib/monthGrid'
import { newEventAtOffset, type NewEventDefaults } from '../lib/newEventDefaults'
import { canRsvpFor } from '../lib/rsvp'
import { HOUR_PX } from '../lib/timeGrid'
import { weekdayShort } from '../lib/weekdays'
import { addDays, layoutDay, useCalendarEventsInWindow } from '../hooks/useCalendarEvents'
import { useAgendaEntryClick } from '../hooks/useAgendaEntryClick'
import { useCalendarAgenda } from '../hooks/useCalendarAgenda'
import type { AgendaEntry, CalendarEventOccurrence } from '@shared/api/types'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'
import { cn } from '@shared/lib/cn'
import { useCalendarTimeOverrides } from '@shared/state/calendar-time-override'
import { useCalendarView } from '@shared/state/calendar-view'

import { CalendarViewEmpty } from './CalendarViewEmpty'
import { TimelineSkeleton } from './TimelineSkeleton'

/** 色带条高 18 + 2 间距 (月视图 lane 步进同款)。 */
const BAND_STEP_PX = 20

interface Props {
  /** 区起点 (本地 00:00): 日视图 = 当日, 周视图 = 周一。 */
  gridStart: Date
  dayCount: 1 | 7
  emptyTitle: string
  /** F5 — Layout 持单一 active + Drawer, view 上提选中事件 (仅 mail 源)。 */
  onSelect: (occ: CalendarEventOccurrence) => void
  /** F5 — selected event key (= ``${id}-${occurrence_start_iso}``)。 */
  selectedKey?: string | null
  /** Lane C (#5) — 拖拽改期提交口 (Layout 持 mutation)。不传 = 只读。 */
  onReschedule?: (occ: CalendarEventOccurrence, next: EventRescheduleInput) => void
  /** 判组织者用 — 与 drawer 的编辑门控同一判据 (非组织者只能 RSVP, 不能改期)。 */
  userEmail?: string | null
  /** 打开新建弹窗；`at` 是双击的时段，不给就用正在看的日期。不传 = 不能新建。 */
  onCreate?: (at?: NewEventDefaults) => void
}

export function TimelineView({
  gridStart,
  dayCount,
  emptyTitle,
  onSelect,
  selectedKey = null,
  onReschedule,
  userEmail = null,
  onCreate
}: Props): React.ReactElement {
  const { t } = useTranslation()
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [now, setNow] = useState(() => new Date())
  // Lane C (#5) — 拖完 10s 内以本地 override 定位/显示 (服务端还没回填)。
  const timeOverrides = useCalendarTimeOverrides((s) => s.overrides)
  const sources = useCalendarView((s) => s.sources)
  const excluded = useCalendarView((s) => s.excluded)

  const gridStartMs = gridStart.getTime()
  const days = useMemo(
    () => Array.from({ length: dayCount }, (_, i) => addDays(new Date(gridStartMs), i)),
    [gridStartMs, dayCount]
  )
  // 字符串按值进 queryKey — 不必 memo 引用。
  const fromIso = new Date(gridStartMs).toISOString()
  const toIso = addDays(new Date(gridStartMs), dayCount).toISOString()

  const { data, hiddenCount, isLoading, isError, error, dataUpdatedAt, refetch } =
    useCalendarAgenda({ fromIso, toIso }, sources, true, excluded)
  // mail 条目解析用的同窗口 occurrences — 与 Layout j/k 巡航同 queryKey,
  // react-query 缓存命中, 零额外 IPC。
  // query-optional: 只用来给邮箱日程补回复状态、冲突和能不能拖；读不到时日程照常列出。
  const { data: windowEvents } = useCalendarEventsInWindow({ fromIso, toIso })
  const handleEntryClick = useAgendaEntryClick(onSelect, windowEvents)

  // refresh now-line each minute
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(timer)
  }, [])

  // 第一次出现网格时定位: 含今天 → 当前时间往前 1 小时, 否则 8:00。之后翻页保持滚动位置;
  // 加载或失败时网格卸掉, 再出现时回到卸掉之前的位置。
  const scrollTopRef = useRef<number | null>(null)
  const positionedRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (positionedRef.current === el) return
    positionedRef.current = el
    if (!el) return
    if (scrollTopRef.current === null) {
      const at = new Date()
      const hours = days.some(isTodayLocal)
        ? Math.max(0, at.getHours() + at.getMinutes() / 60 - 1)
        : 8
      scrollTopRef.current = Math.max(0, hours * HOUR_PX - 16)
    }
    el.scrollTop = scrollTopRef.current
  })

  const gridCols = `56px repeat(${dayCount}, 1fr)`

  // 首次加载 (无 keepPreviousData 旧数据可借) 才显骨架; 切窗口时旧数据留屏。
  if (isLoading) {
    return <TimelineSkeleton cols={dayCount} />
  }

  // F21 — query reject 不伪装成空态; 手里没有任何数据时才换错误屏。
  if (isError && data === undefined) {
    return (
      <div className="cal-week">
        <CalendarQueryError onRetry={refetch} error={error} />
      </div>
    )
  }
  const entries = data ?? []

  const { bands: bandEntries, timed, moments } = splitTimelineEntries(entries)
  const { bands, laneCount } = layoutTimelineBands(bandEntries, new Date(gridStartMs), dayCount)
  const timedByDay = groupEntriesByLocalDay(timed)
  const momentsByDay = groupEntriesByLocalDay(moments)
  const occs = windowEvents ?? []
  const listed = new Set(occs)

  // now line — 区内含今天才画
  const showNow = days.some(isTodayLocal)
  const nowTopPx = ((now.getHours() * 60 + now.getMinutes()) / 60) * HOUR_PX

  return (
    <div className="cal-week">
      {/* 表头 + 浮在网格顶部的提示层：空态和刷新失败的提示不占网格高度，出现或消失时
          表头和时间轴不上下跳。无日程 / 被筛选藏起来 / 从未同步 / 同步失败由
          CalendarViewEmpty 判定；网格照常画，双击新建仍可用。 */}
      <div className="relative shrink-0">
        <div className="wk-headrow" style={{ gridTemplateColumns: gridCols }}>
          <div className="wk-corner" />
          {days.map((d) => (
            <div key={ymd(d)} className={cn('wk-dayhead', isTodayLocal(d) && 'is-today')}>
              <div className="wk-dow">{weekdayShort(t, d.getDay())}</div>
              <div className="wk-dn">{d.getDate()}</div>
            </div>
          ))}
        </div>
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
                emptyTitle={emptyTitle}
                hiddenCount={hiddenCount}
                onCreate={onCreate}
              />
            )}
          </div>
        )}
      </div>

      {/* 置顶条区 — 全天/跨天色带 (月视图 .m-band 同语言, lane 堆叠); mail 色带
          从缓存解析 occurrence 取状态形态化 attr, 无色带时整行不渲染 */}
      {laneCount > 0 && (
        <div className="wk-alldayrow" style={{ gridTemplateColumns: '56px 1fr' }}>
          <div className="allday-gutter">
            <span>{t('calendar.shared.allDay', '全天')}</span>
          </div>
          <div className="wk-bandarea" style={{ height: laneCount * BAND_STEP_PX + 4 }}>
            {bands.map((band) => {
              const occ =
                band.entry.source === 'mail' ? resolveMailOccurrence(band.entry, occs) : null
              const resp = respStateOf(occ)
              const bandLabel = [band.entry.title, resp && respStateText(resp, t)]
                .filter(Boolean)
                .join(' · ')
              return (
                <HoverTip key={band.entry.id} asChild text={bandLabel}>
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
                      left: `calc(${(band.startCol * 100) / dayCount}% + 4px)`,
                      width: `calc(${(band.span * 100) / dayCount}% - 8px)`,
                      top: 3 + band.lane * BAND_STEP_PX
                    }}
                    onClick={() => handleEntryClick(band.entry)}
                    aria-label={bandLabel}
                  >
                    {band.entry.title}
                  </button>
                </HoverTip>
              )
            })}
          </div>
        </div>
      )}

      {/* scrolling timeline body */}
      <div
        ref={scrollRef}
        className="wk-body scrollbar-thin"
        onScroll={(e) => {
          scrollTopRef.current = e.currentTarget.scrollTop
        }}
      >
        <div className="wk-grid" style={{ gridTemplateColumns: gridCols }}>
          {/* hour gutter */}
          <div className="hour-gutter">
            {Array.from({ length: 24 }, (_, h) => (
              <div key={h} className="hour-label">
                <span>{h === 0 ? '' : `${pad(h)}:00`}</span>
              </div>
            ))}
          </div>

          {/* day columns */}
          {days.map((d) => {
            const dayKey = ymd(d)
            const dayMs = d.getTime()
            const resolved = (timedByDay.get(dayKey) ?? []).map((entry) => ({
              entry,
              occ: resolveMailOccurrence(entry, occs)
            }))
            const entryOf = new Map<CalendarEventOccurrence, AgendaEntry>(
              resolved.map((r) => [r.occ, r.entry])
            )
            // P5 — 时间冲突只在同一天的定时块之间成立 (跨天条目走置顶色带,
            // 不参与); 判据单源 lib/conflict.ts, 与议程行 / 抽屉同一把尺子。
            const conflicts = detectConflicts(
              resolved
                .map((r) => candidateFromEntry(r.entry, r.occ))
                .filter((c): c is NonNullable<typeof c> => c !== null)
            )
            const laid = layoutDay(resolved.map((r) => r.occ))
            const dayMoments = layoutDayMoments(momentsByDay.get(dayKey) ?? [], dayMs, HOUR_PX)
            return (
              <div
                key={dayKey}
                className={cn('day-col', dayCount > 1 && isTodayLocal(d) && 'is-today')}
              >
                {/* 24 hour cells for visual grid */}
                {Array.from({ length: 24 }, (_, h) => (
                  <div
                    key={h}
                    className="hour-cell"
                    title={
                      onCreate ? t('calendar.shared.dblClickToCreate', '双击新建日程') : undefined
                    }
                    onDoubleClick={(e) => {
                      const offset = e.clientY - e.currentTarget.getBoundingClientRect().top
                      onCreate?.(newEventAtOffset(d, h * HOUR_PX + offset))
                    }}
                  />
                ))}
                {/* mail 定时块 — EventBlock (拖拽/Join/形态化全保留), 按源着色 */}
                {laid.map(({ occ, col, totalCols }) => {
                  // 恒走 occurrenceKey: override 是 useEventReschedule 用它写进去的,
                  // 手抄一份就等于用两把尺子 — 形状一变 override 静默失配。
                  const key = occurrenceKey(occ)
                  const override = timeOverrides[key] ?? null
                  const startMs = Date.parse(override?.startIso ?? occ.occurrence_start_iso)
                  const endMs = Date.parse(override?.endIso ?? occ.occurrence_end_iso)
                  const topPx = ((startMs - dayMs) / 3_600_000) * HOUR_PX
                  const heightPx = ((endMs - startMs) / 3_600_000) * HOUR_PX
                  const entry = entryOf.get(occ)
                  // 非组织者改不动 (服务端也会拒), 不给必失败的拖拽手感。
                  // 列表数据还没到时 occ 是临时拼的, 看不出是周期会议, 改期会改到整个系列。
                  const canDrag =
                    !!onReschedule && listed.has(occ) && !canRsvpFor(occ.organizer, userEmail)
                  return (
                    <EventBlock
                      key={`b-${key}`}
                      event={occ}
                      src={entry && agendaSrc(entry) === 'hot' ? 'hot' : 'mail'}
                      topPx={topPx}
                      heightPx={heightPx}
                      col={col}
                      totalCols={totalCols}
                      selected={selectedKey === key}
                      conflictCount={entry ? (conflicts.get(entry.id) ?? 0) : 0}
                      onClick={() => onSelect(occ)}
                      timeOverride={override}
                      onReschedule={canDrag ? (next) => onReschedule?.(occ, next) : undefined}
                    />
                  )
                })}
                {/* 时刻标记 — matter/agent 时间点, 不撑假时长 (月视图胶囊件语言) */}
                {dayMoments.map(({ entry, topPx }) => (
                  // eslint-disable-next-line mailagent/no-raw-control -- 时刻标记：位置按时刻算，底色按来源变
                  <button
                    key={entry.id}
                    type="button"
                    className="evt-mark"
                    data-src={agendaSrc(entry)}
                    style={{ top: topPx }}
                    onClick={() => handleEntryClick(entry)}
                    title={entry.title}
                  >
                    <span className="m-evt-dot" aria-hidden />
                    <span className="m-evt-title">{entry.title}</span>
                    <span className="m-evt-time">{shortTime(entry.startIso)}</span>
                  </button>
                ))}
              </div>
            )
          })}

          {/* now line + bubble — 区内含今天才画 */}
          {showNow && (
            <>
              <div className="now-bubble" style={{ top: `${nowTopPx}px` }}>
                {pad(now.getHours())}:{pad(now.getMinutes())}
              </div>
              <div className="now-line" style={{ top: `${nowTopPx}px` }} aria-hidden />
            </>
          )}
        </div>
      </div>
    </div>
  )
}
