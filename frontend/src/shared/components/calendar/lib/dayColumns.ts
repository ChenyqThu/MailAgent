// 日、周视图里一天的卡片怎么排：邮箱日程、事项、Agent 一起分列，任何两张都不重叠。
//
// 相交按画出来的高度算（最矮一行），不按时长算：15 分钟的会和没有时长的事项都要占一行。
// 纯函数，不碰 DOM；放得下几列由视图量好列宽后传进来。

import { HOUR_PX } from './timeGrid'

const DAY_PX = 24 * HOUR_PX
/** 一行字加上下内边距。 */
export const CARD_MIN_HEIGHT_PX = 20
/** 卡片之间上下、左右留的空。 */
const ROW_GAP_PX = 2
const COLUMN_GAP_PX = 3
/** 卡片离日列左右边的距离。 */
const EDGE_PX = 3
const MIN_COLUMN_PX = 40
/** 分钟换算成 px 会有浮点误差，首尾相接的两场不能因此算成相交。 */
const EPSILON_PX = 0.01

export interface CardBox {
  topPx: number
  heightPx: number
}

/** 横向位置：从第几列起、占几列、这一组共几列。 */
export interface CardPlace {
  col: number
  span: number
  cols: number
}

export interface PlacedCard<T> {
  /** 这张卡片代表的条目；多于一条时画成「+N」。 */
  items: T[]
  /** 和它相交的这一组全部条目，按时间排。 */
  group: T[]
  box: CardBox
  place: CardPlace
}

/** 按时刻算出的位置和高度 → 画出来的：底边留出间隙，至少一行高，贴着午夜的整体上移。 */
export function drawnBox(topPx: number, heightPx: number): CardBox {
  const height = Math.min(Math.max(heightPx - ROW_GAP_PX, CARD_MIN_HEIGHT_PX), DAY_PX - ROW_GAP_PX)
  return {
    topPx: Math.min(Math.max(topPx, 0), DAY_PX - ROW_GAP_PX - height),
    heightPx: height
  }
}

/** 日列这么宽时并排最多几列。至少两列：只剩一列时相交的会全缩成一个数字，一个标题都看不到。
 *  还没量到宽度时不限。 */
export function columnCapacity(dayWidthPx: number | null): number {
  if (!dayWidthPx) return Infinity
  const usable = dayWidthPx - 2 * EDGE_PX + COLUMN_GAP_PX
  return Math.max(2, Math.floor(usable / (MIN_COLUMN_PX + COLUMN_GAP_PX)))
}

/** 列位置 → CSS。 */
export function placeStyle({ col, span, cols }: CardPlace): { left: string; width: string } {
  const usable = `(100% - ${2 * EDGE_PX - COLUMN_GAP_PX}px)`
  return {
    left: `calc(${EDGE_PX}px + ${usable} * ${col / cols})`,
    width: `calc(${usable} * ${span / cols} - ${COLUMN_GAP_PX}px)`
  }
}

interface Boxed<T> {
  item: T
  box: CardBox
  col: number
}

const slotEnd = (box: CardBox): number => box.topPx + box.heightPx + ROW_GAP_PX - EPSILON_PX
const collide = (a: CardBox, b: CardBox): boolean => a.topPx < slotEnd(b) && b.topPx < slotEnd(a)

/** 按先后把相交的（含链式相交）归成一组。输入须按 topPx 升序。 */
function clusters<T>(sorted: Boxed<T>[]): Boxed<T>[][] {
  const out: Boxed<T>[][] = []
  let end = -Infinity
  for (const it of sorted) {
    if (it.box.topPx >= end) out.push([it])
    else out[out.length - 1].push(it)
    end = Math.max(end, slotEnd(it.box))
  }
  return out
}

export function layoutDayColumns<T>(
  items: readonly { item: T; box: CardBox }[],
  maxCols: number
): PlacedCard<T>[] {
  const sorted = items
    .map((it): Boxed<T> => ({ ...it, col: 0 }))
    .sort((a, b) => a.box.topPx - b.box.topPx || b.box.heightPx - a.box.heightPx)

  return clusters(sorted).flatMap((cluster) => {
    const colEnds: number[] = []
    for (const it of cluster) {
      const free = colEnds.findIndex((end) => end <= it.box.topPx)
      it.col = free === -1 ? colEnds.length : free
      colEnds[it.col] = slotEnd(it.box)
    }
    const cols = Math.min(colEnds.length, maxCols)
    const last = cols - 1
    const group = cluster.map((it) => it.item)

    // 列不够时，最后一列和放不下的那些按上下相交再归并：只剩一条的照常画，多条的合成一张。
    const overflow = colEnds.length > maxCols
    const single = overflow ? cluster.filter((it) => it.col < last) : cluster
    const merged = overflow ? clusters(cluster.filter((it) => it.col >= last)) : []
    const cards = [
      ...single.map((it) => ({ items: [it.item], box: it.box, col: it.col })),
      ...merged.map((part) => {
        const topPx = part[0].box.topPx
        const bottomPx = Math.max(...part.map((it) => it.box.topPx + it.box.heightPx))
        return {
          items: part.map((it) => it.item),
          box: { topPx, heightPx: bottomPx - topPx },
          col: last
        }
      })
    ]

    return cards
      .map((card) => {
        let end = card.col + 1
        while (end < cols && !cards.some((o) => o.col === end && collide(o.box, card.box))) end += 1
        return {
          items: card.items,
          group,
          box: card.box,
          place: { col: card.col, span: end - card.col, cols }
        }
      })
      .sort((a, b) => a.box.topPx - b.box.topPx || a.place.col - b.place.col)
  })
}
