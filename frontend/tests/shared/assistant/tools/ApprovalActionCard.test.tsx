// @vitest-environment happy-dom
//
// 标记 / 归档 / 置顶的审批卡与回执：对象按编号现查（读不到要照实说），撤销只写回这次真的改了的
// 东西，后来又改过就不动。

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import i18n from '@shared/i18n'
import { useToastStore } from '@shared/state/toast'

const email = vi.hoisted(() => ({
  get: vi.fn(),
  aiFields: vi.fn(),
  flag: vi.fn(),
  pin: vi.fn(),
  move: vi.fn(),
  listPinnedIds: vi.fn()
}))
const folder = vi.hoisted(() => ({ getWhitelist: vi.fn() }))
const api = vi.hoisted(() => ({ email, folder }))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))

import { ApprovalActionCard } from '@shared/assistant/tools/generic/ApprovalActionCard'

function part(over: Partial<ToolCallMessagePartProps>): ToolCallMessagePartProps {
  return {
    type: 'tool-call',
    toolName: 'email_flag',
    toolCallId: 'tc1',
    args: { internal_id: 12, is_read: true },
    argsText: '',
    result: undefined,
    status: { type: 'requires-action', reason: 'interrupt' },
    approval: { id: 'a1' },
    respondToApproval: vi.fn(),
    ...over
  } as unknown as ToolCallMessagePartProps
}

function done(over: Partial<ToolCallMessagePartProps>): ToolCallMessagePartProps {
  return part({ status: { type: 'complete' }, approval: undefined, ...over })
}

function show(props: ToolCallMessagePartProps): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ApprovalActionCard {...props} />
    </QueryClientProvider>
  )
}

const undoButton = (): HTMLElement | null => screen.queryByRole('button', { name: '撤销' })
const lastToast = (): { title: string; detail?: string } | undefined =>
  useToastStore.getState().items.at(-1)

beforeEach(async () => {
  await i18n.changeLanguage('zh-CN')
  useToastStore.setState({ items: [] })
  email.get.mockResolvedValue({
    internal_id: 12,
    subject: '季度预算',
    sender: 'li@example.com',
    sender_name: '李雷'
  })
  folder.getWhitelist.mockResolvedValue({ folders: ['INBOX', 'Projects'] })
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

describe('要批准的是哪封邮件、做什么', () => {
  test('显示要执行的改动、主题和发件人', async () => {
    show(part({ args: { internal_id: 12, is_flagged: true, processing_status: '已完成' } }))
    expect(screen.getByText('标旗，把处理状态设为「已完成」')).toBeTruthy()
    expect(await screen.findByText('「季度预算」· 李雷')).toBeTruthy()
    expect(email.get).toHaveBeenCalledWith(12)
  })

  test('英文界面不再出现写死的中文', async () => {
    await i18n.changeLanguage('en-US')
    show(part({ args: { internal_id: 12, is_read: false, processing_status: 'Custom' } }))
    expect(screen.getByText('Mark as unread, Set status to “Custom”')).toBeTruthy()
  })

  test('读不到标题就照实说明，带上编号', async () => {
    email.get.mockRejectedValue(new Error('offline'))
    show(part({}))
    expect(await screen.findByText('没能读到这封邮件的标题（编号 12）')).toBeTruthy()
    expect(screen.getByText('标为已读')).toBeTruthy()
  })

  test('待批准时没有撤销按钮，只有批准和拒绝', async () => {
    show(part({}))
    await screen.findByText('「季度预算」· 李雷')
    expect(undoButton()).toBeNull()
    expect(screen.getByRole('button', { name: '批准' })).toBeTruthy()
  })

  test('邮件不存在时按失败显示，不显示已完成', async () => {
    show(done({ result: { internal_id: 12, ok: false, not_found: [12] } }))
    expect(screen.getByText('没有找到这封邮件，什么都没有改动。')).toBeTruthy()
    expect(screen.queryByText('已完成')).toBeNull()
    expect(undoButton()).toBeNull()
  })
})

describe('执行之后撤销', () => {
  const flagged = done({
    args: { internal_id: 12, is_read: true, is_flagged: true },
    // 本来就是已读，所以只有旗标真的变了。
    result: {
      internal_id: 12,
      applied: { is_read: true, is_flagged: true },
      previous: { is_flagged: false },
      updated_ids: [12]
    }
  })

  test('只写回真正改变的字段，连点只发一次', async () => {
    email.aiFields.mockResolvedValue({ is_read: true, is_flagged: true, processing_status: null })
    email.flag.mockResolvedValue({ updated_ids: [12] })
    show(flagged)
    const button = undoButton()!
    fireEvent.click(button)
    fireEvent.click(button)
    expect(await screen.findByText('已撤销：标为已读，标旗')).toBeTruthy()
    expect(email.flag.mock.calls).toEqual([[12, { isFlagged: false }]])
    expect(undoButton()).toBeNull()
  })

  test('后来又改过就保持现状并说明', async () => {
    email.aiFields.mockResolvedValue({ is_read: true, is_flagged: false, processing_status: null })
    show(flagged)
    fireEvent.click(undoButton()!)
    await waitFor(() => expect(lastToast()?.detail).toBe('这封邮件后来又改过，已保持现状。'))
    expect(email.flag).not.toHaveBeenCalled()
  })

  test('撤销失败时回执保持原样，可以再试', async () => {
    email.aiFields.mockResolvedValue({ is_read: true, is_flagged: true, processing_status: null })
    email.flag.mockResolvedValue({ updated_ids: [], not_found: [12] })
    show(flagged)
    fireEvent.click(undoButton()!)
    await waitFor(() => expect(lastToast()?.title).toBe('没能撤销'))
    expect(undoButton()).toHaveProperty('disabled', false)
    expect(screen.getByText('标为已读，标旗')).toBeTruthy()
  })

  test('没有记录过处理状态的写回「已同步」', async () => {
    email.aiFields.mockResolvedValue({ processing_status: '已完成' })
    email.flag.mockResolvedValue({ updated_ids: [12] })
    show(
      done({
        args: { internal_id: 12, processing_status: '已完成' },
        result: {
          internal_id: 12,
          applied: { processing_status: '已完成' },
          previous: { processing_status: null }
        }
      })
    )
    fireEvent.click(undoButton()!)
    await waitFor(() => expect(email.flag).toHaveBeenCalledWith(12, { processingStatus: '已同步' }))
  })

  test('给已完成的邮件加旗标，撤销把处理状态一起还原', async () => {
    email.aiFields.mockResolvedValue({ is_flagged: true, processing_status: '已同步' })
    email.flag.mockResolvedValue({ updated_ids: [12] })
    show(
      done({
        args: { internal_id: 12, is_flagged: true },
        result: {
          internal_id: 12,
          applied: { is_flagged: true },
          previous: { is_flagged: false, processing_status: '已完成' }
        }
      })
    )
    fireEvent.click(undoButton()!)
    await waitFor(() =>
      expect(email.flag).toHaveBeenCalledWith(12, {
        isFlagged: false,
        processingStatus: '已完成'
      })
    )
  })

  test('没有原值的旧记录不给撤销', () => {
    show(done({ result: { internal_id: 12, applied: { is_read: true }, updated_ids: [12] } }))
    expect(undoButton()).toBeNull()
  })

  test('置顶：只有真的变了才能撤销', async () => {
    const pin = { toolName: 'email_pin', args: { internal_id: 12, pinned: true } }
    show(done({ ...pin, result: { internal_id: 12, is_pinned: true, changed: false } }))
    expect(undoButton()).toBeNull()
    cleanup()

    email.listPinnedIds.mockResolvedValue([12])
    show(done({ ...pin, result: { internal_id: 12, is_pinned: true, changed: true } }))
    fireEvent.click(undoButton()!)
    await waitFor(() => expect(email.pin).toHaveBeenCalledWith(12, false))
  })

  test('归档：移回原文件夹；对不上原文件夹就不显示撤销', async () => {
    const archive = (from: string): ToolCallMessagePartProps =>
      done({
        toolName: 'email_archive',
        args: { internal_id: 12 },
        result: { internal_id: 12, archived: true, from_mailbox: from, to_mailbox: '存档' }
      })
    show(archive('别处'))
    await screen.findByText('「季度预算」· 李雷')
    expect(undoButton()).toBeNull()
    cleanup()

    email.aiFields.mockResolvedValue({ mailbox: '存档' })
    show(archive('Projects'))
    fireEvent.click(await screen.findByRole('button', { name: '撤销' }))
    await waitFor(() => expect(email.move).toHaveBeenCalledWith(12, 'Projects'))
  })
})
