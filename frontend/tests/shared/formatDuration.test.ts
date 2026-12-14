// 时长的单位跟随界面语言，不在代码里拼 s / m；整分钟进位不出现「1m60s」。
import { expect, test } from 'vitest'

import { formatDuration } from '@shared/format'

test('中文', () => {
  expect(formatDuration(45, 'zh-CN')).toBe('45秒')
  expect(formatDuration(192, 'zh-CN')).toBe('3分钟12秒')
  expect(formatDuration(1.23, 'zh-CN', 1)).toBe('1.2秒')
})

test('英文', () => {
  expect(formatDuration(45, 'en-US')).toBe('45s')
  expect(formatDuration(192, 'en-US')).toBe('3m 12s')
})

test('四舍五入后满一分钟就进位，不出现「60s」「1m 60s」', () => {
  expect(formatDuration(59.6, 'en-US')).toBe('1m 0s')
  expect(formatDuration(119.6, 'en-US')).toBe('2m 0s')
})
