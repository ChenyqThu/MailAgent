// task 08-27 P3 — 月视图「每周一行」布局纯函数单测 (lib/monthGrid, node 环境,
// 零 hooks import 链, 对齐 calendar-filter.test.ts 惯例)。
// 覆盖: 周行分组 / 色带跨列与跨周裁剪 / lane 堆叠 / 色带下面还剩几行 / 放不下时收起哪些 /
// 三源开关过滤 / 选中判定 ISO 容差。

import { describe, expect, test } from 'vitest'

import {
  entryDayRange,
  filterAgendaBySources,
  isAgendaEntrySelected,
  layoutMonthWeeks,
  MONTH_WEEK_COUNT
} from '../../src/shared/components/calendar/lib/monthGrid'
import type { AgendaEntry } from '../../src/shared/api/types'

/** 网格原点: 2026-06-01 本地 00:00 (测试只依赖它是"第 0 天", 不依赖星期几)。 */
const GRID_START = new Date(2026, 5, 1)

/** 第 n 天 h 点的本地时间 ISO。 */
function iso(day: number, hour = 0): string {
  return new Date(2026, 5, 1 + day, hour).toISOString()
}

/** 第 n 天的全天日程起止写法 (UTC 零点)。 */
function utcDay(day: number): string {
  return new Date(Date.UTC(2026, 5, 1 + day)).toISOString()
}

let seq = 0
function mk(over: Partial<AgendaEntry>): AgendaEntry {
  seq += 1
  return {
    id: `e-${seq}`,
    source: 'mail',
    hot: false,
    title: `事件 ${seq}`,
    startIso: iso(0, 9),
    endIso: iso(0, 10),
    allDay: false,
    multiDay: false,
    ...over
  }
}

describe('layoutMonthWeeks — 周行分组', () => {
  test('默认 6 周 × 7 天, 日期连续', () => {
    const weeks = layoutMonthWeeks([], GRID_START)
    expect(weeks).toHaveLength(MONTH_WEEK_COUNT)
    for (let w = 0; w < weeks.length; w++) {
      expect(weeks[w].days).toHaveLength(7)
      for (let i = 0; i < 7; i++) {
        const expected = new Date(2026, 5, 1 + w * 7 + i)
        expect(weeks[w].days[i].date.getTime()).toBe(expected.getTime())
      }
    }
  })

  test('单日条目落进所属周所属日', () => {
    const e0 = mk({ startIso: iso(0, 9), endIso: iso(0, 10) })
    const e8 = mk({ startIso: iso(8, 14), endIso: iso(8, 15) })
    const weeks = layoutMonthWeeks([e0, e8], GRID_START)
    expect(weeks[0].days[0].items.map((e) => e.id)).toEqual([e0.id])
    expect(weeks[1].days[1].items.map((e) => e.id)).toEqual([e8.id])
    // 其余格为空
    expect(weeks[0].days[1].items).toHaveLength(0)
  })

  test('日内排序: 全天在前, 其余按开始时间升序', () => {
    const late = mk({ startIso: iso(0, 15), endIso: iso(0, 16) })
    const early = mk({ startIso: iso(0, 8), endIso: iso(0, 9) })
    const allday = mk({ startIso: utcDay(0), endIso: utcDay(1), allDay: true })
    const weeks = layoutMonthWeeks([late, early, allday], GRID_START)
    expect(weeks[0].days[0].items.map((e) => e.id)).toEqual([allday.id, early.id, late.id])
  })
})

describe('layoutMonthWeeks — 跨天色带', () => {
  test('周内 3 天色带: startCol/span 与数据一致, 盖住的几天单日条目从第 2 行起', () => {
    const band = mk({ startIso: iso(2, 9), endIso: iso(4, 17), multiDay: true })
    const weeks = layoutMonthWeeks([band], GRID_START)
    expect(weeks[0].bands).toHaveLength(1)
    expect(weeks[0].bands[0]).toMatchObject({ startCol: 2, span: 3, lane: 0 })
    expect(weeks[0].days.map((d) => d.bandRows)).toEqual([0, 0, 1, 1, 1, 0, 0])
    expect(weeks[0].days[3].items).toEqual([band])
    expect(weeks[1].bands).toHaveLength(0)
    expect(weeks[1].days.every((d) => d.bandRows === 0 && d.moreCount === 0)).toBe(true)
  })

  test('跨周色带: 两周各出一条, 端点被周边界裁剪', () => {
    // 第 5 天 → 第 9 天 (跨第 0/1 周边界)
    const band = mk({ startIso: iso(5, 9), endIso: iso(9, 17), multiDay: true })
    const weeks = layoutMonthWeeks([band], GRID_START)
    expect(weeks[0].bands[0]).toMatchObject({ startCol: 5, span: 2 })
    expect(weeks[1].bands[0]).toMatchObject({ startCol: 0, span: 3 })
    expect(weeks[2].bands).toHaveLength(0)
  })

  test('重叠色带分 lane 堆叠, 每天只让出盖住自己的行数', () => {
    const a = mk({ startIso: iso(0, 9), endIso: iso(3, 17), multiDay: true })
    const b = mk({ startIso: iso(2, 9), endIso: iso(5, 17), multiDay: true })
    const weeks = layoutMonthWeeks([a, b], GRID_START)
    const lanes = weeks[0].bands.map((x) => x.lane).sort()
    expect(lanes).toEqual([0, 1])
    expect(weeks[0].days.map((d) => d.bandRows)).toEqual([1, 1, 2, 2, 2, 2, 0])
  })

  test('不重叠色带复用同一 lane', () => {
    const a = mk({ startIso: iso(0, 9), endIso: iso(1, 17), multiDay: true })
    const b = mk({ startIso: iso(3, 9), endIso: iso(4, 17), multiDay: true })
    const weeks = layoutMonthWeeks([a, b], GRID_START)
    expect(weeks[0].bands.map((x) => x.lane)).toEqual([0, 0])
  })

  test('单日全天条目也是色带, 只占当天一列', () => {
    const allday = mk({ startIso: utcDay(3), endIso: utcDay(4), allDay: true })
    const weeks = layoutMonthWeeks([allday], GRID_START)
    expect(weeks[0].bands[0]).toMatchObject({ entry: allday, startCol: 3, span: 1, lane: 0 })
    expect(weeks[0].days[3].visible).toEqual([])
  })

  test('all-day 次日 00:00 结束不占用结束日', () => {
    // 全天两日事件: 第 10 天 00:00 → 第 12 天 00:00 (end exclusive) = 覆盖第 10-11 天
    const band = mk({ startIso: utcDay(10), endIso: utcDay(12), allDay: true, multiDay: true })
    const { firstDay, lastDay } = entryDayRange(band)
    expect(firstDay.getDate()).toBe(11) // 6 月 11 日 = 第 10 天
    expect(lastDay.getDate()).toBe(12)
    const weeks = layoutMonthWeeks([band], GRID_START)
    expect(weeks[1].bands[0]).toMatchObject({ startCol: 3, span: 2 })
  })
})

describe('layoutMonthWeeks — 放不下的写「还有 N 项」', () => {
  const singlesOn = (day: number, count: number): AgendaEntry[] =>
    Array.from({ length: count }, (_, h) =>
      mk({ startIso: iso(day, 9 + h), endIso: iso(day, 10 + h) })
    )
  const bandOn = (from: number, to: number): AgendaEntry =>
    mk({ startIso: iso(from, 9), endIso: iso(to, 17), multiDay: true })

  test('正好放满就全画出来, 多一条才让出最后一行', () => {
    const band = bandOn(0, 2)
    const day = (count: number) =>
      layoutMonthWeeks([band, ...singlesOn(1, count)], GRID_START, 1, 4)[0].days[1]
    expect(day(3)).toMatchObject({ bandRows: 1, moreCount: 0 })
    expect(day(3).visible).toHaveLength(3)
    expect(day(4)).toMatchObject({ bandRows: 1, moreCount: 2 })
    expect(day(4).visible).toHaveLength(2)
    expect(day(4).items).toHaveLength(5)
  })

  test('格子能放几行由调用方给', () => {
    const cells = [2, 3, 6].map(
      (rows) => layoutMonthWeeks(singlesOn(0, 6), GRID_START, 1, rows)[0].days[0]
    )
    expect(cells.map((c) => [c.visible.length, c.moreCount])).toEqual([
      [1, 5],
      [2, 4],
      [6, 0]
    ])
  })

  test('色带也放不下: 盖住的每一天都计数, 浮层里仍列全', () => {
    const bands = Array.from({ length: 4 }, () => bandOn(1, 2))
    const [week] = layoutMonthWeeks([...bands, ...singlesOn(4, 1)], GRID_START, 1, 3)
    expect(week.bands).toHaveLength(2)
    expect(week.days.map((d) => d.moreCount)).toEqual([0, 2, 2, 0, 0, 0, 0])
    expect(week.days[1].items).toHaveLength(4)
    expect(week.days[4].visible).toHaveLength(1)
  })

  test('没有条目丢失: 画出来的加上「还有 N 项」等于当天全部', () => {
    const entries = [
      bandOn(0, 3),
      bandOn(2, 5),
      bandOn(2, 2),
      ...singlesOn(2, 3),
      ...singlesOn(5, 5)
    ]
    for (const rows of [1, 2, 3, 4, 5, 9]) {
      const [week] = layoutMonthWeeks(entries, GRID_START, 1, rows)
      week.days.forEach((d, col) => {
        const shown = week.bands.filter((b) => b.startCol <= col && col < b.startCol + b.span)
        expect(shown.length + d.visible.length + d.moreCount).toBe(d.items.length)
        expect(d.bandRows + d.visible.length + (d.moreCount > 0 ? 1 : 0)).toBeLessThanOrEqual(rows)
      })
    }
  })
})

describe('filterAgendaBySources — 三源开关', () => {
  const entries = [
    mk({ source: 'mail' }),
    mk({ source: 'matter' }),
    mk({ source: 'agent' }),
    mk({ source: 'mail', hot: true })
  ]

  test('undefined = 全开', () => {
    expect(filterAgendaBySources(entries, undefined)).toHaveLength(4)
  })

  test('关掉 matter → 只剩 mail + agent (hot 归邮箱组随 mail 开关)', () => {
    const out = filterAgendaBySources(entries, { mail: true, matter: false, agent: true })
    expect(out.map((e) => e.source)).toEqual(['mail', 'agent', 'mail'])
  })

  test('关掉 mail → hot 条目一并消失', () => {
    const out = filterAgendaBySources(entries, { mail: false, matter: true, agent: true })
    expect(out.map((e) => e.source)).toEqual(['matter', 'agent'])
  })
})

describe('isAgendaEntrySelected — 选中判定', () => {
  test('id + 开始时间双匹配; ISO 书写差异 (Z vs +00:00) 容忍', () => {
    const entry = mk({ eventId: 42, startIso: '2026-06-03T09:00:00Z' })
    expect(isAgendaEntrySelected(entry, '42-2026-06-03T09:00:00Z')).toBe(true)
    expect(isAgendaEntrySelected(entry, '42-2026-06-03T09:00:00+00:00')).toBe(true)
    expect(isAgendaEntrySelected(entry, '42-2026-06-03T10:00:00Z')).toBe(false)
    expect(isAgendaEntrySelected(entry, '41-2026-06-03T09:00:00Z')).toBe(false)
    expect(isAgendaEntrySelected(entry, null)).toBe(false)
  })

  test('非 mail 源恒不选中 (j/k 巡航序列只有邮箱事件)', () => {
    const entry = mk({ source: 'matter', eventId: 42, startIso: '2026-06-03T09:00:00Z' })
    expect(isAgendaEntrySelected(entry, '42-2026-06-03T09:00:00Z')).toBe(false)
  })
})
