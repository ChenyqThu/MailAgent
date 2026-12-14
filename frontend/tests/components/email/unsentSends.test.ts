// @vitest-environment happy-dom
//
// 「有 N 封没发出」标记：内容已经在同一处接着写、发出去（恢复槽被清掉）之后，不能还说没发出。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { renderHook } from '@testing-library/react'

const { putBackCompose } = vi.hoisted(() => ({ putBackCompose: vi.fn() }))
vi.mock('@shared/components/email/compose/draftActions', () => ({ putBackCompose }))

import type { ComposeTabDraft } from '@shared/components/email/compose/composeTabDraft'
import type { ComposeContext } from '@shared/components/email/compose/reopenCompose'
import {
  __resetUnsentSends,
  noteUnsentSend,
  reopenUnsentSend,
  useUnsentSendCount
} from '@shared/components/email/compose/unsentSends'
import { clearRecoverySlot, writeRecoverySlot } from '@shared/state/compose-recovery'

afterEach(() => {
  __resetUnsentSends()
  putBackCompose.mockReset()
  localStorage.clear()
})

const snapshot = {
  kind: 'compose',
  mode: 'reply',
  to: ['a@example.com'],
  cc: [],
  bcc: [],
  subject: '没发出的信',
  importance: 'normal',
  ccVisible: false,
  bccVisible: false,
  bodyHtml: '<p>正文</p>',
  lineHeightChoice: '',
  attachments: [],
  fwdHydrated: true,
  dirty: true
} as unknown as ComposeTabDraft
const ctx = {} as ComposeContext

function note(slotKey: string, internalId: number): void {
  writeRecoverySlot(slotKey, snapshot)
  noteUnsentSend({ slotKey, place: { mode: 'reply', internalId }, snapshot, ctx })
}

describe('没发出的信的标记', () => {
  test('内容已经接着写完发走（恢复槽清掉了）：不再计数', () => {
    note('reply:1', 1)
    note('reply:2', 2)
    const { result, rerender } = renderHook(() => useUnsentSendCount())
    expect(result.current).toBe(2)
    clearRecoverySlot('reply:1')
    rerender()
    expect(result.current).toBe(1)
  })

  test('点标记：跳过已经没有内容的，放回下一封还在的', () => {
    note('reply:1', 1)
    note('reply:2', 2)
    clearRecoverySlot('reply:1')
    reopenUnsentSend()
    expect(putBackCompose).toHaveBeenCalledTimes(1)
    expect(putBackCompose.mock.calls[0][0].place).toEqual({ mode: 'reply', internalId: 2 })
    const { result } = renderHook(() => useUnsentSendCount())
    expect(result.current).toBe(0)
  })
})
