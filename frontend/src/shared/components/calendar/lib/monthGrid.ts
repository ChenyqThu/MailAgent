// task 08-27 P3 —— 月视图「每周一行」布局纯函数 (design §七 / r2 calmon)。
//
// 为什么不是一整块 42 格 grid: 跨天色带要在**行内**绝对定位横跨若干列, 整块
// grid 做不到干净的跨列。每周一行后, 行内先渲染色带 (top 按 lane 序号叠), 单日
// 条目排在当天的色带下面。一格放得下几行由视图量好高度传进来, 放不下的写「还有 N 项」。
//
// 纯函数 + 零 hooks import 链 (对齐 calendar-filter.ts 惯例), node 环境直接单测。
// 时间语义: 一律"日历日", 条目落在哪几天由 eventDays 决定 (全天取存储的日期,
// 其余取本地日期; 结束恰在 00:00 的不占用结束日)。

import type { AgendaEntry, AgendaSource } from '@shared/api/types'

import { agendaOrigin } from './agenda-origin'
import { eventDay, eventDays, eventStartMs } from './eventDays'
import { ymd } from './format'

/** 还没量到格子高度时, 每格按这么多行排。 */
export const MONTH_DEFAULT_ROWS = 4
/** 月网格固定 6 周 42 天 (与 keyNavWindow 的 month 窗口 / agenda 查询窗口对齐)。 */
export const MONTH_WEEK_COUNT = 6
/** 防脏数据 (end 远超 start) 撑爆展开的安全上限 (天)。 */
const MAX_SPAN_DAYS = 60

/** 三源开关判据 (client-side 过滤, 不进 queryKey)。undefined = 全开。 */
export function filterAgendaBySources(
  entries: AgendaEntry[],
  sources?: Readonly<Record<AgendaSource, boolean>>
): AgendaEntry[] {
  if (!sources) return entries
  return entries.filter((e) => sources[e.source])
}

/** 本地日历日 (00:00)。 */
export function localDay(ms: number): Date {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate())
}

/** 本地日历算术加天 (setDate 溢出进位, DST 安全)。 */
export function addLocalDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
}

/** 两个本地 00:00 Date 的日历天差 (round 而非 floor — 跨 DST 的 23/25h 仍取整数天)。 */
export function diffLocalDays(later: Date, earlier: Date): number {
  return Math.round((later.getTime() - earlier.getTime()) / 86_400_000)
}

/** entry 覆盖的日区间 [firstDay, lastDay] (含端点), 超长的截到 MAX_SPAN_DAYS。 */
export function entryDayRange(entry: AgendaEntry): { firstDay: Date; lastDay: Date } {
  const { firstDay, lastDay } = eventDays(entry.startIso, entry.endIso, entry.allDay)
  const overlong = diffLocalDays(lastDay, firstDay) > MAX_SPAN_DAYS
  return { firstDay, lastDay: overlong ? addLocalDays(firstDay, MAX_SPAN_DAYS) : lastDay }
}

/** 色带贪心 lane 分配 (月视图周行与日/周视图置顶条区共用)。
 *  先排序 (startCol 升序 → span 降序 → 开始时间升序) 再放进首个不重叠的 lane。 */
export interface BandPlacement {
  entry: AgendaEntry
  /** 区内起始列 (0-based)。 */
  startCol: number
  /** 跨列数 ≥1。 */
  span: number
}

export function assignBandLanes(placements: BandPlacement[]): {
  bands: (BandPlacement & { lane: number })[]
  laneCount: number
} {
  const sorted = [...placements].sort((a, b) => {
    if (a.startCol !== b.startCol) return a.startCol - b.startCol
    if (a.span !== b.span) return b.span - a.span
    return (
      eventStartMs(a.entry.startIso, a.entry.allDay) -
      eventStartMs(b.entry.startIso, b.entry.allDay)
    )
  })
  const laneEnds: number[] = [] // 每 lane 当前占到的 endCol
  const bands = sorted.map((b) => {
    let lane = laneEnds.findIndex((end) => end < b.startCol)
    if (lane === -1) {
      lane = laneEnds.length
      laneEnds.push(b.startCol + b.span - 1)
    } else {
      laneEnds[lane] = b.startCol + b.span - 1
    }
    return { ...b, lane }
  })
  return { bands, laneCount: laneEnds.length }
}

export interface MonthWeekBand {
  entry: AgendaEntry
  /** 周内起始列 0-6。 */
  startCol: number
  /** 跨列数 ≥1。 */
  span: number
  /** 垂直堆叠序号, 同时是它在格子里占第几行。 */
  lane: number
}

export interface MonthDayCell {
  date: Date
  /** YYYY-MM-DD 本地键。 */
  key: string
  /** 当天全部条目: 色带在前, 其余按开始时间。 */
  items: AgendaEntry[]
  /** 格子里画出来的单日条目。 */
  visible: AgendaEntry[]
  /** 单日条目从第几行开始 (前面的行留给色带)。 */
  bandRows: number
  /** 没画出来的条数, 含收起的色带 ("还有 N 项")。 */
  moreCount: number
}

export interface MonthWeekLayout {
  /** 周首日 (本地 00:00)。 */
  start: Date
  days: MonthDayCell[]
  /** 画出来的色带; 放不下的不在里面, 计入所盖每一天的 moreCount。 */
  bands: MonthWeekBand[]
}

const byStart = (a: AgendaEntry, b: AgendaEntry): number =>
  Date.parse(a.startIso) - Date.parse(b.startIso)

const covers = (band: MonthWeekBand, col: number): boolean =>
  band.startCol <= col && col < band.startCol + band.span

/** 哪些色带画得出来: 有条目放不下的那天, 最后一行要让给「还有 N 项」, 盖到这天、又正好落在
 *  最后一行的色带就得收起; 收起后它盖着的别的天也变成放不下, 所以要算到不再变为止。 */
function visibleBands(bands: MonthWeekBand[], singles: number[], rows: number): MonthWeekBand[] {
  let shown = bands.filter((b) => b.lane < rows)
  for (;;) {
    const crowded = singles.map((count, col) => {
      const lanes = bands.filter((b) => covers(b, col))
      const used = Math.max(0, ...lanes.map((b) => b.lane + 1))
      return used + count > rows || lanes.some((b) => !shown.includes(b))
    })
    const next = shown.filter(
      (b) => b.lane < rows - 1 || !crowded.some((full, col) => full && covers(b, col))
    )
    if (next.length === shown.length) return shown
    shown = next
  }
}

/** 每周一行布局: gridStart (周一 00:00) 起 weekCount 周, 每格最多 rows 行。
 *  全天和跨天条目 → 各覆盖周的色带 (跨周各出一条, 端点被周边界裁剪);
 *  其余 → 起始日的格内条目, 排在当天色带下面; 放不下的计入 moreCount。 */
export function layoutMonthWeeks(
  entries: AgendaEntry[],
  gridStart: Date,
  weekCount: number = MONTH_WEEK_COUNT,
  rows: number = MONTH_DEFAULT_ROWS
): MonthWeekLayout[] {
  const singlesByDay = new Map<string, AgendaEntry[]>()
  const banded: { entry: AgendaEntry; firstDay: Date; lastDay: Date }[] = []
  for (const entry of entries) {
    if (entry.multiDay || entry.allDay) {
      banded.push({ entry, ...entryDayRange(entry) })
    } else {
      const key = ymd(eventDay(Date.parse(entry.startIso), entry.allDay))
      const arr = singlesByDay.get(key) ?? []
      arr.push(entry)
      singlesByDay.set(key, arr)
    }
  }

  return Array.from({ length: weekCount }, (_, w) => {
    const weekStart = addLocalDays(gridStart, w * 7)
    const weekEndIncl = addLocalDays(weekStart, 6)

    // 与本周相交的条目 → 色带 (列区间裁剪到 [0,6]), 贪心 lane 分配。
    const { bands } = assignBandLanes(
      banded
        .filter(
          (m) =>
            m.firstDay.getTime() <= weekEndIncl.getTime() &&
            m.lastDay.getTime() >= weekStart.getTime()
        )
        .map((m) => {
          const startCol = Math.max(0, diffLocalDays(m.firstDay, weekStart))
          const endCol = Math.min(6, diffLocalDays(m.lastDay, weekStart))
          return { entry: m.entry, startCol, span: endCol - startCol + 1 }
        })
    )
    const dates = Array.from({ length: 7 }, (_, i) => addLocalDays(weekStart, i))
    const singles = dates.map((d) => [...(singlesByDay.get(ymd(d)) ?? [])].sort(byStart))
    const shown = visibleBands(
      bands,
      singles.map((s) => s.length),
      rows
    )
    const days = dates.map((date, col): MonthDayCell => {
      const own = bands.filter((b) => covers(b, col))
      const shownOwn = shown.filter((b) => covers(b, col))
      const bandRows = Math.max(0, ...shownOwn.map((b) => b.lane + 1))
      const free = rows - bandRows
      const allFit = shownOwn.length === own.length && singles[col].length <= free
      const visible = singles[col].slice(0, allFit ? free : Math.max(0, free - 1))
      const items = [...own.sort((a, b) => a.lane - b.lane).map((b) => b.entry), ...singles[col]]
      return {
        date,
        key: ymd(date),
        items,
        visible,
        bandRows,
        moreCount: items.length - shownOwn.length - visible.length
      }
    })
    return { start: weekStart, days, bands: shown }
  })
}

/** 选中判定: Layout 传的 selectedKey = `${occurrence.id}-${occurrence_start_iso}`
 *  (lib/key-nav occurrenceKey)。仅 mail 条目参与 (j/k 巡航序列只有邮箱事件);
 *  时间比较走 Date.parse 容忍 ISO 书写差异 ('Z' vs '+00:00')。 */
export function isAgendaEntrySelected(entry: AgendaEntry, selectedKey: string | null): boolean {
  if (!selectedKey || entry.source !== 'mail' || entry.eventId == null) return false
  const prefix = `${entry.eventId}-`
  if (!selectedKey.startsWith(prefix)) return false
  const iso = selectedKey.slice(prefix.length)
  return Date.parse(iso) === Date.parse(agendaOrigin(entry).startIso)
}
