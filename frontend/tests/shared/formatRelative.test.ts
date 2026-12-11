import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { formatRelative } from '@shared/lib/formatRelative'

const t = (key: string, vars?: Record<string, unknown>): string =>
  `${key.split('.').pop()}:${String(vars?.n)}`

describe('formatRelative', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-10T12:00:00Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  test.each([
    [null, '—'],
    [undefined, '—'],
    ['不是时间', '不是时间'],
    ['2026-12-10T11:59:30Z', 'seconds:30'],
    [Date.parse('2026-12-10T11:50:00Z') / 1000, 'minutes:10'],
    ['2026-12-10T09:00:00Z', 'hours:3'],
    ['2026-12-07T12:00:00Z', 'days:3'],
    ['2026-12-10T12:00:40Z', 'seconds:0']
  ])('%s → %s', (value, expected) => {
    expect(formatRelative(value, t)).toBe(expected)
  })
})
