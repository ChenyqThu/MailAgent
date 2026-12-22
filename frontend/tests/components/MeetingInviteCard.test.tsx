// @vitest-environment happy-dom
//
// 阶段 2.2 (UX-P0①) — 邮件详情邀请卡片组件测试:
//   1. 非会议邮件 (emailCalendarLink → null) 不渲染;
//   2. REQUEST 全要素 (时间/地点/组织者/与会人折叠 + 冲突 chip 排除自身/已取消);
//   3. CANCEL → 已取消态, 无 RSVP 三键;
//   4. 回复立即生效, 撤销窗口结束才调 eventRsvp; 周期会议按场次回复;
//   5. in_calendar=false → 三键禁用 + 「尚未同步到日历」提示;
//   6. 无重叠 → 「无冲突」chip。
// mock 模式照 CalendarViewsError.test.tsx / EventDetailDrawerRsvp.test.tsx。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type {
  CalendarEventDetail,
  CalendarEventOccurrence,
  EmailCalendarLink
} from '../../src/shared/api/types'

const { emailCalendarLink, eventsList, eventRsvp, settingsGet, navigateSpy } = vi.hoisted(() => ({
  emailCalendarLink: vi.fn(),
  eventsList: vi.fn(),
  eventRsvp: vi.fn(),
  settingsGet: vi.fn(),
  navigateSpy: vi.fn()
}))

vi.mock('react-i18next', () => ({
  // t(key, defaultString[, opts]) — 返回 defaultString 并做 {var} 简单插值,
  // 冲突 chip「与 {n} 场日程重叠」可按最终文案断言.
  useTranslation: () => ({
    t: (_k: string, dflt?: unknown, opts?: unknown) => {
      let s = typeof dflt === 'string' ? dflt : _k
      if (opts && typeof opts === 'object') {
        for (const [k, v] of Object.entries(opts as Record<string, unknown>)) {
          s = s.replace(`{${k}}`, String(v))
        }
      }
      return s
    },
    i18n: { language: 'zh-CN' }
  })
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigateSpy
}))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    settings: { get: settingsGet },
    calendar: { emailCalendarLink, eventsList, eventRsvp }
  })
}))

import { MeetingInviteCard } from '../../src/shared/components/calendar/MeetingInviteCard'
import { __resetPendingRsvps } from '../../src/shared/components/calendar/hooks/useEventRsvp'
import { ymd } from '../../src/shared/components/calendar/lib/format'
import { useCalendarFocus } from '../../src/shared/state/calendar-focus'
import { __resetDeferredCommits, flushDeferredCommits } from '../../src/shared/lib/deferredCommit'
import { __resetToastStore, useToastStore } from '../../src/shared/state/toast'

function makeEvent(over: Partial<CalendarEventDetail> = {}): CalendarEventDetail {
  return {
    id: 1,
    ical_uid: 'uid-invite-1',
    recurrence_id: null,
    sequence: 0,
    summary: 'Q3 规划评审',
    description: '',
    location: '会议室 A · 3F',
    organizer: 'mailto:Boss@example.test',
    attendees: [
      { email: 'a@example.test', name: 'Alice' },
      { email: 'b@example.test', name: 'Bob' },
      { email: 'c@example.test', name: 'Carol' },
      { email: 'd@example.test', name: 'Dave' },
      { email: 'e@example.test', name: 'Eve' }
    ],
    dtstart_iso: '2026-07-20T02:00:00+00:00',
    dtend_iso: '2026-07-20T03:00:00+00:00',
    is_all_day: false,
    rrule: '',
    exdates: [],
    rdates: [],
    status: 'CONFIRMED',
    response_status: 'NEEDS-ACTION',
    url: '',
    calendar_name: '日历',
    source: 'caldav',
    notion_page_id: null,
    related_email_internal_id: 42,
    ics_raw: '',
    ...over
  }
}

function makeLink(over: Partial<EmailCalendarLink> = {}): EmailCalendarLink {
  return {
    internal_id: 42,
    ical_uid: 'uid-invite-1',
    method: 'REQUEST',
    recurrence_id: null,
    sequence: 0,
    is_recurring: false,
    in_calendar: true,
    event: makeEvent(),
    ...over
  }
}

function makeOccurrence(over: Partial<CalendarEventOccurrence> = {}): CalendarEventOccurrence {
  return {
    id: 9,
    ical_uid: 'uid-other',
    recurrence_id: null,
    sequence: 0,
    summary: '撞车会议',
    occurrence_start_iso: '2026-07-20T02:30:00+00:00',
    occurrence_end_iso: '2026-07-20T03:30:00+00:00',
    is_recurrence_instance: false,
    is_all_day: false,
    calendar_name: '日历',
    organizer: 'x@example.test',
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

function renderCard(hasInvite = true): { container: HTMLElement } {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false }
    }
  })
  return render(
    <QueryClientProvider client={qc}>
      <MeetingInviteCard internalId={42} hasInvite={hasInvite} />
    </QueryClientProvider>
  )
}

afterEach(() => {
  cleanup()
  __resetDeferredCommits()
  __resetPendingRsvps()
  __resetToastStore()
  emailCalendarLink.mockReset()
  eventsList.mockReset().mockResolvedValue([])
  eventRsvp.mockReset().mockResolvedValue({})
  settingsGet.mockReset().mockResolvedValue({ userEmail: 'me@example.test' })
  navigateSpy.mockReset()
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('MeetingInviteCard (阶段 2.2)', () => {
  test('非会议邮件 (link=null) → 整卡不渲染', async () => {
    emailCalendarLink.mockResolvedValue(null)
    const { container } = renderCard()
    await waitFor(() => expect(emailCalendarLink).toHaveBeenCalledTimes(1))
    await act(async () => {})
    expect(container.textContent).toBe('')
  })

  test('反查失败：重试一次后给一行说明和「重新加载」，不静默消失', async () => {
    emailCalendarLink.mockRejectedValue(Object.assign(new Error('timeout'), { code: 'E_TIMEOUT' }))
    renderCard()
    const note = await screen.findByText('没读到这封邮件的会议信息', undefined, { timeout: 4000 })
    expect(note).toBeTruthy()
    expect(emailCalendarLink).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).not.toContain('timeout')
    emailCalendarLink.mockResolvedValue(makeLink())
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByText('会议邀请')).toBeTruthy()
    expect(screen.queryByText('没读到这封邮件的会议信息')).toBeNull()
  })

  test('反查失败但邮件没被识别成邀请：不提示（多数邮件不是邀请）', async () => {
    emailCalendarLink.mockRejectedValue(Object.assign(new Error('timeout'), { code: 'E_TIMEOUT' }))
    const { container } = renderCard(false)
    await waitFor(() => expect(emailCalendarLink).toHaveBeenCalledTimes(2), { timeout: 4000 })
    await act(async () => {})
    expect(container.textContent).toBe('')
  })

  test('REQUEST 全要素: 时间/地点/组织者/与会人 +N 折叠 + 冲突 chip (排除自身与已取消)', async () => {
    emailCalendarLink.mockResolvedValue(makeLink())
    eventsList.mockResolvedValue([
      makeOccurrence(), // 真重叠 → 计 1
      makeOccurrence({ id: 10, ical_uid: 'uid-invite-1' }), // 自身 uid → 排除
      makeOccurrence({ id: 11, ical_uid: 'uid-cxl', status: 'CANCELLED' }), // 已取消 → 排除
      makeOccurrence({
        // 不重叠 (紧邻其后) → 排除
        id: 12,
        ical_uid: 'uid-after',
        occurrence_start_iso: '2026-07-20T03:00:00+00:00',
        occurrence_end_iso: '2026-07-20T04:00:00+00:00'
      })
    ])
    renderCard()
    expect(await screen.findByText('会议邀请')).toBeTruthy()
    // 时间行存在 (确切文案依赖本机时区, 只断言形状)
    expect(screen.getByText(/^2026-07-\d\d.*\d\d:\d\d → /)).toBeTruthy()
    expect(screen.getByText('会议室 A · 3F')).toBeTruthy()
    // organizer 归一 (去 mailto: + lowercase)
    expect(screen.getByText('boss@example.test')).toBeTruthy()
    // 与会人 5 人, 折叠为前 3 + "+2"
    expect(screen.getByText('5 人')).toBeTruthy()
    expect(screen.getByText(/Alice、Bob、Carol \+2/)).toBeTruthy()
    await waitFor(() => expect(screen.getByText('与 1 场日程重叠')).toBeTruthy())
    // RSVP 三键 + 在日历中查看
    expect(screen.getByRole('button', { name: '接受' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '暂定' })).toBeTruthy()
    expect(screen.getByRole('button', { name: '拒绝' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /在日历中查看/ })).toBeTruthy()
  })

  test('CANCEL → 「会议已取消」态, 无 RSVP 三键, 不查冲突', async () => {
    emailCalendarLink.mockResolvedValue(makeLink({ method: 'CANCEL' }))
    renderCard()
    expect(await screen.findByText('会议已取消')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '接受' })).toBeNull()
    expect(screen.queryByText('无冲突')).toBeNull()
    expect(eventsList).not.toHaveBeenCalled()
  })

  test('点「接受」立即选中，撤销窗口结束才发给组织者', async () => {
    emailCalendarLink.mockResolvedValue(makeLink())
    renderCard()
    const accept = await screen.findByRole('button', { name: '接受' })
    fireEvent.click(accept)
    expect(accept.getAttribute('aria-pressed')).toBe('true')
    expect(useToastStore.getState().items[0].title).toBe('已接受「Q3 规划评审」')
    expect(eventRsvp).not.toHaveBeenCalled()
    flushDeferredCommits()
    await waitFor(() => expect(eventRsvp).toHaveBeenCalledTimes(1))
    expect(eventRsvp.mock.calls[0][0]).toMatchObject({
      icalUid: 'uid-invite-1',
      response: 'accept',
      scope: 'series',
      source: 'caldav'
    })
  })

  const series = (): EmailCalendarLink =>
    makeLink({ is_recurring: true, event: makeEvent({ rrule: 'FREQ=WEEKLY' }) })

  test('周期会议的邀请：默认只回复卡片上显示的下一场，状态也取那一场的', async () => {
    const start = new Date(Date.now() + 86_400_000).toISOString()
    emailCalendarLink.mockResolvedValue(series())
    eventsList.mockResolvedValue([
      makeOccurrence({
        ical_uid: 'uid-invite-1',
        is_recurrence_instance: true,
        occurrence_start_iso: start,
        occurrence_end_iso: new Date(Date.now() + 90_000_000).toISOString(),
        response_status: 'TENTATIVE'
      })
    ])
    renderCard()
    const decline = await screen.findByRole('button', { name: '拒绝' })
    await waitFor(() => expect(decline).toHaveProperty('disabled', false))
    expect(screen.getByRole('button', { name: '暂定' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(decline)
    expect(useToastStore.getState().items[0].title).toBe('已拒绝「Q3 规划评审」（仅这一场）')
    flushDeferredCommits()
    await waitFor(() => expect(eventRsvp).toHaveBeenCalledTimes(1))
    expect(eventRsvp.mock.calls[0][0]).toMatchObject({ scope: 'this', recurrenceId: start })
  })

  test('周期会议找不到下一场：只能回复整个系列，并写明', async () => {
    emailCalendarLink.mockResolvedValue(series())
    eventsList.mockResolvedValue([])
    renderCard()
    expect(await screen.findByText('回复整个系列')).toBeTruthy()
    expect(screen.queryByRole('tab', { name: '仅这一场' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '接受' }))
    flushDeferredCommits()
    await waitFor(() => expect(eventRsvp).toHaveBeenCalledTimes(1))
    expect(eventRsvp.mock.calls[0][0]).toMatchObject({ scope: 'series' })
  })

  test('单独改过的一场的邀请：固定只回复那一场，不给切范围', async () => {
    const origin = '2026-07-20T02:00:00+00:00'
    emailCalendarLink.mockResolvedValue(makeLink({ recurrence_id: origin, is_recurring: true }))
    renderCard()
    fireEvent.click(await screen.findByRole('button', { name: '接受' }))
    expect(screen.queryByRole('tab', { name: '整个系列' })).toBeNull()
    flushDeferredCommits()
    await waitFor(() => expect(eventRsvp).toHaveBeenCalledTimes(1))
    expect(eventRsvp.mock.calls[0][0]).toMatchObject({ scope: 'this', recurrenceId: origin })
  })

  test('单独改过的一场还没找到自己的行：不显示主事件的「已接受」，点「接受」照样发', async () => {
    const origin = '2026-07-27T02:00:00+00:00'
    emailCalendarLink.mockResolvedValue(
      makeLink({
        recurrence_id: origin,
        is_recurring: true,
        event: makeEvent({ rrule: 'FREQ=WEEKLY', response_status: 'ACCEPTED' })
      })
    )
    renderCard()
    const accept = await screen.findByRole('button', { name: '接受' })
    expect(accept.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(accept)
    flushDeferredCommits()
    await waitFor(() => expect(eventRsvp).toHaveBeenCalledTimes(1))
    expect(eventRsvp.mock.calls[0][0]).toMatchObject({ scope: 'this', recurrenceId: origin })
  })

  test('只被邀请了一场、时间又改过：原始起点的时区写法不同也认得出，时间和状态都取这一场的', async () => {
    emailCalendarLink.mockResolvedValue(
      makeLink({
        recurrence_id: '2026-07-20T10:00:00+08:00',
        event: makeEvent({
          recurrence_id: '2026-07-20T02:00:00+00:00',
          dtstart_iso: '2026-07-22T06:00:00+00:00',
          dtend_iso: '2026-07-22T07:00:00+00:00',
          response_status: 'ACCEPTED'
        })
      })
    )
    renderCard()
    const accept = await screen.findByRole('button', { name: '接受' })
    expect(accept.getAttribute('aria-pressed')).toBe('true')
    await waitFor(() =>
      expect(eventsList).toHaveBeenCalledWith({
        fromIso: '2026-07-22T06:00:00+00:00',
        toIso: '2026-07-22T07:00:00+00:00'
      })
    )
  })

  test('in_calendar=false → 三键禁用 + 「尚未同步到日历」, 点了没反应', async () => {
    emailCalendarLink.mockResolvedValue(makeLink({ in_calendar: false, event: null }))
    renderCard()
    const accept = (await screen.findByRole('button', { name: '接受' })) as HTMLButtonElement
    expect(accept.disabled).toBe(true)
    expect(screen.getByText('尚未同步到日历')).toBeTruthy()
    fireEvent.click(accept)
    expect(useToastStore.getState().items).toEqual([])
    expect(eventRsvp).not.toHaveBeenCalled()
  })

  test('窗口零重叠 → 「无冲突」轻量 chip', async () => {
    emailCalendarLink.mockResolvedValue(makeLink())
    eventsList.mockResolvedValue([])
    renderCard()
    expect(await screen.findByText('无冲突')).toBeTruthy()
  })

  test('和日历用同一套规则：已拒绝、全天、跨天的不算；悬停列出重叠的是哪几场', async () => {
    const other = (id: number, over: Partial<CalendarEventOccurrence>): CalendarEventOccurrence =>
      makeOccurrence({ id, ical_uid: `uid-${id}`, summary: `会 ${id}`, ...over })
    emailCalendarLink.mockResolvedValue(makeLink())
    eventsList.mockResolvedValue([
      other(1, {}),
      other(2, { occurrence_start_iso: '2026-07-20T02:10:00+00:00' }),
      other(3, { response_status: 'DECLINED' }),
      other(4, { is_all_day: true }),
      other(5, { occurrence_end_iso: '2026-07-22T03:30:00+00:00' })
    ])
    renderCard()
    const chip = await screen.findByText('与 2 场日程重叠')
    fireEvent.mouseEnter(chip.parentElement!)
    expect(
      screen
        .getByRole('tooltip')
        .textContent?.split('\n')
        .map((line) => line.slice(-3))
    ).toEqual(['会 2', '会 1'])
  })

  test.each([
    ['全天邀请', { is_all_day: true }],
    ['自己已经拒绝', { response_status: 'DECLINED' }]
  ])('%s：不占时间，不显示冲突', async (_name, over) => {
    emailCalendarLink.mockResolvedValue(makeLink({ event: makeEvent(over) }))
    eventsList.mockResolvedValue([makeOccurrence()])
    renderCard()
    await screen.findByText('会议邀请')
    await waitFor(() => expect(settingsGet).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(screen.queryByText(/场日程重叠/)).toBeNull()
    expect(screen.queryByText('无冲突')).toBeNull()
  })

  // 测试环境是洛杉矶时区：UTC 零点换算成本地时间会落到前一天。
  test('全天邀请显示它自己那一天，不受时区影响', async () => {
    emailCalendarLink.mockResolvedValue(
      makeLink({
        event: makeEvent({
          is_all_day: true,
          dtstart_iso: '2026-12-25T00:00:00+00:00',
          dtend_iso: '2026-12-26T00:00:00+00:00'
        })
      })
    )
    eventsList.mockResolvedValue([])
    renderCard()
    expect(await screen.findByText('2026-12-25 全天')).toBeTruthy()
  })

  const focusedDay = async (): Promise<string> => {
    fireEvent.click(await screen.findByRole('button', { name: /在日历中查看/ }))
    return ymd(new Date(useCalendarFocus.getState().consume()!.dateIso))
  }

  test.each(['America/Los_Angeles', 'Asia/Shanghai'])(
    '全天邀请「在日历中查看」：翻到它自己那一天（%s）',
    async (tz) => {
      vi.stubEnv('TZ', tz)
      const allDay = {
        is_all_day: true,
        dtstart_iso: '2026-12-25T00:00:00+00:00',
        dtend_iso: '2026-12-26T00:00:00+00:00'
      }
      emailCalendarLink.mockResolvedValue(makeLink({ event: makeEvent(allDay) }))
      renderCard()
      expect(await focusedDay()).toBe('2026-12-25')
    }
  )

  test('东半球早上：下一场不会选到昨天的全天日程', async () => {
    vi.stubEnv('TZ', 'Asia/Shanghai')
    vi.useFakeTimers({ now: new Date(2026, 11, 25, 7), toFake: ['Date'] })
    emailCalendarLink.mockResolvedValue(series())
    const day = (d: number): CalendarEventOccurrence =>
      makeOccurrence({
        ical_uid: 'uid-invite-1',
        is_all_day: true,
        occurrence_start_iso: `2026-12-${d}T00:00:00+00:00`,
        occurrence_end_iso: `2026-12-${d + 1}T00:00:00+00:00`
      })
    eventsList.mockResolvedValue([day(24), day(25)])
    renderCard()
    expect(await screen.findByText('2026-12-25 全天')).toBeTruthy()
    expect(await focusedDay()).toBe('2026-12-25')
  })

  // task 07-15 问题2 — RSVP 门控 (canRsvpFor 单源): 空 organizer / organizer=
  // 自己 → 整个三键区不渲染 (自建事件经 Exchange 回读 organizer 为空, 点击必
  // 失败)。organizer=他人的行为不变红线由上方「REQUEST 全要素」用例覆盖。
  test('organizer 为空 → RSVP 三键整体不渲染, 信息区/在日历中查看保留', async () => {
    emailCalendarLink.mockResolvedValue(makeLink({ event: makeEvent({ organizer: '' }) }))
    const { container } = renderCard()
    expect(await screen.findByText('会议邀请')).toBeTruthy()
    await waitFor(() => expect(container.querySelector('.btn-rsvp')).toBeNull())
    expect(screen.getByRole('button', { name: /在日历中查看/ })).toBeTruthy()
  })

  test('organizer = 自己 → 无 RSVP 三键', async () => {
    emailCalendarLink.mockResolvedValue(
      makeLink({ event: makeEvent({ organizer: 'mailto:ME@example.test' }) })
    )
    const { container } = renderCard()
    expect(await screen.findByText('会议邀请')).toBeTruthy()
    // settings 异步返回 me@example.test 后三键消失 (加载完成前的瞬时态豁免)
    await waitFor(() => expect(container.querySelector('.btn-rsvp')).toBeNull())
  })
})
