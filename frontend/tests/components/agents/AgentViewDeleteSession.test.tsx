// @vitest-environment happy-dom
//
// AI 对话的「删除」（groups_reports-01）：先从界面移除，8 秒内可撤销，窗口结束才真正删除。
// 服务端删除会连带清空消息、没有反向接口，所以走延迟提交：撤销 = 删除请求从未发出。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { ChatSessionListItem } from '@shared/api/types'

const { mailApi, openChatTab, openNewChatTab, closeObjectTab } = vi.hoisted(() => ({
  mailApi: {
    chat: {
      listAllSessions: vi.fn(),
      deleteSession: vi.fn(),
      updateSessionArchived: vi.fn(),
      updateSessionTitle: vi.fn(),
      getSession: vi.fn()
    }
  },
  openChatTab: vi.fn(),
  openNewChatTab: vi.fn(),
  closeObjectTab: vi.fn()
}))

vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => mailApi }))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@shared/state/active-chat', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/state/active-chat')>()),
  openChatTab,
  openNewChatTab
}))
vi.mock('@shared/state/tab-workspace-bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/state/tab-workspace-bridge')>()),
  closeObjectTab
}))
vi.mock('@shared/components/agents/AgentThreadList', () => ({
  AgentThreadList: ({
    items,
    onDelete,
    onArchive,
    onRename
  }: {
    items: ChatSessionListItem[]
    onDelete(id: number): void
    onArchive(id: number): void
    onRename(id: number, title: string): void
  }) => (
    <ul aria-label="对话列表">
      {items.map((item) => (
        <li key={item.id} data-archived={item.archived}>
          {item.title}
          <button type="button" onClick={() => onDelete(item.id)}>
            删除 {item.title}
          </button>
          <button type="button" onClick={() => onArchive(item.id)}>
            归档 {item.title}
          </button>
          <button type="button" onClick={() => onRename(item.id, '新名字')}>
            改名 {item.title}
          </button>
        </li>
      ))}
    </ul>
  )
}))
vi.mock('@shared/components/agents/AgentChatHeaderBar', () => ({
  AgentChatHeaderBar: ({ onDelete }: { onDelete(): void }) => (
    <button type="button" onClick={onDelete}>
      顶栏删除
    </button>
  )
}))
vi.mock('@shared/components/agents/AgentConversation', () => ({ AgentConversation: () => null }))
vi.mock('@shared/components/browser/ManagedBrowserPane', () => ({
  ManagedBrowserPane: () => null
}))
vi.mock('@shared/assistant/inspector/InspectorProvider', () => ({
  InspectorProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>
}))
vi.mock('@shared/assistant/inspector/SessionInspectorPane', () => ({
  SessionInspectorPane: () => null
}))
vi.mock('@shared/assistant/inspector/inspectorContext', () => ({
  useSessionInspector: () => null
}))

import i18n from '@shared/i18n'
import { AgentViewLayout } from '@shared/components/agents/AgentViewLayout'
import { __resetDeferredCommits, flushDeferredCommits } from '@shared/lib/deferredCommit'
import { useActiveChat } from '@shared/state/active-chat'
import { __resetToastStore, undoLatestToast, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

function session(id: number, title: string): ChatSessionListItem {
  return {
    id,
    title,
    archived: false,
    updated_at: 1_765_000_000_000,
    created_at: 1_765_000_000_000
  } as unknown as ChatSessionListItem
}

let serverRows: ChatSessionListItem[] = []
let client: QueryClient

function renderLayout(): void {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <AgentViewLayout />
    </QueryClientProvider>
  )
}

const rowTitles = (): string[] =>
  screen.getAllByRole('listitem').map((li) => li.firstChild?.textContent ?? '')

const toasts = (): ReturnType<typeof useToastStore.getState>['items'] =>
  useToastStore.getState().items

async function deleteRow(title: string): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: `删除 ${title}` }))
}

beforeEach(() => {
  __resetToastStore()
  __resetDeferredCommits()
  useActiveChat.setState({ activeChatTargetId: null, mountKey: null })
  serverRows = [session(7, '周报整理'), session(8, '合同条款')]
  mailApi.chat.listAllSessions.mockReset().mockImplementation(async () => serverRows)
  mailApi.chat.deleteSession.mockReset().mockImplementation(async (id: number) => {
    serverRows = serverRows.filter((row) => row.id !== id)
  })
  mailApi.chat.updateSessionArchived.mockReset().mockResolvedValue(undefined)
  mailApi.chat.updateSessionTitle.mockReset().mockResolvedValue(undefined)
  mailApi.chat.getSession.mockReset().mockResolvedValue(null)
  openChatTab.mockReset()
  openNewChatTab.mockReset()
  closeObjectTab.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('AI 对话删除 —— 延迟提交 + 撤销', () => {
  test('点删除：行立即消失、标签收起、出撤销提示；此刻没有发删除请求', async () => {
    renderLayout()
    await deleteRow('周报整理')
    expect(rowTitles()).toEqual(['合同条款'])
    expect(closeObjectTab).toHaveBeenCalledWith('chat', 7)
    expect(mailApi.chat.deleteSession).not.toHaveBeenCalled()
    expect(toasts()).toHaveLength(1)
    expect(toasts()[0].title).toBe('已删除对话「周报整理」')
    expect(toasts()[0].action?.kind).toBe('undo')
    expect(toasts()[0].ttlMs).toBe(8000)
  })

  test('撤销窗口内列表被重新拉取，行也不会重新出现', async () => {
    renderLayout()
    await deleteRow('周报整理')
    await act(async () => {
      await client.refetchQueries()
    })
    expect(mailApi.chat.listAllSessions.mock.calls.length).toBeGreaterThan(1)
    expect(rowTitles()).toEqual(['合同条款'])
  })

  test('撤销（⌘Z 同一路径）：行回到列表，删除请求从未发出', async () => {
    renderLayout()
    await deleteRow('周报整理')
    act(() => {
      expect(undoLatestToast()).toBe(true)
    })
    expect(rowTitles()).toEqual(['周报整理', '合同条款'])
    expect(openChatTab).not.toHaveBeenCalled()
    act(() => flushDeferredCommits())
    expect(mailApi.chat.deleteSession).not.toHaveBeenCalled()
  })

  test('删的是当前打开的对话：撤销时把它的标签重新打开', async () => {
    useActiveChat.setState({ activeChatTargetId: 7, mountKey: null })
    renderLayout()
    await screen.findByRole('button', { name: '删除 周报整理' })
    fireEvent.click(screen.getByRole('button', { name: '顶栏删除' }))
    expect(rowTitles()).toEqual(['合同条款'])
    expect(toasts()[0].title).toBe('已删除对话「周报整理」')
    act(() => {
      undoLatestToast()
    })
    expect(openChatTab).toHaveBeenCalledWith(7, '周报整理')
  })

  test('窗口结束（或提示被关掉、关窗）才真正删除，之后行不再回来', async () => {
    renderLayout()
    await deleteRow('周报整理')
    act(() => useToastStore.getState().dismiss(toasts()[0].id))
    expect(mailApi.chat.deleteSession).toHaveBeenCalledTimes(1)
    expect(mailApi.chat.deleteSession).toHaveBeenCalledWith(7)
    await waitFor(() => expect(mailApi.chat.listAllSessions.mock.calls.length).toBeGreaterThan(1))
    await act(async () => {
      await Promise.resolve()
    })
    expect(rowTitles()).toEqual(['合同条款'])
  })

  test('删除失败：行放回列表，并说清没删掉', async () => {
    mailApi.chat.deleteSession.mockRejectedValue(
      Object.assign(new Error('fetch failed'), { code: 'E_NETWORK' })
    )
    renderLayout()
    await deleteRow('周报整理')
    act(() => flushDeferredCommits())
    await waitFor(() => expect(rowTitles()).toEqual(['周报整理', '合同条款']))
    const [toast] = toasts()
    expect([toast.variant, toast.title]).toEqual(['error', '对话没删掉，已放回列表'])
    expect(toast.detail).toContain('连不上 MailAgent 后台服务')
  })
})

describe('AI 对话归档和改名 —— 立即生效，失败恢复', () => {
  const archived = (title: string): string | null | undefined =>
    screen.getByText(title, { selector: 'li' }).getAttribute('data-archived')

  test('归档：行立即变为已归档，提示可撤销；撤销调用反向接口', async () => {
    renderLayout()
    let done!: () => void
    mailApi.chat.updateSessionArchived.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          done = () => {
            serverRows = serverRows.map((row) => (row.id === 7 ? { ...row, archived: true } : row))
            resolve()
          }
        })
    )
    fireEvent.click(await screen.findByRole('button', { name: '归档 周报整理' }))
    await waitFor(() => expect(archived('周报整理')).toBe('true'))
    expect(toasts()).toHaveLength(0)
    await act(async () => done())
    await waitFor(() => expect(toasts()[0]?.title).toContain('周报整理'))
    expect(toasts()[0]?.action?.kind).toBe('undo')

    mailApi.chat.updateSessionArchived.mockImplementationOnce(async () => {
      serverRows = serverRows.map((row) => ({ ...row, archived: false }))
    })
    act(() => void undoLatestToast())
    await waitFor(() =>
      expect(mailApi.chat.updateSessionArchived).toHaveBeenLastCalledWith(7, false)
    )
    await waitFor(() => expect(archived('周报整理')).toBe('false'))
  })

  test('改名失败：名字回到原来的，并说明没保存上', async () => {
    mailApi.chat.updateSessionTitle.mockRejectedValue(new Error('boom'))
    renderLayout()
    fireEvent.click(await screen.findByRole('button', { name: '改名 周报整理' }))
    await waitFor(() => expect(toasts()[0]?.title).toBe(i18n.t('agentView.actionFail')))
    expect(rowTitles()).toEqual(['周报整理', '合同条款'])
  })
})
