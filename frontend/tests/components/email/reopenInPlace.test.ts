// @vitest-environment happy-dom
//
// 撤销发送时把回复放回哪里：有页面登记自己能打开这封就放在那里，否则回邮件页。

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { QueryClient } from '@tanstack/react-query'

import type { MailApi } from '@shared/api/types'
import type { ComposeTabDraft } from '@shared/components/email/compose/composeTabDraft'
import { registerInPlaceEmail, reopenCompose } from '@shared/components/email/compose/reopenCompose'
import { useActiveEmail } from '@shared/state/active-email'
import { useComposeStore } from '@shared/state/compose'
import { __resetComposeRecovery, peekComposeHandoff } from '@shared/state/compose-recovery'
import { useTabWorkspace } from '@shared/state/tab-workspace'

const PLACE = { mode: 'reply', internalId: 7 } as const
const draft = {
  kind: 'compose',
  mode: 'reply',
  subject: '撤回的回复'
} as unknown as ComposeTabDraft
const showMail = vi.fn()
const putBack = (): boolean =>
  reopenCompose(PLACE, { draft }, { api: {} as MailApi, queryClient: new QueryClient(), showMail })

beforeEach(() => {
  showMail.mockReset()
  __resetComposeRecovery()
  useTabWorkspace.setState({ tabs: [] })
  useActiveEmail.setState({ activeInternalId: 3 })
  useComposeStore.setState({ open: false, internalId: null })
})
let unregister = (): void => {}
afterEach(() => unregister())

test('登记的页面能打开这封：就地放回，不跳转，邮件页选中的不变', () => {
  const open = vi.fn(() => true)
  unregister = registerInPlaceEmail(open)
  expect(putBack()).toBe(true)
  expect(open).toHaveBeenCalledWith(7)
  expect(showMail).not.toHaveBeenCalled()
  expect(useActiveEmail.getState().activeInternalId).toBe(3)
  expect(useComposeStore.getState()).toMatchObject({ open: true, internalId: 7, mode: 'reply' })
  expect(peekComposeHandoff(PLACE)?.draft).toBe(draft)
})

test.each([
  ['从没登记过', (): void => {}],
  [
    '已经注销',
    (): void => {
      registerInPlaceEmail(() => true)()
    }
  ],
  ['登记的页面打不开这封', (): void => void (unregister = registerInPlaceEmail(() => false))]
])('%s：回邮件页放回', (_name, prepare) => {
  prepare()
  expect(putBack()).toBe(true)
  expect(showMail).toHaveBeenCalledTimes(1)
  expect(useActiveEmail.getState().activeInternalId).toBe(7)
  expect(useComposeStore.getState()).toMatchObject({ open: true, internalId: 7 })
})

test('先登记的晚注销，不影响后登记的', () => {
  const first = registerInPlaceEmail(() => false)
  unregister = registerInPlaceEmail(() => true)
  first()
  putBack()
  expect(showMail).not.toHaveBeenCalled()
})
