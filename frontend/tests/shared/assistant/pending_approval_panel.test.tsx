// @vitest-environment happy-dom
//
// harness-chat lane A B3 (task 07-15, owner拍板「无灵动岛方案优先」) — the SHARED in-panel approval
// card's MANUAL-session face (the agent-run face is pinned by AgentRecordView.test.tsx through the
// InRecordApprovalPanel wrapper):
//   1. pending hit → actionable card with the manual body copy — and NO island-pointing copy
//      (the island is an optional overlay, never the instruction).
//   2. approve → postApprovalDecide({approvalId, decision}) + onDecided (reload/remount chain).
//   3. miss + showExpiredState=false (manual default) → renders NOTHING (no false expired notice).
//   4. miss + showExpiredState=true (record view's paused_* read state) → honest expired notice.
//   5. manual pending (agentId null) → web PIN affordance absent even for web_fetch.

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { PendingApprovalInfo } from '@shared/assistant/approvalRecordClient'

const mockFetchPending = vi.fn<(sessionId: number) => Promise<PendingApprovalInfo | null>>()
const mockPostDecide = vi.fn()
const mockPostRememberWeb = vi.fn()
const mockPostResolveEdit = vi.fn()
vi.mock('@shared/assistant/approvalRecordClient', () => ({
  fetchPendingApproval: (sessionId: number) => mockFetchPending(sessionId),
  postApprovalDecide: (input: unknown) => mockPostDecide(input),
  postRememberWebPolicy: (approvalId: string) => mockPostRememberWeb(approvalId),
  postApprovalResolveEdit: (approvalId: string, editedInput: unknown) =>
    mockPostResolveEdit(approvalId, editedInput)
}))

// L4 批次2 — the panel now reads the built-in tool approval tiers (manual_chat only) and writes one
// on「记住」. Stub the api singleton so the fixtures decide what the catalog says.
const mockGetToolPrefs = vi.fn()
const mockSetToolPref = vi.fn()
const mockGetEmail = vi.fn()
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    chat: { getToolPrefs: mockGetToolPrefs, setToolPref: mockSetToolPref },
    email: { get: mockGetEmail }
  })
}))

import i18n from '@shared/i18n'
import { qk } from '@shared/lib/queryKeys'
import { useToastStore } from '@shared/state/toast'
import { useCommandContext } from '@shared/state/command-context'
import { PendingApprovalPanel } from '@shared/assistant/PendingApprovalPanel'
import { ApprovalGuard } from '../../../src/ai-gateway/security/approval'

await i18n.changeLanguage('zh-CN')

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  useToastStore.getState().clear()
})

const toastTitles = (): (string | undefined)[] =>
  useToastStore.getState().items.map((item) => item.title)

beforeEach(() => {
  // Default catalog: nothing configurable → no「记住」affordance unless a test says otherwise.
  mockGetToolPrefs.mockResolvedValue({ tools: [], sendWhitelist: [], acceptEditsPreset: [] })
  // vi.clearAllMocks() only clears CALLS, not implementations — reset the edit side-channel to a
  // happy default so one test's mockRejectedValue can't decide another test's outcome.
  mockPostResolveEdit.mockResolvedValue(undefined)
})

/** L4 批次2 — the two-step deny: the first click opens the reason box, the confirm decides. */
async function denyWith(reason?: string): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: '拒绝' }))
  if (reason !== undefined) {
    fireEvent.change(screen.getByLabelText('拒绝理由（可选）'), { target: { value: reason } })
  }
  fireEvent.click(screen.getByRole('button', { name: '确认拒绝' }))
}

function withQuery(node: React.ReactElement): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>)
}

const MANUAL_HIT: PendingApprovalInfo = {
  approvalId: 'ap_m1',
  toolName: 'email_prepare_send',
  inputPreview: 'email_prepare_send: → boss@example.com 「周报」',
  agentId: null,
  jobId: null,
  ageMs: 2 * 60 * 1000,
  destructive: false,
  input: { to: ['boss@example.com'], subject: '周报', body_markdown: '本周进展如下。' },
  // L4 批次2 — the base fixture stays approve/reject-only (editableFields empty) so the existing
  // pins keep measuring the unchanged path; the edit/remember tests opt in with their own fixtures.
  editableFields: [],
  contextMode: 'manual_chat'
}

describe('PendingApprovalPanel — manual session (agentName null)', () => {
  test('hit → actionable card with manual copy; island never mentioned', async () => {
    mockFetchPending.mockResolvedValue(MANUAL_HIT)
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    expect(await screen.findByText('boss@example.com')).toBeTruthy()
    // manual body copy (chat.aiSdk.approvalBodyManual), tool interpolated
    expect(screen.getByText('AI 想执行「准备发送邮件」，你批准后才会进行。')).toBeTruthy()
    // 07-15 owner拍板 — the card must NOT point the user at the island
    const card = document.querySelector('[data-in-record-approval-card]')
    expect(card?.textContent ?? '').not.toContain('灵动岛')
  })

  test('⌘K 里有「去批准」「拒绝」：去批准只移焦点，拒绝和点按钮一样先要理由', async () => {
    mockFetchPending.mockResolvedValue(MANUAL_HIT)
    mockPostDecide.mockResolvedValue({ ok: true, status: 'completed' })
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    await screen.findByText('boss@example.com')
    const commands = new Map(
      useCommandContext
        .getState()
        .registrations.flatMap((r) => r.commands)
        .map((c) => [c.id, c])
    )
    expect(commands.get('approve')?.label).toBe('去批准：准备发送邮件')
    void commands.get('approve')!.run()
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '批准' }))
    )
    expect(mockPostDecide).not.toHaveBeenCalled()
    void commands.get('reject')!.run()
    fireEvent.click(await screen.findByRole('button', { name: '确认拒绝' }))
    await waitFor(() =>
      expect(mockPostDecide).toHaveBeenCalledWith({ approvalId: 'ap_m1', decision: 'reject' })
    )
  })

  test('approve → {approvalId, decision:approve} + onDecided fires', async () => {
    mockFetchPending.mockResolvedValue(MANUAL_HIT)
    mockPostDecide.mockResolvedValue({ ok: true, status: 'completed' })
    const onDecided = vi.fn()
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={onDecided} />)
    fireEvent.click(await screen.findByRole('button', { name: '批准' }))
    await waitFor(() =>
      expect(mockPostDecide).toHaveBeenCalledWith({ approvalId: 'ap_m1', decision: 'approve' })
    )
    await waitFor(() => expect(onDecided).toHaveBeenCalled())
    // a manual approval never touches the web PIN channel
    expect(mockPostRememberWeb).not.toHaveBeenCalled()
  })

  test('miss + no expired signal → renders nothing (manual default)', async () => {
    mockFetchPending.mockResolvedValue(null)
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    await waitFor(() => expect(mockFetchPending).toHaveBeenCalled())
    expect(document.querySelector('[data-in-record-approval-card]')).toBeNull()
    expect(document.querySelector('[data-in-record-approval-expired]')).toBeNull()
  })

  test('miss + showExpiredState → honest expired notice (record-view face)', async () => {
    mockFetchPending.mockResolvedValue(null)
    withQuery(<PendingApprovalPanel sessionId={9} showExpiredState onDecided={vi.fn()} />)
    await waitFor(() =>
      expect(document.querySelector('[data-in-record-approval-expired]')).not.toBeNull()
    )
  })

  // P2-1 (codex r1) — judge the decide result BEFORE deactivating the card: a real failure keeps
  // the card alive with an inline error (the approval did NOT happen); only ok / not_found (handled
  // on another surface) invalidates + onDecided. The reject path rides the SAME async machine.
  test('approve failure (gateway error) → card STAYS, inline error, onDecided NOT called', async () => {
    mockFetchPending.mockResolvedValue(MANUAL_HIT)
    mockPostDecide.mockResolvedValue({ ok: false, status: 'error', error: 'resume blew up' })
    const onDecided = vi.fn()
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={onDecided} />)
    fireEvent.click(await screen.findByRole('button', { name: '批准' }))
    await waitFor(() => expect(mockPostDecide).toHaveBeenCalled())
    // inline error surfaced through ApprovalActions' shared machine…
    expect(await screen.findByText(i18n.t('chat.approvalShell.actionFailed'))).toBeTruthy()
    // 原始报错不进正文，留给「复制详情」。
    expect(screen.queryByText(/resume blew up/)).toBeNull()
    expect(screen.getByRole('button', { name: i18n.t('common.copyDetails') })).toBeTruthy()
    // …the card is still live (NOT invalidated/remounted away) and the parent was never told "done".
    expect(document.querySelector('[data-in-record-approval-card]')).not.toBeNull()
    expect(onDecided).not.toHaveBeenCalled()
  })

  test('reject failure → same machine: inline error, card stays, no unhandled rejection', async () => {
    mockFetchPending.mockResolvedValue(MANUAL_HIT)
    mockPostDecide.mockResolvedValue({ ok: false, status: 'error', error: 'gateway unreachable' })
    const onDecided = vi.fn()
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={onDecided} />)
    await denyWith()
    await waitFor(() =>
      expect(mockPostDecide).toHaveBeenCalledWith({ approvalId: 'ap_m1', decision: 'reject' })
    )
    expect(await screen.findByText(i18n.t('chat.approvalShell.actionFailed'))).toBeTruthy()
    // 原始报错不进正文，留给「复制详情」。
    expect(screen.queryByText(/gateway unreachable/)).toBeNull()
    expect(screen.getByRole('button', { name: i18n.t('common.copyDetails') })).toBeTruthy()
    expect(document.querySelector('[data-in-record-approval-card]')).not.toBeNull()
    expect(onDecided).not.toHaveBeenCalled()
  })

  test('not_found (already handled on another surface) → benign deactivation: onDecided fires, no error', async () => {
    mockFetchPending.mockResolvedValue(MANUAL_HIT)
    mockPostDecide.mockResolvedValue({ ok: false, status: 'not_found' })
    const onDecided = vi.fn()
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={onDecided} />)
    fireEvent.click(await screen.findByRole('button', { name: '批准' }))
    await waitFor(() => expect(onDecided).toHaveBeenCalled())
    expect(screen.queryByText(i18n.t('chat.approvalShell.actionFailed'))).toBeNull()
  })

  // P1-2 — the decide-busy signal the parents use to disable their composer while the server-side
  // resume holds the session lease: true on click, false after the decide settles (either way).
  // codex r2 [E] — the signal carries the DECIDING session's id (captured at decide start) so the
  // parent (useApprovalDecideBusy) scopes the fence to that session only.
  test('onDecideBusyChange: (true, sessionId) while the decide POST is in flight, (false, sessionId) after', async () => {
    mockFetchPending.mockResolvedValue(MANUAL_HIT)
    let resolveDecide!: (v: unknown) => void
    mockPostDecide.mockReturnValue(
      new Promise((r) => {
        resolveDecide = r
      })
    )
    const busyCalls: Array<[boolean, number | null]> = []
    withQuery(
      <PendingApprovalPanel
        sessionId={9}
        onDecided={vi.fn()}
        onDecideBusyChange={(b, sid) => busyCalls.push([b, sid])}
      />
    )
    fireEvent.click(await screen.findByRole('button', { name: '批准' }))
    await waitFor(() => expect(busyCalls).toEqual([[true, 9]]))
    resolveDecide({ ok: true, status: 'completed' })
    await waitFor(() =>
      expect(busyCalls).toEqual([
        [true, 9],
        [false, 9]
      ])
    )
  })

  test('manual web_fetch (agentId null) → no "always allow domain" affordance', async () => {
    mockFetchPending.mockResolvedValue({
      ...MANUAL_HIT,
      approvalId: 'ap_w',
      toolName: 'web_fetch',
      inputPreview: 'web_fetch: https://example.com',
      input: { url: 'https://example.com' }
    })
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    await screen.findByText('https://example.com')
    expect(screen.queryByText(/总是允许/)).toBeNull()
  })
})

// ── L4 批次3 R7 · manual 会话的持久「曾暂停」marker（ai_chat.db v28 paused_marker_json）────────
//
// 缺口原文（批次2 移交）：stash 是 gateway 进程内存，重启即 miss；agent-run 会话有 run 读态可判
// 「曾暂停」，manual 会话没有 → 什么都不渲染 = 用户看不出这里曾经等过他。marker 补的就是这个信号，
// 且**只**补这个：它不携带任何 resume 凭据，所以 miss 命中 marker 渲染的是静态失效提示，不是卡。
const PAUSED_MARKER = JSON.stringify({
  toolCallId: 'toolu_1',
  approvalId: 'ap_m1',
  toolName: 'email_prepare_send',
  destructive: false,
  pausedAt: 1000
})

describe('PendingApprovalPanel — paused marker (R7)', () => {
  test('miss + marker → honest expired notice (manual 会话不再静默)', async () => {
    mockFetchPending.mockResolvedValue(null)
    withQuery(
      <PendingApprovalPanel sessionId={9} pausedMarkerJson={PAUSED_MARKER} onDecided={vi.fn()} />
    )
    await waitFor(() =>
      expect(document.querySelector('[data-in-record-approval-expired]')).not.toBeNull()
    )
    // 🔴 失效态绝不是可决策卡：审批凭据没落盘，这条审批恒不可批。
    expect(document.querySelector('[data-in-record-approval-card]')).toBeNull()
    expect(screen.queryByRole('button', { name: '批准' })).toBeNull()
  })

  test('miss + no marker → still renders nothing (pre-R7 behaviour preserved)', async () => {
    mockFetchPending.mockResolvedValue(null)
    withQuery(<PendingApprovalPanel sessionId={9} pausedMarkerJson={null} onDecided={vi.fn()} />)
    await waitFor(() => expect(mockFetchPending).toHaveBeenCalled())
    expect(document.querySelector('[data-in-record-approval-expired]')).toBeNull()
    expect(document.querySelector('[data-in-record-approval-card]')).toBeNull()
  })

  test('探测失败 + marker → 不说「已失效」，给「没能确认」和重试；重试命中后出卡', async () => {
    mockFetchPending.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    withQuery(
      <PendingApprovalPanel sessionId={9} pausedMarkerJson={PAUSED_MARKER} onDecided={vi.fn()} />
    )
    expect(await screen.findByText('没能确认这次审批的状态')).toBeTruthy()
    expect(document.querySelector('[data-in-record-approval-expired]')).toBeNull()
    mockFetchPending.mockResolvedValue(MANUAL_HIT)
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByRole('button', { name: '批准' })).toBeTruthy()
  })

  test('hit + marker → the actionable card wins; no expired notice alongside it', async () => {
    mockFetchPending.mockResolvedValue(MANUAL_HIT)
    withQuery(
      <PendingApprovalPanel sessionId={9} pausedMarkerJson={PAUSED_MARKER} onDecided={vi.fn()} />
    )
    expect(await screen.findByText('boss@example.com')).toBeTruthy()
    expect(await screen.findByRole('button', { name: '批准' })).toBeTruthy()
    expect(document.querySelector('[data-in-record-approval-expired]')).toBeNull()
  })
})

// ── L4 批次2 · response 维度（拒绝并给文字指导）──────────────────────────────────────────
describe('PendingApprovalPanel — reject with a reason', () => {
  test('the reason rides /decide (so the model reads execution-denied {reason})', async () => {
    mockFetchPending.mockResolvedValue(MANUAL_HIT)
    mockPostDecide.mockResolvedValue({ ok: true, status: 'rejected' })
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    await denyWith('先别发，等我确认过数字')
    await waitFor(() =>
      expect(mockPostDecide).toHaveBeenCalledWith({
        approvalId: 'ap_m1',
        decision: 'reject',
        reason: '先别发，等我确认过数字'
      })
    )
  })

  test('the first deny click only OPENS the box — no decision is sent', async () => {
    mockFetchPending.mockResolvedValue(MANUAL_HIT)
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: '拒绝' }))
    expect(screen.getByLabelText('拒绝理由（可选）')).toBeTruthy()
    expect(mockPostDecide).not.toHaveBeenCalled()
  })

  test('返回 closes the box and discards the typed text (still nothing decided)', async () => {
    mockFetchPending.mockResolvedValue(MANUAL_HIT)
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: '拒绝' }))
    fireEvent.change(screen.getByLabelText('拒绝理由（可选）'), { target: { value: '算了' } })
    fireEvent.click(screen.getByRole('button', { name: '返回' }))
    expect(screen.queryByLabelText('拒绝理由（可选）')).toBeNull()
    expect(mockPostDecide).not.toHaveBeenCalled()
    // re-opening starts empty — the discarded draft must not resurface on the next attempt
    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
    expect((screen.getByLabelText('拒绝理由（可选）') as HTMLTextAreaElement).value).toBe('')
  })

  test('whitespace-only reason → the body carries NO reason key (byte-identical to a plain deny)', async () => {
    mockFetchPending.mockResolvedValue(MANUAL_HIT)
    mockPostDecide.mockResolvedValue({ ok: true, status: 'rejected' })
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    await denyWith('   ')
    await waitFor(() =>
      expect(mockPostDecide).toHaveBeenCalledWith({ approvalId: 'ap_m1', decision: 'reject' })
    )
  })
})

// ── L4 批次2 · edit 维度（改参数再执行）────────────────────────────────────────────────
const EDITABLE_HIT: PendingApprovalInfo = {
  ...MANUAL_HIT,
  approvalId: 'ap_edit',
  toolName: 'email_draft_reply',
  inputPreview: 'email_draft_reply · 回复张三',
  input: { internal_id: 5, body_markdown: '收到，我来跟进。', to: ['zhang@corp.test'] },
  // cc/bcc are registered editable but ABSENT from the proposal → no row (the generic editor can't
  // know their wire shape without a value).
  editableFields: ['body_markdown', 'to', 'cc', 'bcc']
}

describe('PendingApprovalPanel — edit parameters', () => {
  test('rows cover the registered ∩ proposed fields only; identity fields never appear', async () => {
    mockFetchPending.mockResolvedValue(EDITABLE_HIT)
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: '编辑参数' }))
    expect(screen.getByLabelText('正文')).toBeTruthy()
    expect(screen.getByLabelText('收件人')).toBeTruthy()
    expect(screen.queryByLabelText('抄送')).toBeNull()
    expect(screen.queryByLabelText('密送')).toBeNull()
    expect(screen.queryByLabelText('邮件')).toBeNull()
  })

  test('approve after an edit → /resolve FIRST, then /decide', async () => {
    mockFetchPending.mockResolvedValue(EDITABLE_HIT)
    mockPostResolveEdit.mockResolvedValue(undefined)
    mockPostDecide.mockResolvedValue({ ok: true, status: 'completed' })
    const order: string[] = []
    mockPostResolveEdit.mockImplementation(async () => {
      order.push('resolve')
    })
    mockPostDecide.mockImplementation(async () => {
      order.push('decide')
      return { ok: true, status: 'completed' }
    })
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: '编辑参数' }))
    fireEvent.change(screen.getByLabelText('正文'), {
      target: { value: '收到，明天给你结论。' }
    })
    fireEvent.change(screen.getByLabelText('收件人'), {
      target: { value: 'zhang@corp.test, li@corp.test' }
    })
    fireEvent.click(screen.getByRole('button', { name: '批准' }))
    await waitFor(() => expect(mockPostDecide).toHaveBeenCalled())
    expect(mockPostResolveEdit).toHaveBeenCalledWith('ap_edit', {
      body_markdown: '收到，明天给你结论。',
      // a list row splits on newlines AND commas, trims, drops empties
      to: ['zhang@corp.test', 'li@corp.test']
    })
    // 🔴 /decide claims the stash — an overlay posted after it would be silently dropped
    expect(order).toEqual(['resolve', 'decide'])
  })

  test('🔴 改过、批准没成功、再改回原文 → 原文也要重新提交，卡上显示的就是要执行的', async () => {
    mockFetchPending.mockResolvedValue(EDITABLE_HIT)
    mockPostDecide.mockResolvedValueOnce({ ok: false, status: 'error', error: 'E_RUN_ACTIVE' })
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: '编辑参数' }))
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '改过的正文' } })
    fireEvent.click(screen.getByRole('button', { name: '批准' }))
    expect(await screen.findByText(i18n.t('chat.approvalShell.actionFailed'))).toBeTruthy()
    expect(screen.queryByText(/E_RUN_ACTIVE/)).toBeNull()
    expect(mockPostResolveEdit).toHaveBeenLastCalledWith('ap_edit', {
      body_markdown: '改过的正文',
      to: ['zhang@corp.test']
    })

    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '收到，我来跟进。' } })
    mockPostDecide.mockResolvedValueOnce({ ok: true, status: 'completed' })
    fireEvent.click(await screen.findByRole('button', { name: /重试|批准/ }))
    await waitFor(() => expect(mockPostDecide).toHaveBeenCalledTimes(2))
    expect(mockPostResolveEdit).toHaveBeenCalledTimes(2)
    expect(mockPostResolveEdit).toHaveBeenLastCalledWith('ap_edit', {
      body_markdown: '收到，我来跟进。',
      to: ['zhang@corp.test']
    })
  })

  /** 用真的审批守卫接住 /resolve，返回「现在批准会执行什么」。 */
  const withRealGuard = (): (() => unknown) => {
    const guard = new ApprovalGuard()
    const { toolName, input, editableFields } = EDITABLE_HIT
    guard.register('tc', toolName, 'edit', input, editableFields)
    mockPostResolveEdit.mockImplementation(
      async (_id: string, edits: Record<string, unknown>) => void guard.applyEdit('tc', edits)
    )
    return () => guard.verify('tc', input).effectiveInput
  }

  test.each([
    ['重试前没有重新读取', false],
    ['重试前重新读取过', true]
  ])('🔴 先改收件人、批准没成功、再改正文 → 两处改动都执行（%s）', async (_name, reread) => {
    const wouldRun = withRealGuard()
    mockFetchPending.mockImplementation(async () => ({ ...EDITABLE_HIT, input: wouldRun() }))
    mockPostDecide.mockResolvedValueOnce({ ok: false, status: 'error', error: 'E_RUN_ACTIVE' })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
    render(
      <QueryClientProvider client={qc}>
        <PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />
      </QueryClientProvider>
    )
    fireEvent.click(await screen.findByRole('button', { name: '编辑参数' }))
    fireEvent.change(screen.getByLabelText('收件人'), { target: { value: 'li@corp.test' } })
    fireEvent.click(screen.getByRole('button', { name: '批准' }))
    await screen.findByText(i18n.t('chat.approvalShell.actionFailed'))
    if (reread) await act(() => qc.refetchQueries({ queryKey: qk.agentApprovalPending(9) }))

    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '换一段正文' } })
    expect(document.querySelector('[data-in-record-approval-card] dl')?.textContent).toContain(
      'li@corp.test'
    )
    mockPostDecide.mockResolvedValueOnce({ ok: true, status: 'completed' })
    fireEvent.click(screen.getByRole('button', { name: /重试|批准/ }))
    await waitFor(() => expect(mockPostDecide).toHaveBeenCalledTimes(2))
    expect(wouldRun()).toEqual({
      internal_id: 5,
      body_markdown: '换一段正文',
      to: ['li@corp.test']
    })
  })

  test('🔴 改动存上了但没收到回音、再改回原文 → 执行的还是卡上显示的原文', async () => {
    const wouldRun = withRealGuard()
    const save = mockPostResolveEdit.getMockImplementation()!
    mockPostResolveEdit.mockImplementationOnce(async (...args: unknown[]) => {
      await save(...args)
      throw new Error('Failed to fetch')
    })
    mockFetchPending.mockResolvedValue(EDITABLE_HIT)
    mockPostDecide.mockResolvedValue({ ok: true, status: 'completed' })
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: '编辑参数' }))
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '改过的正文' } })
    fireEvent.click(screen.getByRole('button', { name: '批准' }))
    await screen.findByText(i18n.t('chat.approvalShell.actionFailed'))
    expect(mockPostDecide).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '收到，我来跟进。' } })
    fireEvent.click(screen.getByRole('button', { name: /重试|批准/ }))
    await waitFor(() => expect(mockPostDecide).toHaveBeenCalled())
    expect(wouldRun()).toEqual(EDITABLE_HIT.input)
  })

  test('opened but unchanged → no /resolve at all (the approve stays byte-identical)', async () => {
    mockFetchPending.mockResolvedValue(EDITABLE_HIT)
    mockPostDecide.mockResolvedValue({ ok: true, status: 'completed' })
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: '编辑参数' }))
    // TOUCHED but identical (typed and reverted, or a stray focus/blur) — the overlay is keyed on the
    // VALUE, not on "did this field ever receive an event", so this must still post nothing.
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '改了一下' } })
    fireEvent.change(screen.getByLabelText('正文'), {
      target: { value: '收到，我来跟进。' }
    })
    fireEvent.click(screen.getByRole('button', { name: '批准' }))
    await waitFor(() => expect(mockPostDecide).toHaveBeenCalled())
    expect(mockPostResolveEdit).not.toHaveBeenCalled()
  })

  test('a /resolve failure ABORTS the approve: no /decide, card stays, typed code behind copy-details', async () => {
    mockFetchPending.mockResolvedValue(EDITABLE_HIT)
    mockPostResolveEdit.mockRejectedValue(new Error('E_APPROVAL_NOT_EDITABLE'))
    const onDecided = vi.fn()
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={onDecided} />)
    fireEvent.click(await screen.findByRole('button', { name: '编辑参数' }))
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '改一下' } })
    fireEvent.click(screen.getByRole('button', { name: '批准' }))
    expect(await screen.findByText(i18n.t('chat.approvalShell.actionFailed'))).toBeTruthy()
    expect(screen.queryByText(/E_APPROVAL_NOT_EDITABLE/)).toBeNull()
    expect(screen.getByRole('button', { name: i18n.t('common.copyDetails') })).toBeTruthy()
    // approving the MODEL's version behind the owner's back is the failure mode this pins away
    expect(mockPostDecide).not.toHaveBeenCalled()
    expect(document.querySelector('[data-in-record-approval-card]')).not.toBeNull()
    expect(onDecided).not.toHaveBeenCalled()
  })

  test('🔴 a re-pause (new approvalId) discards the previous approval’s draft edit and reason', async () => {
    // The panel is NOT remounted between approvals — the probe just returns a different payload.
    // Without the per-approval scratch reset, the text typed for approval A would be diffed against
    // B's proposal and posted as an edit of B.
    mockFetchPending.mockResolvedValue(EDITABLE_HIT)
    mockPostDecide.mockResolvedValue({ ok: true, status: 'completed' })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
    const ui = (refreshKey: number): React.ReactElement => (
      <QueryClientProvider client={qc}>
        <PendingApprovalPanel sessionId={9} refreshKey={refreshKey} onDecided={vi.fn()} />
      </QueryClientProvider>
    )
    const { rerender } = render(ui(0))
    fireEvent.click(await screen.findByRole('button', { name: '编辑参数' }))
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: 'A 的改动' } })
    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
    fireEvent.change(screen.getByLabelText('拒绝理由（可选）'), { target: { value: 'A 的理由' } })

    // approval B arrives (refreshKey is folded into the query key → a fresh probe)
    mockFetchPending.mockResolvedValue({
      ...EDITABLE_HIT,
      approvalId: 'ap_edit_b',
      inputPreview: 'email_draft_reply · 回复李四',
      input: { internal_id: 6, body_markdown: 'B 的原文', to: ['li@corp.test'] }
    })
    rerender(ui(1))
    await screen.findByText('email_draft_reply · 回复李四')
    expect(screen.queryByLabelText('拒绝理由（可选）')).toBeNull() // the reason draft is gone
    fireEvent.click(screen.getByRole('button', { name: '批准' }))
    await waitFor(() => expect(mockPostDecide).toHaveBeenCalled())
    expect(mockPostResolveEdit).not.toHaveBeenCalled()
    expect(mockPostDecide).toHaveBeenCalledWith({ approvalId: 'ap_edit_b', decision: 'approve' })
  })

  test('no editable fields → no editor entry point', async () => {
    mockFetchPending.mockResolvedValue(MANUAL_HIT)
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    await screen.findByText('boss@example.com')
    expect(screen.queryByRole('button', { name: '编辑参数' })).toBeNull()
  })
})

// ── L4 批次2 · remember 维度（写 owner tool_approval_pref）───────────────────────────────
const PREFS = {
  tools: [
    {
      toolName: 'calendar_event_reschedule',
      group: 'calendar',
      defaultTier: 'ask' as const,
      tier: null,
      effectiveTier: 'ask' as const,
      configurable: true,
      dangerAuto: false
    },
    {
      toolName: 'email_prepare_send',
      group: 'outbound',
      defaultTier: 'ask' as const,
      tier: null,
      effectiveTier: 'ask' as const,
      // 结构性不可配（唯一免卡形状是收件人白名单）
      configurable: false,
      dangerAuto: false
    },
    {
      toolName: 'file_write',
      group: 'exec',
      defaultTier: 'ask' as const,
      tier: null,
      effectiveTier: 'ask' as const,
      configurable: true,
      dangerAuto: false
    }
  ],
  sendWhitelist: [],
  acceptEditsPreset: []
}
const CALENDAR_HIT: PendingApprovalInfo = {
  ...MANUAL_HIT,
  approvalId: 'ap_cal',
  toolName: 'calendar_event_reschedule',
  inputPreview: 'calendar_event_reschedule · 周会 → 周四 15:00',
  input: { uid: 'evt-1', new_start: '2026-08-27T15:00:00' },
  editableFields: []
}

describe('PendingApprovalPanel — remember this kind of action', () => {
  test('manual + configurable + ask → affordance shown; ticking writes tier=auto BEFORE /decide', async () => {
    mockFetchPending.mockResolvedValue(CALENDAR_HIT)
    mockGetToolPrefs.mockResolvedValue(PREFS)
    const order: string[] = []
    mockSetToolPref.mockImplementation(async () => {
      order.push('pref')
      return PREFS
    })
    mockPostDecide.mockImplementation(async () => {
      order.push('decide')
      return { ok: true, status: 'completed' }
    })
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    fireEvent.click(await screen.findByText('记住：以后不再询问这类操作'))
    fireEvent.click(screen.getByRole('button', { name: '批准' }))
    await waitFor(() => expect(mockPostDecide).toHaveBeenCalled())
    expect(mockSetToolPref).toHaveBeenCalledWith('calendar_event_reschedule', 'auto')
    expect(order).toEqual(['pref', 'decide'])
  })

  test('unticked → nothing is written (remember is always a user action)', async () => {
    mockFetchPending.mockResolvedValue(CALENDAR_HIT)
    mockGetToolPrefs.mockResolvedValue(PREFS)
    mockPostDecide.mockResolvedValue({ ok: true, status: 'completed' })
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: '批准' }))
    await waitFor(() => expect(mockPostDecide).toHaveBeenCalled())
    expect(mockSetToolPref).not.toHaveBeenCalled()
  })

  test('a failed tier write does NOT block the approval the owner already made', async () => {
    mockFetchPending.mockResolvedValue(CALENDAR_HIT)
    mockGetToolPrefs.mockResolvedValue(PREFS)
    mockSetToolPref.mockRejectedValue(new Error('serve-api down'))
    mockPostDecide.mockResolvedValue({ ok: true, status: 'completed' })
    const onDecided = vi.fn()
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={onDecided} />)
    fireEvent.click(await screen.findByText('记住：以后不再询问这类操作'))
    fireEvent.click(screen.getByRole('button', { name: '批准' }))
    await waitFor(() => expect(onDecided).toHaveBeenCalled())
    expect(mockPostDecide).toHaveBeenCalledWith({ approvalId: 'ap_cal', decision: 'approve' })
  })

  test('🔴 headless pause (contextMode ≠ manual_chat) → hidden: the ladder never reads the tier there', async () => {
    mockFetchPending.mockResolvedValue({
      ...CALENDAR_HIT,
      agentId: 'dms',
      jobId: 7,
      contextMode: 'cron_headless'
    })
    mockGetToolPrefs.mockResolvedValue(PREFS)
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    await screen.findByText(CALENDAR_HIT.inputPreview)
    expect(screen.queryByText('记住：以后不再询问这类操作')).toBeNull()
    // …and the catalog is not even fetched for a mode that cannot consume it
    expect(mockGetToolPrefs).not.toHaveBeenCalled()
  })

  test('🔴 headless + the catalog ALREADY cached → still hidden (the mode gate, not the fetch gate)', async () => {
    // The realistic version of the case above: the owner opened Settings earlier, so
    // qk.toolApprovalPrefs is warm and a disabled query still hands its cached data to the render.
    // Only the contextMode check in canRememberTool keeps the affordance off here.
    mockFetchPending.mockResolvedValue({
      ...CALENDAR_HIT,
      agentId: 'dms',
      jobId: 7,
      contextMode: 'cron_headless'
    })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
    qc.setQueryData(qk.toolApprovalPrefs(), PREFS)
    render(
      <QueryClientProvider client={qc}>
        <PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />
      </QueryClientProvider>
    )
    await screen.findByText(CALENDAR_HIT.inputPreview)
    expect(screen.queryByText('记住：以后不再询问这类操作')).toBeNull()
  })

  test('structurally fixed-ask tool (send) → hidden', async () => {
    mockFetchPending.mockResolvedValue(MANUAL_HIT) // email_prepare_send, configurable:false
    mockGetToolPrefs.mockResolvedValue(PREFS)
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    await screen.findByText('boss@example.com')
    await waitFor(() => expect(mockGetToolPrefs).toHaveBeenCalled())
    expect(screen.queryByText('记住：以后不再询问这类操作')).toBeNull()
  })

  test('exec/web tools keep their finer policy_rules affordance — no second checkbox', async () => {
    mockFetchPending.mockResolvedValue({
      ...CALENDAR_HIT,
      approvalId: 'ap_fw',
      toolName: 'file_write',
      inputPreview: 'file_write · /tmp/x.md'
    })
    mockGetToolPrefs.mockResolvedValue(PREFS)
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    await screen.findByText('file_write · /tmp/x.md')
    await waitFor(() => expect(mockGetToolPrefs).toHaveBeenCalled())
    expect(screen.queryByText('记住：以后不再询问这类操作')).toBeNull()
  })

  test('already auto (nothing left to remember) → hidden', async () => {
    mockFetchPending.mockResolvedValue(CALENDAR_HIT)
    mockGetToolPrefs.mockResolvedValue({
      ...PREFS,
      tools: [{ ...PREFS.tools[0], tier: 'auto' as const, effectiveTier: 'auto' as const }]
    })
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    await screen.findByText(CALENDAR_HIT.inputPreview)
    await waitFor(() => expect(mockGetToolPrefs).toHaveBeenCalled())
    expect(screen.queryByText('记住：以后不再询问这类操作')).toBeNull()
  })
})

// ── 要批准的是什么：看得懂，而且就是要执行的那份参数 ───────────────────────────────────
describe('PendingApprovalPanel — what is being approved', () => {
  const show = (pending: PendingApprovalInfo): void => {
    mockFetchPending.mockResolvedValue(pending)
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
  }
  /** 卡上看得见的文字；收起的折叠区是 inert，不算。 */
  const visibleText = (): string => {
    const card = document.querySelector('[data-in-record-approval-card]')!.cloneNode(true)
    ;(card as Element).querySelectorAll('[inert]').forEach((node) => node.remove())
    return card.textContent ?? ''
  }

  test('参数用看得懂的名字列全，工具名和原始参数只在「查看原始参数」里', async () => {
    show({
      ...MANUAL_HIT,
      input: { ...(MANUAL_HIT.input as object), some_new_field: 7, idempotency_key: 'k-1' }
    })
    await screen.findByText('boss@example.com')
    expect(screen.getByText('本周进展如下。')).toBeTruthy()
    // 不认识的参数也不能漏掉
    expect(screen.getByText('some new field')).toBeTruthy()
    const raw = screen.getByRole('button', { name: '查看原始参数' })
    expect(raw.getAttribute('aria-expanded')).toBe('false')
    for (const hidden of ['email_prepare_send', 'body_markdown', 'k-1']) {
      expect(visibleText()).not.toContain(hidden)
    }
    fireEvent.click(raw)
    for (const shown of ['email_prepare_send', 'body_markdown', 'k-1']) {
      expect(visibleText()).toContain(shown)
    }
  })

  test('邮件标记：写明改动、主题和发件人；读不到标题就照实说', async () => {
    const flag = {
      ...MANUAL_HIT,
      toolName: 'email_flag',
      inputPreview: 'email_flag: {"internal_id":12,"is_flagged":true}',
      input: { internal_id: 12, is_flagged: true }
    }
    mockGetEmail.mockResolvedValue({ internal_id: 12, subject: '季度预算', sender: 'li@x.test' })
    show(flag)
    expect(await screen.findByText('「季度预算」· li@x.test')).toBeTruthy()
    expect(screen.getByText('标旗')).toBeTruthy()
    cleanup()

    mockGetEmail.mockRejectedValue(new Error('offline'))
    show({ ...flag, approvalId: 'ap_m2' })
    expect(await screen.findByText('没能读到这封邮件的标题（编号 12）')).toBeTruthy()
  })

  test('删除周期日程：写明范围；读不到日程就照实说', async () => {
    show({
      ...MANUAL_HIT,
      toolName: 'calendar_event_delete',
      inputPreview: 'calendar_event_delete: {"event_id":"evt-1"}',
      input: { event_id: 'evt-1' }
    })
    expect(await screen.findByText('整个系列')).toBeTruthy()
    expect(screen.getByText(/周期日程的所有场次都会一起删除/)).toBeTruthy()
    expect(await screen.findByText(/没能读取这个日程的当前信息/)).toBeTruthy()
  })

  test('值为 null 的参数也要列出来：它的意思是清掉这一项', async () => {
    show({
      ...MANUAL_HIT,
      toolName: 'contact_set_manager',
      inputPreview: 'contact_set_manager: {}',
      input: { contact_id: 8, manager_contact_id: null }
    })
    const label = await screen.findByText('上级的联系人编号')
    expect(label.nextElementSibling?.textContent).toBe('（空）')
  })

  test('时间参数写成日期，包括嵌在改动里的', async () => {
    const due = new Date(2026, 11, 24, 9, 30).getTime()
    show({
      ...MANUAL_HIT,
      toolName: 'matter_item_mutate',
      inputPreview: 'matter_item_mutate: {}',
      input: {
        public_id: 'MAT-1',
        operation: 'update',
        item_id: 3,
        due_at: due,
        patch: { due_at: due }
      }
    })
    await screen.findByText('MAT-1')
    expect(visibleText()).not.toContain(String(due))
    expect(visibleText().match(/2026\/12\/24/g)).toHaveLength(2)
  })

  test('外部工具用秒记时间 → 原样显示，不写成 1970 年', async () => {
    show({
      ...MANUAL_HIT,
      toolName: 'mcp__crm__schedule',
      inputPreview: 'mcp__crm__schedule: {}',
      input: { start_at: 1798104600, nested: { end_at: 1798108200 } }
    })
    expect(await screen.findByText('1798104600')).toBeTruthy()
    expect(visibleText()).toContain('1798108200')
    expect(visibleText()).not.toContain('1970')
  })

  test('草稿的收件人留空 → 说明沿用原来的，不写成「空」；密送留空就是没有', async () => {
    show({
      ...MANUAL_HIT,
      toolName: 'email_draft_update',
      inputPreview: 'email_draft_update: {}',
      input: { draft_internal_id: 5, subject: '新主题', to: [], bcc: [] }
    })
    const to = await screen.findByText('收件人')
    expect(to.nextElementSibling?.textContent).toBe('（没有指定，沿用原邮件或草稿里的）')
    expect(screen.getByText('密送').nextElementSibling?.textContent).toBe('（空）')
  })

  test('命令里带空格的参数看得出是一个参数', async () => {
    show({
      ...MANUAL_HIT,
      toolName: 'run_command',
      inputPreview: 'run_command: {}',
      input: { argv: ['rm', '-rf', 'my files'] }
    })
    expect(await screen.findByText('rm -rf "my files"')).toBeTruthy()
  })

  test('参数读不到时直说，不留空白', async () => {
    show({ ...MANUAL_HIT, inputPreview: 'email_prepare_send', input: null })
    expect(await screen.findByText('没能读到要执行的内容。不确定的话请先拒绝。')).toBeTruthy()
  })

  test('外部工具标了破坏性操作 → 卡上有红字', async () => {
    show({ ...MANUAL_HIT, toolName: 'mcp__crm__drop', destructive: true, input: { id: 1 } })
    expect(await screen.findByText(/破坏性操作/)).toBeTruthy()
  })

  test('在面板里改过参数后，上面显示的是改后的内容，按原参数查的事实不再显示', async () => {
    show(EDITABLE_HIT)
    expect(await screen.findByText(EDITABLE_HIT.inputPreview)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '编辑参数' }))
    fireEvent.change(screen.getByLabelText('收件人'), { target: { value: 'li@corp.test' } })
    const details = document.querySelector('[data-in-record-approval-card] dl')
    expect(details?.textContent).toContain('li@corp.test')
    expect(details?.textContent).not.toContain('zhang@corp.test')
    expect(screen.queryByText(EDITABLE_HIT.inputPreview)).toBeNull()
  })

  test('只改正文不影响收件人：服务端查到的收件人还在', async () => {
    show(EDITABLE_HIT)
    fireEvent.click(await screen.findByRole('button', { name: '编辑参数' }))
    fireEvent.change(screen.getByLabelText('正文'), { target: { value: '换一段正文' } })
    expect(screen.getByText(EDITABLE_HIT.inputPreview)).toBeTruthy()
  })
})

describe('PendingApprovalPanel — 没能记住时要说明', () => {
  const tickAndApprove = async (): Promise<void> => {
    fireEvent.click(await screen.findByText('记住：以后不再询问这类操作'))
    fireEvent.click(screen.getByRole('button', { name: '批准' }))
  }
  beforeEach(() => {
    mockFetchPending.mockResolvedValue(CALENDAR_HIT)
    mockGetToolPrefs.mockResolvedValue(PREFS)
    mockSetToolPref.mockRejectedValue(new Error('serve-api down'))
  })

  test('已批准但没记住 → 提示到哪里手动设置', async () => {
    mockPostDecide.mockResolvedValue({ ok: true, status: 'completed' })
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    await tickAndApprove()
    await waitFor(() =>
      expect(toastTitles()).toEqual([
        '已批准，但没能记住这项偏好。可在「设置 → 工具与 MCP」里手动设置。'
      ])
    )
  })

  test('批准本身没成功时，不说「已批准」', async () => {
    mockPostDecide.mockResolvedValue({ ok: false, status: 'error', error: 'resume blew up' })
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    await tickAndApprove()
    expect(await screen.findByText(i18n.t('chat.approvalShell.actionFailed'))).toBeTruthy()
    // 原始报错不进正文，留给「复制详情」。
    expect(screen.queryByText(/resume blew up/)).toBeNull()
    expect(screen.getByRole('button', { name: i18n.t('common.copyDetails') })).toBeTruthy()
    expect(toastTitles()).toEqual([])
  })

  test('域名没记住也要说', async () => {
    mockFetchPending.mockResolvedValue({
      ...MANUAL_HIT,
      toolName: 'web_fetch',
      agentId: 'dms',
      contextMode: 'cron_headless',
      input: { url: 'https://example.com' }
    })
    mockPostRememberWeb.mockResolvedValue(false)
    mockPostDecide.mockResolvedValue({ ok: true, status: 'completed' })
    withQuery(<PendingApprovalPanel sessionId={9} agentName="日报" onDecided={vi.fn()} />)
    fireEvent.click(await screen.findByText(/总是允许该 Agent 访问此域名/))
    fireEvent.click(screen.getByRole('button', { name: '批准' }))
    await waitFor(() => expect(toastTitles()[0]).toContain('没能记住这个域名'))
  })
})

describe('PendingApprovalPanel — 键盘', () => {
  test('出现时焦点到卡片，不到「批准」；回车不会批准，⌘⌫ 只打开拒绝理由', async () => {
    Object.assign(window, { electron: { process: { platform: 'darwin' } } })
    mockFetchPending.mockResolvedValue(MANUAL_HIT)
    withQuery(<PendingApprovalPanel sessionId={9} onDecided={vi.fn()} />)
    const card = await screen.findByRole('group', { name: '待批准' })
    expect(document.activeElement).toBe(card)
    fireEvent.keyDown(card, { key: 'Enter' })
    fireEvent.keyDown(card, { key: 'Backspace', metaKey: true })
    expect(screen.getByLabelText('拒绝理由（可选）')).toBeTruthy()
    expect(mockPostDecide).not.toHaveBeenCalled()
    Reflect.deleteProperty(window, 'electron')
  })
})
