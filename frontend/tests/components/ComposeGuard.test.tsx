// @vitest-environment happy-dom
//
// 关闭撰写：
//   - 预填/回填不算改动 (reply plan + draft-edit body 两例) → 直接关，不存草稿。
//   - 有改动 → 先存成服务器草稿再关；存不成就留在撰写里。
//   - 「丢弃」立即关闭，8 秒内可撤销。
//   - 新邮件浮窗 scrim/× 走同一个守卫。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within
} from '@testing-library/react'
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

vi.mock('../../src/shared/components/email/EmailBodyFrame', () => ({
  EmailBodyFrame: () => null
}))

import i18n from '@shared/i18n'
import {
  ComposePanel,
  ComposePanelInner
} from '../../src/shared/components/email/compose/ComposePanel'
import { ComposeNewModal } from '../../src/shared/components/email/compose/ComposeNewModal'
import { useComposeStore } from '../../src/shared/state/compose'
import { useComposeNewStore } from '../../src/shared/state/compose-new'
import { useComposeGuard } from '../../src/shared/components/email/compose/useComposeGuard'
import { __resetComposeRecovery } from '../../src/shared/state/compose-recovery'
import { __resetPendingSends } from '../../src/shared/components/email/compose/pendingSends'
import { __resetToastStore, useToastStore } from '../../src/shared/state/toast'

await i18n.changeLanguage('zh-CN')

function renderWithClient(node: React.ReactNode): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>)
}

const PLAN = {
  internal_id: 42,
  mode: 'reply' as const,
  to: ['alice@acme.com'],
  cc: [],
  bcc: [],
  subject: 'Re: 合同审阅',
  reply_html: '<p>你好</p>',
  forward_intro_html: '',
  attachments: 0,
  warnings: []
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetComposeRecovery()
  __resetPendingSends()
  __resetToastStore()
  mockDraftPlan.mockResolvedValue(PLAN)
  mockDraft.mockResolvedValue({ success: true })
  mockSend.mockResolvedValue({ schedule_id: 's-1', status: 'pending' })
  mockSettingsGet.mockResolvedValue({ userEmail: 'me@acme.com', signature: null })
  mockEmailGet.mockResolvedValue({ internal_id: 42, attachments: [] })
  mockEmailBody.mockResolvedValue({ content: '<p>草稿正文</p>', format: 'html' })
  useComposeStore.setState({ open: false, internalId: null, mode: 'reply' })
})

afterEach(() => cleanup())

// 打开 reply overlay + 等预填落地 (subject chip 出现)。
async function openReply(): Promise<void> {
  act(() => useComposeStore.getState().openCompose(42, 'reply'))
  renderWithClient(<ComposePanel />)
  await waitFor(() => expect(screen.getByText('alice@acme.com')).toBeTruthy())
}

// 改主题 = 一个可靠的「用户编辑」信号 (纯 input, 不依赖 TipTap 在 happy-dom 的行为)。
function editSubject(value: string): void {
  fireEvent.change(screen.getByLabelText('主题'), { target: { value } })
}

describe('ComposePanel 离开守卫 — 预填不标脏', () => {
  test('reply 预填后未编辑 → 丢弃直接关闭, 不存草稿 (旧坑回归守护)', async () => {
    await openReply()
    fireEvent.click(screen.getByRole('button', { name: /^丢弃$/ }))
    await waitFor(() => expect(document.querySelector('[aria-label="撰写邮件"]')).toBeNull())
  })

  test('draft-edit 回填后未编辑 → ESC 直接关闭, 不存草稿', async () => {
    const onClose = vi.fn()
    mockEmailGet.mockResolvedValue({
      internal_id: 99,
      subject: '周报草稿',
      to_addr: '"bob@acme.com" <bob@acme.com>',
      cc_addr: '',
      mailbox: '草稿箱',
      is_important: false,
      attachments: []
    })
    renderWithClient(<ComposePanelInner internalId={99} mode="draft-edit" onClose={onClose} />)
    await waitFor(() => expect(screen.getByText('bob@acme.com')).toBeTruthy())
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(mockDraft).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('ComposePanel 离开守卫 — 有改动就存成草稿再关', () => {
  function panel(): Element | null {
    return document.querySelector('[aria-label="撰写邮件"]')
  }
  function toastTitles(): string[] {
    return useToastStore.getState().items.map((i) => i.title)
  }

  test('Esc → 存成草稿后关闭，不弹窗，提示带「打开草稿」和「丢弃」', async () => {
    mockDraft.mockResolvedValue({ success: true, mirror_internal_id: 501 })
    await openReply()
    editSubject('改了主题XYZ')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(panel()).toBeNull())
    expect(mockDraft).toHaveBeenCalledTimes(1)
    expect(mockDraft.mock.calls[0][0].subject).toBe('改了主题XYZ')
    const toast = useToastStore.getState().items.find((i) => i.title === '已存为草稿')
    expect(toast?.action?.label).toBe('打开草稿')
    expect(toast?.secondaryAction?.label).toBe('丢弃')
  })

  test('收件人框里没写完的文字存不进草稿：关闭时说明；没有别的改动时也说明', async () => {
    mockDraft.mockResolvedValue({ success: true, mirror_internal_id: 501 })
    await openReply()
    fireEvent.change(screen.getByLabelText('收件人'), { target: { value: 'zhang' } })
    editSubject('改了')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(panel()).toBeNull())
    const saved = useToastStore.getState().items.find((i) => i.title === '已存为草稿')
    expect(saved?.detail).toBe('收件人框里没写完的「zhang」没有保存')

    cleanup()
    __resetToastStore()
    mockDraft.mockClear()
    await openReply()
    fireEvent.change(screen.getByLabelText('收件人'), { target: { value: 'li' } })
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(panel()).toBeNull())
    expect(mockDraft).not.toHaveBeenCalled()
    expect(toastTitles()).toEqual(['收件人框里没写完的「li」没有保存'])
  })

  test('存草稿失败 → 面板已经关了，提示失败并能重新打开，内容还在', async () => {
    mockDraft.mockRejectedValue(Object.assign(new Error('boom'), { code: 'E_AUTH' }))
    await openReply()
    editSubject('改了')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(panel()).toBeNull())
    await waitFor(() => expect(toastTitles()).toContain('草稿没能保存，内容已保留'))
    // 只有一条失败提示（保存本身不再另报一次）。
    expect(toastTitles().filter((title) => title === '草稿没能保存，内容已保留')).toHaveLength(1)
    const failed = useToastStore.getState().items.find((i) => i.title === '草稿没能保存，内容已保留')
    expect(failed?.action?.label).toBe('重新打开')
    act(() => useToastStore.getState().runAction(failed!.id))
    await waitFor(() =>
      expect((screen.getByLabelText('主题') as HTMLInputElement).value).toBe('改了')
    )
  })

  test('关闭不等邮件服务器：草稿还没存好面板就关了，存好后再提示', async () => {
    let resolveDraft!: (v: unknown) => void
    mockDraft.mockImplementation(() => new Promise((r) => (resolveDraft = r)))
    await openReply()
    editSubject('改了')
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(panel()).toBeNull())
    await waitFor(() => expect(mockDraft).toHaveBeenCalledTimes(1))
    expect(mockDraft.mock.calls[0][0].subject).toBe('改了')
    expect(toastTitles()).not.toContain('已存为草稿')
    await act(async () => resolveDraft({ success: true, mirror_internal_id: 501 }))
    await waitFor(() => expect(toastTitles()).toContain('已存为草稿'))
  })

  test('丢弃 → 立即关闭、不存草稿；撤销把内容放回撰写窗口', async () => {
    await openReply()
    editSubject('改了')
    fireEvent.click(screen.getByRole('button', { name: /^丢弃$/ }))
    await waitFor(() => expect(panel()).toBeNull())
    expect(mockDraft).not.toHaveBeenCalled()
    const toast = useToastStore.getState().items.find((i) => i.title === '已丢弃未保存的更改')
    expect(toast?.action?.kind).toBe('undo')
    act(() => useToastStore.getState().runAction(toast!.id))
    await waitFor(() =>
      expect((screen.getByLabelText('主题') as HTMLInputElement).value).toBe('改了')
    )
  })

  test('发送中按 Esc 不关闭、不存草稿', async () => {
    let finish!: (v: unknown) => void
    mockSend.mockImplementation(() => new Promise((r) => (finish = r)))
    await openReply()
    editSubject('改了')
    fireEvent.click(screen.getByRole('button', { name: /^发送$/ }))
    fireEvent.click(screen.getByRole('button', { name: /^发送给/ }))
    await waitFor(() => expect(mockSend).toHaveBeenCalledTimes(1))
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(panel()).toBeTruthy()
    expect(mockDraft).not.toHaveBeenCalled()
    await act(async () => finish({ schedule_id: 's-1', status: 'pending' }))
  })

  test('发送成功 → 直接关闭，不存草稿', async () => {
    await openReply()
    editSubject('改了')
    fireEvent.click(screen.getByRole('button', { name: /^发送$/ }))
    fireEvent.click(screen.getByRole('button', { name: /^发送给/ }))
    await waitFor(() => expect(panel()).toBeNull())
    expect(mockSend).toHaveBeenCalledTimes(1)
    expect(mockDraft).not.toHaveBeenCalled()
  })
})

describe('useComposeGuard — 状态机', () => {
  function mountGuard(
    dirty: boolean,
    saveBeforeClose: () => Promise<(() => void) | null>
  ): {
    hook: { current: ReturnType<typeof useComposeGuard> }
    clean: ReturnType<typeof vi.fn>
    unmount: () => void
  } {
    const clean = vi.fn()
    const { result, unmount } = renderHook(() =>
      useComposeGuard({ isDirty: () => dirty, saveBeforeClose, onCleanClose: clean })
    )
    return { hook: result, clean, unmount }
  }

  test('没有改动 → 直接关，不存草稿', () => {
    const save = vi.fn()
    const proceed = vi.fn()
    const { hook, clean } = mountGuard(false, save)
    act(() => hook.current.attemptClose(proceed))
    expect(clean).toHaveBeenCalledTimes(1)
    expect(proceed).toHaveBeenCalledTimes(1)
    expect(save).not.toHaveBeenCalled()
  })

  test('存好 → 先收尾再关；关不成 → 通知发起方收回请求', async () => {
    const order: string[] = []
    const ok = mountGuard(true, async () => () => void order.push('finish'))
    const abort = vi.fn()
    await act(async () => ok.hook.current.attemptClose(() => void order.push('proceed'), abort))
    expect(order).toEqual(['finish', 'proceed'])
    expect(abort).not.toHaveBeenCalled()

    const proceed = vi.fn()
    const blocked = mountGuard(true, async () => null)
    await act(async () => blocked.hook.current.attemptClose(proceed, abort))
    expect(proceed).not.toHaveBeenCalled()
    expect(abort).toHaveBeenCalledTimes(1)
    expect(blocked.hook.current.closing).toBe(false)
  })

  test('存的时候又来一次关闭 → 只存一次，以后来的为准', async () => {
    let resolveSave!: (finish: () => void) => void
    const save = vi.fn(() => new Promise<() => void>((r) => (resolveSave = r)))
    const { hook } = mountGuard(true, save)
    const [first, firstAbort, second] = [vi.fn(), vi.fn(), vi.fn()]
    act(() => hook.current.attemptClose(first, firstAbort))
    act(() => hook.current.attemptClose(second))
    await act(async () => resolveSave(() => {}))
    expect(save).toHaveBeenCalledTimes(1)
    expect(first).not.toHaveBeenCalled()
    expect(firstAbort).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
  })

  test('存的时候面板已经卸载 → 收尾照做，但不替用户关现在看着的东西', async () => {
    let resolveSave!: (finish: () => void) => void
    const finish = vi.fn()
    const proceed = vi.fn()
    const { hook, unmount } = mountGuard(
      true,
      () => new Promise<() => void>((r) => (resolveSave = r))
    )
    act(() => hook.current.attemptClose(proceed))
    unmount()
    await act(async () => resolveSave(finish))
    expect(finish).toHaveBeenCalledTimes(1)
    expect(proceed).not.toHaveBeenCalled()
  })
})

describe('ComposeNewModal 离开守卫 — scrim/× 经守卫桥', () => {
  beforeEach(() => {
    useComposeNewStore.setState({ open: false })
    mockEmailGet.mockResolvedValue({ internal_id: -1, attachments: [] })
  })
  afterEach(() => useComposeNewStore.setState({ open: false }))

  // new 模式空表单: 等 editor 就绪 (planApplied) → baseline 开放 → 编辑才算脏。
  async function openNewModalReady(): Promise<void> {
    act(() => useComposeNewStore.getState().openCompose())
    renderWithClient(<ComposeNewModal />)
    await waitFor(() => expect(screen.getByLabelText('关闭')).toBeTruthy())
    await waitFor(() => expect(document.querySelector('.ProseMirror')).toBeTruthy())
    // planApplied → baselineReady 的两跳 effect 落定。
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
  }

  test('未编辑 → 点关闭直接关 (store open=false), 不存草稿', async () => {
    await openNewModalReady()
    fireEvent.click(screen.getByLabelText('关闭'))
    expect(mockDraft).not.toHaveBeenCalled()
    expect(useComposeNewStore.getState().open).toBe(false)
  })

  test('编辑主题 → 点关闭先存成草稿再关，没有可打开的草稿行时提示不带按钮', async () => {
    await openNewModalReady()
    fireEvent.change(screen.getByLabelText('主题'), { target: { value: '新邮件主题' } })
    fireEvent.click(screen.getByLabelText('关闭'))
    await waitFor(() => expect(useComposeNewStore.getState().open).toBe(false))
    expect(mockDraft.mock.calls[0][0]).toMatchObject({ mode: 'new', subject: '新邮件主题' })
    const toast = useToastStore.getState().items.find((i) => i.title === '已存为草稿')
    expect(toast).toBeTruthy()
    expect(toast?.action).toBeUndefined()
  })

  test('写了又删空 → 直接关，不留空草稿', async () => {
    await openNewModalReady()
    fireEvent.change(screen.getByLabelText('主题'), { target: { value: '新邮件主题' } })
    fireEvent.change(screen.getByLabelText('主题'), { target: { value: '' } })
    fireEvent.click(screen.getByLabelText('关闭'))
    await waitFor(() => expect(useComposeNewStore.getState().open).toBe(false))
    expect(mockDraft).not.toHaveBeenCalled()
  })

  test('写了内容 → 点遮罩不关，提示按 Esc 或点 × 存草稿并关闭（compose-n06）', async () => {
    await openNewModalReady()
    const scrim = screen.getByRole('dialog').parentElement!.parentElement!
    fireEvent.change(screen.getByLabelText('主题'), { target: { value: '写了一半' } })
    fireEvent.pointerDown(scrim)
    fireEvent.click(scrim)
    expect(useComposeNewStore.getState().open).toBe(true)
    expect(mockDraft).not.toHaveBeenCalled()
    expect(useToastStore.getState().items.some((i) => /Esc/.test(i.title))).toBe(true)
  })

  test('没写过 → 点遮罩直接关', async () => {
    await openNewModalReady()
    const scrim = screen.getByRole('dialog').parentElement!.parentElement!
    fireEvent.pointerDown(scrim)
    fireEvent.click(scrim)
    await waitFor(() => expect(useComposeNewStore.getState().open).toBe(false))
    expect(mockDraft).not.toHaveBeenCalled()
  })

  test('发送确认框 (portal 到 body) 内 Tab → 浮窗 trap 不抢焦点 (codex F3)', async () => {
    await openNewModalReady()
    const toField = screen.getByLabelText('收件人')
    fireEvent.change(toField, { target: { value: 'alice@acme.com' } })
    fireEvent.keyDown(toField, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('button', { name: /^发送$/ }))
    // 确认框 portal 到 body (DOM 不在浮窗容器内)，但 Tab 合成事件仍沿 React 树冒泡到浮窗
    // onKeyDown。fireEvent 返回 false = 事件被取消 = 外层 trap 接管过。
    const dialog = screen.getByText('发送给 1 位收件人？').closest('[role="dialog"]') as HTMLElement
    const cancelBtn = within(dialog).getByRole('button', { name: '取消' })
    act(() => cancelBtn.focus())
    expect(fireEvent.keyDown(cancelBtn, { key: 'Tab' })).toBe(true)
    expect(document.activeElement).toBe(cancelBtn)
  })
})
