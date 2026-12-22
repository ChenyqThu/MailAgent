// @vitest-environment happy-dom
//
// 撰写面板嵌在邮件页以外时用的两个可选回调（onSent、onSnapshot）；不传时存取行为不变。

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { api } = vi.hoisted(() => ({
  api: {
    email: {
      draftPlan: vi.fn(),
      draft: vi.fn(),
      send: vi.fn(),
      get: vi.fn(),
      body: vi.fn(),
      cancelScheduledSend: vi.fn(),
      getScheduledSend: vi.fn()
    },
    settings: { get: vi.fn() }
  }
}))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))
vi.mock('../../src/shared/components/email/EmailBodyFrame', () => ({ EmailBodyFrame: () => null }))

import i18n from '@shared/i18n'
import { ComposePanel } from '@shared/components/email/compose/ComposePanel'
import { __resetPendingSends } from '@shared/components/email/compose/pendingSends'
import { useComposeStore } from '@shared/state/compose'
import { __resetComposeRecovery, readRecoverySlot } from '@shared/state/compose-recovery'
import { useTabWorkspace } from '@shared/state/tab-workspace'
import { getObjectTab, openObjectTab } from '@shared/state/tab-workspace-bridge'
import { __resetToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const PLACE = { mode: 'reply', internalId: 42 }

function mount(props: React.ComponentProps<typeof ComposePanel> = {}): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(
    <QueryClientProvider client={qc}>
      <ComposePanel {...props} />
    </QueryClientProvider>
  )
}

async function editSubject(value: string): Promise<void> {
  const field = (): HTMLInputElement => screen.getByLabelText('主题') as HTMLInputElement
  await waitFor(() => expect(field().value).toBe('Re: 报价'))
  fireEvent.change(field(), { target: { value } })
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetComposeRecovery()
  __resetPendingSends()
  __resetToastStore()
  useTabWorkspace.setState({ tabs: [] })
  api.email.draftPlan.mockResolvedValue({
    internal_id: 42,
    mode: 'reply',
    to: ['bob@omadanetworks.com'],
    cc: [],
    bcc: [],
    subject: 'Re: 报价',
    reply_html: '',
    quote_html: '',
    attachments: 0,
    warnings: []
  })
  api.email.send.mockResolvedValue({ schedule_id: 's-1', status: 'pending' })
  api.email.getScheduledSend.mockResolvedValue({ schedule_id: 's-1', status: 'pending' })
  api.settings.get.mockResolvedValue({ userEmail: 'me@omadanetworks.com', signature: null })
  useComposeStore.getState().openCompose(42, 'reply')
})

afterEach(() => {
  cleanup()
  useComposeStore.getState().closeCompose()
})

test('写了一半关掉面板：没有标签也把现场交给 onSnapshot', async () => {
  const onSnapshot = vi.fn()
  mount({ onSnapshot })
  await editSubject('写了一半')
  act(() => useComposeStore.getState().closeCompose())
  expect(onSnapshot).toHaveBeenLastCalledWith(
    PLACE,
    expect.objectContaining({ subject: '写了一半', dirty: true, mode: 'reply' })
  )
})

test('发出后：现场作废，再报告发的是哪一封', async () => {
  const onSnapshot = vi.fn()
  const onSent = vi.fn()
  mount({ onSnapshot, onSent })
  await editSubject('写好了')
  fireEvent.click(screen.getByRole('button', { name: /^发送$/ }))
  await waitFor(() => expect(onSent).toHaveBeenCalledWith(PLACE))
  expect(onSnapshot).toHaveBeenLastCalledWith(PLACE, null)
  expect(useComposeStore.getState().open).toBe(false)
  expect(readRecoverySlot('reply:42')).toBeNull()
})

test('不传回调：现场照旧写进标签和恢复槽', async () => {
  openObjectTab('email', 42)
  mount()
  await editSubject('写了一半')
  act(() => useComposeStore.getState().closeCompose())
  expect(getObjectTab('email', 42)?.draft).toMatchObject({ subject: '写了一半', dirty: true })
  expect(readRecoverySlot('reply:42')?.subject).toBe('写了一半')
})
