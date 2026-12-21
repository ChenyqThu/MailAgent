// @vitest-environment happy-dom
//
// 阶段 4 P4-9 — 全局待发提示收到 email.send.cancelled（后台撤回了按规则或授权放行的信）：
// 对应的待发提示收掉，另给一行「按规则排队的信没有发出：原因」；别的排队编号不受影响。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act } from '@testing-library/react'
import { QueryClient } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import type { MailApi, ScheduledSend } from '@shared/api/types'
import {
  __resetPendingSends,
  handleScheduledSendEvent,
  trackScheduledSend
} from '@shared/components/email/compose/pendingSends'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const api = {
  email: { cancelScheduledSend: vi.fn(), getScheduledSend: vi.fn() }
}

function track(scheduleId: string): void {
  trackScheduledSend({ schedule_id: scheduleId, status: 'pending' } as ScheduledSend, {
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
      bodyHtml: '<p>正文不应出现在提示里</p>',
      lineHeightChoice: '',
      attachments: [],
      fwdHydrated: true,
      dirty: true
    },
    payload: null,
    draftRowId: null,
    ctx: { api: api as unknown as MailApi, queryClient: new QueryClient(), showMail: () => {} }
  })
}

function cancelled(scheduleId: string, reason: unknown): void {
  act(() =>
    handleScheduledSendEvent({
      event_type: 'email.send.cancelled',
      ts: 0,
      internal_id: null,
      source: 'test',
      data: { schedule_id: scheduleId, internal_id: -1, cancel_reason: reason }
    })
  )
}

const titles = (): string[] => useToastStore.getState().items.map((i) => i.title)

beforeEach(() => {
  __resetPendingSends()
  __resetToastStore()
  api.email.getScheduledSend.mockResolvedValue({ schedule_id: 's-1', status: 'pending' })
})

afterEach(() => __resetPendingSends())

describe('email.send.cancelled', () => {
  test('收掉对应的待发提示，显示带原因的一行', () => {
    track('s-1')
    expect(titles().some((t) => /秒后发给/.test(t))).toBe(true)
    cancelled('s-1', 'rule_revoked')
    expect(titles().some((t) => /秒后发给/.test(t))).toBe(false)
    expect(titles()).toContain('按规则排队的信没有发出：规则已撤销')
  })

  test.each([
    ['grant_revoked', '授权已撤销'],
    ['restart', '应用重启'],
    ['app_quit', '应用退出'],
    ['stale', '到点后没能及时发出']
  ])('原因 %s 显示为「%s」', (code, text) => {
    track('s-1')
    cancelled('s-1', code)
    expect(titles()).toContain(`按规则排队的信没有发出：${text}`)
  })

  test('不认识的原因不显示后端原文', () => {
    track('s-1')
    cancelled('s-1', 'raw backend english')
    expect(titles().join('|')).not.toContain('raw backend english')
    expect(titles()).toContain('按规则排队的信没有发出：后台已撤回')
  })

  test('别的排队编号的待发提示不受影响', () => {
    track('s-1')
    track('s-2')
    expect(titles().filter((t) => /秒后发给/.test(t))).toHaveLength(2)
    cancelled('s-1', 'stale')
    expect(titles().filter((t) => /秒后发给/.test(t))).toHaveLength(1)
  })

  test('提示里没有主题和正文', () => {
    track('s-1')
    cancelled('s-1', 'restart')
    const all = useToastStore
      .getState()
      .items.map((i) => `${i.title} ${i.detail ?? ''}`)
      .join('|')
    expect(all).not.toContain('季度同步')
    expect(all).not.toContain('正文不应出现')
  })

  test('同一封重复收到事件只提示一次', () => {
    track('s-1')
    cancelled('s-1', 'restart')
    cancelled('s-1', 'restart')
    expect(titles().filter((t) => t.startsWith('按规则排队的信'))).toHaveLength(1)
  })

  test('撤回之后的结果查询不再把它当成失败或撤销处理', async () => {
    track('s-1')
    cancelled('s-1', 'restart')
    handleScheduledSendEvent({
      event_type: 'email.send.failed',
      ts: 0,
      internal_id: null,
      source: 'test',
      data: { schedule_id: 's-1', error_code: 'E_X', error_message: '' }
    })
    expect(titles().some((t) => /没有发给|没有发出$/.test(t) && !t.startsWith('按规则'))).toBe(
      false
    )
  })
})
