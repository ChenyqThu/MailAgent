// @vitest-environment happy-dom
//
// 撤销发送 (compose-08)：点发送 = 后台排队 10 秒；撤销、来不及撤销、发送成功 / 失败各自怎么收场。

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
      cancelScheduledSend: vi.fn(),
      getScheduledSend: vi.fn()
    },
    settings: { get: vi.fn() }
  }
}))

vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))
vi.mock('../../src/shared/components/email/EmailBodyFrame', () => ({ EmailBodyFrame: () => null }))

import i18n from '@shared/i18n'
import type { MailApi, ScheduledSend } from '@shared/api/types'
import { ComposePanelInner } from '@shared/components/email/compose/ComposePanel'
import { ComposeNewModal } from '@shared/components/email/compose/ComposeNewModal'
import { EMAIL_DRAFT_HIDE_SCOPE } from '@shared/components/email/compose/draftActions'
import {
  __resetPendingSends,
  handleScheduledSendEvent,
  trackScheduledSend
} from '@shared/components/email/compose/pendingSends'
import { registerLiveComposer } from '@shared/components/email/compose/reopenCompose'
import { isDeferredHidden } from '@shared/lib/deferredCommit'
import {
  __resetComposeRecovery,
  createNewSlotKey,
  latestNewSlotKey,
  readRecoverySlot,
  writeRecoverySlot
} from '@shared/state/compose-recovery'
import { useComposeNewStore } from '@shared/state/compose-new'
import { __resetToastStore, useToastStore, type Toast } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const INTERNAL = 'bob@omadanetworks.com'

function mount(node: React.ReactNode): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>)
}

const subjectField = (): HTMLInputElement => screen.getByLabelText('主题') as HTMLInputElement
const modalOpen = (): boolean => useComposeNewStore.getState().open
const clickSend = (): void => void fireEvent.click(screen.getByRole('button', { name: /^发送$/ }))

function toast(title: string | RegExp): Toast | undefined {
  return useToastStore
    .getState()
    .items.find((i) => (typeof title === 'string' ? i.title === title : title.test(i.title)))
}

function sendEvent(type: 'completed' | 'failed', data: Record<string, unknown> = {}): void {
  act(() =>
    handleScheduledSendEvent({
      event_type: `email.send.${type}`,
      ts: 0,
      internal_id: null,
      source: 'test',
      data: { schedule_id: 's-1', ...data }
    })
  )
}

async function addRecipients(...addrs: string[]): Promise<void> {
  const field = screen.getByLabelText('收件人')
  for (const addr of addrs) {
    fireEvent.change(field, { target: { value: addr } })
    fireEvent.keyDown(field, { key: 'Enter' })
  }
  await waitFor(() => expect(screen.getByText(addrs.at(-1)!)).toBeTruthy())
}

/** 写一封新邮件并点发送，等它排上队。 */
async function queueNewMail(): Promise<void> {
  act(() => useComposeNewStore.getState().openCompose())
  mount(<ComposeNewModal />)
  await waitFor(() => expect(document.querySelector('.ProseMirror')).toBeTruthy())
  await addRecipients(INTERNAL)
  fireEvent.change(subjectField(), { target: { value: '给同事的信' } })
  clickSend()
  await waitFor(() => expect(toast(/秒后发出/)).toBeTruthy())
}

async function undoSend(): Promise<void> {
  await act(async () => useToastStore.getState().runAction(toast(/秒后发出/)!.id))
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetComposeRecovery()
  __resetPendingSends()
  __resetToastStore()
  useComposeNewStore.setState({ open: false, session: 0, prefillTo: null, prefillCc: null })
  api.email.send.mockResolvedValue({ schedule_id: 's-1', status: 'pending' })
  api.email.cancelScheduledSend.mockResolvedValue({ schedule_id: 's-1', status: 'cancelled' })
  api.email.getScheduledSend.mockResolvedValue({ schedule_id: 's-1', status: 'pending' })
  api.email.draft.mockResolvedValue({ mirror_internal_id: 501 })
  api.email.get.mockResolvedValue({
    internal_id: 99,
    subject: '周报草稿',
    to_addr: INTERNAL,
    cc_addr: '',
    mailbox: '草稿箱',
    attachments: []
  })
  api.email.body.mockResolvedValue({ content: '<p>草稿正文</p>', format: 'html' })
  api.settings.get.mockResolvedValue({ userEmail: 'me@omadanetworks.com', signature: null })
})

afterEach(() => {
  cleanup()
  __resetPendingSends()
  vi.useRealTimers()
})

describe('什么时候要确认', () => {
  async function openNew(): Promise<void> {
    mount(<ComposePanelInner internalId={-1} mode="new" onClose={() => {}} />)
    await waitFor(() => expect(document.querySelector('.ProseMirror')).toBeTruthy())
  }

  test('只有几个内部收件人 → 不弹确认框，直接排队', async () => {
    await openNew()
    await addRecipients(INTERNAL)
    clickSend()
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(api.email.send).toHaveBeenCalledTimes(1))
    expect(api.email.send.mock.calls[0][0]).toMatchObject({ delaySeconds: 10 })
  })

  test('有外部收件人 → 弹确认框，标出外部，焦点在发送按钮上', async () => {
    await openNew()
    await addRecipients(INTERNAL, 'eve@outside.com')
    clickSend()
    expect(api.email.send).not.toHaveBeenCalled()
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('发送给 2 位收件人？')
    expect(screen.getAllByText('外部')).toHaveLength(1)
    const confirm = screen.getByRole('button', { name: '发送给 2 人' })
    await waitFor(() => expect(document.activeElement).toBe(confirm))
  })

  test('内部收件人超过 10 位 → 弹确认框；正好 10 位不弹', async () => {
    await openNew()
    await addRecipients(...Array.from({ length: 11 }, (_, i) => `u${i}@omadanetworks.com`))
    clickSend()
    expect(await screen.findByText('发送给 11 位收件人？')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(screen.getByLabelText('移除 u10@omadanetworks.com'))
    clickSend()
    await waitFor(() => expect(api.email.send).toHaveBeenCalledTimes(1))
  })
})

describe('撤销发送', () => {
  test('撤销 → 撤回排队，内容放回撰写窗口', async () => {
    await queueNewMail()
    expect(modalOpen()).toBe(false)
    await undoSend()
    expect(api.email.cancelScheduledSend).toHaveBeenCalledWith('s-1')
    expect(modalOpen()).toBe(true)
    await waitFor(() => expect(subjectField().value).toBe('给同事的信'))
    expect(screen.getByText(INTERNAL)).toBeTruthy()
    expect(toast('已撤销发送，邮件放回了撰写窗口')).toBeTruthy()
    // 放回来的内容没有存在别处，必须算未保存。
    fireEvent.keyDown(document.body, { key: 'Escape' })
    await waitFor(() => expect(api.email.draft).toHaveBeenCalledTimes(1))
  })

  test('撰写窗口里已经有另一封没写完的 → 不盖掉，撤回的那封存到草稿箱', async () => {
    await queueNewMail()
    act(() => useComposeNewStore.getState().openCompose())
    await waitFor(() => expect(subjectField().value).toBe(''))
    fireEvent.change(subjectField(), { target: { value: '另一封' } })
    await undoSend()
    expect(subjectField().value).toBe('另一封')
    expect(api.email.draft.mock.calls[0][0]).toMatchObject({ subject: '给同事的信' })
    await waitFor(() => expect(toast('没能放回撰写窗口，已存到草稿箱')).toBeTruthy())
  })

  test('撤回的新邮件不占用另一封没写完的恢复内容', async () => {
    await queueNewMail()
    const other = createNewSlotKey()
    writeRecoverySlot(other, {
      kind: 'compose',
      mode: 'new',
      to: [],
      cc: [],
      bcc: [],
      subject: '更早没写完的',
      importance: 'normal',
      ccVisible: false,
      bccVisible: false,
      bodyHtml: null,
      lineHeightChoice: '',
      attachments: [],
      fwdHydrated: true,
      dirty: true,
      savedAtMs: 1
    })
    await undoSend()
    await waitFor(() => expect(subjectField().value).toBe('给同事的信'))
    expect(readRecoverySlot(other)?.subject).toBe('更早没写完的')
  })

  test.each([
    ['sending', '邮件正在发出，来不及撤销了'],
    ['sent', '邮件已经发出，来不及撤销了']
  ])('来不及了 (%s) → 照实说明，不重新打开', async (status, message) => {
    api.email.cancelScheduledSend.mockRejectedValue(
      Object.assign(new Error('x'), { code: 'E_INVALID_STATE', data: { status } })
    )
    await queueNewMail()
    await undoSend()
    await waitFor(() => expect(toast(message)).toBeTruthy())
    expect(modalOpen()).toBe(false)
  })

  test('撤销请求没送到 → 说明失败，还没到点就再给一次「撤销」', async () => {
    api.email.cancelScheduledSend.mockRejectedValueOnce(
      Object.assign(new Error('fetch failed'), { code: 'E_NETWORK' })
    )
    await queueNewMail()
    await undoSend()
    await waitFor(() => expect(toast(/秒后发出/)).toBeTruthy())
    expect(modalOpen()).toBe(false)
    await undoSend()
    expect(modalOpen()).toBe(true)
  })

  test('到点后收掉提示，悬停暂停计时也一样；查到已撤回时把内容放回来', async () => {
    await queueNewMail()
    __resetPendingSends()
    __resetToastStore()
    cleanup()
    useComposeNewStore.setState({ open: false })

    vi.useFakeTimers({ shouldAdvanceTime: true })
    await queueNewMail()
    act(() => useToastStore.getState().setPaused(true))
    await act(async () => void (await vi.advanceTimersByTimeAsync(10_100)))
    expect(toast(/秒后发出/)).toBeUndefined()
    api.email.getScheduledSend.mockResolvedValue({ schedule_id: 's-1', status: 'cancelled' })
    await act(async () => void (await vi.advanceTimersByTimeAsync(5_100)))
    expect(modalOpen()).toBe(true)
  })
})

describe('发送结果', () => {
  test('撤回的答复来得晚、已经查到撤回了 → 只放回一次，不再另存草稿', async () => {
    let answer!: (v: unknown) => void
    api.email.cancelScheduledSend.mockImplementation(() => new Promise((r) => (answer = r)))
    api.email.getScheduledSend.mockResolvedValue({ schedule_id: 's-1', status: 'cancelled' })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await queueNewMail()
    await undoSend()
    await act(async () => void (await vi.advanceTimersByTimeAsync(15_200)))
    await waitFor(() => expect(subjectField().value).toBe('给同事的信'))
    await act(async () => answer({ schedule_id: 's-1', status: 'cancelled' }))
    expect(subjectField().value).toBe('给同事的信')
    expect(api.email.draft).not.toHaveBeenCalled()
  })

  test('发出 → 收掉撤销提示，报告已发送；重复的事件不重复提示', async () => {
    await queueNewMail()
    sendEvent('completed')
    sendEvent('completed')
    expect(toast(/秒后发出/)).toBeUndefined()
    expect(useToastStore.getState().items.filter((i) => i.title === '邮件已发送')).toHaveLength(1)
  })

  test('没发出去 → 提示不自动消失，能重新打开，关了应用也留着', async () => {
    await queueNewMail()
    sendEvent('failed', { error_code: 'E_SMTP', error_message: 'refused' })
    const failed = toast('邮件没有发出')
    expect(failed?.ttlMs).toBe(0)
    expect(failed?.action?.label).toBe('重新打开')
    expect(latestNewSlotKey()).not.toBeNull()
    act(() => useToastStore.getState().runAction(failed!.id))
    await waitFor(() => expect(subjectField().value).toBe('给同事的信'))
  })

  test('没发出去的回复放不回去、也存不成草稿 → 留到下次写新邮件', async () => {
    api.email.draft.mockRejectedValue(Object.assign(new Error('x'), { code: 'E_NETWORK' }))
    const place = { mode: 'reply', internalId: 42 } as const
    trackScheduledSend({ schedule_id: 's-1', status: 'pending' } as ScheduledSend, {
      place,
      snapshot: {
        kind: 'compose',
        mode: 'reply',
        to: [INTERNAL],
        cc: [],
        bcc: [],
        subject: '没发出去的回复',
        importance: 'normal',
        ccVisible: false,
        bccVisible: false,
        bodyHtml: '<p>回复正文</p>',
        lineHeightChoice: '',
        attachments: [],
        fwdHydrated: true,
        dirty: true
      },
      payload: { internalId: 42, mode: 'reply' },
      draftRowId: null,
      ctx: { api: api as unknown as MailApi, queryClient: new QueryClient(), showMail: () => {} }
    })
    // 同一封邮件上又写了一份回复，还没保存。
    const unregister = registerLiveComposer(place, {
      isDirty: () => true,
      remount: () => {},
      switchMode: () => {}
    })
    sendEvent('failed', { error_code: 'E_NETWORK', error_message: 'offline' })
    await act(async () => useToastStore.getState().runAction(toast('邮件没有发出')!.id))
    unregister()
    expect(api.email.draft).toHaveBeenCalledTimes(1)
    act(() => useComposeNewStore.getState().openCompose())
    mount(<ComposeNewModal />)
    await waitFor(() => expect(subjectField().value).toBe('没发出去的回复'))
    expect(document.querySelector('.ProseMirror')?.textContent).toContain('回复正文')
  })

  test('不知道发没发出去 → 不说「没有发出」，让用户先去确认', async () => {
    await queueNewMail()
    sendEvent('failed', { error_code: 'E_SEND_RESULT_UNKNOWN', error_message: '发送结果未知' })
    expect(toast('邮件没有发出')).toBeUndefined()
    expect(toast(/请先到「已发送」确认/)).toBeTruthy()
  })

  test('事件没到 → 自己去查结果', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await queueNewMail()
    api.email.getScheduledSend.mockResolvedValue({ schedule_id: 's-1', status: 'sent' })
    await act(async () => void (await vi.advanceTimersByTimeAsync(15_200)))
    expect(toast('邮件已发送')).toBeTruthy()
  })

  test('发的是草稿 → 排队期间隐藏，失败后马上放回', async () => {
    mount(<ComposePanelInner internalId={99} mode="draft-edit" onClose={() => {}} />)
    await waitFor(() => expect(subjectField().value).toBe('周报草稿'))
    clickSend()
    await waitFor(() => expect(isDeferredHidden(EMAIL_DRAFT_HIDE_SCOPE, 99)).toBe(true))
    sendEvent('failed', { error_code: 'E_SMTP', error_message: 'refused' })
    expect(isDeferredHidden(EMAIL_DRAFT_HIDE_SCOPE, 99)).toBe(false)
  })

  test('发送请求本身失败 → 留在撰写里，内容不动', async () => {
    api.email.send.mockRejectedValue(Object.assign(new Error('x'), { code: 'E_NETWORK' }))
    act(() => useComposeNewStore.getState().openCompose())
    mount(<ComposeNewModal />)
    await waitFor(() => expect(document.querySelector('.ProseMirror')).toBeTruthy())
    await addRecipients(INTERNAL)
    clickSend()
    await waitFor(() => expect(toast('没能发送，邮件内容已保留')).toBeTruthy())
    expect(modalOpen()).toBe(true)
    expect(screen.getByText(INTERNAL).closest('[inert]')).toBeNull()
  })
})
