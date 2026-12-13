// @vitest-environment happy-dom
//
// 资料库「用邮件发送」→ 写新邮件预填附件（r2-library-n04）：
//   · 打开时附件已经在：库内文件走 `{library_file_id}`，邮件附件投影走 `{attachment_id}`；
//   · 预填不算改动：什么都没写就关，直接关、不存草稿（同预填收件人）；
//   · 已经开着一封时再送一个文件，追加到这一封，不换掉已有的附件。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { mockSend, mockSettingsGet, mockDraftPlan, mockEmailGet, mockDraft } = vi.hoisted(() => ({
  mockSend: vi.fn(),
  mockSettingsGet: vi.fn(),
  mockDraftPlan: vi.fn(),
  mockEmailGet: vi.fn(),
  mockDraft: vi.fn()
}))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    email: { send: mockSend, draftPlan: mockDraftPlan, get: mockEmailGet, draft: mockDraft },
    settings: { get: mockSettingsGet }
  })
}))
vi.mock('../../src/shared/components/email/EmailBodyFrame', () => ({ EmailBodyFrame: () => null }))

import i18n from '@shared/i18n'
import { ComposeNewModal } from '../../src/shared/components/email/compose/ComposeNewModal'
import { __resetPendingSends } from '../../src/shared/components/email/compose/pendingSends'
import { __resetComposeRecovery } from '../../src/shared/state/compose-recovery'
import {
  closeNewCompose,
  openNewComposeWithAttachments,
  useComposeNewStore
} from '../../src/shared/state/compose-new'

await i18n.changeLanguage('zh-CN')

function renderModal(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(
    <QueryClientProvider client={qc}>
      <ComposeNewModal />
    </QueryClientProvider>
  )
}

async function addRecipient(addr: string): Promise<void> {
  const input = screen.getByLabelText('收件人') as HTMLInputElement
  fireEvent.change(input, { target: { value: addr } })
  fireEvent.keyDown(input, { key: 'Enter' })
  await waitFor(() => expect(screen.getByText(addr)).toBeTruthy())
}

async function send(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: /^发送$/ }))
  fireEvent.click(screen.getByRole('button', { name: /^发送给/ }))
  await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1))
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetComposeRecovery()
  __resetPendingSends()
  closeNewCompose()
  mockSettingsGet.mockResolvedValue({ userEmail: 'me@acme.com', signature: null })
  mockSend.mockResolvedValue({ schedule_id: 's-1', status: 'pending' })
})
afterEach(() => {
  cleanup()
  closeNewCompose()
})

describe('写新邮件 — 预填附件', () => {
  test('库内文件：打开就带着附件，发送时是 {library_file_id}', async () => {
    act(() =>
      openNewComposeWithAttachments([{ filename: '报价.pdf', size: 2048, libraryFileId: 5 }])
    )
    renderModal()
    await waitFor(() => expect(screen.getByText('报价.pdf')).toBeTruthy())
    await addRecipient('bob@acme.com')
    await send()
    expect(mockSend.mock.calls[0][0].attachments).toEqual([{ library_file_id: 5 }])
  })

  test('邮件附件投影：走 {attachment_id}', async () => {
    act(() => openNewComposeWithAttachments([{ filename: 'scan.png', size: 10, attachmentId: 77 }]))
    renderModal()
    await waitFor(() => expect(screen.getByText('scan.png')).toBeTruthy())
    await addRecipient('bob@acme.com')
    await send()
    expect(mockSend.mock.calls[0][0].attachments).toEqual([{ attachment_id: 77 }])
  })

  test('预填不算改动：什么都没写就关，直接关、不存草稿', async () => {
    act(() => openNewComposeWithAttachments([{ filename: 'a.pdf', size: 1, libraryFileId: 1 }]))
    renderModal()
    await waitFor(() => expect(screen.getByText('a.pdf')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: i18n.t('compose.close') }))
    await waitFor(() => expect(useComposeNewStore.getState().open).toBe(false))
    expect(mockDraft).not.toHaveBeenCalled()
  })

  test('已经开着一封：再送一个文件，追加到这一封', async () => {
    act(() => openNewComposeWithAttachments([{ filename: 'a.pdf', size: 1, libraryFileId: 1 }]))
    renderModal()
    await waitFor(() => expect(screen.getByText('a.pdf')).toBeTruthy())
    const session = useComposeNewStore.getState().session
    act(() => openNewComposeWithAttachments([{ filename: 'b.pdf', size: 1, libraryFileId: 2 }]))
    await waitFor(() => expect(screen.getByText('b.pdf')).toBeTruthy())
    expect(screen.getByText('a.pdf')).toBeTruthy()
    expect(useComposeNewStore.getState().session).toBe(session)
  })

  test('已经开着一封：同一个文件再送一次，不重复附上', async () => {
    act(() => openNewComposeWithAttachments([{ filename: 'a.pdf', size: 1, libraryFileId: 1 }]))
    renderModal()
    await waitFor(() => expect(screen.getByText('a.pdf')).toBeTruthy())
    act(() => openNewComposeWithAttachments([{ filename: 'a.pdf', size: 1, libraryFileId: 1 }]))
    act(() => openNewComposeWithAttachments([{ filename: 'scan.png', size: 1, attachmentId: 7 }]))
    act(() => openNewComposeWithAttachments([{ filename: 'scan.png', size: 1, attachmentId: 7 }]))
    await waitFor(() => expect(screen.getByText('scan.png')).toBeTruthy())
    await addRecipient('bob@acme.com')
    await send()
    expect(mockSend.mock.calls[0][0].attachments).toEqual([
      { library_file_id: 1 },
      { attachment_id: 7 }
    ])
  })

  test('关掉清空预填：下一次写新邮件不带上一次的附件', () => {
    act(() => openNewComposeWithAttachments([{ filename: 'a.pdf', size: 1, libraryFileId: 1 }]))
    act(() => closeNewCompose())
    expect(useComposeNewStore.getState().prefillAttachments).toBeNull()
    act(() => useComposeNewStore.getState().openCompose())
    expect(useComposeNewStore.getState().prefillAttachments).toBeNull()
  })
})
