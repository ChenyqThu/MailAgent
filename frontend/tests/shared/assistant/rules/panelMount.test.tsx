// @vitest-environment happy-dom
//
// 阶段 4 P4-6 — 「以后这类……」在通用待审批面板上的挂载。决定之后待审批记录就没了，
// 入口靠决定那一刻存下的工具名和实际收件人出现。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { PendingApprovalInfo } from '@shared/assistant/approvalRecordClient'

const mockFetchPending = vi.fn<(sessionId: number) => Promise<PendingApprovalInfo | null>>()
const mockPostDecide = vi.fn()
const mockPostResolveEdit = vi.fn()
vi.mock('@shared/assistant/approvalRecordClient', () => ({
  fetchPendingApproval: (sessionId: number) => mockFetchPending(sessionId),
  postApprovalDecide: (input: unknown) => mockPostDecide(input),
  postRememberWebPolicy: vi.fn(),
  postApprovalResolveEdit: (approvalId: string, editedInput: unknown) =>
    mockPostResolveEdit(approvalId, editedInput)
}))

const api = vi.hoisted(() => ({
  chat: { getToolPrefs: vi.fn(), setToolPref: vi.fn() },
  email: { get: vi.fn() },
  previewStandingRule: vi.fn(),
  createStandingRule: vi.fn(),
  getProactiveSettings: vi.fn()
}))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))
vi.mock('@shared/api/standingRules', () => ({
  previewStandingRule: api.previewStandingRule,
  createStandingRule: api.createStandingRule
}))
vi.mock('@shared/api/assistant', () => ({ getProactiveSettings: api.getProactiveSettings }))

import i18n from '@shared/i18n'
import { PendingApprovalPanel } from '@shared/assistant/PendingApprovalPanel'

await i18n.changeLanguage('zh-CN')

const HIT: PendingApprovalInfo = {
  approvalId: 'ap_del',
  toolName: 'calendar_event_delete',
  inputPreview: 'calendar_event_delete',
  agentId: null,
  jobId: null,
  ageMs: 1000,
  destructive: true,
  input: { event_id: 'evt-1' },
  editableFields: [],
  contextMode: 'manual_chat'
}

const PREVIEW = {
  action_class: 'calendar.delete',
  levels: ['deny', 'ask'],
  scopes: [
    {
      scope_kind: 'global',
      scope_matter_id: null,
      scope_matter_public_id: null,
      scope_agent_id: null
    }
  ],
  suggested_recipients: [],
  floors: ['class_not_releasable']
}

function withQuery(node: React.ReactElement): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>)
}

/** 第一次探测命中待审批，决定之后探测不再命中。 */
function pendingThenGone(hit: PendingApprovalInfo): void {
  let decided = false
  mockPostDecide.mockImplementation(async () => {
    decided = true
    return { ok: true, status: 'completed' }
  })
  mockFetchPending.mockImplementation(async () => (decided ? null : hit))
}

beforeEach(() => {
  api.chat.getToolPrefs.mockResolvedValue({ tools: [], sendWhitelist: [], acceptEditsPreset: [] })
  api.previewStandingRule.mockResolvedValue(PREVIEW)
  api.createStandingRule.mockResolvedValue({ id: 1 })
  api.getProactiveSettings.mockResolvedValue({ rule_send_window_seconds: 60 })
  mockPostResolveEdit.mockResolvedValue(undefined)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('PendingApprovalPanel — 以后这类……', () => {
  test('等人决定时没有入口', async () => {
    mockFetchPending.mockResolvedValue(HIT)
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    await screen.findByRole('button', { name: '批准' })
    expect(screen.queryByTestId('rule-from-card-entry')).toBeNull()
  })

  test('批准之后出现入口；预览请求只有工具名和会话编号；建立后写入调用编号', async () => {
    pendingThenGone(HIT)
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: '批准' }))
    fireEvent.click(await screen.findByTestId('rule-from-card-entry'))
    await waitFor(() => expect(api.previewStandingRule).toHaveBeenCalled())
    expect(api.previewStandingRule.mock.calls[0]![0]).toEqual({
      tool_name: 'calendar_event_delete',
      session_id: 9
    })
    fireEvent.click(await screen.findByRole('radio', { name: '不做' }))
    expect(screen.getByTestId('rule-from-card-sentence').textContent).toContain(
      '以后删除会议时，一律不做。'
    )
    fireEvent.click(screen.getByRole('button', { name: '建立' }))
    await screen.findByTestId('rule-from-card-created')
    expect(api.createStandingRule.mock.calls[0]![0]).toEqual({
      action_class: 'calendar.delete',
      level: 'deny',
      scope_kind: 'global',
      scope_matter_id: null,
      scope_agent_id: null,
      recipients: null,
      created_via: 'approval_card',
      created_ref: 'ap_del'
    })
  })

  test('拒绝之后也出现入口', async () => {
    pendingThenGone(HIT)
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: '拒绝' }))
    fireEvent.click(await screen.findByRole('button', { name: '确认拒绝' }))
    expect(await screen.findByTestId('rule-from-card-entry')).toBeTruthy()
  })

  test('工具不在会去问规则的七个里时，决定之后没有入口', async () => {
    pendingThenGone({ ...HIT, toolName: 'run_command' })
    const onDecided = vi.fn()
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={onDecided} />)
    fireEvent.click(await screen.findByRole('button', { name: '批准' }))
    await waitFor(() => expect(onDecided).toHaveBeenCalled())
    expect(screen.queryByTestId('rule-from-card-entry')).toBeNull()
  })

  test('决定失败时卡留着，没有入口', async () => {
    mockFetchPending.mockResolvedValue(HIT)
    mockPostDecide.mockResolvedValue({ ok: false, status: 'error', error: 'boom' })
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: '批准' }))
    await waitFor(() => expect(mockPostDecide).toHaveBeenCalled())
    expect(screen.queryByTestId('rule-from-card-entry')).toBeNull()
  })

  test('已被别处处理（not_found）不算这里的决定，没有入口', async () => {
    mockFetchPending.mockResolvedValueOnce(HIT).mockResolvedValue(null)
    mockPostDecide.mockResolvedValue({ ok: false, status: 'not_found' })
    const onDecided = vi.fn()
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={onDecided} />)
    fireEvent.click(await screen.findByRole('button', { name: '批准' }))
    await waitFor(() => expect(onDecided).toHaveBeenCalled())
    expect(screen.queryByTestId('rule-from-card-entry')).toBeNull()
  })

  test('人编辑过收件人再批准：预览用编辑后的收件人，不含主题和正文', async () => {
    const mail: PendingApprovalInfo = {
      ...HIT,
      approvalId: 'ap_mail',
      toolName: 'email_prepare_send',
      input: {
        to: ['model@example.test'],
        subject: '机密主题 SUBJECT-MARK',
        body_markdown: '正文 BODY-MARK'
      },
      editableFields: ['to']
    }
    pendingThenGone(mail)
    api.previewStandingRule.mockResolvedValue({
      ...PREVIEW,
      action_class: 'email.send.external',
      suggested_recipients: ['edited@example.test']
    })
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: '编辑参数' }))
    fireEvent.change(screen.getByLabelText('收件人'), { target: { value: 'edited@example.test' } })
    fireEvent.click(screen.getByRole('button', { name: '批准' }))
    fireEvent.click(await screen.findByTestId('rule-from-card-entry'))
    await waitFor(() => expect(api.previewStandingRule).toHaveBeenCalled())
    const body = api.previewStandingRule.mock.calls[0]![0] as Record<string, unknown>
    expect(body).toEqual({
      tool_name: 'email_prepare_send',
      recipients: ['edited@example.test'],
      session_id: 9
    })
    expect(JSON.stringify(body)).not.toMatch(/model@example|SUBJECT-MARK|BODY-MARK/)
  })

  test('下一次审批到来时上一次的入口消失，不串到新的审批上', async () => {
    let phase: 'first' | 'gone' | 'second' = 'first'
    mockPostDecide.mockImplementation(async () => {
      phase = 'gone'
      return { ok: true, status: 'completed' }
    })
    mockFetchPending.mockImplementation(async () =>
      phase === 'first' ? HIT : phase === 'second' ? { ...HIT, approvalId: 'ap_next' } : null
    )
    const view = withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: '批准' }))
    await screen.findByTestId('rule-from-card-entry')
    phase = 'second'
    view.rerender(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}
      >
        <PendingApprovalPanel sessionId={9} refreshKey={1} onDecided={vi.fn()} />
      </QueryClientProvider>
    )
    await screen.findByRole('button', { name: '批准' })
    expect(screen.queryByTestId('rule-from-card-entry')).toBeNull()
    // 第二次审批没有被决定就消失（过期）：上一次的入口不能回来
    phase = 'gone'
    view.rerender(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}
      >
        <PendingApprovalPanel sessionId={9} refreshKey={2} onDecided={vi.fn()} />
      </QueryClientProvider>
    )
    await waitFor(() => expect(screen.queryByRole('button', { name: '批准' })).toBeNull())
    expect(screen.queryByTestId('rule-from-card-entry')).toBeNull()
  })
})

describe('PendingApprovalPanel — 电脑操作只在规则管得到这次调用时出入口', () => {
  const computerUse = (input: unknown): PendingApprovalInfo => ({
    ...HIT,
    approvalId: 'ap_cu',
    toolName: 'computer_use_run',
    inputPreview: 'computer_use_run',
    destructive: false,
    input
  })

  test.each([['批准'], ['拒绝']])(
    '模型显式不停在提交前（会在网页上提交）：%s之后出现入口',
    async (action) => {
      pendingThenGone(computerUse({ goal: '提交报名表', stop_before_submit: false }))
      withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
      fireEvent.click(await screen.findByRole('button', { name: action }))
      if (action === '拒绝')
        fireEvent.click(await screen.findByRole('button', { name: '确认拒绝' }))
      fireEvent.click(await screen.findByTestId('rule-from-card-entry'))
      await waitFor(() => expect(api.previewStandingRule).toHaveBeenCalled())
      expect(api.previewStandingRule.mock.calls[0]![0]).toEqual({
        tool_name: 'computer_use_run',
        session_id: 9
      })
    }
  )

  test.each([
    ['没传这个参数', { goal: '填好表单' }],
    ['显式停在提交前', { goal: '填好表单', stop_before_submit: true }],
    ['参数不是布尔值', { goal: '填好表单', stop_before_submit: 'false' }],
    ['读不到输入', null]
  ])('停在提交前（%s）：决定之后没有入口，也不调预览', async (_label, input) => {
    pendingThenGone(computerUse(input))
    const onDecided = vi.fn()
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={onDecided} />)
    fireEvent.click(await screen.findByRole('button', { name: '批准' }))
    await waitFor(() => expect(onDecided).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByRole('button', { name: '批准' })).toBeNull())
    expect(screen.queryByTestId('rule-from-card-entry')).toBeNull()
    expect(api.previewStandingRule).not.toHaveBeenCalled()
  })

  test.each([
    ['最初停在提交前，后来改成会提交：出入口', true, false, true],
    ['最初会提交，后来改成停在提交前：不出入口', false, true, false]
  ])('按人决定那一刻生效的输入判，%s', async (_label, first, atDecision, shown) => {
    let stopBeforeSubmit = first
    let decided = false
    mockPostDecide.mockImplementation(async () => {
      decided = true
      return { ok: true, status: 'completed' }
    })
    mockFetchPending.mockImplementation(async () =>
      decided ? null : computerUse({ goal: '填好表单', stop_before_submit: stopBeforeSubmit })
    )
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
    const onDecided = vi.fn()
    const panel = (refreshKey: number): React.ReactElement => (
      <QueryClientProvider client={qc}>
        <PendingApprovalPanel sessionId={9} refreshKey={refreshKey} onDecided={onDecided} />
      </QueryClientProvider>
    )
    const view = render(panel(0))
    await screen.findByRole('button', { name: '批准' })
    // 同一次审批的参数在决定之前被改过：再读到的是改后的生效输入
    stopBeforeSubmit = atDecision
    view.rerender(panel(1))
    await waitFor(() => expect(mockFetchPending).toHaveBeenCalledTimes(2))
    fireEvent.click(await screen.findByRole('button', { name: '批准' }))
    await waitFor(() => expect(onDecided).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByRole('button', { name: '批准' })).toBeNull())
    if (shown) expect(await screen.findByTestId('rule-from-card-entry')).toBeTruthy()
    else expect(screen.queryByTestId('rule-from-card-entry')).toBeNull()
  })

  test('别的工具带着同名参数不受影响', async () => {
    pendingThenGone({ ...HIT, input: { event_id: 'evt-1', stop_before_submit: true } })
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: '批准' }))
    expect(await screen.findByTestId('rule-from-card-entry')).toBeTruthy()
  })
})
