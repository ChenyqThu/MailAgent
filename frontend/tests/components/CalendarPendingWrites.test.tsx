// @vitest-environment happy-dom
//
// 日历写入后立即可见：读取 hook 返回前统一套用「删除中的不显示、改过的显示新值、回复过的显示
// 新状态」，四个视图和今日页都从这里拿数据。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { AgendaEntry, CalendarEventOccurrence } from '../../src/shared/api/types'

const { agenda, eventsList, syncTrigger } = vi.hoisted(() => ({
  agenda: vi.fn(),
  eventsList: vi.fn(),
  syncTrigger: vi.fn()
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_k: string, dflt?: unknown) => (typeof dflt === 'string' ? dflt : _k)
  })
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ calendar: { agenda, eventsList, syncTrigger } })
}))

import { useCalendarAgenda } from '../../src/shared/components/calendar/hooks/useCalendarAgenda'
import {
  useCalendarEventsInWindow,
  useCalendarSyncTrigger
} from '../../src/shared/components/calendar/hooks/useCalendarEvents'
import { occurrenceKey } from '../../src/shared/components/calendar/lib/occurrence-key'
import {
  CALENDAR_HIDE_SCOPE,
  deleteHideId
} from '../../src/shared/components/calendar/lib/pendingWrites'
import { __resetDeferredCommits, deferCommit } from '../../src/shared/lib/deferredCommit'
import { usePendingCalendarCreates } from '../../src/shared/state/calendar-pending-creates'
import { useCalendarReplies } from '../../src/shared/state/calendar-replies'
import { useCalendarTimeOverrides } from '../../src/shared/state/calendar-time-override'
import { __resetToastStore, undoLatestToast, useToastStore } from '../../src/shared/state/toast'

const START = '2026-06-15T09:00:00+00:00'
const END = '2026-06-15T10:00:00+00:00'
const WINDOW = { fromIso: '2026-06-15T00:00:00Z', toIso: '2026-06-16T00:00:00Z' }

const occ: CalendarEventOccurrence = {
  id: 7,
  ical_uid: 'uid-7',
  recurrence_id: null,
  sequence: 0,
  summary: '周会',
  occurrence_start_iso: START,
  occurrence_end_iso: END,
  is_recurrence_instance: false,
  is_all_day: false,
  calendar_name: '日历',
  organizer: '',
  attendees: [],
  location: '',
  url: '',
  status: 'CONFIRMED',
  response_status: 'NEEDS-ACTION',
  source: 'caldav',
  notion_page_id: null,
  related_email_internal_id: null
}
const entry: AgendaEntry = {
  id: 'mail:7',
  source: 'mail',
  hot: false,
  title: '周会',
  startIso: START,
  endIso: END,
  allDay: false,
  multiDay: false,
  eventId: 7,
  icalUid: 'uid-7',
  recurrenceId: null
}

function wrapper({ children }: { children: React.ReactNode }): React.ReactElement {
  return <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
}

afterEach(() => {
  cleanup()
  __resetDeferredCommits()
  __resetToastStore()
  useCalendarTimeOverrides.getState()._reset()
  useCalendarReplies.setState({ replies: [] })
  usePendingCalendarCreates.setState({ creates: [] })
  vi.restoreAllMocks()
})

async function renderBoth(): Promise<{
  titles: () => (string | undefined)[]
  status: () => string | undefined
}> {
  agenda.mockResolvedValue([entry])
  eventsList.mockResolvedValue([occ])
  const qc = new QueryClient()
  const { result } = renderHook(
    () => ({ agenda: useCalendarAgenda(WINDOW), events: useCalendarEventsInWindow(WINDOW) }),
    { wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider> }
  )
  await waitFor(() => expect(result.current.agenda.data && result.current.events.data).toBeTruthy())
  return {
    titles: () => [
      result.current.agenda.data?.[0]?.title,
      result.current.events.data?.[0]?.summary
    ],
    status: () => result.current.events.data?.[0]?.response_status
  }
}

describe('日历读取 hook', () => {
  test('删除后立即消失，撤销立即放回', async () => {
    const view = await renderBoth()
    act(() => {
      deferCommit({
        title: '已删除',
        hide: { scope: CALENDAR_HIDE_SCOPE, ids: [deleteHideId('uid-7', 'series', START)] },
        commit: async () => {}
      })
    })
    expect(view.titles()).toEqual([undefined, undefined])
    act(() => void undoLatestToast())
    expect(view.titles()).toEqual(['周会', '周会'])
  })

  test('编辑后两处都显示新标题；回复后状态立即更新', async () => {
    const view = await renderBoth()
    act(() => {
      useCalendarTimeOverrides.getState().set(occurrenceKey(occ), { summary: '周会（改）' })
      useCalendarReplies.getState().add({ uid: 'uid-7', originMs: null, status: 'ACCEPTED' })
    })
    expect(view.titles()).toEqual(['周会（改）', '周会（改）'])
    expect(view.status()).toBe('ACCEPTED')
  })

  test('还没写进 Exchange 的新建日程先出现在日历上，撤掉就消失', async () => {
    agenda.mockResolvedValue([entry])
    const { result } = renderHook(() => useCalendarAgenda(WINDOW), { wrapper })
    await waitFor(() => expect(result.current.data).toBeTruthy())
    let id = 0
    act(() => {
      id = usePendingCalendarCreates.getState().add({
        title: '客户对齐会',
        startIso: '2026-06-15T14:00:00.000Z',
        endIso: '2026-06-15T15:00:00.000Z',
        allDay: false
      })
    })
    expect(result.current.data?.map((e) => e.title)).toEqual(['周会', '客户对齐会'])
    act(() => usePendingCalendarCreates.getState().remove(id))
    expect(result.current.data?.map((e) => e.title)).toEqual(['周会'])
  })
})

describe('手动同步失败', () => {
  test('说明原因，「重试」重新发同一个请求', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    syncTrigger.mockRejectedValue(Object.assign(new Error('boom'), { code: 'E_CALDAV' }))
    const { result } = renderHook(() => useCalendarSyncTrigger(), { wrapper })
    act(() => result.current.trigger({ full: true }))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    const toast = useToastStore.getState().items[0]
    expect([toast.variant, toast.title]).toEqual(['error', '日历同步没有成功：{cause}'])
    act(() => useToastStore.getState().runAction(toast.id))
    await waitFor(() => expect(syncTrigger).toHaveBeenCalledTimes(2))
    expect(syncTrigger.mock.calls[1][0]).toEqual({ full: true })
  })
})
