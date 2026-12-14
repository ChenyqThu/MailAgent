// 改期的撤销提示和拖动预览共用的起止时刻说法：换了天要写出挪到了哪天。

import { describe, expect, test } from 'vitest'

import i18n from '@shared/i18n'
import { timeRangeText } from '@shared/components/calendar/lib/format'

await i18n.changeLanguage('zh-CN')
const t = i18n.t.bind(i18n)

function localIso(y: number, m: number, d: number, h: number, min = 0): string {
  return new Date(y, m - 1, d, h, min).toISOString()
}

describe('timeRangeText', () => {
  test('同一天：只写时刻', () => {
    expect(timeRangeText(localIso(2026, 12, 15, 10), localIso(2026, 12, 15, 11), false, t)).toBe(
      '10:00 – 11:00'
    )
  })

  test('换了天：前面带 M/D 和星期', () => {
    expect(timeRangeText(localIso(2026, 12, 15, 10), localIso(2026, 12, 15, 11), true, t)).toBe(
      '12/15 周二 10:00 – 11:00'
    )
  })
})
