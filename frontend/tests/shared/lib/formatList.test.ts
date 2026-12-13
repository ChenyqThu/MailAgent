import { describe, expect, test } from 'vitest'

import { formatList } from '@shared/lib/formatList'

describe('formatList', () => {
  test('列举跟随界面语言：中文用顿号和「和」，英文用逗号和 and', () => {
    expect(formatList(['甲', '乙', '丙'], 'zh-CN')).toBe('甲、乙和丙')
    expect(formatList(['a', 'b', 'c'], 'en-US')).toBe('a, b, and c')
    expect(formatList(['a', 'b'], 'en-US')).toBe('a and b')
  })

  test('unit 只列举不加连接词，中文不会把各项粘在一起', () => {
    expect(formatList(['甲', '乙', '丙'], 'zh-CN', 'unit')).toBe('甲、乙、丙')
    expect(formatList(['a', 'b', 'c'], 'en-US', 'unit')).toBe('a, b, c')
  })

  test('中文里「和」挨着英文或数字时两边留空格，挨着中文时不留', () => {
    expect(formatList(['Alice', 'Bob'], 'zh-CN')).toBe('Alice 和 Bob')
    expect(formatList(['张三', 'Bob'], 'zh-CN')).toBe('张三和 Bob')
    expect(formatList(['Alice', '李四', '王五'], 'zh-CN')).toBe('Alice、李四和王五')
  })

  test('空列表和单项', () => {
    expect(formatList([], 'zh-CN')).toBe('')
    expect(formatList(['甲'], 'zh-CN')).toBe('甲')
  })
})
