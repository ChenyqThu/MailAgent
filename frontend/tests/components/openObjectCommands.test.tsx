// @vitest-environment happy-dom
//
// ⌘K 里按标题打开对话、群聊和报告。
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const { navigate, api } = vi.hoisted(() => ({
  navigate: vi.fn(),
  api: {
    chat: { listAllSessions: vi.fn() },
    report: { list: vi.fn(), getConfig: vi.fn(async () => []) }
  }
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))

import i18n from '@shared/i18n'
import { commandMatches } from '@shared/components/command/paletteCommands'
import { useOpenObjectCommands } from '@shared/components/command/useOpenObjectCommands'
import { useAIChatPanel } from '@shared/state/ai-chat-panel'
import type { PaletteCommand } from '@shared/state/command-context'
import { useCommandPalette } from '@shared/state/command-palette'
import { useGroupsView } from '@shared/state/groups-view'

await i18n.changeLanguage('zh-CN')

const chats = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, title: `续约方案 ${i + 1}` }))

beforeEach(() => {
  vi.clearAllMocks()
  api.chat.listAllSessions.mockImplementation(async ({ origin }: { origin: string }) =>
    origin === 'group' ? [{ id: 90, title: '续约小组' }] : chats
  )
  api.report.list.mockResolvedValue({
    items: [
      { id: 'r1', agent_id: 'd', cadence: 'daily', report_date: '2026-12-10', headline: '三封催办' }
    ],
    total: 1
  })
})
afterEach(() => {
  cleanup()
  useCommandPalette.setState({ open: false })
})

function setup(): { hits: (query: string) => PaletteCommand[] } {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { result } = renderHook(() => useOpenObjectCommands(), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  })
  return { hits: (query) => result.current.filter((c) => commandMatches(c, query)) }
}

test('面板没打开时不读任何列表', () => {
  setup()
  expect(api.chat.listAllSessions).not.toHaveBeenCalled()
  expect(api.report.list).not.toHaveBeenCalled()
})

test('按标题找：每一类最多列五条，「打开」「对话」这些字不算命中', async () => {
  useCommandPalette.setState({ open: true })
  const { hits } = setup()
  await waitFor(() => expect(hits('续约').length).toBeGreaterThan(5))
  expect(hits('续约').map((c) => c.label)).toEqual([
    ...[1, 2, 3, 4, 5].map((n) => `打开对话「续约方案 ${n}」`),
    '打开群聊「续约小组」'
  ])
  expect(hits('续约 8').map((c) => c.id)).toEqual(['openChat:8'])
  await waitFor(() => expect(hits('催办')).toHaveLength(1))
  expect(hits('日报')[0].label).toBe('打开报告「日报 12/10 · 三封催办」')
  expect(hits('打开')).toEqual([])
})

test('选中后去对应的页面', async () => {
  useCommandPalette.setState({ open: true })
  const { hits } = setup()
  await waitFor(() => expect(hits('催办')).toHaveLength(1))
  act(() => void hits('续约 2')[0].run())
  expect(useAIChatPanel.getState().pendingAgentSessionId).toBe(2)
  expect(navigate).toHaveBeenLastCalledWith({ to: '/sessions' })
  act(() => void hits('小组')[0].run())
  expect(useGroupsView.getState().activeGroupSessionId).toBe(90)
  act(() => void hits('催办')[0].run())
  expect(navigate).toHaveBeenLastCalledWith({
    to: '/reports/$reportId',
    params: { reportId: 'r1' }
  })
})
