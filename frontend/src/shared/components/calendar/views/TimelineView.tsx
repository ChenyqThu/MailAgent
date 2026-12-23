// task 08-27 P5 —— 日/周时间轴的共用壳 (月视图确立的三源语言延展到 timeline)。
//
// 形态: wk-headrow (表头) + 置顶条区 (全天/跨天色带, 月视图 .m-band 同语言,
// lane 堆叠) + wk-body (56px 时刻槽 + N 日列 × 24h 网格)。日视图 = dayCount 1,
// 周视图 = dayCount 7, 除列数外零分叉。
//
// 数据: 三源聚合 useCalendarAgenda (窗口 = 本地日/周)。同一天带时刻的条目不分来源
// 一起分列 (lib/dayColumns), 卡片互不重叠; 一列放不下时最后一列合成「+N」。
//   - mail 定时条目 → 同窗口 events 缓存解析成 occurrence (与 Layout j/k 巡航
//     同 queryKey, 零额外 IPC) 交给 EventBlock —— 拖拽改期 / Join / 状态形态化
//     (斜纹=暂定 / 空心=待回复 / 删除线=拒绝取消);
//   - 只有时刻的条目 → MomentBlock (不撑假时长), 点击分流走 useAgendaEntryClick;
//   - 全天/跨天 → 置顶色带, 点击同分流。
// 组级开关与成员级勾选 (calendar-view store: sources + excluded) 经 hook select
// 生效, 切勾选不重发请求。二级栏日历源树与工具条「按日历筛选」写的是同一份
// store, 所以这里只读 store, 不再收 selectedCalendars prop。

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'

import { CalendarQueryError } from '../CalendarQueryError'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { EventBlock, FoldBlock, MomentBlock, type EventRescheduleInput } from '../EventBlock'
import {
  agendaSrc,
  groupEntriesByLocalDay,
  isMoment,
  layoutTimelineBands,
  resolveMailOccurrence,
  splitTimelineEntries
} from '../lib/agendaLayout'
import { agendaPopAt, type AgendaPopState } from '../lib/agendaPop'
import { columnCapacity, drawnBox, layoutDayColumns, placeStyle } from '../lib/dayColumns'
import { respStateOf, respStateText } from '../lib/respState'
import { candidateFromEntry, detectConflicts } from '../lib/conflict'
import { clockRangeText, isSameDay, isTodayLocal, ymd } from '../lib/format'
import { occurrenceKey } from '../lib/key-nav'
import { newEventAtOffset, newEventBetween } from '../lib/newEventDefaults'
import { canRsvpFor } from '../lib/rsvp'
import { HOUR_PX, minutesToPx } from '../lib/timeGrid'
import { weekdayShort } from '../lib/weekdays'
import { addDays, useCalendarEventsInWindow } from '../hooks/useCalendarEvents'
import { useAgendaEntryClick } from '../hooks/useAgendaEntryClick'
import { useCalendarAgenda } from '../hooks/useCalendarAgenda'
import type { DropPoint } from '../hooks/useDropLanding'
import { useEntrySelected } from '../hooks/useEntrySelected'
import { useMeasured } from '../hooks/useMeasured'
import { useNewEventDraft, type NewEventDraft } from '../hooks/useNewEventDraft'
import { usePageTurn } from '../hooks/usePageTurn'
import type { AgendaEntry, CalendarEventOccurrence } from '@shared/api/types'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { cn } from '@shared/lib/cn'
import { useCalendarTimeOverrides } from '@shared/state/calendar-time-override'
import { useCalendarView } from '@shared/state/calendar-view'

import { AgendaPop } from './AgendaPop'
import { CalendarViewEmpty } from './CalendarViewEmpty'
import { QuickCreate } from './QuickCreate'
import { TimelineSkeleton } from './TimelineSkeleton'

/** 色带条高 20 + 2 间距。 */
const BAND_STEP_PX = 22
const BAND_TOP_PX = 3
/** 全天行超过这么多行就收起: 最后一行让给「还有 N 项」。 */
const MAX_BAND_ROWS = 3

/** 翻页时移动的内容：卡片和全天行。 */
const PAGE_CONTENT = '.day-cards, .wk-bandarea > *'
/** 小卡片从草稿块左端这一段旁边展开：日视图里草稿块有一整屏宽。 */
const DRAFT_ANCHOR: React.CSSProperties = { left: 0, width: 'min(100%, 160px)' }

/** 浮层标题里的「3 月 18 日」。 */
function dayLabel(d: Date, t: TFunction): string {
  return t('calendar.view.month.popDayLabel', '{m} 月 {d} 日', {
    m: d.getMonth() + 1,
    d: d.getDate()
  })
}

const msToPx = (ms: number): number => minutesToPx(ms / 60_000)
const widthOf = (el: HTMLElement): number => el.clientWidth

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
  /** 打开完整的新建表单，先填正在看的日期。不传 = 不能新建，格子里也拖不出新日程。 */
  onCreate?: () => void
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
  // 几个日列一样宽, 量第一列就够; 窗口或详情栏改变宽度时重算放得下几列。
  const [dayColRef, dayWidthPx] = useMeasured(widthOf)
  const [pop, setPop] = useState<AgendaPopState | null>(null)
  const [allBandsOpen, setAllBandsOpen] = useState(false)
  const { draft, draw, place: placeDraft, discard } = useNewEventDraft()

  const gridStartMs = gridStart.getTime()
  const days = useMemo(
    () => Array.from({ length: dayCount }, (_, i) => addDays(new Date(gridStartMs), i)),
    [gridStartMs, dayCount]
  )
  // 字符串按值进 queryKey — 不必 memo 引用。
  const fromIso = new Date(gridStartMs).toISOString()
  const toIso = addDays(new Date(gridStartMs), dayCount).toISOString()

  const agenda = useCalendarAgenda({ fromIso, toIso }, sources, true, excluded)
  const { data, hiddenCount, isLoading, isError, error, dataUpdatedAt, refetch } = agenda
  // mail 条目解析用的同窗口 occurrences — 与 Layout j/k 巡航同 queryKey,
  // react-query 缓存命中, 零额外 IPC。
  // query-optional: 只用来给邮箱日程补回复状态、冲突和能不能拖；读不到时日程照常列出。
  const { data: windowEvents } = useCalendarEventsInWindow({ fromIso, toIso })
  const handleEntryClick = useAgendaEntryClick(onSelect, windowEvents)
  const isSelected = useEntrySelected(selectedKey)

  // refresh now-line each minute
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(timer)
  }, [])

  const rootRef = useRef<HTMLDivElement | null>(null)
  usePageTurn(rootRef, PAGE_CONTENT, gridStartMs, !agenda.isPlaceholderData)

  // 松手的位置只给紧接着画出来的那张卡片用：它要是被收进了「+N」，这个位置就作废。
  const dropsRef = useRef<DropPoint | null>(null)
  const reduceMotion = useReducedMotion()
  useLayoutEffect(() => {
    dropsRef.current = null
  })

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

  const { bands: bandEntries, timed } = splitTimelineEntries(entries)
  const { bands, laneCount } = layoutTimelineBands(bandEntries, new Date(gridStartMs), dayCount)
  const timedByDay = groupEntriesByLocalDay(timed)
  const occs = windowEvents ?? []
  const listed = new Set(occs)
  const occOf = (entry: AgendaEntry): CalendarEventOccurrence | null =>
    entry.source === 'mail' ? resolveMailOccurrence(entry, occs) : null

  // 收起时选中的那条正好在看不见的行里, 就照展开画, 不然找不到选中的是哪条。
  const collapsible = laneCount > MAX_BAND_ROWS
  const revealsSelected = bands.some((b) => b.lane >= MAX_BAND_ROWS - 1 && isSelected(b.entry))
  const collapsed = collapsible && !allBandsOpen && !revealsSelected
  const shownLanes = collapsed ? MAX_BAND_ROWS - 1 : laneCount
  const hiddenBands = bands.filter((b) => b.lane >= shownLanes)

  const nowTopPx = minutesToPx(now.getHours() * 60 + now.getMinutes())
  const maxCols = columnCapacity(dayWidthPx)

  /** 这张卡片拖不动的原因。列表数据还没到、刚建还没同步回来时 occ 是临时拼的，看不出是不是
   *  周期会议，改期会改到整个系列。 */
  const dragRefusalOf = (
    entry: AgendaEntry,
    occ: CalendarEventOccurrence | null
  ): string | null => {
    if (occ === null || entry.source !== 'mail') {
      return t('calendar.view.dragRefused', '不能在日历上改时间，点开可以看详情')
    }
    if (canRsvpFor(occ.organizer, userEmail)) {
      return t('calendar.drawer.ops.ownerOnly', '只能由组织者修改')
    }
    if (!listed.has(occ)) {
      return t('calendar.drawer.ops.editPending', '还没读到这场日程的完整信息，暂时不能编辑')
    }
    return null
  }

  return (
    <div ref={rootRef} className="cal-week">
      {/* 表头 + 浮在网格顶部的提示层：空态和刷新失败的提示不占网格高度，出现或消失时
          表头和时间轴不上下跳。无日程 / 被筛选藏起来 / 从未同步 / 同步失败由
          CalendarViewEmpty 判定；网格照常画，照样能在上面新建。 */}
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
            {collapsible && allBandsOpen && !revealsSelected && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-5 px-1 font-normal text-ink-fg-2"
                onClick={() => setAllBandsOpen(false)}
              >
                {t('calendar.view.allDay.collapse', '收起')}
              </Button>
            )}
          </div>
          <div
            className="wk-bandarea"
            style={{ height: Math.min(laneCount, shownLanes + 1) * BAND_STEP_PX + 4 }}
          >
            {collapsed &&
              days.map((d, i) => {
                const n = hiddenBands.filter(
                  (b) => b.startCol <= i && i < b.startCol + b.span
                ).length
                if (n === 0) return null
                return (
                  <Button
                    key={ymd(d)}
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="absolute h-5 justify-start overflow-hidden rounded-[var(--r-tag)] px-[7px] font-normal text-ink-fg-2"
                    style={{
                      left: `calc(${(i * 100) / dayCount}% + 3px)`,
                      width: `calc(${100 / dayCount}% - 6px)`,
                      top: BAND_TOP_PX + shownLanes * BAND_STEP_PX
                    }}
                    onClick={() => setAllBandsOpen(true)}
                  >
                    {t('calendar.view.month.moreItems', '还有 {n} 项', { n })}
                  </Button>
                )
              })}
            {bands.map((band) => {
              if (band.lane >= shownLanes) return null
              const occ = occOf(band.entry)
              const resp = respStateOf(occ)
              const bandLabel = [band.entry.title, resp && respStateText(resp, t)]
                .filter(Boolean)
                .join(' · ')
              return (
                <HoverTip key={band.entry.id} asChild text={bandLabel}>
                  {/* eslint-disable-next-line mailagent/no-raw-control -- 日程色带：位置和宽度按日期算，底色按来源和回复状态变 */}
                  <button
                    type="button"
                    className={cn('m-band', isSelected(band.entry) && 'is-selected')}
                    data-src={agendaSrc(band.entry)}
                    data-resp={(occ?.response_status || '').toUpperCase() || undefined}
                    data-status={(occ?.status || '').toUpperCase() || undefined}
                    style={{
                      left: `calc(${(band.startCol * 100) / dayCount}% + 3px)`,
                      width: `calc(${(band.span * 100) / dayCount}% - 6px)`,
                      top: BAND_TOP_PX + band.lane * BAND_STEP_PX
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
          // 浮层钉在窗口上, 网格滚走后它就不挨着「+N」了。
          setPop(null)
        }}
      >
        <div className="wk-grid" style={{ gridTemplateColumns: gridCols }}>
          {/* hour gutter */}
          <div className="hour-gutter">
            {Array.from({ length: 24 }, (_, h) => (
              <div key={h} className="hour-label">
                <span>{h === 0 ? '' : `${h}:00`}</span>
              </div>
            ))}
          </div>

          {/* day columns */}
          {days.map((d, dayIndex) => {
            const dayKey = ymd(d)
            const dayMs = d.getTime()
            const items = (timedByDay.get(dayKey) ?? []).map((entry) => {
              const occ = occOf(entry)
              const own = isMoment(entry) ? null : occ
              // 恒走 occurrenceKey: override 是 useEventReschedule 用它写进去的,
              // 手抄一份就等于用两把尺子 — 形状一变 override 静默失配。
              const key = occ ? occurrenceKey(occ) : entry.id
              const override = timeOverrides[key] ?? null
              const startMs = Date.parse(
                override?.startIso ?? own?.occurrence_start_iso ?? entry.startIso
              )
              const endMs =
                own === null ? startMs : Date.parse(override?.endIso ?? own.occurrence_end_iso)
              const topPx = msToPx(startMs - dayMs)
              const heightPx = msToPx(endMs - startMs)
              return { entry, occ: own, key, override, topPx, heightPx }
            })
            // P5 — 时间冲突只在同一天的定时块之间成立 (跨天条目走置顶色带,
            // 不参与); 判据单源 lib/conflict.ts, 与议程行 / 抽屉同一把尺子。
            const conflicts = detectConflicts(
              items
                .map((it) => candidateFromEntry(it.entry, it.occ))
                .filter((c): c is NonNullable<typeof c> => c !== null)
            )
            const cards = layoutDayColumns(
              items.map((item) => ({ item, box: drawnBox(item.topPx, item.heightPx) })),
              maxCols
            )
            return (
              <div key={dayKey} ref={dayIndex === 0 ? dayColRef : undefined} className="day-col">
                {/* 24 hour cells for visual grid */}
                {Array.from({ length: 24 }, (_, h) => (
                  <div
                    key={h}
                    className="hour-cell"
                    onPointerDown={(e) => {
                      if (!onCreate) return
                      const from =
                        h * HOUR_PX + e.clientY - e.currentTarget.getBoundingClientRect().top
                      draw(e, scrollRef.current, ({ dyPx }) =>
                        newEventBetween(d, from, from + dyPx)
                      )
                    }}
                    onDoubleClick={(e) => {
                      if (!onCreate) return
                      const offset = e.clientY - e.currentTarget.getBoundingClientRect().top
                      placeDraft(newEventAtOffset(d, h * HOUR_PX + offset))
                    }}
                  />
                ))}
                <div className="day-cards">
                  {cards.map(({ items: shown, group, box, place }) => {
                    const { entry, occ, key, override, topPx, heightPx } = shown[0]
                    if (shown.length > 1) {
                      return (
                        <FoldBlock
                          key={`fold-${key}`}
                          items={shown.map((it) => it.entry)}
                          box={box}
                          place={place}
                          selected={shown.some((it) => isSelected(it.entry))}
                          onOpen={(anchor) =>
                            setPop(
                              agendaPopAt(
                                anchor,
                                group.map((it) => it.entry),
                                dayLabel(d, t)
                              )
                            )
                          }
                        />
                      )
                    }
                    if (occ === null) {
                      return (
                        <MomentBlock
                          key={entry.id}
                          entry={entry}
                          box={box}
                          place={place}
                          selected={isSelected(entry)}
                          dragRefusal={onReschedule && (dragRefusalOf(entry, null) ?? undefined)}
                          onClick={() => handleEntryClick(entry)}
                        />
                      )
                    }
                    const refusal = dragRefusalOf(entry, occ)
                    return (
                      <EventBlock
                        key={`b-${key}`}
                        event={occ}
                        src={agendaSrc(entry) === 'hot' ? 'hot' : 'mail'}
                        topPx={topPx}
                        heightPx={heightPx}
                        place={place}
                        selected={isSelected(entry)}
                        conflictCount={conflicts.get(entry.id) ?? 0}
                        onClick={() => handleEntryClick(entry)}
                        timeOverride={override}
                        onReschedule={
                          onReschedule && refusal === null
                            ? (next) => onReschedule(occ, next)
                            : undefined
                        }
                        dragRefusal={onReschedule && (refusal ?? undefined)}
                        dropsRef={reduceMotion ? undefined : dropsRef}
                      />
                    )
                  })}
                </div>
                {draft && isSameDay(draft.range.start, d) && (
                  <DraftBlock
                    key={draft.id}
                    draft={draft}
                    dayMs={dayMs}
                    onClosed={() => discard(draft.id)}
                  />
                )}
                {isTodayLocal(d) && (
                  <div className="now-line" style={{ top: `${nowTopPx}px` }} aria-hidden />
                )}
              </div>
            )
          })}
        </div>
      </div>
      <AgendaPop
        pop={pop}
        occOf={occOf}
        isSelected={isSelected}
        onPick={handleEntryClick}
        onClose={() => setPop(null)}
      />
    </div>
  )
}

/** 还没建的一段：虚线框里写起止时刻，松手后旁边弹出小卡片。 */
function DraftBlock({
  draft,
  dayMs,
  onClosed
}: {
  draft: NewEventDraft
  dayMs: number
  onClosed: () => void
}): React.ReactElement {
  const { start, end } = draft.range
  const topPx = msToPx(start.getTime() - dayMs)
  const box = drawnBox(topPx, msToPx(end.getTime() - dayMs) - topPx)
  return (
    <div
      className="evt-draft"
      style={{
        top: `${box.topPx}px`,
        height: `${box.heightPx}px`,
        ...placeStyle({ col: 0, span: 1, cols: 1 })
      }}
    >
      <span>{clockRangeText(start, end)}</span>
      {!draft.drawing && (
        <QuickCreate range={draft.range} anchorStyle={DRAFT_ANCHOR} onClosed={onClosed} />
      )}
    </div>
  )
}
