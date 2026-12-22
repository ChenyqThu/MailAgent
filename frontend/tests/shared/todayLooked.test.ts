// 今日页开头「看了多少」的句子：起点怎么说、为 0 的部分不写、没有新消息时换一句。

import { describe, expect, test } from 'vitest'

import { lookedLine, lookedSentence } from '../../src/shared/components/today/todayLooked'
import i18n from '../../src/shared/i18n'

const zh = i18n.getFixedT('zh-CN')
/** 2026-12-22 是周二 */
const TODAY = new Date(2026, 11, 22).getTime()
const at = (day: number, hour: number): number => new Date(2026, 11, day, hour).getTime()

function sentence(
  email: number,
  teams: number,
  meetings: number | null,
  sinceMs = at(21, 18),
  locale = 'zh-CN'
): string {
  const source = (seen: number) => ({ seen, tasks: 0, attached: 0 })
  return lookedSentence(
    { sinceMs, email: source(email), teams: source(teams) },
    meetings === null ? null : { total: meetings, left: 0 },
    TODAY,
    i18n.getFixedT(locale),
    locale
  )
}

describe('lookedSentence', () => {
  test('三样都有；为 0 的、没读出来的部分不写', () => {
    expect(sentence(31, 9, 4)).toBe('从昨天 18:00 起，看了 31 封邮件、9 个 Teams 会话和今天 4 场会')
    expect(sentence(31, 0, null)).toBe('从昨天 18:00 起，看了 31 封邮件')
    expect(sentence(0, 9, 4)).toBe('从昨天 18:00 起，看了 9 个 Teams 会话和今天 4 场会')
  })

  test('没有新消息时换一句，不出现「看了 0 封」', () => {
    expect(sentence(0, 0, 4)).toBe('从昨天 18:00 起没有新消息，今天有 4 场会')
    expect(sentence(0, 0, 0)).toBe('从昨天 18:00 起没有新消息，今天也没有会')
  })

  test('🔴 日历没读出来：不说今天没有会', () => {
    expect(sentence(0, 0, null)).toBe('从昨天 18:00 起没有新消息')
  })

  test('起点：今天、昨天，更早的写星期几', () => {
    expect(sentence(1, 0, 0, at(22, 8))).toMatch(/^从今天 08:00 起/)
    expect(sentence(1, 0, 0, at(18, 18))).toMatch(/^从周五 18:00 起/)
  })

  test('英文界面不混中文', () => {
    const text = sentence(1, 2, 1, undefined, 'en-US')
    expect(text).toMatch(/1 email\b/)
    expect(text).not.toMatch(/[\u4e00-\u9fff]/)
  })
})

test('lookedLine：成了任务、归进事项、其余，各自为 0 时不写', () => {
  const line = (seen: number, tasks: number, attached: number): string =>
    lookedLine({ seen, tasks, attached }, zh)
  expect(line(0, 0, 0)).toBe('没有新的')
  expect(line(8, 0, 0)).toBe('8 件都不用管')
  expect(line(31, 3, 9)).toBe('3 件成了任务，9 件归进事项，其余 19 件不用管')
  expect(line(3, 3, 0)).toBe('3 件成了任务，没有别的')
})
