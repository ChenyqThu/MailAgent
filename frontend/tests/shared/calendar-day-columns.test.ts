// 日、周视图一天里的卡片排布（lib/dayColumns）：任何两张卡片都不重叠。

import { describe, expect, test } from 'vitest'

import {
  CARD_MIN_HEIGHT_PX,
  columnCapacity,
  drawnBox,
  layoutDayColumns,
  placeStyle,
  type PlacedCard
} from '../../src/shared/components/calendar/lib/dayColumns'
import { minutesToPx } from '../../src/shared/components/calendar/lib/timeGrid'

const at = (h: number, m = 0): number => h * 60 + m

interface Item {
  id: string
  startMin: number
  minutes: number
}

/** minutes 为 0 = 只有时刻、没有时长（事项、Agent）。 */
const item = (id: string, startMin: number, minutes = 0): Item => ({ id, startMin, minutes })

const layout = (items: Item[], maxCols = Infinity): PlacedCard<Item>[] =>
  layoutDayColumns(
    items.map((it) => ({
      item: it,
      box: drawnBox(minutesToPx(it.startMin), minutesToPx(it.minutes))
    })),
    maxCols
  )

/** 把写进样式的 calc() 按日列宽算成 px：测的就是交给浏览器的那串样式。 */
function px(calc: string, dayWidth: number): number {
  const expr = calc.replace('calc', '').replaceAll('100%', String(dayWidth)).replaceAll('px', '')
  expect(expr).toMatch(/^[\d.()+\-*\s]+$/)
  return Number(new Function(`return ${expr}`)())
}

interface Rect {
  left: number
  right: number
  top: number
  bottom: number
}

function rectOf(card: PlacedCard<Item>, dayWidth: number): Rect {
  const style = placeStyle(card.place)
  const left = px(style.left, dayWidth)
  return {
    left,
    right: left + px(style.width, dayWidth),
    top: card.box.topPx,
    bottom: card.box.topPx + card.box.heightPx
  }
}

const intersects = (a: Rect, b: Rect): boolean =>
  a.left < b.right - 0.01 &&
  b.left < a.right - 0.01 &&
  a.top < b.bottom - 0.01 &&
  b.top < a.bottom - 0.01

function expectNoOverlap(cards: PlacedCard<Item>[], dayWidth: number): void {
  const rects = cards.map((c) => rectOf(c, dayWidth))
  for (let i = 0; i < rects.length; i++) {
    expect(rects[i].left).toBeGreaterThanOrEqual(3 - 0.01)
    expect(rects[i].right).toBeLessThanOrEqual(dayWidth - 3 + 0.01)
    expect(rects[i].top).toBeGreaterThanOrEqual(0)
    expect(rects[i].bottom).toBeLessThanOrEqual(24 * 48)
    for (let j = i + 1; j < rects.length; j++) {
      expect(
        intersects(rects[i], rects[j]),
        `${cards[i].items.map((x) => x.id)} 与 ${cards[j].items.map((x) => x.id)} 重叠`
      ).toBe(false)
    }
  }
}

const placeOf = (cards: PlacedCard<Item>[], id: string): PlacedCard<Item>['place'] =>
  cards.find((c) => c.items.length === 1 && c.items[0].id === id)!.place

describe('drawnBox — 画出来的位置和高度', () => {
  test('底边留 2px；短日程和时刻条目至少一行高', () => {
    expect(drawnBox(minutesToPx(at(10)), minutesToPx(60))).toEqual({ topPx: 480, heightPx: 46 })
    expect(drawnBox(minutesToPx(at(10)), minutesToPx(15)).heightPx).toBe(CARD_MIN_HEIGHT_PX)
    expect(drawnBox(minutesToPx(at(10)), 0).heightPx).toBe(CARD_MIN_HEIGHT_PX)
  })

  test('贴近午夜的整体上移，不画出当天', () => {
    const box = drawnBox(minutesToPx(at(23, 55)), 0)
    expect(box.topPx + box.heightPx).toBeLessThanOrEqual(24 * 48)
    expect(box.heightPx).toBe(CARD_MIN_HEIGHT_PX)
  })
})

describe('columnCapacity — 按日列宽算放得下几列', () => {
  test('每列不窄于 40px，最少两列', () => {
    expect(columnCapacity(180)).toBe(4)
    expect(columnCapacity(140)).toBe(3)
    expect(columnCapacity(68)).toBe(2)
    expect(columnCapacity(1000)).toBe(23)
  })

  test('还没量到宽度时不限', () => {
    expect(columnCapacity(null)).toBe(Infinity)
    expect(columnCapacity(0)).toBe(Infinity)
  })
})

describe('layoutDayColumns — 分列', () => {
  test('首尾相接的日程各占满整列', () => {
    const cards = layout([item('a', at(10), 30), item('b', at(10, 30), 30), item('c', at(11), 60)])
    expect(cards.map((c) => c.place)).toEqual(Array(3).fill({ col: 0, span: 1, cols: 1 }))
  })

  test('两两重叠：各占一列，等宽', () => {
    const cards = layout([item('a', at(10), 60), item('b', at(10, 30), 60)])
    expect(placeOf(cards, 'a')).toEqual({ col: 0, span: 1, cols: 2 })
    expect(placeOf(cards, 'b')).toEqual({ col: 1, span: 1, cols: 2 })
    expectNoOverlap(cards, 140)
  })

  test('链式重叠（A 碰 B、B 碰 C、A 不碰 C）归成一组，C 回到第一列', () => {
    const cards = layout([
      item('a', at(9), 60),
      item('b', at(9, 30), 90),
      item('c', at(10, 30), 60)
    ])
    expect(placeOf(cards, 'a')).toEqual({ col: 0, span: 1, cols: 2 })
    expect(placeOf(cards, 'b')).toEqual({ col: 1, span: 1, cols: 2 })
    expect(placeOf(cards, 'c')).toEqual({ col: 0, span: 1, cols: 2 })
    expect(cards[0].group.map((i) => i.id)).toEqual(['a', 'b', 'c'])
  })

  test('长日程旁边的多条短日程排在同一列；右边空着的向右占满', () => {
    const cards = layout([
      item('long', at(9), 480),
      item('s1', at(9), 30),
      item('s2', at(9), 30),
      item('s3', at(13), 30)
    ])
    expect(placeOf(cards, 'long')).toEqual({ col: 0, span: 1, cols: 3 })
    expect(placeOf(cards, 's1')).toEqual({ col: 1, span: 1, cols: 3 })
    expect(placeOf(cards, 's2')).toEqual({ col: 2, span: 1, cols: 3 })
    expect(placeOf(cards, 's3')).toEqual({ col: 1, span: 2, cols: 3 })
    expectNoOverlap(cards, 300)
  })

  test('同一时刻的多条事项和日程各占一列', () => {
    const cards = layout([
      item('m1', at(10, 30)),
      item('m2', at(10, 30)),
      item('meeting', at(10), 60)
    ])
    expect(new Set(cards.map((c) => c.place.col)).size).toBe(3)
    expectNoOverlap(cards, 300)
  })

  test('按画出来的高度算相交：15 分钟的会占一行，下一条错开成两列', () => {
    const cards = layout([item('short', at(10), 15), item('next', at(10, 15), 60)])
    expect(placeOf(cards, 'short')).toMatchObject({ cols: 2 })
    expect(placeOf(cards, 'next')).toMatchObject({ cols: 2 })
    expectNoOverlap(cards, 140)
  })

  test('贴近午夜的几条上移之后也不互相压', () => {
    const cards = layout([item('late', at(23), 60), item('m1', at(23, 50)), item('m2', at(23, 59))])
    expectNoOverlap(cards, 300)
  })
})

describe('layoutDayColumns — 列数超限', () => {
  const five = Array.from({ length: 5 }, (_, i) => item(`e${i}`, at(10), 60))

  test('前面几列照常，放不下的合成一张，附带整组条目', () => {
    const cards = layout(five, 3)
    expect(cards.map((c) => c.items.length)).toEqual([1, 1, 3])
    expect(cards[2].place).toEqual({ col: 2, span: 1, cols: 3 })
    expect(cards[2].group.map((i) => i.id)).toEqual(['e0', 'e1', 'e2', 'e3', 'e4'])
    expectNoOverlap(cards, 180)
  })

  test('最后一列里单独一条的照常画，不写「+1」', () => {
    const cards = layout(
      [
        item('long', at(9), 480),
        item('a', at(9), 30),
        item('b', at(9), 30),
        item('later', at(14), 30)
      ],
      2
    )
    const folded = cards.filter((c) => c.items.length > 1)
    expect(folded.map((c) => c.items.map((i) => i.id))).toEqual([['a', 'b']])
    expect(placeOf(cards, 'later')).toEqual({ col: 1, span: 1, cols: 2 })
    expectNoOverlap(cards, 140)
  })
})

describe('随机排布', () => {
  /** 固定种子，失败能重现。 */
  function mulberry32(seed: number): () => number {
    let a = seed
    return () => {
      a = (a + 0x6d2b79f5) | 0
      let t = Math.imul(a ^ (a >>> 15), 1 | a)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }

  test('任意两张卡片的矩形不相交，每条都有着落', () => {
    for (let seed = 1; seed <= 400; seed++) {
      const rand = mulberry32(seed)
      const count = 1 + Math.floor(rand() * 24)
      const items = Array.from({ length: count }, (_, i) => {
        const startMin = Math.floor(rand() * 1440)
        const minutes = rand() < 0.35 ? 0 : Math.floor(rand() * rand() * 600)
        return item(`s${seed}-${i}`, startMin, Math.min(minutes, 1440 - startMin))
      })
      for (const dayWidth of [60, 68, 140, 420, 1000]) {
        const cards = layout(items, columnCapacity(dayWidth))
        expectNoOverlap(cards, dayWidth)
        expect(cards.flatMap((c) => c.items.map((i) => i.id)).sort()).toEqual(
          items.map((i) => i.id).sort()
        )
      }
    }
  })
})
