import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { formatListTime, formatRelativeTime } from '@shared/format'

beforeEach(() => void vi.useFakeTimers({ now: new Date(2026, 2, 18, 10, 31) }))
afterEach(() => void vi.useRealTimers())

const at = (...args: [number, number, number, number?]): string =>
  new Date(args[0], args[1] - 1, args[2], args[3] ?? 12).toISOString()

test('一天内沿用相对时间', () => {
  for (const iso of [at(2026, 3, 18, 8), at(2026, 3, 17, 20)]) {
    expect(formatListTime(iso, 'zh-CN')).toBe(formatRelativeTime(iso, 'zh-CN'))
  }
})

test('更早的：今年只写月日，往年带年份，跟随界面语言', () => {
  expect(formatListTime(at(2026, 3, 17, 8), 'zh-CN')).toBe('3月17日')
  expect(formatListTime(at(2025, 12, 31), 'zh-CN')).toBe('2025年12月31日')
  expect(formatListTime(at(2026, 3, 1), 'en-US')).toBe('Mar 1')
  expect(formatListTime(at(2025, 12, 31), 'en-US')).toBe('Dec 31, 2025')
})
