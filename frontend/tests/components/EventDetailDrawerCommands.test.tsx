// @vitest-environment happy-dom
//
// 详情抽屉开着时：⌘K 里有这场日程的对象命令（按角色给编辑、删除或接受、暂定、拒绝，周期会议写明
// 「仅这一场」）；编辑键是 ↩ 和 ⌘E；详情读不到时说清楚并给重试。用真实文案跑。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { CalendarEventOccurrence } from '../../src/shared/api/types'

const { detailState, eventRsvp, detailRefetch } = vi.hoisted(() => ({
  detailState: {
    data: null as Record<string, unknown> | null | undefined,
    isLoading: false,
    isError: false
  },
  eventRsvp: vi.fn(),
  detailRefetch: vi.fn()
}))

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@shared/components/calendar/hooks/useCalendarEvents', () => ({
  CALENDAR_EVENTS_KEY: ['calendar', 'events'],
  useCalendarEvent: () => ({ ...detailState, refetch: detailRefetch }),
  useCalendarNames: () => ({ data: [], isLoading: false })
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    settings: { get: async () => ({ userEmail: ME }) },
    calendar: {
      eventsList: async () => [],
      eventSourceEmail: async () => null,
      eventRsvp,
      eventDelete: vi.fn(),
      eventUpdate: vi.fn(),
      eventCreate: vi.fn()
    }
  })
}))

import i18n from '../../src/shared/i18n'
import { EventDetailDrawer } from '../../src/shared/components/calendar/EventDetailDrawer'
import { __resetPendingRsvps } from '../../src/shared/components/calendar/hooks/useEventRsvp'
import { __resetDeferredCommits } from '../../src/shared/lib/deferredCommit'
import { usesCommandKey } from '../../src/shared/lib/formatShortcut'
import { useCommandContext } from '../../src/shared/state/command-context'
import { __resetToastStore, useToastStore } from '../../src/shared/state/toast'
import { useCalendarTimeOverrides } from '../../src/shared/state/calendar-time-override'
import { occurrenceKey } from '../../src/shared/components/calendar/lib/occurrence-key'

const ME = 'me@example.test'
const BOSS = 'boss@example.test'

function occ(over: Partial<CalendarEventOccurrence> = {}): CalendarEventOccurrence {
  return {
    id: 1,
    ical_uid: 'uid-1',
    recurrence_id: null,
    sequence: 0,
    summary: '架构评审会',
    occurrence_start_iso: new Date(Date.now() + 2 * 3_600_000).toISOString(),
    occurrence_end_iso: new Date(Date.now() + 3 * 3_600_000).toISOString(),
    is_recurrence_instance: false,
    is_all_day: false,
    calendar_name: '日历',
    organizer: ME,
    attendees: [],
    location: '',
    url: '',
    status: 'CONFIRMED',
    response_status: 'ACCEPTED',
    source: 'caldav',
    notion_page_id: null,
    related_email_internal_id: null,
    ...over
  }
}

function renderDrawer(o: CalendarEventOccurrence): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  qc.setQueryData(['settings'], { userEmail: ME })
  render(
    <QueryClientProvider client={qc}>
      <EventDetailDrawer occurrence={o} onClose={() => {}} />
    </QueryClientProvider>
  )
}

function group(): { title: string; labels: string[]; run: (label: string) => void } | null {
  const reg = useCommandContext.getState().registrations.find((r) => r.title.startsWith('这场日程'))
  if (!reg) return null
  return {
    title: reg.title,
    labels: reg.commands.map((c) => c.label),
    run: (label) => void reg.commands.find((c) => c.label === label)!.run()
  }
}

const ready = (name: string): Promise<void> =>
  waitFor(() => expect(screen.getByRole('button', { name })).toHaveProperty('disabled', false))

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
  eventRsvp.mockResolvedValue({})
})
afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
  __resetDeferredCommits()
  __resetPendingRsvps()
  __resetToastStore()
  useCommandContext.setState({ registrations: [] })
  detailState.data = null
  detailState.isLoading = false
  detailState.isError = false
  detailRefetch.mockReset()
})

describe('⌘K 里的对象命令', () => {
  test('组织者: 编辑、AI、删除，组标题写这场日程', async () => {
    renderDrawer(occ({ url: 'https://zoom.us/j/1' }))
    await ready('编辑')
    const g = group()!
    expect(g.title).toBe('这场日程 · 架构评审会')
    expect(g.labels).toEqual([
      '加入会议',
      '编辑',
      '推后 15 分钟',
      '挪到后一天',
      'AI 跟进这场会',
      '会前准备',
      '删除'
    ])
    act(() => g.run('编辑'))
    expect(await screen.findByText('编辑日程')).toBeTruthy()
    // 编辑表单盖着时撤下，免得在表单上面又删掉这一场。
    await waitFor(() => expect(group()).toBeNull())
  })

  test('组织者: 「推后 15 分钟」和 ⌥↓ 走同一条改期，进撤销窗口', async () => {
    const start = Date.now() + 2 * 3_600_000
    renderDrawer(
      occ({
        occurrence_start_iso: new Date(start).toISOString(),
        occurrence_end_iso: new Date(start + 3_600_000).toISOString()
      })
    )
    await ready('编辑')
    act(() => group()!.run('推后 15 分钟'))
    await waitFor(() =>
      expect(useToastStore.getState().items[0]?.title).toBe('已改期「架构评审会」')
    )
  })

  test('全天日程没有改期命令', async () => {
    renderDrawer(occ({ is_all_day: true }))
    await ready('编辑')
    expect(group()!.labels).not.toContain('推后 15 分钟')
  })

  test('与会者: 接受 / 暂定 / 拒绝，周期会议写明仅这一场；没有编辑和删除', async () => {
    renderDrawer(
      occ({ organizer: BOSS, response_status: 'NEEDS-ACTION', is_recurrence_instance: true })
    )
    await waitFor(() => expect(group()?.labels).toContain('接受（仅这一场）'))
    const g = group()!
    expect(g.labels).toEqual([
      '接受（仅这一场）',
      '暂定（仅这一场）',
      '拒绝（仅这一场）',
      'AI 跟进这场会',
      '会前准备'
    ])
    act(() => g.run('拒绝（仅这一场）'))
    expect(useToastStore.getState().items.map((i) => i.title)[0]).toMatch(/架构评审会/)
  })

  test('会已经开始: 不给「会前准备」', async () => {
    renderDrawer(
      occ({
        occurrence_start_iso: new Date(Date.now() - 60_000).toISOString(),
        occurrence_end_iso: new Date(Date.now() + 3_600_000).toISOString()
      })
    )
    await ready('编辑')
    expect(group()!.labels).not.toContain('会前准备')
  })
})

describe('编辑键', () => {
  test('⌘E 打开编辑', async () => {
    renderDrawer(occ())
    await ready('编辑')
    const mod = usesCommandKey() ? { metaKey: true } : { ctrlKey: true }
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'e', ...mod })
    expect(await screen.findByText('编辑日程')).toBeTruthy()
  })

  test('焦点在抽屉里按 ↩ 打开编辑；单按 E 不再编辑', async () => {
    renderDrawer(occ())
    await ready('编辑')
    await waitFor(() => expect(document.activeElement?.textContent).toBe('架构评审会'))
    fireEvent.keyDown(document.activeElement!, { key: 'e' })
    expect(screen.queryByText('编辑日程')).toBeNull()
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' })
    expect(await screen.findByText('编辑日程')).toBeTruthy()
  })
})

describe('详情读不到', () => {
  test('描述那一行说没读到，并给「重新加载」', async () => {
    detailState.data = undefined
    detailState.isError = true
    renderDrawer(occ())
    expect(await screen.findByText('没读到描述和重复规则')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(detailRefetch).toHaveBeenCalledTimes(1)
  })
})

describe('刚改过、还没同步回来', () => {
  afterEach(() => useCalendarTimeOverrides.getState()._reset())

  test('与会者和描述按改后的显示', async () => {
    const o = occ({ attendees: [{ email: 'alice@x.test', name: 'Alice' }] })
    detailState.data = { ical_uid: 'uid-1', rrule: '', description: '旧议程' }
    useCalendarTimeOverrides.getState().set(occurrenceKey(o), {
      description: '新议程',
      attendees: [
        { email: 'alice@x.test', name: 'Alice' },
        { email: 'bob@x.test', name: 'Bob' }
      ]
    })
    renderDrawer(o)
    expect(await screen.findByText('新议程')).toBeTruthy()
    expect(screen.queryByText('旧议程')).toBeNull()
    expect(screen.getByText(/Bob/)).toBeTruthy()
  })
})
