// @vitest-environment happy-dom
//
// chat-panel P4 Phase 04a — DraftReplyCard render + the edit → re-approve flow (the core of
// this phase). The card is rendered standalone with mocked ToolCallMessagePartProps (no Thread
// runtime needed). Asserts: the editable body, approve-without-edit (native respondToApproval,
// NO resolve POST), approve-WITH-edit (POST /api/ai/approval/resolve carrying the edited body,
// THEN respondToApproval), reject, and the done state.

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render as rtlRender, screen, waitFor } from '@testing-library/react'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'

import i18n from '@shared/i18n'
import { DraftReplyCard } from '@shared/assistant/tools/mail/DraftReplyCard'

// 卡上按编号现查主题；不走 fetch，免得混进下面对网关请求的计数。
const emailGet = vi.hoisted(() =>
  vi.fn(async (id: number) => ({ internal_id: id, subject: '报价单', sender: 'wang@example.com' }))
)
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => ({ email: { get: emailGet } }) }))

function render(ui: React.ReactElement): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  rtlRender(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

await i18n.changeLanguage('zh-CN')

function mockProps(over: Partial<ToolCallMessagePartProps>): ToolCallMessagePartProps {
  return {
    type: 'tool-call',
    toolName: 'email_draft_reply',
    toolCallId: 'tc1',
    args: { internal_id: 7, body_markdown: 'proposed body' },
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

beforeEach(() => {
  // resolveAiGatewayBaseUrl reads ?aiGatewayPort= from the URL — make it resolvable.
  window.history.replaceState({}, '', '/?aiGatewayPort=8765')
  fetchMock = vi.fn(
    async () =>
      new Response(
        JSON.stringify({ status: 'ok', approvalId: 'a', toolName: 'email_draft_reply' }),
        {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        }
      )
  )
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('DraftReplyCard — pending (approval-requested)', () => {
  test('renders the proposed body in an editable textarea + approve/reject', async () => {
    render(<DraftReplyCard {...mockProps({})} />)
    const textarea = screen.getByLabelText('reply draft body') as HTMLTextAreaElement
    expect(textarea.value).toBe('proposed body')
    // 回复的是哪封：用主题指代，不显示内部编号；方式用「回复」。
    expect(await screen.findByText('「报价单」· wang@example.com')).toBeTruthy()
    expect(screen.getByText('回复方式：回复全部（可编辑后再确认）')).toBeTruthy()
    expect(screen.queryByText(/#7/)).toBeNull()
    expect(screen.getByText('创建草稿')).toBeTruthy()
    expect(screen.getByText('拒绝')).toBeTruthy()
  })

  test('approve WITHOUT editing → POST resolve with the fields as shown, then respondToApproval(true)', async () => {
    const respondToApproval = vi.fn()
    render(<DraftReplyCard {...mockProps({ respondToApproval })} />)
    fireEvent.click(screen.getByText('创建草稿'))
    await waitFor(() => expect(respondToApproval).toHaveBeenCalledWith({ approved: true }))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const posted = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string) as {
      editedInput: Record<string, unknown>
    }
    const shown = mockProps({}).args as Record<string, unknown>
    expect(posted.editedInput.body_markdown).toBe(shown.body_markdown)
  })

  test('edit the body then approve → POST resolve with the edited body, THEN respondToApproval(true)', async () => {
    const respondToApproval = vi.fn()
    render(<DraftReplyCard {...mockProps({ respondToApproval })} />)
    const textarea = screen.getByLabelText('reply draft body')
    fireEvent.change(textarea, { target: { value: 'EDITED body by user' } })
    fireEvent.click(screen.getByText('创建草稿'))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('http://127.0.0.1:8765/api/ai/approval/resolve')
    const body = JSON.parse(init.body as string) as {
      toolCallId: string
      editedInput: { body_markdown: string }
    }
    expect(body.toolCallId).toBe('tc1')
    expect(body.editedInput.body_markdown).toBe('EDITED body by user')
    // The native approval is sent only AFTER the edit is recorded domain-side.
    await waitFor(() => expect(respondToApproval).toHaveBeenCalledWith({ approved: true }))
  })

  test('a failed resolve POST surfaces the error and does NOT approve', async () => {
    const respondToApproval = vi.fn()
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'E_APPROVAL_EXPIRED' }), {
        status: 410,
        headers: { 'Content-Type': 'application/json' }
      })
    )
    render(<DraftReplyCard {...mockProps({ respondToApproval })} />)
    fireEvent.change(screen.getByLabelText('reply draft body'), { target: { value: 'changed' } })
    fireEvent.click(screen.getByText('创建草稿'))
    await waitFor(() =>
      expect(screen.getByText(i18n.t('chat.approvalShell.actionFailed'))).toBeTruthy()
    )
    // 网关的错误码只在「复制详情」里，正文说人话。
    expect(screen.queryByText(/E_APPROVAL_EXPIRED/)).toBeNull()
    expect(screen.getByRole('button', { name: i18n.t('common.copyDetails') })).toBeTruthy()
    expect(respondToApproval).not.toHaveBeenCalled() // edit failed → never approved
  })

  test('reject → respondToApproval(false) (two-step, L4 批次2)', async () => {
    const respondToApproval = vi.fn()
    render(<DraftReplyCard {...mockProps({ respondToApproval })} />)
    fireEvent.click(screen.getByText('拒绝'))
    expect(respondToApproval).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('确认拒绝'))
    await waitFor(() =>
      expect(respondToApproval).toHaveBeenCalledWith({ approved: false, reason: undefined })
    )
  })
})

describe('DraftReplyCard — recipient overrides (add/remove people on reply-all)', () => {
  test('model-proposed to/cc prefill the fields; empty = server-derived placeholder', () => {
    render(
      <DraftReplyCard
        {...mockProps({
          args: {
            internal_id: 7,
            body_markdown: 'proposed body',
            to: ['a@x.com', 'b@x.com'],
            cc: ['c@x.com']
          }
        })}
      />
    )
    expect((screen.getByLabelText('收件人') as HTMLInputElement).value).toBe('a@x.com, b@x.com')
    expect((screen.getByLabelText('抄送') as HTMLInputElement).value).toBe('c@x.com')
    // 无 bcc 提议时不渲染密送字段 (低频, 少一行噪音)
    expect(screen.queryByLabelText('密送')).toBeNull()
  })

  test('edit recipients then approve → resolve POST carries to/cc/bcc lists', async () => {
    const respondToApproval = vi.fn()
    render(<DraftReplyCard {...mockProps({ respondToApproval })} />)
    fireEvent.change(screen.getByLabelText('收件人'), {
      target: { value: 'x@y.com; z@y.com' }
    })
    fireEvent.click(screen.getByText('创建草稿'))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    const body = JSON.parse(init.body as string) as {
      editedInput: { body_markdown: string; to: string[]; cc: string[]; bcc: string[] }
    }
    expect(body.editedInput.to).toEqual(['x@y.com', 'z@y.com'])
    expect(body.editedInput.cc).toEqual([])
    expect(body.editedInput.body_markdown).toBe('proposed body')
    await waitFor(() => expect(respondToApproval).toHaveBeenCalledWith({ approved: true }))
  })
})

describe('DraftReplyCard — done (output-available)', () => {
  test('shows the mailbox + the edited-marker, never the internal draft id', () => {
    render(
      <DraftReplyCard
        {...mockProps({
          status: { type: 'complete' },
          approval: { id: 'apr-1', approved: true },
          result: {
            internal_id: 7,
            draft_id: 'reply_all_7',
            mailbox: 'Drafts',
            user_edited: true,
            final_body_markdown: 'final edited body'
          }
        })}
      />
    )
    expect(screen.getByText(/草稿已创建/)).toBeTruthy()
    expect(screen.getByText(/含你的修改/)).toBeTruthy()
    expect(screen.getByText(/Drafts/)).toBeTruthy()
    expect(screen.queryByText(/reply_all_7/)).toBeNull()
  })
})
