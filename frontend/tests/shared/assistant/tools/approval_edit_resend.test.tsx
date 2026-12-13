// @vitest-environment happy-dom
//
// 四张能改内容的审批卡：改动发给网关之后（不论有没有收到回音），网关就可能存着那份改动。此后每次
// 批准都必须重新提交卡上显示的内容，否则改回原文再批准，执行的会是上一次的改动。
// 用真的 ApprovalGuard 判定最终执行的参数，不只看请求体。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'

import i18n from '@shared/i18n'
import { DraftComposeCard } from '@shared/assistant/tools/mail/DraftComposeCard'
import { DraftReplyCard } from '@shared/assistant/tools/mail/DraftReplyCard'
import { SendApprovalCard } from '@shared/assistant/tools/mail/SendApprovalCard'
import { FeedbackApprovalCard } from '@shared/assistant/tools/generic/FeedbackApprovalCard'
import { ApprovalGuard, type ApprovalRisk } from '../../../../src/ai-gateway/security/approval'

await i18n.changeLanguage('zh-CN')

// 回复卡按编号现查主题。
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ email: { get: async () => ({ internal_id: 7, subject: '报价' }) } })
}))

interface CardCase {
  name: string
  Card: (props: ToolCallMessagePartProps) => React.JSX.Element
  toolName: string
  risk: ApprovalRisk
  editableFields: string[]
  args: Record<string, unknown>
  approveLabel: string
  /** 进入可编辑状态（反馈卡要先点「改一改」）。 */
  open?: () => void
  /** 用户改的那一栏。 */
  field: { label: string; key: string; original: string }
  /** 没改过任何内容时执行的参数。 */
  asProposed: Record<string, unknown>
}

const CASES: CardCase[] = [
  {
    name: 'SendApprovalCard',
    Card: SendApprovalCard,
    toolName: 'email_prepare_send',
    risk: 'blocking',
    editableFields: ['to', 'cc', 'bcc', 'subject', 'body_markdown'],
    args: { to: ['a@x.test'], subject: '报价', body_markdown: '原文', internal_id: 7 },
    approveLabel: '批准并发送',
    field: { label: '正文', key: 'body_markdown', original: '原文' },
    asProposed: {
      to: ['a@x.test'],
      cc: [],
      bcc: [],
      subject: '报价',
      body_markdown: '原文',
      internal_id: 7
    }
  },
  {
    name: 'DraftReplyCard',
    Card: DraftReplyCard,
    toolName: 'email_draft_reply',
    risk: 'edit',
    editableFields: ['body_markdown', 'to', 'cc', 'bcc'],
    args: { internal_id: 7, body_markdown: '原文', cc: ['c@x.test'] },
    approveLabel: '创建草稿',
    field: { label: 'reply draft body', key: 'body_markdown', original: '原文' },
    asProposed: { internal_id: 7, body_markdown: '原文', to: [], cc: ['c@x.test'], bcc: [] }
  },
  {
    name: 'DraftComposeCard',
    Card: DraftComposeCard,
    toolName: 'email_draft_compose',
    risk: 'edit',
    editableFields: ['subject', 'body_markdown', 'to', 'cc', 'bcc'],
    args: { mode: 'new', subject: '计划', to: ['"Chen, A" <a@x.test>'], body_markdown: '原文' },
    approveLabel: '创建草稿',
    field: { label: '主题', key: 'subject', original: '计划' },
    asProposed: {
      mode: 'new',
      subject: '计划',
      to: ['"Chen, A" <a@x.test>'],
      body_markdown: '原文'
    }
  },
  {
    name: 'FeedbackApprovalCard',
    Card: FeedbackApprovalCard,
    toolName: 'submit_feedback',
    risk: 'edit',
    editableFields: ['kind', 'title', 'detail', 'freq'],
    args: { kind: '问题', title: '通知跳错', detail: '步骤', freq: '偶发' },
    approveLabel: '发送',
    open: () => fireEvent.click(screen.getByText('改一改')),
    field: { label: '标题', key: 'title', original: '通知跳错' },
    asProposed: { kind: '问题', title: '通知跳错', detail: '步骤', freq: '偶发' }
  }
]

let guard: ApprovalGuard
/** 失败说人话：标题说没提交成，正文不出现原始报错；原始报错能从「复制详情」拿到。 */
const clipboardWrite = vi.fn<(text: string) => Promise<void>>()
async function expectDecisionFailed(raw: RegExp): Promise<void> {
  await waitFor(() => expect(screen.getByText(i18n.t('chat.approvalShell.actionFailed'))).toBeTruthy())
  expect(document.body.textContent).not.toMatch(raw)
  fireEvent.click(screen.getByRole('button', { name: i18n.t('common.copyDetails') }))
  await waitFor(() => expect(clipboardWrite).toHaveBeenLastCalledWith(expect.stringMatching(raw)))
}

/** 每次提交给网关的改动。 */
let posted: Array<Record<string, unknown>>
/** 下一次提交的结果：正常 / 已存上但回音丢了 / 被拒。 */
let nextReply: 'ok' | 'lost' | 'refused'
/** 每个用例一个新的调用编号：一次审批一个编号，卡片按它记「提交过」。 */
let callId = 0

beforeEach(() => {
  window.history.replaceState({}, '', '/?aiGatewayPort=8765')
  clipboardWrite.mockReset().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: clipboardWrite }
  })
  callId += 1
  guard = new ApprovalGuard()
  posted = []
  nextReply = 'ok'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const reply = nextReply
      nextReply = 'ok'
      const body = JSON.parse(init.body as string) as {
        toolCallId: string
        editedInput: Record<string, unknown>
      }
      posted.push(body.editedInput)
      if (reply === 'refused') {
        return new Response(JSON.stringify({ error: 'E_INTERNAL' }), { status: 500 })
      }
      guard.applyEdit(body.toolCallId, body.editedInput)
      if (reply === 'lost') throw new TypeError('network connection was lost')
      return new Response('{}', { status: 200 })
    })
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function setup(c: CardCase): {
  mount: () => void
  type: (value: string) => void
  approve: () => void
  respond: ReturnType<typeof vi.fn>
  executed: () => unknown
  holdEdit: (fields: Record<string, unknown>) => void
} {
  const toolCallId = `tc-resend-${callId}`
  guard.register(toolCallId, c.toolName, c.risk, c.args, c.editableFields)
  const respond = vi.fn(async () => {})
  const props = {
    type: 'tool-call',
    toolName: c.toolName,
    toolCallId,
    args: c.args,
    argsText: JSON.stringify(c.args),
    status: { type: 'requires-action', reason: 'interrupt' },
    approval: { id: 'apr-1' },
    addResult: vi.fn(),
    resume: vi.fn(),
    respondToApproval: respond
  } as unknown as ToolCallMessagePartProps
  return {
    mount: () => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      render(
        <QueryClientProvider client={client}>
          <c.Card {...props} />
        </QueryClientProvider>
      )
      c.open?.()
    },
    type: (value) => fireEvent.change(screen.getByLabelText(c.field.label), { target: { value } }),
    approve: () => fireEvent.click(screen.getByText(c.approveLabel)),
    respond,
    executed: () => guard.verify(toolCallId, c.args).effectiveInput,
    holdEdit: (fields) => guard.applyEdit(toolCallId, fields)
  }
}

describe.each(CASES)('$name', (c) => {
  test('改动已存上但回音丢了 → 改回原文再批准，执行的是原文', async () => {
    const h = setup(c)
    h.mount()
    h.type('改过的')
    nextReply = 'lost'
    h.approve()
    await expectDecisionFailed(/network connection was lost/)
    expect(h.respond).not.toHaveBeenCalled()

    h.type(c.field.original)
    h.approve()
    await waitFor(() => expect(h.respond).toHaveBeenCalledWith({ approved: true }))
    expect(posted).toHaveLength(2)
    expect(h.executed()).toEqual(c.asProposed)
  })

  test('改动已存上但批准失败 → 改回原文再批准，执行的是原文', async () => {
    const h = setup(c)
    h.respond.mockRejectedValueOnce(new Error('E_RESUME_FAILED'))
    h.mount()
    h.type('改过的')
    h.approve()
    await expectDecisionFailed(/E_RESUME_FAILED/)

    h.type(c.field.original)
    h.approve()
    await waitFor(() => expect(h.respond).toHaveBeenCalledTimes(2))
    expect(h.executed()).toEqual(c.asProposed)
  })

  test('提交过之后卡片重新挂载（显示回原文）→ 直接批准，执行的是原文', async () => {
    const h = setup(c)
    h.mount()
    h.type('改过的')
    nextReply = 'lost'
    h.approve()
    await expectDecisionFailed(/network connection was lost/)
    cleanup()

    h.mount()
    h.approve()
    await waitFor(() => expect(h.respond).toHaveBeenCalledWith({ approved: true }))
    expect(h.executed()).toEqual(c.asProposed)
  })

  test('重新提交也失败 → 不批准', async () => {
    const h = setup(c)
    h.mount()
    h.type('改过的')
    nextReply = 'lost'
    h.approve()
    await expectDecisionFailed(/network connection was lost/)

    h.type(c.field.original)
    nextReply = 'refused'
    h.approve()
    await expectDecisionFailed(/E_INTERNAL/)
    expect(h.respond).not.toHaveBeenCalled()
  })

  test('提交过之后又改成别的 → 执行的是最后显示的内容', async () => {
    const h = setup(c)
    h.mount()
    h.type('第一版')
    nextReply = 'lost'
    h.approve()
    await expectDecisionFailed(/network connection was lost/)

    h.type('第二版')
    h.approve()
    await waitFor(() => expect(h.respond).toHaveBeenCalledWith({ approved: true }))
    expect(h.executed()).toEqual({ ...c.asProposed, [c.field.key]: '第二版' })
  })

  test('没改过 → 提交卡上显示的原文，执行模型原来的参数', async () => {
    const h = setup(c)
    h.mount()
    h.approve()
    await waitFor(() => expect(h.respond).toHaveBeenCalledWith({ approved: true }))
    expect(posted).toHaveLength(1)
    expect(h.executed()).toEqual(c.asProposed)
  })

  test('网关还留着已关掉的窗口发过的改动 → 新窗口里直接批准，执行的是卡上显示的原文', async () => {
    const h = setup(c)
    h.holdEdit({ [c.field.key]: '旧窗口改过的' })
    h.mount()
    h.approve()
    await waitFor(() => expect(h.respond).toHaveBeenCalledWith({ approved: true }))
    expect(h.executed()).toEqual(c.asProposed)
  })
})

describe('只改了模型没提的栏', () => {
  test('DraftComposeCard：抄送加了又清空，重新批准后不带抄送', async () => {
    const c = CASES.find((x) => x.name === 'DraftComposeCard')!
    const h = setup(c)
    h.mount()
    fireEvent.change(screen.getByLabelText('抄送'), { target: { value: 'b@x.test' } })
    nextReply = 'lost'
    h.approve()
    await expectDecisionFailed(/network connection was lost/)
    expect(posted[0]).toEqual({ cc: ['b@x.test'] })

    fireEvent.change(screen.getByLabelText('抄送'), { target: { value: '' } })
    h.approve()
    await waitFor(() => expect(h.respond).toHaveBeenCalledWith({ approved: true }))
    expect(h.executed()).toEqual(c.args)
  })

  test('改草稿的卡：收件人改了又改回草稿现在的值，重新批准后仍按「沿用」处理', async () => {
    const c: CardCase = {
      ...CASES.find((x) => x.name === 'DraftComposeCard')!,
      toolName: 'email_draft_update',
      args: { draft_internal_id: 9, subject: '新主题' },
      approveLabel: '保存修改'
    }
    const resolveFetch = globalThis.fetch
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) =>
        url.includes('/api/email/')
          ? new Response(
              JSON.stringify({
                status: 'success',
                data: { subject: '旧主题', to_addr: 'bob@x.test', cc_addr: '', mailbox: '草稿箱' }
              }),
              { status: 200 }
            )
          : resolveFetch(url, init)
      )
    )
    const h = setup(c)
    h.mount()
    const to = screen.getByLabelText('收件人') as HTMLInputElement
    await waitFor(() => expect(to.value).toBe('bob@x.test'))
    fireEvent.change(to, { target: { value: 'eve@x.test' } })
    nextReply = 'lost'
    h.approve()
    await expectDecisionFailed(/network connection was lost/)

    fireEvent.change(to, { target: { value: 'bob@x.test' } })
    h.approve()
    await waitFor(() => expect(h.respond).toHaveBeenCalledWith({ approved: true }))
    expect(h.executed()).toEqual(c.args)
  })

  test('FeedbackApprovalCard：从「问题」改成「建议」，执行的参数里不留复现频率', async () => {
    const c = CASES.find((x) => x.name === 'FeedbackApprovalCard')!
    const h = setup(c)
    h.mount()
    fireEvent.click(screen.getByText('建议'))
    h.approve()
    await waitFor(() => expect(h.respond).toHaveBeenCalledWith({ approved: true }))
    expect(h.executed()).toEqual({ ...c.args, kind: '建议', freq: '' })
  })
})
