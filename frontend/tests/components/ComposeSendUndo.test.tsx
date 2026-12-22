// @vitest-environment happy-dom
//
// 撤销发送 (compose-08)：点发送 = 后台排队 10 秒；撤销、来不及撤销、发送成功 / 失败各自怎么收场。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
import type { EventsConnectionState, MailApi, ScheduledSend } from '@shared/api/types'
import { ComposePanelInner } from '@shared/components/email/compose/ComposePanel'
import { ComposeNewModal } from '@shared/components/email/compose/ComposeNewModal'
import { EMAIL_DRAFT_HIDE_SCOPE } from '@shared/components/email/compose/draftActions'
import {
  __forgetOwnSends,
  __resetPendingSends,
  handleScheduledSendEvent,
  trackScheduledSend
} from '@shared/components/email/compose/pendingSends'
import { registerLiveComposer } from '@shared/components/email/compose/reopenCompose'
import { isDeferredHidden } from '@shared/lib/deferredCommit'
import {
  __resetComposeRecovery,
  createNewSlotKey,
  readRecoverySlot,
  writeRecoverySlot
} from '@shared/state/compose-recovery'
import {
  __resetUnsentSends,
  reopenUnsentSend,
  useUnsentSends
} from '@shared/components/email/compose/unsentSends'
import { useComposeNewStore } from '@shared/state/compose-new'
import { useEventsStatusStore } from '@shared/state/eventsStatus'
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
  await waitFor(() => expect(toast(/秒后发给/)).toBeTruthy())
}

function setEventsState(state: EventsConnectionState): void {
  act(() =>
    useEventsStatusStore
      .getState()
      .setStatus({ state, lastError: null, lastEventTs: null, url: '' })
  )
}

async function undoSend(): Promise<void> {
  await act(async () => useToastStore.getState().runAction(toast(/秒后发给/)!.id))
}

/** 退出再打开应用：内存里的一切都没了，只剩本机存储；主窗口重新挂上。 */
async function restart(): Promise<void> {
  __resetPendingSends({ keepStored: true })
  __resetToastStore()
  cleanup()
  useComposeNewStore.setState({ open: false })
  mount(<ComposeNewModal />)
  // 启动核对经定时器排进去，等它真的发出查询。
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetComposeRecovery()
  __resetPendingSends()
  __resetUnsentSends()
  __resetToastStore()
  useComposeNewStore.setState({ open: false, session: 0, prefillTo: null, prefillCc: null })
  setEventsState('connected')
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

  test('确认框先列 8 位，点「+N 位」列出全部，焦点落到列表上', async () => {
    await openNew()
    await addRecipients(...Array.from({ length: 12 }, (_, i) => `u${i}@omadanetworks.com`))
    clickSend()
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).queryByText('u11@omadanetworks.com')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: '+4 位' }))
    const last = within(dialog).getByText('u11@omadanetworks.com')
    expect(document.activeElement?.contains(last)).toBe(true)
    expect(within(dialog).queryByRole('button', { name: /^\+/ })).toBeNull()
    expect(within(dialog).getByRole('button', { name: '发送给 12 人' })).toBeTruthy()
  })

  test('内部收件人超过 10 位 → 弹确认框；正好 10 位不弹', async () => {
    await openNew()
    await addRecipients(...Array.from({ length: 11 }, (_, i) => `u${i}@omadanetworks.com`))
    clickSend()
    expect(await screen.findByText('发送给 11 位收件人？')).toBeTruthy()
    expect(screen.getByRole('dialog').textContent).toContain(
      '共 11 位收件人，超过 10 位时会先请你确认。'
    )
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(screen.getByLabelText('移除 u10@omadanetworks.com'))
    clickSend()
    await waitFor(() => expect(api.email.send).toHaveBeenCalledTimes(1))
  })
})

describe('撤销发送', () => {
  test('提示写明是哪一封、发给谁 (compose-n09)；浮窗标题叫「新邮件」(compose-n11)', async () => {
    act(() => useComposeNewStore.getState().openCompose())
    mount(<ComposeNewModal />)
    expect(screen.getByRole('dialog', { name: '新邮件' })).toBeTruthy()
    cleanup()
    useComposeNewStore.setState({ open: false })
    await queueNewMail()
    expect(toast(/秒后发给/)?.title).toBe(`「给同事的信」10 秒后发给 ${INTERNAL}`)
  })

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
    await waitFor(() => expect(toast(/秒后发给/)).toBeTruthy())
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
    expect(toast(/秒后发给/)).toBeUndefined()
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
    expect(toast(/秒后发给/)).toBeUndefined()
    expect(useToastStore.getState().items.filter((i) => /已发给/.test(i.title))).toHaveLength(1)
  })

  test('没发出去 → 提示写明是哪一封、不自动消失，能重新打开', async () => {
    await queueNewMail()
    sendEvent('failed', { error_code: 'E_SMTP', error_message: 'refused' })
    const failed = toast(`「给同事的信」没有发给 ${INTERNAL}`)
    expect(failed?.ttlMs).toBe(0)
    expect(failed?.action?.label).toBe('重新打开')
    expect(failed?.detail).toContain('关掉也不会丢，下次在这里写信时会接着写。')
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
    await act(async () => useToastStore.getState().runAction(toast(/没有发给/)!.id))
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
    expect(toast(/^「给同事的信」没有发给/)).toBeUndefined()
    expect(toast(/请先到「已发送」确认/)).toBeTruthy()
  })

  test('事件没到 → 自己去查结果', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await queueNewMail()
    api.email.getScheduledSend.mockResolvedValue({ schedule_id: 's-1', status: 'sent' })
    await act(async () => void (await vi.advanceTimersByTimeAsync(15_200)))
    expect(toast(/已发给/)).toBeTruthy()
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

describe('发出它的窗口不在了（关窗、退出应用）', () => {
  /** 排队的信在本机存储里的记录。别的窗口取走它，就是那边已经重新打开或放回去了。 */
  const STORED_KEY = 'mailagent.pendingSend.v1:s-1'
  const failedRow = (code = 'E_SMTP', message = 'refused'): ScheduledSend => ({
    schedule_id: 's-1',
    internal_id: -1,
    status: 'failed',
    send_at: '',
    error_code: code,
    error_message: message
  })

  test('窗口关了之后才失败 → 主窗口的提示能把信原样打开', async () => {
    await queueNewMail()
    // 发出它的那个窗口关了，主窗口还开着。
    __forgetOwnSends()
    __resetToastStore()
    sendEvent('failed', { error_code: 'E_SMTP', error_message: 'refused' })
    const failed = toast(/没有发给/)
    expect(failed?.action?.label).toBe('重新打开')
    act(() => useToastStore.getState().runAction(failed!.id))
    await waitFor(() => expect(subjectField().value).toBe('给同事的信'))
    expect(screen.getByText(INTERNAL)).toBeTruthy()
  })

  test('没处理就退出了应用 → 启动时向后台核对，照样提示并能打开；打开过就不再提示', async () => {
    await queueNewMail()
    sendEvent('failed', { error_code: 'E_SMTP', error_message: 'refused' })
    api.email.getScheduledSend.mockResolvedValue(failedRow())
    await restart()
    await waitFor(() => expect(toast(/没有发给/)?.action?.label).toBe('重新打开'))
    expect(api.email.getScheduledSend).toHaveBeenCalledWith('s-1')
    act(() => useToastStore.getState().runAction(toast(/没有发给/)!.id))
    await waitFor(() => expect(subjectField().value).toBe('给同事的信'))

    api.email.getScheduledSend.mockClear()
    await restart()
    expect(api.email.getScheduledSend).not.toHaveBeenCalled()
    expect(useToastStore.getState().items).toEqual([])
  })

  test('启动时核对：其实已经发出 → 只清掉记录，不提示、不给重新打开', async () => {
    await queueNewMail()
    api.email.getScheduledSend.mockResolvedValue({ schedule_id: 's-1', status: 'sent' })
    await restart()
    await waitFor(() => expect(api.email.getScheduledSend).toHaveBeenCalledWith('s-1'))
    await act(async () => {})
    expect(useToastStore.getState().items).toEqual([])

    api.email.getScheduledSend.mockClear()
    await restart()
    expect(api.email.getScheduledSend).not.toHaveBeenCalled()
  })

  test('启动时核对：还在排队 → 不给撤销，接着等结果；发出后不重复报告', async () => {
    await queueNewMail()
    await restart()
    await waitFor(() => expect(api.email.getScheduledSend).toHaveBeenCalledWith('s-1'))
    expect(toast(/秒后发给/)).toBeUndefined()
    sendEvent('completed')
    expect(useToastStore.getState().items).toEqual([])

    api.email.getScheduledSend.mockClear()
    await restart()
    expect(api.email.getScheduledSend).not.toHaveBeenCalled()
  })

  test('启动时核对：不知道发没发出去 → 不说「没有发出」，打开后说明可能已经发出', async () => {
    await queueNewMail()
    api.email.getScheduledSend.mockResolvedValue(
      failedRow('E_SEND_RESULT_UNKNOWN', '发送结果未知，请到「已发送」确认')
    )
    await restart()
    await waitFor(() => expect(toast(/请先到「已发送」确认/)).toBeTruthy())
    expect(toast(/^「给同事的信」没有发给/)).toBeUndefined()
    act(() => useToastStore.getState().runAction(toast(/请先到「已发送」确认/)!.id))
    await waitFor(() => expect(subjectField().value).toBe('给同事的信'))
    expect(screen.getByText(/这封邮件可能已经发出/)).toBeTruthy()
  })

  test('后台已经没有这条记录 → 结果无从得知，清掉，不提示', async () => {
    await queueNewMail()
    api.email.getScheduledSend.mockRejectedValue(
      Object.assign(new Error('x'), { code: 'E_NOT_FOUND' })
    )
    await restart()
    await waitFor(() => expect(api.email.getScheduledSend).toHaveBeenCalledWith('s-1'))
    await act(async () => {})
    expect(useToastStore.getState().items).toEqual([])

    api.email.getScheduledSend.mockClear()
    await restart()
    expect(api.email.getScheduledSend).not.toHaveBeenCalled()
  })

  test('后台暂时连不上 → 记录留着，下次启动再核对', async () => {
    await queueNewMail()
    api.email.getScheduledSend.mockRejectedValue(
      Object.assign(new Error('fetch failed'), { code: 'E_NETWORK' })
    )
    await restart()
    await waitFor(() => expect(api.email.getScheduledSend).toHaveBeenCalledWith('s-1'))

    api.email.getScheduledSend.mockResolvedValue(failedRow())
    await restart()
    await waitFor(() => expect(toast(/没有发给/)?.action?.label).toBe('重新打开'))
  })

  test('窗口关了、失败事件又赶上断线没收到 → 重新连上后核对，照样提示并能打开', async () => {
    await queueNewMail()
    __forgetOwnSends()
    __resetToastStore()
    setEventsState('reconnecting')
    // 断线期间后台报告了失败，事件不会补发。
    api.email.getScheduledSend.mockResolvedValue(failedRow())
    setEventsState('connected')
    await waitFor(() => expect(toast(/没有发给/)?.action?.label).toBe('重新打开'))
    act(() => useToastStore.getState().runAction(toast(/没有发给/)!.id))
    await waitFor(() => expect(subjectField().value).toBe('给同事的信'))
  })

  test('本窗口查到次数用完之后才失败、事件又没收到 → 重新连上后再查', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await queueNewMail()
    await act(async () => void (await vi.advanceTimersByTimeAsync(5 * 60_000)))
    setEventsState('reconnecting')
    api.email.getScheduledSend.mockResolvedValue(failedRow())
    setEventsState('connected')
    await waitFor(() => expect(toast(/没有发给/)?.action?.label).toBe('重新打开'))
  })

  test('失败提示还开着 → 重新连上不再查、不再提示一遍', async () => {
    await queueNewMail()
    sendEvent('failed', { error_code: 'E_SMTP', error_message: 'refused' })
    api.email.getScheduledSend.mockClear()
    api.email.getScheduledSend.mockResolvedValue(failedRow())
    setEventsState('reconnecting')
    setEventsState('connected')
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(api.email.getScheduledSend).not.toHaveBeenCalled()
    expect(useToastStore.getState().items.filter((i) => /没有发给/.test(i.title))).toHaveLength(1)
  })

  test('失败提示被关掉了 → 内容进本地恢复，下次写邮件接着写，不再重复提示（compose-n05）', async () => {
    await queueNewMail()
    sendEvent('failed', { error_code: 'E_SMTP', error_message: 'refused' })
    await act(async () => useToastStore.getState().dismiss(toast(/没有发给/)!.id))
    expect(toast(/没有发给/)).toBeUndefined()
    expect(localStorage.getItem(STORED_KEY)).toBeNull()
    act(() => useComposeNewStore.getState().openCompose())
    await waitFor(() => expect(subjectField().value).toBe('给同事的信'))

    api.email.getScheduledSend.mockClear()
    await restart()
    expect(api.email.getScheduledSend).not.toHaveBeenCalled()
    expect(toast(/没有发给/)).toBeUndefined()
  })

  test('失败提示没了 → 写邮件入口旁留「有 1 封没发出」，点一下放回撰写窗口', async () => {
    await queueNewMail()
    sendEvent('failed', { error_code: 'E_SMTP', error_message: 'refused' })
    expect(useUnsentSends.getState().items).toHaveLength(0)
    await act(async () => useToastStore.getState().dismiss(toast(/没有发给/)!.id))
    expect(useUnsentSends.getState().items).toHaveLength(1)
    act(() => reopenUnsentSend())
    expect(useUnsentSends.getState().items).toHaveLength(0)
    await waitFor(() => expect(subjectField().value).toBe('给同事的信'))
  })

  test('点了失败提示里的「复制详情」→ 提示收起，内容同样进本地恢复', async () => {
    await queueNewMail()
    sendEvent('failed', { error_code: 'E_SMTP', error_message: 'refused' })
    await act(async () =>
      useToastStore.getState().runAction(toast(/没有发给/)!.id, 'secondaryAction')
    )
    expect(modalOpen()).toBe(false)
    act(() => useComposeNewStore.getState().openCompose())
    await waitFor(() => expect(subjectField().value).toBe('给同事的信'))
  })

  test('启动时核对：一直还在排队，查到次数用完 → 记录留着，下次启动再核对', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await queueNewMail()
    await restart()
    await act(async () => void (await vi.advanceTimersByTimeAsync(5 * 60_000)))
    expect(api.email.getScheduledSend.mock.calls.length).toBeGreaterThan(1)
    expect(useToastStore.getState().items).toEqual([])

    api.email.getScheduledSend.mockClear()
    api.email.getScheduledSend.mockResolvedValue(failedRow())
    await restart()
    await waitFor(() => expect(toast(/没有发给/)?.action?.label).toBe('重新打开'))
  })

  test('主窗口接手后，发出它的窗口撤回并放回了 → 查到已撤回也不再放一份', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await queueNewMail()
    await restart()
    await waitFor(() => expect(api.email.getScheduledSend).toHaveBeenCalledWith('s-1'))
    // 另一个窗口撤回成功，取走了记录、把信放回了它自己的撰写窗口。
    localStorage.removeItem(STORED_KEY)
    api.email.getScheduledSend.mockResolvedValue({ schedule_id: 's-1', status: 'cancelled' })
    await act(async () => void (await vi.advanceTimersByTimeAsync(5_100)))
    expect(api.email.getScheduledSend).toHaveBeenCalledTimes(2)
    expect(modalOpen()).toBe(false)
    expect(api.email.draft).not.toHaveBeenCalled()
  })

  test.each([
    ['撤销', undoSend],
    ['发出', async (): Promise<void> => sendEvent('completed')]
  ])('%s之后不再留记录，重启后不用核对', async (_name, settle) => {
    await queueNewMail()
    await settle()
    api.email.getScheduledSend.mockClear()
    await restart()
    expect(api.email.getScheduledSend).not.toHaveBeenCalled()
  })

  test('别的窗口已经重新打开 → 这里的提示跟着收掉', async () => {
    await queueNewMail()
    sendEvent('failed', { error_code: 'E_SMTP', error_message: 'refused' })
    expect(toast(/没有发给/)).toBeTruthy()
    localStorage.removeItem(STORED_KEY)
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: STORED_KEY, newValue: null }))
    })
    expect(toast(/没有发给/)).toBeUndefined()
  })

  test('别的窗口已经重新打开、这边还没收到通知就点了 → 不再打开一份', async () => {
    await queueNewMail()
    sendEvent('failed', { error_code: 'E_SMTP', error_message: 'refused' })
    localStorage.removeItem(STORED_KEY)
    act(() => useToastStore.getState().runAction(toast(/没有发给/)!.id))
    expect(modalOpen()).toBe(false)
  })
})
