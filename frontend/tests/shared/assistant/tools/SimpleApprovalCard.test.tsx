// @vitest-environment happy-dom
//
// 1.5.0 dogfood (task 07-07) — SimpleApprovalCard render + islandless approval flow. Rendered
// standalone with mocked ToolCallMessagePartProps. Asserts: the approval-paused (requires-action)
// state shows real approve + reject buttons (NOT the buttonless ToolTraceCard spinner), that
// approve / reject wire assistant-ui's native respondToApproval (通道 A — resumes in-panel with no
// dynamic island), and that the pinned identity value (URL / query / agent id) is shown for review.
// Covers one web tool (web_fetch) and one custom-agent tool (custom_agent_delete) per the PRD.

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'

const mockComposer = vi.hoisted(() => ({
  getState: () => ({ text: '' }),
  setText: vi.fn()
}))
vi.mock('@assistant-ui/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@assistant-ui/react')>()),
  useAui: () => ({ thread: { composer: () => mockComposer } })
}))

import i18n from '@shared/i18n'
import { SimpleApprovalCard } from '@shared/assistant/tools/generic/SimpleApprovalCard'
import { useCommandContext } from '@shared/state/command-context'
import { ChatSurfaceVisibleContext } from '@shared/assistant/chatSurfaceVisible'

await i18n.changeLanguage('zh-CN')

function mockProps(over: Partial<ToolCallMessagePartProps>): ToolCallMessagePartProps {
  return {
    type: 'tool-call',
    toolName: 'web_fetch',
    toolCallId: 'tc1',
    args: {},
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

afterEach(() => {
  cleanup()
})

describe('SimpleApprovalCard — pending (approval-requested)', () => {
  test('web_fetch: shows the target URL + approve/reject buttons (not a spinner)', () => {
    render(
      <SimpleApprovalCard
        {...mockProps({ toolName: 'web_fetch', args: { url: 'https://example.test/report' } })}
      />
    )
    expect(screen.getByText('联网抓取网页')).toBeTruthy()
    expect(screen.getByText('https://example.test/report')).toBeTruthy()
    // real approve + reject buttons (the whole point — the buttonless fallback has neither).
    expect(screen.getByText('批准')).toBeTruthy()
    expect(screen.getByText('拒绝')).toBeTruthy()
  })

  test('web_search: shows the query as the pinned review value', () => {
    render(
      <SimpleApprovalCard
        {...mockProps({ toolName: 'web_search', args: { query: 'anthropic 最新动向' } })}
      />
    )
    expect(screen.getByText('联网搜索')).toBeTruthy()
    expect(screen.getByText('anthropic 最新动向')).toBeTruthy()
  })

  test('custom_agent_delete: shows the agent id + red-worthy delete title', () => {
    render(
      <SimpleApprovalCard
        {...mockProps({ toolName: 'custom_agent_delete', args: { agent_id: 'dms-approver' } })}
      />
    )
    expect(screen.getByText('删除自定义 Agent')).toBeTruthy()
    expect(screen.getByText('dms-approver')).toBeTruthy()
    expect(screen.getByText('批准')).toBeTruthy()
  })

  test('custom_agent_run_now: shows the agent id + run title', () => {
    render(
      <SimpleApprovalCard
        {...mockProps({ toolName: 'custom_agent_run_now', args: { agent_id: 'weekly-report' } })}
      />
    )
    expect(screen.getByText('立即运行自定义 Agent')).toBeTruthy()
    expect(screen.getByText('weekly-report')).toBeTruthy()
  })

  test('缺少约定字段 → 逐项列出参数，不留空、也不直接铺 JSON', () => {
    render(<SimpleApprovalCard {...mockProps({ toolName: 'web_fetch', args: { note: 'oops' } })} />)
    expect(screen.getByText('note').tagName).toBe('DT')
    expect(screen.getByText('oops')).toBeTruthy()
    expect(screen.queryByText('{"note":"oops"}')).toBeNull()
    expect(screen.getByText('批准')).toBeTruthy()
  })

  test('notion_agent_chat: shows the prompt + approve buttons (fresh — no thread_id line)', () => {
    render(
      <SimpleApprovalCard
        {...mockProps({ toolName: 'notion_agent_chat', args: { prompt: '更新本周日程' } })}
      />
    )
    expect(screen.getByText('咨询 Notion Agent')).toBeTruthy()
    expect(screen.getByText('更新本周日程')).toBeTruthy()
    expect(screen.getByText('批准')).toBeTruthy()
    // no thread_id in args → no continuation line rendered (codex MEDIUM-1).
    expect(screen.queryByText(/接着对话/)).toBeNull()
  })

  test('notion_agent_chat (follow-up): renders the 接着对话 <thread_id> line (codex MEDIUM-1)', () => {
    render(
      <SimpleApprovalCard
        {...mockProps({
          toolName: 'notion_agent_chat',
          args: { prompt: '继续', thread_id: 'thr-abc' }
        })}
      />
    )
    expect(screen.getByText('继续')).toBeTruthy()
    // the continuation id is surfaced so the user reviews that this call resumes a prior conversation.
    expect(screen.getByText('接着对话 thr-abc')).toBeTruthy()
    expect(screen.getByText('批准')).toBeTruthy()
  })

  // 阶段 0.5-① G9 — the same 1.5.0 deadlock, two tools that were missed at the time: both are
  // edit-tier writes (tools/profile.ts makeWrite risk:'edit') with no registered card, so an
  // approval-paused part rendered as a buttonless permanent spinner.
  test('agent_profile_restore: shows the doc + the target version line + approve buttons', () => {
    render(
      <SimpleApprovalCard
        {...mockProps({
          toolName: 'agent_profile_restore',
          args: { doc_name: 'rules', target_hash: 'ab12cd34' }
        })}
      />
    )
    expect(screen.getByText('回滚身份文档')).toBeTruthy()
    expect(screen.getByText('rules')).toBeTruthy()
    // BOTH halves of the pinned identity are reviewable — approving must not be a blind rollback.
    expect(screen.getByText('回滚到版本 ab12cd34')).toBeTruthy()
    expect(screen.getByText('批准')).toBeTruthy()
    expect(screen.getByText('拒绝')).toBeTruthy()
  })

  test('agent_memory_update: shows the full proposed memory.md + approve buttons', () => {
    const respond = vi.fn()
    render(
      <SimpleApprovalCard
        {...mockProps({
          toolName: 'agent_memory_update',
          args: { content: '用户在洛杉矶（PT）。' },
          respondToApproval: respond
        })}
      />
    )
    expect(screen.getByText('更新长期记忆')).toBeTruthy()
    expect(screen.getByText('用户在洛杉矶（PT）。')).toBeTruthy()
    fireEvent.click(screen.getByText('批准'))
    expect(respond).toHaveBeenCalledWith({ approved: true })
  })
})

describe('SimpleApprovalCard — approve / reject wire respondToApproval (通道 A)', () => {
  test('approve → respondToApproval({ approved: true })', () => {
    const respond = vi.fn()
    render(
      <SimpleApprovalCard
        {...mockProps({
          toolName: 'web_fetch',
          args: { url: 'https://example.test' },
          respondToApproval: respond
        })}
      />
    )
    fireEvent.click(screen.getByText('批准'))
    expect(respond).toHaveBeenCalledWith({ approved: true })
  })

  test('reject → respondToApproval({ approved: false }) (two-step, L4 批次2)', () => {
    const respond = vi.fn()
    render(
      <SimpleApprovalCard
        {...mockProps({
          toolName: 'custom_agent_delete',
          args: { agent_id: 'dms-approver' },
          respondToApproval: respond
        })}
      />
    )
    fireEvent.click(screen.getByText('拒绝'))
    expect(respond).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('确认拒绝'))
    expect(respond).toHaveBeenCalledWith({ approved: false, reason: undefined })
  })
})

describe('SimpleApprovalCard — ⌘K 命令', () => {
  const commandsOf = () =>
    new Map(
      useCommandContext
        .getState()
        .registrations.flatMap((r) => r.commands)
        .map((c) => [c.id, c])
    )

  test('待批准时登记「去批准」「拒绝」；去批准只把焦点放到「批准」上，不直接批准', async () => {
    const respond = vi.fn()
    render(
      <SimpleApprovalCard
        {...mockProps({
          toolName: 'web_fetch',
          args: { url: 'https://example.test' },
          respondToApproval: respond
        })}
      />
    )
    const commands = commandsOf()
    expect(commands.get('approve')?.label).toBe('去批准：联网抓取网页')
    void commands.get('approve')!.run()
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByText('批准').closest('button'))
    )
    expect(respond).not.toHaveBeenCalled()
    // 与点「拒绝」一样：这类卡先打开理由框，确认后才拒绝。
    void commands.get('reject')!.run()
    expect(respond).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByText('确认拒绝'))
    expect(respond).toHaveBeenCalledWith({ approved: false, reason: undefined })
  })

  test('批准后命令撤掉', () => {
    render(
      <SimpleApprovalCard
        {...mockProps({
          toolName: 'web_fetch',
          args: { url: 'https://example.test' },
          approval: { id: 'apr-1', approved: true }
        } as Partial<ToolCallMessagePartProps>)}
      />
    )
    expect(commandsOf().has('approve')).toBe(false)
  })

  test('卡片所在的对话窗收起时不登记，展开后才出现', () => {
    const card = (visible: boolean): React.JSX.Element => (
      <ChatSurfaceVisibleContext.Provider value={visible}>
        <SimpleApprovalCard
          {...mockProps({ toolName: 'web_fetch', args: { url: 'https://example.test' } })}
        />
      </ChatSurfaceVisibleContext.Provider>
    )
    const { rerender } = render(card(false))
    expect(commandsOf().has('approve')).toBe(false)
    expect(commandsOf().has('reject')).toBe(false)
    rerender(card(true))
    expect(commandsOf().has('approve')).toBe(true)
  })
})

describe('SimpleApprovalCard — terminal phases', () => {
  test('rejected → shows the "已拒绝" banner, no approve button', () => {
    render(
      <SimpleApprovalCard
        {...mockProps({
          toolName: 'web_fetch',
          args: { url: 'https://example.test' },
          status: { type: 'complete' },
          approval: { id: 'apr-1', approved: false }
        })}
      />
    )
    expect(screen.getByText('已拒绝，操作没有执行。')).toBeTruthy()
    expect(screen.queryByText('批准')).toBeNull()
  })

  test('done (approved, result available) → echoes the pinned value, no buttons', () => {
    render(
      <SimpleApprovalCard
        {...mockProps({
          toolName: 'custom_agent_run_now',
          args: { agent_id: 'weekly-report' },
          status: { type: 'complete' },
          approval: { id: 'apr-1', approved: true },
          result: { enqueued: true, job_id: 'job-9' }
        })}
      />
    )
    expect(screen.getByText('weekly-report')).toBeTruthy()
    expect(screen.queryByText('批准')).toBeNull()
    expect(screen.queryByText('拒绝')).toBeNull()
  })
})

describe('SimpleApprovalCard — 执行失败', () => {
  test('显示原因、复制详情和「让 AI 重试」；重试只把一句话填进输入框', () => {
    render(
      <SimpleApprovalCard
        {...mockProps({
          toolName: 'web_fetch',
          args: { url: 'https://example.test/report' },
          isError: true,
          status: { type: 'incomplete', reason: 'error' },
          approval: { id: 'apr-1', approved: true },
          result: { error: '[E_KOS_NETWORK] MCP request failed: ECONNRESET' }
        } as Partial<ToolCallMessagePartProps>)}
      />
    )
    expect(screen.getByText(i18n.t('chat.toolError.connectorUnreachable'))).toBeTruthy()
    expect(screen.queryByText(/E_KOS_NETWORK/)).toBeNull()
    expect(screen.getByRole('button', { name: '复制详情' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '让 AI 重试' }))
    expect(mockComposer.setText).toHaveBeenCalledWith(
      `刚才「联网抓取网页」失败了（${i18n.t('chat.toolError.connectorUnreachable')}），请重试。`
    )
  })
})
