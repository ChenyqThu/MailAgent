// @vitest-environment happy-dom
//
// 被规则或「本任务内」授权放行的信：全局待发提示跟着这一行实际到点的时刻走（发出前等待 30 到
// 300 秒），秒数、撤销入口、到点后的结果查询都按它算；人批准的发送仍是 10 秒。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act } from '@testing-library/react'
import { QueryClient } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import type { MailApi, ScheduledSend } from '@shared/api/types'
import {
  __resetPendingSends,
  handleScheduledSendEvent,
  trackScheduledSend,
  undoScheduledSend
} from '@shared/components/email/compose/pendingSends'
import { __resetToastStore, useToastStore, type Toast } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const api = {
  email: { cancelScheduledSend: vi.fn(), getScheduledSend: vi.fn(), draft: vi.fn() }
}

/** `releasedDueAt` 不传 = 人批准的发送。两种情况下这一行自己的到点时间都是 60 秒后。 */
function track(scheduleId: string, releasedDueAt?: number): void {
  const row: ScheduledSend = {
    schedule_id: scheduleId,
    internal_id: -1,
    status: 'pending',
    send_at: new Date(Date.now() + 60_000).toISOString(),
    error_code: null,
    error_message: null
  }
  trackScheduledSend(
    row,
    {
      place: { mode: 'new', internalId: -1 },
      snapshot: {
        kind: 'compose',
        mode: 'new',
        to: ['bob@example.test'],
        cc: [],
        bcc: [],
        subject: '季度同步',
        importance: 'normal',
        ccVisible: false,
        bccVisible: false,
        bodyHtml: '<p>正文</p>',
        lineHeightChoice: '',
        attachments: [],
        fwdHydrated: true,
        dirty: true
      },
      payload: null,
      draftRowId: null,
      ctx: { api: api as unknown as MailApi, queryClient: new QueryClient(), showMail: () => {} }
    },
    releasedDueAt
  )
}

const queued = (): Toast | undefined =>
  useToastStore.getState().items.find((item) => /秒后发给/.test(item.title))

const advance = (ms: number): Promise<void> =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

beforeEach(() => {
  // 时钟只由测试推进：提示上的秒数按剩余时间取整，不能受机器忙闲影响。
  vi.useFakeTimers()
  __resetPendingSends()
  __resetToastStore()
  api.email.cancelScheduledSend.mockReset()
  api.email.getScheduledSend.mockReset()
  api.email.getScheduledSend.mockResolvedValue({ schedule_id: 's-1', status: 'pending' })
  api.email.cancelScheduledSend.mockResolvedValue({ schedule_id: 's-1', status: 'cancelled' })
})

afterEach(() => {
  __resetPendingSends()
  vi.useRealTimers()
})

describe('被放行的信', () => {
  test('提示写实际的秒数，过了 10 秒还在，到点才收掉，之后才开始查结果', async () => {
    track('s-1', Date.now() + 60_000)
    expect(queued()?.title).toBe('「季度同步」60 秒后发给 bob@example.test')
    expect(queued()?.action?.kind).toBe('undo')

    await advance(15_500)
    expect(queued()?.action?.kind).toBe('undo')
    expect(api.email.getScheduledSend).not.toHaveBeenCalled()

    await advance(44_600)
    expect(queued()).toBeUndefined()
    expect(undoScheduledSend('s-1')).toBe(false)
    expect(api.email.cancelScheduledSend).not.toHaveBeenCalled()

    await advance(5_100)
    expect(api.email.getScheduledSend).toHaveBeenCalledWith('s-1')
  })

  test.each([[0], [-3_000]])(
    '登记时已经到点（差 %i 毫秒）：不出待发提示，没有撤销入口，5 秒后照常查结果并报告',
    async (offsetMs) => {
      api.email.getScheduledSend.mockResolvedValue({ schedule_id: 's-1', status: 'sent' })
      // 一闪而过的提示也算：记下登记过程中推出过的每一条
      const pushed: string[] = []
      const stop = useToastStore.subscribe((state) => {
        for (const item of state.items) pushed.push(item.title)
      })
      track('s-1', Date.now() + offsetMs)
      await advance(0)
      stop()
      expect(pushed).toEqual([])
      expect(undoScheduledSend('s-1')).toBe(false)
      expect(api.email.cancelScheduledSend).not.toHaveBeenCalled()

      await advance(4_900)
      expect(api.email.getScheduledSend).not.toHaveBeenCalled()
      await advance(200)
      expect(api.email.getScheduledSend).toHaveBeenCalledWith('s-1')
      expect(useToastStore.getState().items.map((item) => item.title)).toEqual([
        '「季度同步」已发给 bob@example.test'
      ])
    }
  )

  test('第 30 秒撤销：调现有的取消接口一次，提示收掉', async () => {
    track('s-1', Date.now() + 60_000)
    await advance(30_000)
    expect(undoScheduledSend('s-1')).toBe(true)
    await advance(0)
    expect(api.email.cancelScheduledSend).toHaveBeenCalledTimes(1)
    expect(api.email.cancelScheduledSend).toHaveBeenCalledWith('s-1')
    expect(queued()).toBeUndefined()
  })

  test('提示被手动关掉后仍能撤销，重新给出的提示写剩下的秒数', async () => {
    track('s-1', Date.now() + 60_000)
    await advance(20_000)
    act(() => useToastStore.getState().dismiss(queued()!.id))
    expect(queued()).toBeUndefined()

    // 让取消请求挂着，看重新给出的那条提示
    api.email.cancelScheduledSend.mockReturnValue(new Promise(() => {}))
    const pushed: string[] = []
    const stop = useToastStore.subscribe((state) => {
      for (const item of state.items) if (!pushed.includes(item.title)) pushed.push(item.title)
    })
    expect(undoScheduledSend('s-1')).toBe(true)
    stop()
    expect(pushed).toContain('「季度同步」40 秒后发给 bob@example.test')
    expect(api.email.cancelScheduledSend).toHaveBeenCalledWith('s-1')
  })

  test('窗口内被后台撤回：提示立刻收掉，说明原因', async () => {
    track('s-1', Date.now() + 60_000)
    await advance(30_000)
    expect(queued()).toBeDefined()
    act(() =>
      handleScheduledSendEvent({
        event_type: 'email.send.cancelled',
        ts: 0,
        internal_id: null,
        source: 'test',
        data: { schedule_id: 's-1', internal_id: -1, cancel_reason: 'rule_revoked' }
      })
    )
    expect(queued()).toBeUndefined()
    expect(useToastStore.getState().items.map((item) => item.title)).toContain(
      '按规则排队的信没有发出：规则已撤销'
    )
    expect(undoScheduledSend('s-1')).toBe(false)
  })
})

describe('人批准的发送', () => {
  test('不看这一行的到点时间：提示写 10 秒，10 秒后收掉并开始查结果', async () => {
    track('s-1')
    expect(queued()?.title).toBe('「季度同步」10 秒后发给 bob@example.test')

    await advance(10_100)
    expect(queued()).toBeUndefined()
    expect(undoScheduledSend('s-1')).toBe(false)

    await advance(5_100)
    expect(api.email.getScheduledSend).toHaveBeenCalledWith('s-1')
  })
})
