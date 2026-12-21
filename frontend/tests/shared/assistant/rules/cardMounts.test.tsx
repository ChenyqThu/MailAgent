// @vitest-environment happy-dom
//
// 阶段 4 P4-6 — 「以后这类……」在邮件发送卡和 Teams 发送卡上的挂载：
//   入口只在批准或拒绝之后出现；收件人用实际发出的（人编辑过的）；建立前后卡自己的状态不变。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'

const api = vi.hoisted(() => ({
  email: { cancelScheduledSend: vi.fn(), getScheduledSend: vi.fn(), draft: vi.fn() },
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
import { ChatComposerControlsProvider } from '@shared/assistant/components/composerControls'
import type { ChatComposerControls } from '@shared/assistant/components/composerControlsContext'
import { SendApprovalCard } from '@shared/assistant/tools/mail/SendApprovalCard'
import { TeamsSendApprovalCard } from '@shared/assistant/tools/teams/TeamsSendApprovalCard'
import { __resetPendingSends } from '@shared/components/email/compose/pendingSends'

await i18n.changeLanguage('zh-CN')

const PREVIEW = {
  action_class: 'email.send.external',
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
  floors: []
}

function mailProps(over: Partial<ToolCallMessagePartProps>): ToolCallMessagePartProps {
  return {
    type: 'tool-call',
    toolName: 'email_prepare_send',
    toolCallId: 'tc-mail-1',
    args: {
      to: ['model@example.test'],
      subject: '机密主题 SUBJECT-MARK',
      body_markdown: '机密正文 BODY-MARK',
      internal_id: 1
    },
    argsText: '{}',
    result: undefined,
    isError: undefined,
    status: { type: 'requires-action', reason: 'interrupt' },
    approval: { id: 'apr-1' },
    addResult: vi.fn(),
    resume: vi.fn(),
    respondToApproval: vi.fn(),
    ...over
  } as unknown as ToolCallMessagePartProps
}

function teamsProps(over: Partial<ToolCallMessagePartProps>): ToolCallMessagePartProps {
  return {
    type: 'tool-call',
    toolName: 'teams_prepare_send',
    toolCallId: 'tc-teams-1',
    args: { body_markdown: '机密正文 BODY-MARK' },
    argsText: '{}',
    result: undefined,
    isError: undefined,
    status: { type: 'requires-action', reason: 'interrupt' },
    approval: { id: 'apr-1' },
    addResult: vi.fn(),
    resume: vi.fn(),
    respondToApproval: vi.fn(),
    ...over
  } as unknown as ToolCallMessagePartProps
}

function wrap(node: React.ReactElement): React.ReactElement {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return <QueryClientProvider client={qc}>{node}</QueryClientProvider>
}

/** 对话面把自己的会话编号放在撰写控制里；这里只用到这一项。 */
function inSession(sessionId: number, node: React.ReactElement): React.ReactElement {
  const controls: ChatComposerControls = {
    model: null,
    availableModels: [],
    onModelChange: vi.fn(),
    modelPickerDisabled: false,
    mentions: [],
    onAddMention: vi.fn(),
    onRemoveMention: vi.fn(),
    agentMentions: [],
    onAddAgentMention: vi.fn(),
    onRemoveAgentMention: vi.fn(),
    attachments: [],
    onAddAttachment: vi.fn(),
    onRemoveAttachment: vi.fn(),
    sessionId
  }
  return wrap(<ChatComposerControlsProvider value={controls}>{node}</ChatComposerControlsProvider>)
}

const MATTER_SCOPE = {
  scope_kind: 'matter',
  scope_matter_id: 7,
  scope_matter_public_id: 'mt_7',
  scope_agent_id: null
}

/** 同后端：只有请求带着挂在事项上的会话编号，预览才多给事项范围。 */
function previewBySession(over: Record<string, unknown>): void {
  api.previewStandingRule.mockImplementation(async (body: { session_id?: number }) => ({
    ...PREVIEW,
    ...over,
    scopes: body.session_id === 9 ? [...PREVIEW.scopes, MATTER_SCOPE] : PREVIEW.scopes
  }))
}

beforeEach(() => {
  window.history.replaceState({}, '', '/?aiGatewayPort=8765')
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })
    )
  )
  __resetPendingSends()
  api.previewStandingRule.mockResolvedValue(PREVIEW)
  api.createStandingRule.mockResolvedValue({ id: 1 })
  api.getProactiveSettings.mockResolvedValue({ rule_send_window_seconds: 60 })
  api.email.getScheduledSend.mockResolvedValue({ schedule_id: 'sch-1', status: 'pending' })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('邮件发送卡', () => {
  test('等人决定时没有入口，批准按钮照旧', () => {
    render(wrap(<SendApprovalCard {...mailProps({})} />))
    expect(screen.queryByTestId('rule-from-card-entry')).toBeNull()
    expect(screen.getByRole('button', { name: '批准并发送' })).toBeTruthy()
  })

  test('过期（没人决定）时没有入口', () => {
    render(
      wrap(
        <SendApprovalCard
          {...mailProps({ approval: { id: 'apr-1', resolution: 'expired' } as never })}
        />
      )
    )
    expect(screen.queryByTestId('rule-from-card-entry')).toBeNull()
  })

  test('审批已过期（带着批准标记也一样）时没有入口', () => {
    render(
      wrap(
        <SendApprovalCard
          {...mailProps({
            approval: { id: 'apr-1', approved: true, resolution: 'cancelled' } as never
          })}
        />
      )
    )
    expect(screen.queryByTestId('rule-from-card-entry')).toBeNull()
  })

  test('没有审批记录的完成态（免卡执行）没有入口', () => {
    render(
      wrap(
        <SendApprovalCard
          {...mailProps({
            status: { type: 'complete' },
            approval: undefined,
            result: { sent: true, to: ['a@example.test'] }
          })}
        />
      )
    )
    expect(screen.queryByTestId('rule-from-card-entry')).toBeNull()
  })

  test('拒绝之后出现入口', () => {
    render(
      wrap(
        <SendApprovalCard
          {...mailProps({
            status: { type: 'complete' },
            approval: { id: 'apr-1', approved: false }
          })}
        />
      )
    )
    expect(screen.getByTestId('rule-from-card-entry')).toBeTruthy()
    expect(screen.getAllByText(/已拒绝/).length).toBeGreaterThan(0)
  })

  test('人编辑过收件人再批准：预览请求里是编辑后的收件人，不是模型最初提的，也没有主题和正文', async () => {
    const view = render(wrap(<SendApprovalCard {...mailProps({})} />))
    fireEvent.change(screen.getByLabelText('收件人'), {
      target: { value: 'edited@example.test' }
    })
    fireEvent.change(screen.getByLabelText('抄送'), { target: { value: 'cc@example.test' } })
    view.rerender(
      wrap(
        <SendApprovalCard
          {...mailProps({ approval: { id: 'apr-1', approved: true }, status: { type: 'running' } })}
        />
      )
    )
    fireEvent.click(await screen.findByTestId('rule-from-card-entry'))
    await waitFor(() => expect(api.previewStandingRule).toHaveBeenCalled())
    const body = api.previewStandingRule.mock.calls[0]![0] as Record<string, unknown>
    expect(body).toEqual({
      tool_name: 'email_prepare_send',
      recipients: ['edited@example.test', 'cc@example.test']
    })
    expect(JSON.stringify(body)).not.toContain('model@example.test')
    expect(JSON.stringify(body)).not.toMatch(/SUBJECT-MARK|BODY-MARK/)
  })

  test('排队中的已批准发送（撤销窗口）：入口在，倒计时和撤销按钮不变，建立前后一致', async () => {
    const sendAt = new Date(Date.now() + 30_000).toISOString()
    render(
      wrap(
        <SendApprovalCard
          {...mailProps({
            status: { type: 'complete' },
            approval: { id: 'apr-1', approved: true },
            result: {
              scheduled: true,
              schedule_id: 'sch-1',
              send_at: sendAt,
              to: ['sent-to@example.test'],
              cc: [],
              bcc: [],
              subject: '机密主题 SUBJECT-MARK',
              body_markdown: '机密正文 BODY-MARK'
            }
          })}
        />
      )
    )
    const queuedText = (): string | null =>
      screen.getByText(/秒后发出|后发出/, { exact: false }).textContent
    const before = queuedText()
    expect(screen.getByRole('button', { name: '撤销' })).toBeTruthy()
    fireEvent.click(screen.getByTestId('rule-from-card-entry'))
    await waitFor(() => expect(api.previewStandingRule).toHaveBeenCalled())
    expect(api.previewStandingRule.mock.calls[0]![0]).toEqual({
      tool_name: 'email_prepare_send',
      recipients: ['sent-to@example.test']
    })
    fireEvent.click(await screen.findByRole('radio', { name: '先问我' }))
    fireEvent.click(screen.getByRole('button', { name: '建立' }))
    await screen.findByTestId('rule-from-card-created')
    expect(screen.getByRole('button', { name: '撤销' })).toBeTruthy()
    expect(queuedText()).toBe(before)
    expect(api.email.cancelScheduledSend).not.toHaveBeenCalled()
  })

  test('建立前后，已批准的卡不再发审批请求、不再调接口', async () => {
    const respondToApproval = vi.fn()
    render(
      wrap(
        <SendApprovalCard
          {...mailProps({
            status: { type: 'complete' },
            approval: { id: 'apr-1', approved: false },
            respondToApproval
          })}
        />
      )
    )
    const fetchMock = vi.mocked(globalThis.fetch)
    fireEvent.click(screen.getByTestId('rule-from-card-entry'))
    fireEvent.click(await screen.findByRole('radio', { name: '不做' }))
    fireEvent.click(screen.getByRole('button', { name: '建立' }))
    await screen.findByTestId('rule-from-card-created')
    expect(respondToApproval).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.getAllByText(/已拒绝/).length).toBeGreaterThan(0)
  })
})

describe('Teams 发送卡', () => {
  test('等人决定时没有入口', () => {
    render(wrap(<TeamsSendApprovalCard {...teamsProps({})} />))
    expect(screen.queryByTestId('rule-from-card-entry')).toBeNull()
  })

  test('批准之后出现入口；预览请求只有工具名', async () => {
    api.previewStandingRule.mockResolvedValue({
      ...PREVIEW,
      action_class: 'teams.send'
    })
    render(
      wrap(
        <TeamsSendApprovalCard
          {...teamsProps({
            status: { type: 'complete' },
            approval: { id: 'apr-1', approved: true },
            result: { sent: true }
          })}
        />
      )
    )
    fireEvent.click(screen.getByTestId('rule-from-card-entry'))
    await waitFor(() => expect(api.previewStandingRule).toHaveBeenCalled())
    expect(api.previewStandingRule.mock.calls[0]![0]).toEqual({ tool_name: 'teams_prepare_send' })
    fireEvent.click(await screen.findByRole('radio', { name: '先问我' }))
    expect(screen.getByTestId('rule-from-card-sentence').textContent).toContain(
      '以后发 Teams 消息时，先问我。'
    )
    fireEvent.click(screen.getByRole('button', { name: '建立' }))
    await waitFor(() => expect(api.createStandingRule).toHaveBeenCalled())
    expect(api.createStandingRule.mock.calls[0]![0]).toMatchObject({
      action_class: 'teams.send',
      level: 'ask',
      created_via: 'approval_card',
      created_ref: 'tc-teams-1'
    })
    expect(JSON.stringify(api.createStandingRule.mock.calls[0]![0])).not.toContain('BODY-MARK')
  })

  test('拒绝之后出现入口，原有拒绝提示不变', () => {
    render(
      wrap(
        <TeamsSendApprovalCard
          {...teamsProps({
            status: { type: 'complete' },
            approval: { id: 'apr-1', approved: false }
          })}
        />
      )
    )
    expect(screen.getByTestId('rule-from-card-entry')).toBeTruthy()
  })
})

describe('会话编号（对话面提供时）', () => {
  const approvedMail = (): React.ReactElement => (
    <SendApprovalCard
      {...mailProps({ approval: { id: 'apr-1', approved: true }, status: { type: 'running' } })}
    />
  )
  const approvedTeams = (): React.ReactElement => (
    <TeamsSendApprovalCard
      {...teamsProps({
        status: { type: 'complete' },
        approval: { id: 'apr-1', approved: true },
        result: { sent: true }
      })}
    />
  )

  test('邮件发送卡：预览请求带会话编号，仍然没有主题和正文', async () => {
    render(inSession(9, approvedMail()))
    fireEvent.click(screen.getByTestId('rule-from-card-entry'))
    await waitFor(() => expect(api.previewStandingRule).toHaveBeenCalled())
    const body = api.previewStandingRule.mock.calls[0]![0] as Record<string, unknown>
    expect(body).toEqual({
      tool_name: 'email_prepare_send',
      recipients: ['model@example.test'],
      session_id: 9
    })
    expect(JSON.stringify(body)).not.toMatch(/SUBJECT-MARK|BODY-MARK/)
  })

  test('Teams 发送卡：预览请求带会话编号', async () => {
    render(inSession(9, approvedTeams()))
    fireEvent.click(screen.getByTestId('rule-from-card-entry'))
    await waitFor(() => expect(api.previewStandingRule).toHaveBeenCalled())
    expect(api.previewStandingRule.mock.calls[0]![0]).toEqual({
      tool_name: 'teams_prepare_send',
      session_id: 9
    })
  })

  test('邮件发送卡：能建事项范围的「先问我」规则', async () => {
    previewBySession({})
    render(inSession(9, approvedMail()))
    fireEvent.click(screen.getByTestId('rule-from-card-entry'))
    fireEvent.click(await screen.findByRole('radio', { name: '先问我' }))
    fireEvent.click(screen.getByRole('radio', { name: '当前对话所在的事项' }))
    fireEvent.click(screen.getByRole('button', { name: '建立' }))
    await waitFor(() => expect(api.createStandingRule).toHaveBeenCalled())
    expect(api.createStandingRule.mock.calls[0]![0]).toMatchObject({
      level: 'ask',
      scope_kind: 'matter',
      scope_matter_id: 7,
      created_ref: 'tc-mail-1'
    })
  })

  test('Teams 发送卡：能建事项范围的「不做」规则', async () => {
    previewBySession({ action_class: 'teams.send' })
    render(inSession(9, approvedTeams()))
    fireEvent.click(screen.getByTestId('rule-from-card-entry'))
    fireEvent.click(await screen.findByRole('radio', { name: '不做' }))
    fireEvent.click(screen.getByRole('radio', { name: '当前对话所在的事项' }))
    fireEvent.click(screen.getByRole('button', { name: '建立' }))
    await waitFor(() => expect(api.createStandingRule).toHaveBeenCalled())
    expect(api.createStandingRule.mock.calls[0]![0]).toMatchObject({
      action_class: 'teams.send',
      level: 'deny',
      scope_kind: 'matter',
      scope_matter_id: 7
    })
  })

  test.each([
    ['不问直接做', 'allow'],
    ['通常不问', 'allow_if']
  ])(
    '邮件发送卡：先选事项范围再改选「%s」，范围回到全局，建出的是全局规则',
    async (name, level) => {
      previewBySession({
        action_class: 'email.send.internal',
        levels: ['deny', 'ask', 'allow', 'allow_if'],
        suggested_recipients: ['model@example.test']
      })
      render(inSession(9, approvedMail()))
      fireEvent.click(screen.getByTestId('rule-from-card-entry'))
      fireEvent.click(await screen.findByRole('radio', { name: '不做' }))
      fireEvent.click(screen.getByRole('radio', { name: '当前对话所在的事项' }))
      fireEvent.click(screen.getByRole('radio', { name }))
      expect(screen.queryByRole('radiogroup', { name: '适用范围' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '建立' }))
      await waitFor(() => expect(api.createStandingRule).toHaveBeenCalled())
      expect(api.createStandingRule.mock.calls[0]![0]).toMatchObject({
        level,
        scope_kind: 'global',
        scope_matter_id: null
      })
    }
  )

  test('不在对话里（没有会话编号）时预览只给全局范围，没有范围选项', async () => {
    previewBySession({})
    render(wrap(approvedMail()))
    fireEvent.click(screen.getByTestId('rule-from-card-entry'))
    fireEvent.click(await screen.findByRole('radio', { name: '先问我' }))
    expect(screen.queryByRole('radiogroup', { name: '适用范围' })).toBeNull()
  })
})
