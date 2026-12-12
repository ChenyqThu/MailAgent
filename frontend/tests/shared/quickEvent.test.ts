// ⌘K 里「新建日程 明天 15:00 评审」这类一句话：拆出日期、时刻和标题，只用来预填表单。
// 认不出的部分留在标题里，由用户在表单里改，不猜。

import { describe, expect, test } from 'vitest'

import { parseQuickEvent } from '../../src/shared/components/calendar/lib/quickEvent'

// 2026-12-09 是周三，上午 10 点。
const NOW = new Date(2026, 11, 9, 10)
const at = (m: number, d: number, h: number, min = 0): Date => new Date(2026, m - 1, d, h, min)

describe('parseQuickEvent', () => {
  test('要以「新建日程」或 new event 开头；只有这几个字时不出现', () => {
    expect(parseQuickEvent('明天 15:00 评审', NOW)).toBeNull()
    expect(parseQuickEvent('新建日程', NOW)).toBeNull()
    expect(parseQuickEvent('新建日程 ', NOW)).toBeNull()
  })

  test.each([
    ['新建日程 明天 15:00 评审', at(12, 10, 15), '评审'],
    ['新建日程 后天下午3点 和张三 评审', at(12, 11, 15), '和张三 评审'],
    ['新建日程 周五 上午10点半 周会', at(12, 11, 10, 30), '周会'],
    ['新建日程 下周一 9:15 站会', at(12, 14, 9, 15), '站会'],
    ['新建日程 12月20日 晚上8点 聚餐', at(12, 20, 20), '聚餐'],
    ['新建日程 今天 14:30', at(12, 9, 14, 30), ''],
    ['new event tomorrow 3pm design review', at(12, 10, 15), 'design review'],
    ['New event fri 10:30am sync', at(12, 11, 10, 30), 'sync'],
    ['new event next mon 9am standup', at(12, 14, 9), 'standup'],
    ['new event 12/20 kickoff', at(12, 20, 9), 'kickoff']
  ])('%s', (input, start, summary) => {
    const r = parseQuickEvent(input, NOW)!
    expect(r.start).toEqual(start)
    expect(r.summary).toBe(summary)
  })

  test('只写了时刻：今天；这个时刻已经过了就是明天', () => {
    expect(parseQuickEvent('新建日程 16:00 复盘', NOW)!.start).toEqual(at(12, 9, 16))
    expect(parseQuickEvent('新建日程 9:00 复盘', NOW)!.start).toEqual(at(12, 10, 9))
  })

  test('没写日期和时刻：只带标题，时间用表单的默认值', () => {
    const r = parseQuickEvent('新建日程 季度复盘', NOW)!
    expect(r.start).toBeUndefined()
    expect(r.summary).toBe('季度复盘')
  })

  test('像星期缩写的单词不算日期', () => {
    const r = parseQuickEvent('new event monthly review', NOW)!
    expect(r.start).toBeUndefined()
    expect(r.summary).toBe('monthly review')
  })

  test('写了邮箱就放进与会者', () => {
    const r = parseQuickEvent('新建日程 明天 10:00 和 li@example.test 对齐', NOW)!
    expect(r.attendees).toEqual([{ email: 'li@example.test' }])
    expect(r.summary).toBe('对齐')
  })
})
