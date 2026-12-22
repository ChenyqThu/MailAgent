import { describe, expect, test } from 'vitest'

import i18n from '../../../src/shared/i18n'
import { conditionLabel, removeCondition } from '../../../src/shared/components/search/searchText'

describe('移除条件', () => {
  test.each([
    ['预算 9月', '9月', '预算'],
    ['9月预算合同', '9月', '预算合同'],
    // 只删这个条件自己，不动写法相近的另一个。
    ['-from:甲 from:甲', 'from:甲', '-from:甲'],
    ['from:甲乙 from:甲', 'from:甲', 'from:甲乙'],
    // 一起去掉它带的 OR，另一个 OR 留着。
    ['预算 OR from:甲', 'from:甲', '预算'],
    ['-from:甲 OR -from:乙', '-from:甲', '-from:乙'],
    ['预算 OR from:甲 OR 合同', 'from:甲', '预算 OR 合同'],
    ['subject:VENDOR from:甲', 'from:甲', 'subject:VENDOR']
  ])('%s，移除 %s', (query, raw, rest) => {
    expect(removeCondition(query, raw)).toBe(rest)
  })
})

test('相对日期的标签不带原文后面的逗号', async () => {
  await i18n.changeLanguage('zh-CN')
  const week = { field: 'date', since: '2026-12-14', until: '2026-12-20' }
  const label = (raw: string): string => conditionLabel({ raw, ...week }, i18n.t, 'zh-CN')
  expect(label('上周，')).toBe(label('上周'))
})
