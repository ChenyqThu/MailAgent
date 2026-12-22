// @vitest-environment happy-dom
//
// ⌘K 里按名字找 Agent 的全局命令。
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const { navigate, runNow, agents } = vi.hoisted(() => ({
  navigate: vi.fn(),
  runNow: vi.fn(),
  agents: { value: [] as Array<Record<string, unknown>> }
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }))
vi.mock('@shared/hooks/useMailApi', () => {
  const api = { report: { getConfig: async () => agents.value, runNow }, chat: {} }
  return { useMailApi: () => api }
})

import i18n from '@shared/i18n'
import { useAgentsNavigation } from '@shared/components/agents/navigation'
import { useGlobalPaletteCommands } from '@shared/components/command/paletteCommands'
import { useCommandContext } from '@shared/state/command-context'

await i18n.changeLanguage('zh-CN')

const trigger = { v: 1, kind: 'email_filter', sender: 'a@b.c' }

beforeEach(() => {
  agents.value = [
    { id: 'digest', type: 'report', title: '邮件日报', enabled: false },
    { id: 'on', type: 'custom', title: '跟进员', enabled: true, trigger },
    { id: 'off', type: 'custom', title: '停用的', enabled: false, trigger },
    { id: 'idle', type: 'custom', title: '不定时的', enabled: true, trigger: null }
  ]
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, json: async () => ({ data: { customAgentsEnabled: true } }) }))
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  useAgentsNavigation.getState().clear()
  useCommandContext.setState({ registrations: [] })
})

async function commands(): Promise<() => ReturnType<typeof useGlobalPaletteCommands>> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const { result } = renderHook(() => useGlobalPaletteCommands(), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  })
  const visible = (): ReturnType<typeof useGlobalPaletteCommands> =>
    result.current.filter((command) => command.enabled !== false)
  await waitFor(() => {
    expect(visible().some((command) => command.id === 'newAgent')).toBe(true)
    expect(visible().some((command) => command.id === 'agentSettings:on')).toBe(true)
  })
  return visible
}

test('「立即运行」只列现在能运行的，每位都能打开设置', async () => {
  const visible = await commands()
  const labels = visible()
    .filter(({ id }) => id.startsWith('agent'))
    .map(({ label }) => label)
  expect(labels).toEqual([
    '立即运行「邮件日报」',
    '打开「邮件日报」的设置',
    '立即运行「跟进员」',
    '打开「跟进员」的设置',
    '打开「停用的」的设置',
    '打开「不定时的」的设置'
  ])
})

test('当前页面已经登记过的那位不重复列「立即运行」', async () => {
  const visible = await commands()
  act(() =>
    useCommandContext.getState().register({
      key: 'agent:1',
      level: 'object',
      title: '这位成员 · 跟进员',
      commands: [{ id: 'agentRun:on', label: '立即运行', run: () => {} }]
    })
  )
  expect(visible().some(({ id }) => id === 'agentRun:on')).toBe(false)
})

test('新建和打开设置：先留下请求，再去团队页', async () => {
  const visible = await commands()
  const run = (id: string): void =>
    void visible()
      .find((command) => command.id === id)!
      .run()
  act(() => run('newAgent'))
  expect(useAgentsNavigation.getState().createRequested).toBe(true)
  act(() => run('agentSettings:on'))
  expect(useAgentsNavigation.getState()).toMatchObject({
    targetAgentId: 'on',
    createRequested: false
  })
  expect(navigate.mock.calls).toEqual([[{ to: '/agents' }], [{ to: '/agents' }]])
  expect(runNow).not.toHaveBeenCalled()
})

test('「关闭当前标签」：没停在标签上时不出，停在标签上时关掉它', async () => {
  const { useTabWorkspace } = await import('@shared/state/tab-workspace')
  useTabWorkspace.setState({ tabs: [], domain: 'today', selected: {}, closedStack: [] })
  const visible = await commands()
  expect(visible().some(({ id }) => id === 'closeTab')).toBe(false)
  act(() => void useTabWorkspace.getState().openTab('email', 9))
  const close = await waitFor(() => {
    const found = visible().find(({ id }) => id === 'closeTab')
    expect(found?.shortcut).toBe('tabClose')
    return found!
  })
  act(() => void close.run())
  await waitFor(() => expect(useTabWorkspace.getState().tabs).toEqual([]))
})
