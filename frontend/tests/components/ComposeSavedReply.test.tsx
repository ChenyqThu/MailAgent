// @vitest-environment happy-dom
//
// 回复存成草稿关掉后，再对同一封邮件按回复（compose-v1）：
//   - 同一种方式：接着写那一封，再存替换它，不多出一封；
//   - 那封草稿已经不在草稿箱里：开一封新的回复；
//   - 方式不同：开新的，并用提示条给出「接着写那一封」；
//   - 发出之后不再接着写它。

import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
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
      uploadComposeAttachment: vi.fn()
    },
    settings: { get: vi.fn() }
  }
}))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))
vi.mock('../../src/shared/components/email/EmailBodyFrame', () => ({ EmailBodyFrame: () => null }))

import i18n from '@shared/i18n'
import type { ComposeMode, EmailDetail } from '@shared/api/types'
import { ComposePanel } from '@shared/components/email/compose/ComposePanel'
import { EMAIL_DRAFT_HIDE_SCOPE } from '@shared/components/email/compose/draftActions'
import { __resetPendingSends } from '@shared/components/email/compose/pendingSends'
import { __resetDeferredCommits, setDeferredHidden } from '@shared/lib/deferredCommit'
import { useEmailTabSync } from '@shared/components/email/detail/useEmailTabSync'
import { useActiveEmail } from '@shared/state/active-email'
import { useComposeStore } from '@shared/state/compose'
import { __resetComposeRecovery, readSavedReply } from '@shared/state/compose-recovery'
import { useTabWorkspace } from '@shared/state/tab-workspace'
import { __resetToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const A = 'alice@omadanetworks.com'
const DETAIL = { internal_id: 42, subject: '合同', mailbox: 'INBOX', attachments: [] }

const plan = (mode: ComposeMode): Record<string, unknown> => ({
  internal_id: 42,
  mode,
  to: mode === 'forward' ? [] : [A],
  cc: [],
  bcc: [],
  subject: mode === 'forward' ? 'Fwd: 合同' : 'Re: 合同',
  reply_html: mode === 'forward' ? '' : '<p>AI 写的建议</p>',
  quote_html: '',
  forward_intro_html: '',
  attachments: 0,
  warnings: []
})

function Detail(): React.ReactElement {
  const bodyScopeRef = useRef<HTMLDivElement>(null)
  const sync = useEmailTabSync({
    internalId: 42,
    detailData: DETAIL as unknown as EmailDetail,
    detailIsSuccess: true,
    detailIsPlaceholderData: false,
    bodyScopeRef
  })
  return (
    <>
      <button type="button" onClick={() => sync.handleOpenCompose('reply')}>
        回复原邮件
      </button>
      <button type="button" onClick={() => sync.handleOpenCompose('forward')}>
        转发原邮件
      </button>
      {sync.composeOpenHere && <ComposePanel />}
    </>
  )
}

let qc: QueryClient
const subject = (): HTMLInputElement => screen.getByLabelText('主题')
const panel = (): Element | null => document.querySelector('[aria-label="撰写邮件"]')
/** 草稿箱里有没有 501 这一行。 */
let draftAlive = true

async function saveReplyAndClose(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: '回复原邮件' }))
  await waitFor(() => expect(subject().value).toBe('Re: 合同'))
  fireEvent.change(subject(), { target: { value: '自己改的主题' } })
  fireEvent.keyDown(document.body, { key: 'Escape' })
  await waitFor(() => expect(panel()).toBeNull())
  expect(api.email.draft).toHaveBeenCalledTimes(1)
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetComposeRecovery()
  __resetPendingSends()
  __resetToastStore()
  __resetDeferredCommits()
  draftAlive = true
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  api.email.draftPlan.mockImplementation(async ({ mode }: { mode: ComposeMode }) => plan(mode))
  api.email.draft.mockResolvedValue({ mirror_internal_id: 501 })
  api.email.send.mockResolvedValue({ schedule_id: 's-1', status: 'pending' })
  api.email.get.mockImplementation(async (id: number) =>
    id === 501
      ? draftAlive
        ? { internal_id: 501, subject: '自己改的主题', mailbox: '草稿箱', attachments: [] }
        : null
      : DETAIL
  )
  api.email.body.mockResolvedValue({ content: '', format: 'html' })
  api.settings.get.mockResolvedValue({ userEmail: 'me@omadanetworks.com', signature: null })
  useComposeStore.setState({ open: false, internalId: null, mode: 'reply', passingBy: false })
  useActiveEmail.setState({ activeInternalId: 42, walked: false })
  useTabWorkspace.setState({ tabs: [], domain: 'today', selected: {}, closedStack: [] })
  render(
    <QueryClientProvider client={qc}>
      <Detail />
    </QueryClientProvider>
  )
})
afterEach(() => {
  cleanup()
  document.body.replaceChildren()
})

describe('再按回复', () => {
  test('同一种方式：接着写存过的那一封，再存时替换它', async () => {
    await saveReplyAndClose()
    fireEvent.click(screen.getByRole('button', { name: '回复原邮件' }))
    await waitFor(() => expect(subject().value).toBe('自己改的主题'))
    expect(screen.queryByText(/存过一封/)).toBeNull()
    fireEvent.change(subject(), { target: { value: '接着改' } })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(panel()).toBeNull())
    expect(api.email.draft).toHaveBeenCalledTimes(2)
    expect(api.email.draft.mock.calls[1][0]).toMatchObject({
      subject: '接着改',
      sourceDraftId: 501
    })
  })

  test('没改就关：不再存一封', async () => {
    await saveReplyAndClose()
    fireEvent.click(screen.getByRole('button', { name: '回复原邮件' }))
    await waitFor(() => expect(subject().value).toBe('自己改的主题'))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(panel()).toBeNull())
    expect(api.email.draft).toHaveBeenCalledTimes(1)
  })

  test('那封草稿已经不在草稿箱里：开一封新的回复', async () => {
    await saveReplyAndClose()
    draftAlive = false
    qc.removeQueries({ queryKey: ['email'] })
    fireEvent.click(screen.getByRole('button', { name: '回复原邮件' }))
    await waitFor(() => expect(subject().value).toBe('Re: 合同'))
    expect(readSavedReply({ mode: 'reply', internalId: 42 })).toBeNull()
  })

  test('那封草稿刚删掉、还在撤销窗口里：不接着写它，也不提示', async () => {
    await saveReplyAndClose()
    act(() => setDeferredHidden(EMAIL_DRAFT_HIDE_SCOPE, [501], true))
    fireEvent.click(screen.getByRole('button', { name: '回复原邮件' }))
    await waitFor(() => expect(subject().value).toBe('Re: 合同'))
    await waitFor(() => expect(api.email.get).toHaveBeenCalledWith(501))
    await act(async () => {})
    expect(screen.queryByText(/存过一封/)).toBeNull()
    fireEvent.change(subject(), { target: { value: '重新写' } })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(panel()).toBeNull())
    expect(api.email.draft).toHaveBeenCalledTimes(2)
    expect(api.email.draft.mock.calls[1][0]).toMatchObject({ subject: '重新写' })
    expect(api.email.draft.mock.calls[1][0].sourceDraftId).toBeUndefined()
  })

  test('方式不同：开新的，提示条可以接着写那一封', async () => {
    await saveReplyAndClose()
    fireEvent.click(screen.getByRole('button', { name: '转发原邮件' }))
    await waitFor(() => expect(subject().value).toBe('Fwd: 合同'))
    await screen.findByText(/存过一封「回复」草稿/)
    fireEvent.click(screen.getByRole('button', { name: '接着写那一封' }))
    await waitFor(() => expect(useComposeStore.getState().mode).toBe('reply'))
    await waitFor(() => expect(subject().value).toBe('自己改的主题'))
    expect(api.email.draft).toHaveBeenCalledTimes(1)
  })

  test('发出之后，再按回复是一封新的', async () => {
    await saveReplyAndClose()
    fireEvent.click(screen.getByRole('button', { name: '回复原邮件' }))
    await waitFor(() => expect(subject().value).toBe('自己改的主题'))
    fireEvent.keyDown(document.body, { key: 'Enter', metaKey: true })
    await waitFor(() => expect(api.email.send).toHaveBeenCalledTimes(1))
    expect(api.email.send.mock.calls[0][0]).toMatchObject({ sourceDraftId: 501 })
    await waitFor(() => expect(panel()).toBeNull())
    expect(readSavedReply({ mode: 'reply', internalId: 42 })).toBeNull()
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '回复原邮件' }))
    })
    await waitFor(() => expect(subject().value).toBe('Re: 合同'))
  })
})
