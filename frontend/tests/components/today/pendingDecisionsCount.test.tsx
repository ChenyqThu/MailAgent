// @vitest-environment happy-dom
//
// 「在那之前有 N 件要拍板」只数非建议卡；「需要我」的条数仍包含建议卡（阶段 2 契约 9.3）。
// 确认关闭卡同建议卡（阶段 6 契约 3.4）。

import { describe, expect, test, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { queue } = vi.hoisted(() => ({
  queue: { cards: [] as Array<{ id: string; kind: string }> }
}))

vi.mock('@shared/decisions/useDecisionQueue', () => ({
  useDecisionQueue: () => ({
    cards: queue.cards,
    data: {},
    isError: false,
    isLoading: false,
    refetch: vi.fn()
  })
}))
vi.mock('@shared/api/assistant', () => ({
  getAssistantActivity: () => new Promise(() => undefined)
}))
vi.mock('@shared/components/today/useTodayData', () => ({
  useTodayData: () => ({
    groups: [],
    isPending: false,
    isError: false,
    runsError: false,
    nowMs: Date.UTC(2026, 11, 20, 12),
    day: { startMs: Date.UTC(2026, 11, 20, 8), endMs: Date.UTC(2026, 11, 21, 8) },
    reloadFailed: vi.fn()
  })
}))
vi.mock('@shared/components/calendar/hooks/useCalendarAgenda', () => ({
  localOlsonTz: () => 'America/Los_Angeles',
  useCalendarAgenda: () => ({ data: [], isError: false, refetch: vi.fn() })
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    today: { get: vi.fn().mockResolvedValue({ reply: [], nextHardPoint: null }) },
    report: { list: vi.fn().mockResolvedValue({ items: [], total: 0 }) }
  })
}))

import { useTodaySections } from '@shared/components/today/useTodaySections'

function run() {
  return renderHook(() => useTodaySections(), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
    )
  }).result.current
}

describe('pendingDecisions', () => {
  test('建议卡不算「要拍板」，「需要我」的条数照常包含', () => {
    queue.cards = [
      { id: 'a', kind: 'review' },
      { id: 'b', kind: 'start' },
      { id: 'c', kind: 'start' }
    ]
    const sections = run()
    expect(sections.pendingDecisions).toBe(1)
    expect(sections.counts.decide).toBe(3)
  })

  test('确认关闭卡不算「要拍板」，「需要我」的条数照常包含', () => {
    queue.cards = [
      { id: 'a', kind: 'review' },
      { id: 'b', kind: 'close' },
      { id: 'c', kind: 'answer' },
      { id: 'd', kind: 'start' }
    ]
    const sections = run()
    expect(sections.pendingDecisions).toBe(2)
    expect(sections.counts.decide).toBe(4)
  })

  test('没有建议卡时两者相等', () => {
    queue.cards = [
      { id: 'a', kind: 'review' },
      { id: 'b', kind: 'answer' }
    ]
    const sections = run()
    expect(sections.pendingDecisions).toBe(2)
    expect(sections.counts.decide).toBe(2)
  })
})
