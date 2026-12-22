// @vitest-environment happy-dom
//
// chat-panel P4 Phase 04b — SendApprovalCard render + the high-risk send approval flow. Rendered
// standalone with mocked ToolCallMessagePartProps. Asserts: the editable To/CC/BCC/Subject/Body
// fields, the external-recipient + sensitive-term warnings, approve-without-edit (native
// respondToApproval, NO resolve POST), approve-WITH-edit (POST /api/ai/approval/resolve carrying
// the edited send fields, THEN respondToApproval), reject, and the sent (done) state.

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'

const api = vi.hoisted(() => ({
  email: { cancelScheduledSend: vi.fn(), getScheduledSend: vi.fn(), draft: vi.fn() }
}))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))

import i18n from '@shared/i18n'
import { SendApprovalCard } from '@shared/assistant/tools/mail/SendApprovalCard'
import { __resetPendingSends } from '@shared/components/email/compose/pendingSends'
import { peekComposeHandoff } from '@shared/state/compose-recovery'
import { useComposeNewStore } from '@shared/state/compose-new'
import { usePopoutMode } from '@shared/state/popout-mode'
import { useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

function mockProps(over: Partial<ToolCallMessagePartProps>): ToolCallMessagePartProps {
  return {
    type: 'tool-call',
    toolName: 'email_prepare_send',
    toolCallId: 'tc1',
    args: {
      to: ['colleague@example-corp.test'],
      subject: '报价确认结论',
      body_markdown: '单价 1280、交期 4 周。',
      internal_id: 51240
    },
    argsText: '{}',
    result: undefined,
    isError: undefined,
    status: { type: 'requires-action', reason: 'interrupt' },
    approval: { id: 'apr-1' }, // pending: approved === undefined
    addResult: vi.fn(),
    resume: vi.fn(),
    respondToApproval: vi.fn(),
    ...over
  } as unknown as ToolCallMessagePartProps
}

let fetchMock: ReturnType<typeof vi.fn>
/** Gateway 报的剩余有效期；undefined = 回答里没有这一项。 */
let expiresInMs: number | undefined

beforeEach(() => {
  window.history.replaceState({}, '', '/?aiGatewayPort=8765')
  expiresInMs = undefined
  fetchMock = vi.fn(
    async () =>
      new Response(
        JSON.stringify({ status: 'ok', approvalId: 'a', toolName: 'email_prepare_send' }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }
      )
  )
  // 「本任务内」的只读查询在卡片挂载时就发出，不属于下面对审批请求的计数。
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
    String(url).includes('/approval/grant-intent') && init?.method === undefined
      ? Promise.resolve(Response.json({ grantable: false, expiresInMs }))
      : (fetchMock as unknown as typeof fetch)(url, init)
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('SendApprovalCard — pending (approval-requested)', () => {
  test('renders editable To/Subject/Body + 允许发送/拒绝', () => {
    render(<SendApprovalCard {...mockProps({})} />)
    expect((screen.getByLabelText('收件人') as HTMLInputElement).value).toBe(
      'colleague@example-corp.test'
    )
    expect((screen.getByLabelText('主题') as HTMLInputElement).value).toBe('报价确认结论')
    expect((screen.getByLabelText('正文') as HTMLTextAreaElement).value).toContain('单价 1280')
    expect(screen.getByText('批准并发送')).toBeTruthy()
    expect(screen.getByText('拒绝')).toBeTruthy()
  })

  const approveButton = (): HTMLButtonElement =>
    screen.getByText('批准并发送').closest('button') as HTMLButtonElement

  /** 卡片挂载并收到 Gateway 的回答之后，再过 ms 毫秒。 */
  async function afterMount(ms: number): Promise<void> {
    render(<SendApprovalCard {...mockProps({})} />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  describe('到期时间', () => {
    beforeEach(() => {
      vi.useFakeTimers()
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    test('离到期还早：不倒数，过了 5 分钟照样能批准；最后 5 分钟才倒数，到点后不能批准', async () => {
      expiresInMs = 2 * 60 * 60 * 1000
      await afterMount(10 * 60 * 1000)
      expect(screen.queryByText(/后过期/)).toBeNull()
      expect(approveButton().disabled).toBe(false)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(106 * 60 * 1000)
      })
      expect(screen.getByText('4:00 后过期')).toBeTruthy()
      expect(approveButton().disabled).toBe(false)

      await act(async () => {
        await vi.advanceTimersByTimeAsync(4 * 60 * 1000)
      })
      expect(screen.getByText(/批准已过期，邮件没有发出/)).toBeTruthy()
      expect(approveButton().disabled).toBe(true)
    })

    test('到期时间问不到：不倒数，也不拦批准', async () => {
      await afterMount(3 * 60 * 60 * 1000)
      expect(screen.queryByText(/过期/)).toBeNull()
      expect(approveButton().disabled).toBe(false)
    })
  })

  test('external / personal recipient → warning shown', () => {
    render(
      <SendApprovalCard
        {...mockProps({ args: { to: ['someone@gmail.com'], subject: 's', body_markdown: 'b' } })}
      />
    )
    expect(screen.getByText(/收件人里有外部或个人邮箱/)).toBeTruthy()
  })

  test('sensitive term in the body → warning shown', () => {
    render(
      <SendApprovalCard
        {...mockProps({
          args: { to: ['a@example-corp.test'], subject: 's', body_markdown: '附上登录密码' }
        })}
      />
    )
    expect(screen.getByText(/正文含敏感词/)).toBeTruthy()
  })

  test('approve WITHOUT editing → POST resolve with the fields as shown, then respondToApproval(true)', async () => {
    const respondToApproval = vi.fn()
    render(<SendApprovalCard {...mockProps({ respondToApproval })} />)
    fireEvent.click(screen.getByText('批准并发送'))
    await waitFor(() => expect(respondToApproval).toHaveBeenCalledWith({ approved: true }))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const posted = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string) as {
      editedInput: Record<string, unknown>
    }
    const shown = mockProps({}).args as Record<string, unknown>
    expect(posted.editedInput.body_markdown).toBe(shown.body_markdown)
  })

  test('edit a field then approve → POST resolve with edited send fields, THEN respondToApproval(true)', async () => {
    const respondToApproval = vi.fn()
    render(<SendApprovalCard {...mockProps({ respondToApproval })} />)
    fireEvent.change(screen.getByLabelText('抄送'), {
      target: { value: 'manager@example-corp.test' }
    })
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '最终正文' } })
    fireEvent.click(screen.getByText('批准并发送'))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('http://127.0.0.1:8765/api/ai/approval/resolve')
    const body = JSON.parse(init.body as string) as {
      toolCallId: string
      editedInput: { cc: string[]; body_markdown: string }
    }
    expect(body.toolCallId).toBe('tc1')
    expect(body.editedInput.cc).toEqual(['manager@example-corp.test'])
    expect(body.editedInput.body_markdown).toBe('最终正文')
    await waitFor(() => expect(respondToApproval).toHaveBeenCalledWith({ approved: true }))
  })

  test('a failed resolve POST surfaces the error and does NOT approve (email not sent)', async () => {
    const respondToApproval = vi.fn()
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'E_APPROVAL_EXPIRED' }), {
        status: 410,
        headers: { 'Content-Type': 'application/json' }
      })
    )
    render(<SendApprovalCard {...mockProps({ respondToApproval })} />)
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: 'changed' } })
    fireEvent.click(screen.getByText('批准并发送'))
    await waitFor(() =>
      expect(screen.getByText(i18n.t('chat.approvalShell.actionFailed'))).toBeTruthy()
    )
    // 网关的错误码只在「复制详情」里，正文说人话。
    expect(screen.queryByText(/E_APPROVAL_EXPIRED/)).toBeNull()
    expect(screen.getByRole('button', { name: i18n.t('common.copyDetails') })).toBeTruthy()
    expect(respondToApproval).not.toHaveBeenCalled()
  })

  test('reject → respondToApproval(false) (two-step, L4 批次2)', async () => {
    const respondToApproval = vi.fn()
    render(<SendApprovalCard {...mockProps({ respondToApproval })} />)
    fireEvent.click(screen.getByText('拒绝'))
    expect(respondToApproval).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('确认拒绝'))
    await waitFor(() =>
      expect(respondToApproval).toHaveBeenCalledWith({ approved: false, reason: undefined })
    )
  })
})

describe('SendApprovalCard — done (output-available)', () => {
  test('shows sent confirmation + message id', () => {
    render(
      <SendApprovalCard
        {...mockProps({
          status: { type: 'complete' },
          approval: { id: 'apr-1', approved: true },
          result: {
            internal_id: 51240,
            sent: true,
            message_id: '<sent-1@corp.test>',
            archived_to_sent: true,
            to: ['colleague@example-corp.test'],
            subject: '报价确认结论'
          }
        })}
      />
    )
    expect(screen.getByText(/邮件已发送/)).toBeTruthy()
    // Message-ID 对用户没有意义，不进正文。
    expect(screen.queryByText(/sent-1@corp.test/)).toBeNull()
  })
})

describe('SendApprovalCard — approved send waits 10 s and can be undone', () => {
  const queuedResult = (sendAt: string): Record<string, unknown> => ({
    internal_id: 51240,
    sent: false,
    scheduled: true,
    schedule_id: 'sch-1',
    send_at: sendAt,
    to: ['colleague@example-corp.test'],
    cc: [],
    bcc: ['boss@example-corp.test'],
    subject: '报价确认结论',
    body_markdown: '改过的正文'
  })
  const renderQueued = (sendAt: string): void => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
    render(
      <QueryClientProvider client={qc}>
        <SendApprovalCard
          {...mockProps({
            status: { type: 'complete' },
            approval: { id: 'apr-1', approved: true },
            result: queuedResult(sendAt)
          })}
        />
      </QueryClientProvider>
    )
  }

  beforeEach(() => {
    __resetPendingSends()
    api.email.cancelScheduledSend.mockClear()
    useToastStore.getState().clear()
    useComposeNewStore.setState({ open: false })
    api.email.getScheduledSend.mockResolvedValue({ schedule_id: 'sch-1', status: 'pending' })
    api.email.cancelScheduledSend.mockResolvedValue({ schedule_id: 'sch-1', status: 'cancelled' })
  })

  test('shows the countdown and 撤销; undo cancels the queued send and puts the content into a new mail', async () => {
    renderQueued(new Date(Date.now() + 10_000).toISOString())
    expect(screen.getByText(/10 秒后发出/)).toBeTruthy()
    // the same undo toast as the composer's send
    expect(useToastStore.getState().items.some((x) => x.action?.kind === 'undo')).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    await waitFor(() => expect(api.email.cancelScheduledSend).toHaveBeenCalledWith('sch-1'))
    await waitFor(() => expect(useComposeNewStore.getState().open).toBe(true))
    const handoff = peekComposeHandoff({ mode: 'new', internalId: -1 })
    expect(handoff?.draft).toMatchObject({
      to: ['colleague@example-corp.test'],
      bcc: ['boss@example-corp.test'],
      subject: '报价确认结论'
    })
    expect(handoff?.draft.bodyHtml).toContain('改过的正文')
  })

  test('after undo the card stops offering 撤销, so a second click cannot claim it is too late', async () => {
    renderQueued(new Date(Date.now() + 10_000).toISOString())
    fireEvent.click(screen.getByRole('button', { name: '撤销' }))
    await waitFor(() => expect(api.email.cancelScheduledSend).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(useComposeNewStore.getState().open).toBe(true))
    expect(screen.queryByRole('button', { name: '撤销' })).toBeNull()
    expect(useToastStore.getState().items.some((x) => x.title === '来不及撤销了')).toBe(false)
  })

  test('in the chat pop-out window (no new-mail composer) undo keeps the content as a draft', async () => {
    usePopoutMode.setState({ isPopout: true })
    api.email.draft.mockResolvedValue({ mirror_internal_id: 900 })
    try {
      renderQueued(new Date(Date.now() + 10_000).toISOString())
      fireEvent.click(screen.getByRole('button', { name: '撤销' }))
      await waitFor(() =>
        expect(api.email.draft).toHaveBeenCalledWith(
          expect.objectContaining({
            mode: 'new',
            to: ['colleague@example-corp.test'],
            bcc: ['boss@example-corp.test'],
            bodyText: '改过的正文'
          })
        )
      )
      expect(useComposeNewStore.getState().open).toBe(false)
    } finally {
      usePopoutMode.setState({ isPopout: false })
    }
  })

  test('a reopened conversation shows the final result and offers no undo', async () => {
    api.email.getScheduledSend.mockResolvedValue({ schedule_id: 'sch-1', status: 'sent' })
    renderQueued(new Date(Date.now() - 60_000).toISOString())
    await waitFor(() => expect(screen.getByText(/邮件已发送/)).toBeTruthy())
    expect(screen.queryByRole('button', { name: '撤销' })).toBeNull()
    expect(useToastStore.getState().items).toHaveLength(0)
  })

  test('the status pill follows the queued send, not the tool result', async () => {
    renderQueued(new Date(Date.now() + 10_000).toISOString())
    expect(await screen.findByText('排队中')).toBeTruthy()
    expect(screen.queryByText(i18n.t('chat.approvalShell.phase.done'))).toBeNull()
  })

  test.each([
    ['sent', '已发送'],
    ['cancelled', '已撤销'],
    ['failed', '没有发出']
  ])('pill for a %s send says %s', async (status, label) => {
    api.email.getScheduledSend.mockResolvedValue({ schedule_id: 'sch-1', status })
    renderQueued(new Date(Date.now() - 60_000).toISOString())
    expect(await screen.findByText(label)).toBeTruthy()
    expect(screen.queryByText(i18n.t('chat.approvalShell.phase.done'))).toBeNull()
  })

  test('status lookup fails during the countdown: the pill still says queued, matching the line', async () => {
    api.email.getScheduledSend.mockRejectedValue(new Error('offline'))
    renderQueued(new Date(Date.now() + 10_000).toISOString())
    await waitFor(() => expect(api.email.getScheduledSend).toHaveBeenCalled())
    await act(async () => {})
    expect(screen.getByText(/10 秒后发出|9 秒后发出/)).toBeTruthy()
    expect(screen.getByText('排队中')).toBeTruthy()
    expect(screen.queryByText(i18n.t('chat.approvalShell.phase.sendUnknown'))).toBeNull()
  })

  test('status lookup failed after the countdown: the pill says the result is unknown', async () => {
    api.email.getScheduledSend.mockRejectedValue(new Error('offline'))
    renderQueued(new Date(Date.now() - 60_000).toISOString())
    expect(await screen.findByText(i18n.t('chat.approvalShell.phase.sendUnknown'))).toBeTruthy()
  })

  test('undone elsewhere → the card says it was not sent', async () => {
    api.email.getScheduledSend.mockResolvedValue({ schedule_id: 'sch-1', status: 'cancelled' })
    renderQueued(new Date(Date.now() - 60_000).toISOString())
    await waitFor(() => expect(screen.getByText('已撤销，邮件没有发出。')).toBeTruthy())
  })

  test('undo after the window has passed does nothing but say so', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      renderQueued(new Date(Date.now() + 10_000).toISOString())
      const undo = screen.getByRole('button', { name: '撤销' })
      act(() => {
        vi.setSystemTime(Date.now() + 10_500)
      })
      fireEvent.click(undo)
      expect(api.email.cancelScheduledSend).not.toHaveBeenCalled()
      expect(useToastStore.getState().items.some((x) => x.title === '来不及撤销了')).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})
