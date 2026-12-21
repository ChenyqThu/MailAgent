// 时间线的行位置计算。行高固定，所以上万行也不用量 DOM：由每月条数就能算出任意一行、任意
// 一个月在列表里的位置，未加载的行先占位。

import type { SearchMonth } from '@shared/api/types/search'

export const ROW_HEIGHT = 36
export const THREAD_ROW_HEIGHT = 32
const MONTH_HEADING_HEIGHT = 36
/** 没有月份标题的列表（联系人）顶上留的空。 */
const PLAIN_HEADING_HEIGHT = 8

export interface TimelineBlock {
  /** 联系人列表没有月份。 */
  month: string | null
  /** 第一行在整条时间线里的序号。 */
  start: number
  count: number
  top: number
  heading: number
  height: number
}

/** 展开的会话额外占的高度，按行序号。 */
export type ExtraHeights = ReadonlyMap<number, number>

function extraBefore(extra: ExtraHeights, from: number, to: number): number {
  let sum = 0
  for (const [index, height] of extra) if (index >= from && index < to) sum += height
  return sum
}

export function timelineBlocks(
  months: readonly SearchMonth[],
  total: number,
  extra: ExtraHeights
): TimelineBlock[] {
  const rows = months.length > 0 ? months : total > 0 ? [{ month: null, count: total }] : []
  const blocks: TimelineBlock[] = []
  let start = 0
  let top = 0
  for (const { month, count } of rows) {
    const heading = month === null ? PLAIN_HEADING_HEIGHT : MONTH_HEADING_HEIGHT
    const height = heading + count * ROW_HEIGHT + extraBefore(extra, start, start + count)
    blocks.push({ month, start, count, top, heading, height })
    start += count
    top += height
  }
  return blocks
}

export function blockOf(
  blocks: readonly TimelineBlock[],
  index: number
): TimelineBlock | undefined {
  return blocks.find((b) => index >= b.start && index < b.start + b.count)
}

/** 第 index 行的上边缘，相对时间线顶部。index 可以等于本月末行加一。 */
export function rowTop(block: TimelineBlock, index: number, extra: ExtraHeights): number {
  return (
    block.top +
    block.heading +
    (index - block.start) * ROW_HEIGHT +
    extraBefore(extra, block.start, index)
  )
}

/** 本月里落在 [top, bottom) 内的行，左闭右开；整月都在外面时返回空区间。 */
export function visibleRows(
  block: TimelineBlock,
  extra: ExtraHeights,
  top: number,
  bottom: number
): { from: number; to: number } {
  const end = block.start + block.count
  if (block.top + block.height <= top || block.top >= bottom) {
    return { from: block.start, to: block.start }
  }
  /** 第一条上边缘不小于 y 的行。 */
  const firstAtOrAfter = (y: number): number => {
    let lo = block.start
    let hi = end
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (rowTop(block, mid, extra) < y) lo = mid + 1
      else hi = mid
    }
    return lo
  }
  return { from: Math.max(block.start, firstAtOrAfter(top) - 1), to: firstAtOrAfter(bottom) }
}

/** 滚到 y 时顶上显示的是哪个月。 */
export function monthAt(blocks: readonly TimelineBlock[], y: number): string | null {
  let found: string | null = null
  for (const block of blocks) {
    if (block.top > y) break
    found = block.month
  }
  return found
}

// ── 右侧的月份刻度 ────────────────────────────────

/** 月份数超过这个就按季度显示。 */
const MAX_RAIL_MONTHS = 36

export interface RailTick {
  key: string
  year: number
  /** 1 到 12；按季度显示时是 1 到 4。 */
  unit: number
  quarterly: boolean
  count: number
  /** 点下去跳到的月份；这段时间没有结果时为 null。 */
  target: string | null
  months: readonly string[]
}

function monthKey(serial: number): string {
  return `${Math.floor(serial / 12)}-${String((serial % 12) + 1).padStart(2, '0')}`
}

function serialOf(month: string): number {
  return Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1
}

/**
 * 从本月到最早一条，没有结果的月份也占位，间距才能代表时间。和列表同向：`sort:oldest` 时
 * 从旧到新。
 */
export function railTicks(months: readonly SearchMonth[], currentMonth: string): RailTick[] {
  if (months.length === 0) return []
  const counts = new Map(months.map((m) => [m.month, m.count]))
  const serials = months.map((m) => serialOf(m.month))
  const oldest = Math.min(...serials)
  const newest = Math.max(serialOf(currentMonth), ...serials)
  const quarterly = newest - oldest + 1 > MAX_RAIL_MONTHS
  const size = quarterly ? 3 : 1
  const ascending = serials[0] < serials[serials.length - 1]
  const ticks: RailTick[] = []
  for (let at = Math.floor(newest / size); at >= Math.floor(oldest / size); at--) {
    const keys = Array.from({ length: size }, (_, i) => monthKey(at * size + i))
    if (!ascending) keys.reverse()
    ticks.push({
      key: keys[0],
      year: Math.floor((at * size) / 12),
      unit: (at % (12 / size)) + 1,
      quarterly,
      count: keys.reduce((sum, key) => sum + (counts.get(key) ?? 0), 0),
      target: keys.find((key) => counts.has(key)) ?? null,
      months: keys
    })
  }
  return ascending ? ticks.reverse() : ticks
}
