// @vitest-environment happy-dom
//
// F23/S7 (阶段 1.13) — Week/Day 空态三语义: 查询成功返回空时按同步链路
// 状态区分「无事件」(正常空) /「从未同步」(引导点同步) /「同步失败」
// (说明原因), 各给一个下一步按钮. P5 起日/周主数据 = useCalendarAgenda (三源聚合), 空/错
// 判据换到 agenda 侧; DayView rail 已随重做移除, 错误态改断言主区错误屏.

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import type {
  AgendaEntry,
  CalendarEventOccurrence,
  CalendarSyncStateItem
} from '../../src/shared/api/types'

const { eventsState, agendaState, syncState, trigger, navigate } = vi.hoisted(() => ({
  trigger: vi.fn(),
  navigate: vi.fn(),
  eventsState: {
    data: [] as CalendarEventOccurrence[] | undefined,
    isLoading: false,
    isError: false
  },
  agendaState: {
    data: [] as AgendaEntry[] | undefined,
    isLoading: false,
    isError: false
  },
  syncState: {
    data: undefined as CalendarSyncStateItem[] | undefined,
    isLoading: false,
    pending: false
  }
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    i18n: { language: 'zh-CN' },
    t: (_k: string, dflt?: unknown, vars?: Record<string, unknown>) => {
      let s = typeof dflt === 'string' ? dflt : String(_k)
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          s = s.replaceAll(`{${k}}`, String(v))
        }
      }
      return s
    }
  })
}))

vi.mock('@shared/components/calendar/hooks/useCalendarEvents', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../../src/shared/components/calendar/hooks/useCalendarEvents')
    >()
  return {
    ...actual,
    useCalendarEventsInWindow: () => ({
      data: eventsState.data,
      isLoading: eventsState.isLoading,
      isError: eventsState.isError,
      refetch: vi.fn()
    }),
    useCalendarSyncStatus: () => ({
      data: syncState.data,
      isLoading: syncState.isLoading,
      refetch: vi.fn()
    }),
    useCalendarSyncTrigger: () => ({ trigger, isPending: syncState.pending })
  }
})

// P5 — 日/周主数据源 (三源聚合)。
vi.mock('@shared/components/calendar/hooks/useCalendarAgenda', () => ({
  useCalendarAgenda: () => ({
    data: agendaState.data,
    isLoading: agendaState.isLoading,
    isFetching: false,
    isError: agendaState.isError,
    refetch: vi.fn()
  }),
  localOlsonTz: () => 'UTC'
}))

// useAgendaEntryClick 链上的 useNavigate — 测试无 RouterProvider, 换 no-op。
vi.mock('@tanstack/react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-router')>()
  return { ...actual, useNavigate: () => navigate }
})

import { DayView } from '../../src/shared/components/calendar/views/DayView'
import { WeekView } from '../../src/shared/components/calendar/views/WeekView'

function makeSyncRow(over: Partial<CalendarSyncStateItem> = {}): CalendarSyncStateItem {
  return {
    calendar_name: '日历',
    ctag: 'ctag-1',
    sync_token: null,
    last_full_sync_at_iso: '2026-07-13T00:00:00Z',
    last_incremental_sync_at_iso: '2026-07-13T01:00:00Z',
    last_error: null,
    ...over
  }
}

afterEach(() => {
  cleanup()
  eventsState.data = []
  eventsState.isLoading = false
  eventsState.isError = false
  agendaState.data = []
  agendaState.isLoading = false
  agendaState.isError = false
  syncState.data = undefined
  syncState.isLoading = false
  syncState.pending = false
  trigger.mockReset()
  navigate.mockReset()
})

describe('WeekView 空态三语义 (S7)', () => {
  test('同步健康且无事件 → 正常空态「这一周没有日程」, 不带同步引导', () => {
    syncState.data = [makeSyncRow()]
    render(<WeekView onSelect={() => {}} />)
    expect(screen.getByText('这一周没有日程')).toBeTruthy()
    expect(screen.queryByText('日历尚未同步')).toBeNull()
    expect(screen.queryByText('日历同步失败')).toBeNull()
  })

  test('sync_state 无记录 → 「日历尚未同步」引导空态', () => {
    syncState.data = []
    render(<WeekView onSelect={() => {}} />)
    expect(screen.getByText('日历尚未同步')).toBeTruthy()
    expect(screen.queryByText('这一周没有日程')).toBeNull()
  })

  test('sync 行 last_error 非空 → 「日历同步失败」空态', () => {
    syncState.data = [makeSyncRow({ last_error: 'CalDAV 401' })]
    render(<WeekView onSelect={() => {}} />)
    expect(screen.getByText('日历同步失败')).toBeTruthy()
    expect(screen.queryByText('这一周没有日程')).toBeNull()
  })

  test('有 sync 行但两个同步时间戳均空 → 视为从未同步', () => {
    syncState.data = [
      makeSyncRow({ last_full_sync_at_iso: null, last_incremental_sync_at_iso: null })
    ]
    render(<WeekView onSelect={() => {}} />)
    expect(screen.getByText('日历尚未同步')).toBeTruthy()
  })
})

describe('空态的下一步', () => {
  test('无日程 → 「新建日程」; 没有写日历的能力就不给', () => {
    syncState.data = [makeSyncRow()]
    const onCreate = vi.fn()
    const { rerender } = render(<WeekView onSelect={() => {}} onCreate={onCreate} />)
    fireEvent.click(screen.getByRole('button', { name: '新建日程' }))
    expect(onCreate).toHaveBeenCalledWith()
    rerender(<WeekView onSelect={() => {}} />)
    expect(screen.queryByRole('button', { name: '新建日程' })).toBeNull()
  })

  test('从未同步 → 「立即同步」', () => {
    syncState.data = []
    render(<WeekView onSelect={() => {}} onCreate={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '立即同步' }))
    expect(trigger).toHaveBeenCalledWith({ full: true })
    expect(screen.queryByRole('button', { name: '新建日程' })).toBeNull()
  })

  test('登录失效 → 主动作是「去重新登录」, 打开「设置 → 账户与同步」, 不再叫人重新同步', () => {
    syncState.data = [makeSyncRow({ last_error: 'CalDAV 401 Unauthorized' })]
    render(<WeekView onSelect={() => {}} />)
    expect(screen.getByText(/邮箱登录已失效/)).toBeTruthy()
    expect(screen.queryByText(/CalDAV/)).toBeNull()
    expect(screen.queryByText(/点「重新同步」/)).toBeNull()
    expect(screen.queryByRole('button', { name: '重新同步' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '去重新登录' }))
    expect(navigate).toHaveBeenCalledWith({ to: '/settings', search: { tab: 'accounts' } })
    expect(trigger).not.toHaveBeenCalled()
  })

  test('同步失败 → 说清原因, 不露原始报错; 「重新同步」同步中置灰', () => {
    syncState.data = [makeSyncRow({ last_error: 'ConnectionRefusedError: CalDAV down' })]
    const { rerender } = render(<WeekView onSelect={() => {}} />)
    expect(screen.getByText(/连不上 Exchange 日历/)).toBeTruthy()
    expect(screen.queryByText(/CalDAV/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新同步' }))
    expect(trigger).toHaveBeenCalledTimes(1)
    syncState.pending = true
    rerender(<WeekView onSelect={() => {}} />)
    expect(screen.getByRole('button', { name: '同步中…' })).toHaveProperty('disabled', true)
  })
})

describe('DayView 空/错态 (P5 重做后)', () => {
  test('agenda 查询错误且无数据 → 错误屏, 不谎报「这一天没有日程」', () => {
    agendaState.data = undefined
    agendaState.isError = true
    syncState.data = [makeSyncRow()]
    render(<DayView onSelect={() => {}} />)
    expect(screen.getByText('日历数据加载失败')).toBeTruthy()
    expect(screen.queryByText('这一天没有日程')).toBeNull()
  })

  test('正常空 → 「这一天没有日程」空态', () => {
    syncState.data = [makeSyncRow()]
    render(<DayView onSelect={() => {}} />)
    expect(screen.getByText('这一天没有日程')).toBeTruthy()
  })
})
