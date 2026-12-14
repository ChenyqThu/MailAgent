// @vitest-environment happy-dom
//
// 放不回原处、又拼不出草稿内容时，内容已经进了新邮件的恢复槽：提示照实说去处，
// 不能说成「没能撤销」（从撤销发送走到这里时，那句话会让人以为信还会发出去）。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'

import type { MailApi } from '@shared/api/types'
import i18n from '@shared/i18n'
import { putBackCompose } from '@shared/components/email/compose/draftActions'
import type { ComposeTabDraft } from '@shared/components/email/compose/composeTabDraft'
import { registerLiveComposer } from '@shared/components/email/compose/reopenCompose'
import { latestNewSlotKey, readRecoverySlot } from '@shared/state/compose-recovery'
import { useComposeNewStore } from '@shared/state/compose-new'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

afterEach(() => {
  __resetToastStore()
  localStorage.clear()
})

const snapshot = {
  kind: 'compose',
  mode: 'reply',
  to: ['a@example.com'],
  cc: [],
  bcc: [],
  subject: '没放回去的回复',
  importance: 'normal',
  ccVisible: false,
  bccVisible: false,
  bodyHtml: '<p>正文</p>',
  lineHeightChoice: '',
  attachments: [],
  fwdHydrated: true,
  dirty: true
} as unknown as ComposeTabDraft

describe('putBackCompose：放不回、也存不成草稿', () => {
  test('说明内容留着、下次写邮件接着写，并给「写邮件」入口；不说「没能撤销」', () => {
    const place = { mode: 'reply', internalId: 7 } as const
    const unregister = registerLiveComposer(place, {
      isDirty: () => true,
      remount: vi.fn(),
      switchMode: vi.fn()
    })
    putBackCompose({
      place,
      snapshot,
      payload: null,
      ctx: { api: {} as MailApi, queryClient: new QueryClient(), showMail: () => {} }
    })
    unregister()

    const key = latestNewSlotKey()
    expect(key).not.toBeNull()
    expect(readRecoverySlot(key!)?.subject).toBe('没放回去的回复')
    const [toast] = useToastStore.getState().items
    expect(toast.title).toBe('原来的位置正被占用，内容已经留着，下次写邮件时会接着写')
    expect(toast.variant).not.toBe('error')
    expect(toast.action?.label).toBe('写邮件')
    toast.action?.onClick()
    expect(useComposeNewStore.getState().open).toBe(true)
  })
})
