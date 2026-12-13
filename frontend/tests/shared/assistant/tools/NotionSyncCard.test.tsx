// @vitest-environment happy-dom
//
// chat-panel P4 Phase 04a — NotionSyncCard (email_resync, preview tier). preview = approve /
// reject only (no editable fields, no resolve POST). Asserts the pending prompt + approval
// routing and the done state (old → new page id + action).

import { afterEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render as rtlRender, screen, waitFor } from '@testing-library/react'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'

import i18n from '@shared/i18n'
import { NotionSyncCard } from '@shared/assistant/tools/notion/NotionSyncCard'

const emailGet = vi.hoisted(() =>
  vi.fn(async (id: number) => ({
    internal_id: id,
    subject: '季度预算',
    sender: 'li@example.com',
    sender_name: '李雷'
  }))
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
    toolName: 'email_resync',
    toolCallId: 'tc1',
    args: { internal_id: 42 },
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

afterEach(() => cleanup())

describe('NotionSyncCard — pending', () => {
  test('shows the resync prompt + approve/reject; no editable textarea (preview tier)', async () => {
    render(<NotionSyncCard {...mockProps({})} />)
    expect(screen.getByText('把这封邮件重新写入 Notion：')).toBeTruthy()
    // 用主题指代邮件，不显示内部编号。
    expect(await screen.findByText('「季度预算」· 李雷')).toBeTruthy()
    expect(emailGet).toHaveBeenCalledWith(42)
    expect(screen.queryByText(/#42/)).toBeNull()
    expect(screen.getByText('重新写入')).toBeTruthy()
    expect(screen.getByText('拒绝')).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  test('approve → respondToApproval(true); reject → respondToApproval(false)', async () => {
    const respondToApproval = vi.fn()
    render(<NotionSyncCard {...mockProps({ respondToApproval })} />)
    fireEvent.click(screen.getByText('重新写入'))
    await waitFor(() => expect(respondToApproval).toHaveBeenCalledWith({ approved: true }))

    cleanup()
    // L4 批次2 — reject is two-step: the first click only opens the reason box.
    const reject = vi.fn()
    render(<NotionSyncCard {...mockProps({ respondToApproval: reject })} />)
    fireEvent.click(screen.getByText('拒绝'))
    expect(reject).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('确认拒绝'))
    await waitFor(() => expect(reject).toHaveBeenCalledWith({ approved: false, reason: undefined }))
  })
})

describe('NotionSyncCard — done', () => {
  test('shows old → new page id + the action', () => {
    render(
      <NotionSyncCard
        {...mockProps({
          status: { type: 'complete' },
          approval: { id: 'apr-1', approved: true },
          result: {
            internal_id: 42,
            old_page_id: 'oldpage123456',
            new_page_id: 'newpage789012',
            action: 'recreated'
          }
        })}
      />
    )
    expect(screen.getByText(/已重建 Notion 页面/)).toBeTruthy()
    expect(screen.getByText(/oldpage1/)).toBeTruthy()
    expect(screen.getByText(/newpage7/)).toBeTruthy()
  })
})
