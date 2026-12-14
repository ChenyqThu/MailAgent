// @vitest-environment happy-dom
//
// 撰写内容不丢：
//   - 重启（卸载后重新打开）能接着写，写新邮件也一样；
//   - 预填晚到或失败时，已经输入的内容不被覆盖，也算未保存；
//   - 保存草稿期间继续输入的内容，不会被标成已保存。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { mockDraftPlan, mockDraft, mockSend, mockSettingsGet, mockEmailGet, mockEmailBody } =
  vi.hoisted(() => ({
    mockDraftPlan: vi.fn(),
    mockDraft: vi.fn(),
    mockSend: vi.fn(),
    mockSettingsGet: vi.fn(),
    mockEmailGet: vi.fn(),
    mockEmailBody: vi.fn()
  }))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    email: {
      draftPlan: mockDraftPlan,
      draft: mockDraft,
      send: mockSend,
      get: mockEmailGet,
      body: mockEmailBody
    },
    settings: { get: mockSettingsGet }
  })
}))
vi.mock('../../src/shared/components/email/EmailBodyFrame', () => ({ EmailBodyFrame: () => null }))

import i18n from '@shared/i18n'
import { ComposePanelInner } from '@shared/components/email/compose/ComposePanel'
import { ComposeNewModal } from '@shared/components/email/compose/ComposeNewModal'
import type { ComposeGuardHandle } from '@shared/components/email/compose/useComposeGuard'
import {
  __resetComposeRecovery,
  latestNewSlotKey,
  readRecoverySlot
} from '@shared/state/compose-recovery'
import { useComposeNewStore } from '@shared/state/compose-new'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const PLAN = {
  internal_id: 42,
  mode: 'reply' as const,
  to: ['alice@acme.com'],
  cc: ['carol@acme.com'],
  bcc: [],
  subject: 'Re: 合同审阅',
  reply_html: '<p>建议的回复</p>',
  quote_html: '<blockquote>引用XYZ</blockquote>',
  attachments: 0,
  warnings: []
}

function mount(node: React.ReactNode): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>)
}

const subjectField = (): HTMLInputElement => screen.getByLabelText('主题') as HTMLInputElement
const editSubject = (value: string): void =>
  void fireEvent.change(subjectField(), { target: { value } })
const bodyText = (): string => document.querySelector('.ProseMirror')?.textContent ?? ''

async function editorReady(): Promise<void> {
  await waitFor(() => expect(document.querySelector('.ProseMirror')).toBeTruthy())
}

/** happy-dom 里没法真的打字：用编辑器命令插入，同样触发 update。 */
async function typeBody(text: string): Promise<void> {
  const dom = document.querySelector('.ProseMirror') as HTMLElement & {
    editor: { commands: { insertContentAt: (pos: number, v: string) => void } }
  }
  act(() => dom.editor.commands.insertContentAt(0, `<p>${text}</p>`))
  await waitFor(() => expect(bodyText()).toContain(text))
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetComposeRecovery()
  __resetToastStore()
  useComposeNewStore.setState({ open: false, session: 0, prefillTo: null, prefillCc: null })
  mockDraftPlan.mockResolvedValue(PLAN)
  mockDraft.mockResolvedValue({ success: true, mirror_internal_id: 501 })
  mockSettingsGet.mockResolvedValue({ userEmail: 'me@acme.com', signature: null })
  mockEmailGet.mockResolvedValue({
    internal_id: 99,
    subject: '周报草稿',
    to_addr: 'bob@acme.com',
    cc_addr: '',
    mailbox: '草稿箱',
    attachments: []
  })
  mockEmailBody.mockResolvedValue({ content: '<p>草稿正文</p>', format: 'html' })
})

afterEach(() => cleanup())

describe('重启后恢复 (compose-02)', () => {
  test('写新邮件：输入后重启，再打开时内容还在，可以丢弃、丢弃可以撤销', async () => {
    act(() => useComposeNewStore.getState().openCompose())
    const first = mount(<ComposeNewModal />)
    await editorReady()
    editSubject('没写完的信')
    await typeBody('写到一半')
    // 第二次改动不触发「刚变脏」那次写入，靠节流或关页面时的写入带走。
    act(() => void window.dispatchEvent(new Event('pagehide')))
    expect(readRecoverySlot(latestNewSlotKey() ?? '')?.bodyHtml).toContain('写到一半')
    first.unmount()

    useComposeNewStore.setState({ open: false })
    act(() => useComposeNewStore.getState().openCompose())
    mount(<ComposeNewModal />)
    await waitFor(() => expect(subjectField().value).toBe('没写完的信'))
    await waitFor(() => expect(bodyText()).toContain('写到一半'))
    expect(screen.getByText('已恢复上次没发出的内容')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '丢弃恢复内容' }))
    await waitFor(() => expect(subjectField().value).toBe(''))
    expect(screen.queryByText('已恢复上次没发出的内容')).toBeNull()
    const toast = useToastStore.getState().items.find((i) => i.action?.kind === 'undo')
    act(() => useToastStore.getState().runAction(toast!.id))
    await waitFor(() => expect(subjectField().value).toBe('没写完的信'))
  })

  test('持续输入时按节流写入，不等停下来', async () => {
    mount(<ComposePanelInner internalId={42} mode="reply" onClose={() => {}} />)
    await waitFor(() => expect(subjectField().value).toBe('Re: 合同审阅'))
    editSubject('第一版')
    await waitFor(() => expect(readRecoverySlot('reply:42')?.subject).toBe('第一版'))
    editSubject('第二版')
    await waitFor(() => expect(readRecoverySlot('reply:42')?.subject).toBe('第二版'), {
      timeout: 2000
    })
  })

  test('带预填收件人打开新邮件 → 不接着写上次没写完的', async () => {
    act(() => useComposeNewStore.getState().openCompose())
    const first = mount(<ComposeNewModal />)
    await editorReady()
    editSubject('没写完的信')
    first.unmount()
    useComposeNewStore.setState({ open: false })
    act(() => useComposeNewStore.getState().openCompose('bob@acme.com'))
    mount(<ComposeNewModal />)
    await waitFor(() => expect(screen.getByText('bob@acme.com')).toBeTruthy())
    expect(subjectField().value).toBe('')
  })

  test('正常关掉之后不留恢复内容', async () => {
    const guard: React.MutableRefObject<ComposeGuardHandle | null> = { current: null }
    const onClose = vi.fn()
    mount(<ComposePanelInner internalId={42} mode="reply" onClose={onClose} guardRef={guard} />)
    await waitFor(() => expect(subjectField().value).toBe('Re: 合同审阅'))
    editSubject('改了')
    await waitFor(() => expect(readRecoverySlot('reply:42')).not.toBeNull())
    await act(async () => guard.current?.attemptClose(onClose))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    cleanup()
    expect(readRecoverySlot('reply:42')).toBeNull()
  })
})

describe('预填晚到或失败 (compose-04)', () => {
  test('加载中已经输入 → 算未保存；预填到了之后合并，不覆盖正文', async () => {
    let resolvePlan!: (v: unknown) => void
    mockDraftPlan.mockImplementation(() => new Promise((r) => (resolvePlan = r)))
    const guard: React.MutableRefObject<ComposeGuardHandle | null> = { current: null }
    mount(<ComposePanelInner internalId={42} mode="reply" onClose={() => {}} guardRef={guard} />)
    await editorReady()
    expect(screen.getByTestId('compose-body-skeleton')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^发送$/ }).getAttribute('aria-disabled')).toBe(
      'true'
    )
    await typeBody('我先写的')
    expect(guard.current?.isDirty()).toBe(true)

    await act(async () => resolvePlan(PLAN))
    await waitFor(() => expect(screen.getByText('alice@acme.com')).toBeTruthy())
    expect(subjectField().value).toBe('Re: 合同审阅')
    expect(bodyText()).toContain('我先写的')
    expect(bodyText()).not.toContain('建议的回复')

    fireEvent.click(screen.getByRole('button', { name: '插入建议回复' }))
    await waitFor(() => expect(bodyText()).toContain('建议的回复'))
    expect(bodyText()).toContain('我先写的')
    expect(screen.queryByRole('button', { name: '插入建议回复' })).toBeNull()
  })

  test('预填失败后写的内容关闭时存成草稿；重新加载成功不覆盖', async () => {
    mockDraftPlan.mockRejectedValueOnce(new Error('boom'))
    const guard: React.MutableRefObject<ComposeGuardHandle | null> = { current: null }
    mount(<ComposePanelInner internalId={42} mode="reply" onClose={() => {}} guardRef={guard} />)
    await waitFor(() => expect(screen.getByRole('button', { name: '重新加载' })).toBeTruthy())
    editSubject('我自己写的主题')
    await typeBody('我自己写的正文')
    expect(guard.current?.isDirty()).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    await waitFor(() => expect(screen.getByText('alice@acme.com')).toBeTruthy())
    expect(subjectField().value).toBe('我自己写的主题')
    expect(bodyText()).toContain('我自己写的正文')

    await act(async () => guard.current?.attemptClose(() => {}))
    const payload = mockDraft.mock.calls[0][0]
    expect(payload).toMatchObject({ to: ['alice@acme.com'], subject: '我自己写的主题' })
    expect(payload.bodyHtml).toContain('我自己写的正文')
    expect(payload.bodyHtml).toContain('引用XYZ')
  })

  test('加载中就关闭 → 等预填到了再存，草稿不缺收件人和引用', async () => {
    let resolvePlan!: (v: unknown) => void
    mockDraftPlan.mockImplementation(() => new Promise((r) => (resolvePlan = r)))
    const guard: React.MutableRefObject<ComposeGuardHandle | null> = { current: null }
    const proceed = vi.fn()
    mount(<ComposePanelInner internalId={42} mode="reply" onClose={() => {}} guardRef={guard} />)
    await editorReady()
    await typeBody('我先写的')
    act(() => guard.current?.attemptClose(proceed))
    expect(mockDraft).not.toHaveBeenCalled()
    await act(async () => resolvePlan(PLAN))
    await waitFor(() => expect(proceed).toHaveBeenCalled())
    const payload = mockDraft.mock.calls[0][0]
    expect(payload.to).toEqual(['alice@acme.com'])
    expect(payload.bodyHtml).toContain('我先写的')
    expect(payload.bodyHtml).toContain('引用XYZ')
  })

  test('预填没到就重启 → 恢复时合并预填，收件人不会是空的', async () => {
    mockDraftPlan.mockImplementationOnce(() => new Promise(() => {}))
    const first = mount(<ComposePanelInner internalId={42} mode="reply" onClose={() => {}} />)
    await editorReady()
    await typeBody('我先写的')
    first.unmount()

    mount(<ComposePanelInner internalId={42} mode="reply" onClose={() => {}} />)
    await waitFor(() => expect(screen.getByText('alice@acme.com')).toBeTruthy())
    expect(bodyText()).toContain('我先写的')
    expect(subjectField().value).toBe('Re: 合同审阅')
  })
})

describe('内容还没放回表单时 (compose-02)', () => {
  /** 留下一份写完整的回复：预填当时已经到过，用户删掉了抄送、改了主题和正文。 */
  async function leaveReply(): Promise<void> {
    const first = mount(<ComposePanelInner internalId={42} mode="reply" onClose={() => {}} />)
    await waitFor(() => expect(subjectField().value).toBe('Re: 合同审阅'))
    fireEvent.click(screen.getByLabelText('移除 carol@acme.com'))
    editSubject('我改的主题')
    await typeBody('我写的正文')
    first.unmount()
  }

  test('恢复时预填失败，重新加载成功 → 不盖掉恢复的内容，也不把删掉的抄送加回来', async () => {
    await leaveReply()
    mockDraftPlan.mockRejectedValueOnce(new Error('boom'))
    mount(<ComposePanelInner internalId={42} mode="reply" onClose={() => {}} />)
    await waitFor(() => expect(subjectField().value).toBe('我改的主题'))
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: '重新加载' })).toBeNull())
    // 引用块到了，说明预填已经落进表单。
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /引用/, expanded: true })).toBeTruthy()
    )
    expect(subjectField().value).toBe('我改的主题')
    expect(bodyText()).toContain('我写的正文')
    expect(screen.queryByText('carol@acme.com')).toBeNull()
  })

  test('恢复完成之前就按 Esc → 等放回来再存成草稿，不会清掉', async () => {
    await leaveReply()
    let resolvePlan!: (v: unknown) => void
    mockDraftPlan.mockImplementation(() => new Promise((r) => (resolvePlan = r)))
    const onClose = vi.fn()
    mount(<ComposePanelInner internalId={42} mode="reply" onClose={onClose} />)
    await editorReady()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()
    expect(readRecoverySlot('reply:42')?.subject).toBe('我改的主题')
    await act(async () => resolvePlan(PLAN))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(mockDraft.mock.calls[0][0]).toMatchObject({ subject: '我改的主题', cc: [] })
    expect(mockDraft.mock.calls[0][0].bodyHtml).toContain('我写的正文')
  })

  test('恢复完成之前丢弃再撤销，原处又有了新内容 → 丢弃的那份留到下次写新邮件', async () => {
    await leaveReply()
    mockDraftPlan.mockImplementationOnce(() => new Promise(() => {}))
    const second = mount(<ComposePanelInner internalId={42} mode="reply" onClose={() => {}} />)
    await editorReady()
    fireEvent.click(screen.getByRole('button', { name: '丢弃' }))
    second.unmount()

    mount(<ComposePanelInner internalId={42} mode="reply" onClose={() => {}} />)
    await waitFor(() => expect(subjectField().value).toBe('Re: 合同审阅'))
    editSubject('重新写的')
    const toast = useToastStore.getState().items.find((i) => i.action?.label === '撤销')
    await act(async () => useToastStore.getState().runAction(toast!.id))
    expect(subjectField().value).toBe('重新写的')
    expect(readRecoverySlot(latestNewSlotKey() ?? '')).toMatchObject({
      subject: '我改的主题',
      dirty: true
    })
  })

  test('草稿打不开时关闭 → 能关掉，没保存的改动留着下次恢复', async () => {
    const first = mount(<ComposePanelInner internalId={99} mode="draft-edit" onClose={() => {}} />)
    await waitFor(() => expect(subjectField().value).toBe('周报草稿'))
    editSubject('没保存的主题')
    first.unmount()

    mockEmailBody.mockRejectedValueOnce(new Error('boom'))
    const onClose = vi.fn()
    const second = mount(<ComposePanelInner internalId={99} mode="draft-edit" onClose={onClose} />)
    await waitFor(() => expect(screen.getByText('没能打开这封草稿')).toBeTruthy())
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(mockDraft).not.toHaveBeenCalled()
    second.unmount()

    mount(<ComposePanelInner internalId={99} mode="draft-edit" onClose={() => {}} />)
    await waitFor(() => expect(subjectField().value).toBe('没保存的主题'))
  })
})

describe('保存期间继续输入 (compose-11)', () => {
  test('草稿编辑：保存请求期间改的内容仍算未保存，关闭时会再存一次', async () => {
    let resolveDraft!: (v: unknown) => void
    mockDraft.mockImplementationOnce(() => new Promise((r) => (resolveDraft = r)))
    const guard: React.MutableRefObject<ComposeGuardHandle | null> = { current: null }
    mount(
      <ComposePanelInner internalId={99} mode="draft-edit" onClose={() => {}} guardRef={guard} />
    )
    await waitFor(() => expect(subjectField().value).toBe('周报草稿'))
    editSubject('第一版')
    fireEvent.keyDown(document.body, { key: 's', metaKey: true })
    await waitFor(() => expect(mockDraft).toHaveBeenCalledTimes(1))
    editSubject('第二版')
    await act(async () => resolveDraft({ success: true, mirror_internal_id: 501 }))

    expect(guard.current?.isDirty()).toBe(true)
    expect(readRecoverySlot('draft:501')?.subject).toBe('第二版')
    expect(readRecoverySlot('draft:99')).toBeNull()

    const proceed = vi.fn()
    await act(async () => guard.current?.attemptClose(proceed))
    await waitFor(() => expect(proceed).toHaveBeenCalled())
    expect(mockDraft.mock.calls[0][0].subject).toBe('第一版')
    // 第二次替换的是刚存成的那一行，不会多出一封草稿。
    expect(mockDraft.mock.calls[1][0]).toMatchObject({ subject: '第二版', sourceDraftId: 501 })
  })

  test('没有新的输入 → 保存后就是已保存', async () => {
    const guard: React.MutableRefObject<ComposeGuardHandle | null> = { current: null }
    mount(
      <ComposePanelInner internalId={99} mode="draft-edit" onClose={() => {}} guardRef={guard} />
    )
    await waitFor(() => expect(subjectField().value).toBe('周报草稿'))
    editSubject('第一版')
    fireEvent.keyDown(document.body, { key: 's', metaKey: true })
    await waitFor(() => expect(guard.current?.isDirty()).toBe(false))
    expect(readRecoverySlot('draft:501')).toBeNull()
  })
})
