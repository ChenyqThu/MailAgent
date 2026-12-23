// @vitest-environment happy-dom
//
// 审批卡执行失败时一律用 ToolRunFailure：显示人话原因，给「让 AI 重试」，原始报错只在「复制详情」里。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ToolCallMessagePartComponent, ToolCallMessagePartProps } from '@assistant-ui/react'

const mockComposer = vi.hoisted(() => ({
  getState: () => ({ text: '' }),
  setText: vi.fn()
}))
vi.mock('@assistant-ui/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@assistant-ui/react')>()),
  useAui: () => ({ thread: { composer: () => mockComposer } })
}))

import i18n from '@shared/i18n'
import { ToolRunFailure } from '@shared/assistant/tools/_cardShell'
import { ApprovalActionCard } from '@shared/assistant/tools/generic/ApprovalActionCard'
import { CustomAgentApprovalCard } from '@shared/assistant/tools/generic/CustomAgentApprovalCard'
import { FeedbackApprovalCard } from '@shared/assistant/tools/generic/FeedbackApprovalCard'
import { SkillInstallConfirmCard } from '@shared/assistant/tools/generic/SkillInstallConfirmCard'
import { SkillToggleCard } from '@shared/assistant/tools/generic/SkillToggleCard'
import { SkillUninstallCard } from '@shared/assistant/tools/generic/SkillUninstallCard'
import { SystemDocApprovalCard } from '@shared/assistant/tools/generic/SystemDocApprovalCard'
import { DraftComposeCard } from '@shared/assistant/tools/mail/DraftComposeCard'

import { caretOffset, mountLexicalEditor } from '../../../helpers/lexicalEditor'

await i18n.changeLanguage('zh-CN')

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  mockComposer.setText.mockClear()
})

const RAW = '[E_KOS_NETWORK] MCP request failed: ECONNRESET'

function failedProps(toolName: string, args: Record<string, unknown>): ToolCallMessagePartProps {
  return {
    type: 'tool-call',
    toolName,
    toolCallId: 'tc1',
    args,
    argsText: JSON.stringify(args),
    result: { error: RAW },
    isError: true,
    status: { type: 'incomplete', reason: 'error' },
    approval: { id: 'apr-1', approved: true },
    addResult: vi.fn(),
    resume: vi.fn(),
    respondToApproval: vi.fn()
  } as unknown as ToolCallMessagePartProps
}

const CASES: Array<[string, ToolCallMessagePartComponent, string, Record<string, unknown>]> = [
  ['ApprovalActionCard', ApprovalActionCard, 'email_flag', { internal_id: 7, flagged: true }],
  ['CustomAgentApprovalCard', CustomAgentApprovalCard, 'custom_agent_update', { agent_id: 'a1' }],
  ['SkillUninstallCard', SkillUninstallCard, 'skill_uninstall', { name: 'demo' }],
  ['SkillToggleCard', SkillToggleCard, 'set_skill_enabled', { name: 'demo', enabled: true }],
  ['FeedbackApprovalCard', FeedbackApprovalCard, 'submit_feedback', { kind: '问题', title: 'x' }],
  ['SystemDocApprovalCard', SystemDocApprovalCard, 'update_system_md', { content: 'x' }],
  ['SkillInstallConfirmCard', SkillInstallConfirmCard, 'skill_install_confirm', { qid: 'q1' }],
  ['DraftComposeCard', DraftComposeCard, 'email_draft_compose', { to: ['a@b.test'], subject: 's' }]
]

describe('审批卡执行失败', () => {
  test.each(CASES)('%s：人话原因、复制详情、让 AI 重试', (_name, Card, toolName, args) => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {}))
    )
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <Card {...failedProps(toolName, args)} />
      </QueryClientProvider>
    )
    expect(screen.getByText(i18n.t('chat.toolError.connectorUnreachable'))).toBeTruthy()
    expect(screen.queryByText(/E_KOS_NETWORK/)).toBeNull()
    expect(screen.getByRole('button', { name: '复制详情' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '让 AI 重试' }))
    expect(mockComposer.setText).toHaveBeenCalledTimes(1)
  })

  test('让 AI 重试：输入框里已有草稿时，光标在末尾', () => {
    const { container } = render(
      <div data-chat-thread="">
        <ToolRunFailure title="没有完成" action="整理邮件" result={{ error: RAW }} />
      </div>
    )
    const { editor, root } = mountLexicalEditor(
      '先写一半',
      container.querySelector<HTMLElement>('[data-chat-thread]')!
    )
    fireEvent.click(screen.getByRole('button', { name: '让 AI 重试' }))
    expect(document.activeElement).toBe(root)
    expect(caretOffset(editor)).toBe(4)
  })
})
