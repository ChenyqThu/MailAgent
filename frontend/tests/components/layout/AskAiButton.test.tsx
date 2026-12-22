// @vitest-environment happy-dom
//
// 顶栏「问 AI」：三个入口（按钮、⌘J、Mac 菜单）做同一件事；助手的状态写进名称；没有自己那份
// 对话栏的页面由外壳补一份。待决数走真的 useDecisionQueue（fetch 打桩），派发查询和事项开关打桩。

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider
} from '@tanstack/react-router'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import i18n from '../../../src/shared/i18n'
import type { DecisionListData } from '@shared/decisions/types'
import { answerDto, listData, reviewDto } from '../../shared/decisions/fixtures'

const matters = vi.hoisted(() => ({ enabled: true, running: 0 }))
vi.mock('@shared/components/matters/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/components/matters/hooks')>()),
  useMattersEnabled: () => matters.enabled,
  useRunningItemDispatches: () => ({
    data: { items: Array.from({ length: matters.running }, (_, i) => ({ id: i })) }
  })
}))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => ({}) }))
vi.mock('@shared/assistant/modal/AssistantChatModal', () => ({
  AssistantChatModal: ({ forceSidebar }: { forceSidebar?: boolean }) => (
    <div data-testid="dock" data-sidebar={String(forceSidebar === true)} />
  )
}))

import { AssistantChatDock } from '@shared/assistant/modal/AssistantChatDock'
import { ShellChatDock } from '@shared/assistant/modal/ShellChatDock'
import { MENU_ACTION_HANDLERS } from '@shared/components/command/useAppMenu'
import { GlobalShortcuts } from '@shared/components/keyboard/GlobalShortcuts'
import { AskAiButton } from '@shared/components/layout/AskAiButton'
import { useActiveChat } from '@shared/state/active-chat'
import { useActiveEmail } from '@shared/state/active-email'
import { useAIChatPanel } from '@shared/state/ai-chat-panel'
import { __resetNavShellForTest, useNavShell } from '@shared/state/nav-shell'
import { BROWSER_TAB_ID, MAIN_SLOT, useTabWorkspace } from '@shared/state/tab-workspace'

await i18n.changeLanguage('zh-CN')

const fetchMock = vi.fn<typeof fetch>()
const respond = (data: DecisionListData): void => {
  fetchMock.mockImplementation(
    async () =>
      new Response(JSON.stringify({ status: 'success', data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
  )
}

async function mount(extra?: React.ReactNode): Promise<HTMLElement> {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <>
          <GlobalShortcuts />
          <AskAiButton />
          {extra}
        </>
      )
    }),
    history: createMemoryHistory({ initialEntries: ['/'] })
  })
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RouterProvider router={router as never} />
    </QueryClientProvider>
  )
  return screen.findByRole('button', { name: /^问 AI/ })
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  respond(listData([]))
  ;(window as unknown as { electron?: unknown }).electron = { process: { platform: 'darwin' } }
  matters.enabled = true
  matters.running = 0
  __resetNavShellForTest()
  useAIChatPanel.setState({
    visible: false,
    matterTarget: null,
    teamsTarget: null,
    pendingTabSession: null
  })
  useTabWorkspace.setState({ tabs: [], active: MAIN_SLOT, mainPage: 'today' })
  useActiveEmail.setState({ activeInternalId: null, navTargetId: null })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  delete (window as unknown as { electron?: unknown }).electron
})

const ENTRIES: Array<[string, (button: HTMLElement) => void]> = [
  ['顶栏按钮', (button) => void fireEvent.click(button)],
  ['⌘J', () => void fireEvent.keyDown(document.body, { key: 'j', metaKey: true })],
  ['Mac 菜单', () => MENU_ACTION_HANDLERS['view.ai']({} as never)]
]

describe.each(ENTRIES)('%s', (_name, press) => {
  test('开着邮件：回到这封邮件绑定的那场对话；再来一次收起，按下状态跟着走', async () => {
    const button = await mount()
    act(() => {
      useTabWorkspace.getState().openTab('email', 1, '甲')
      useTabWorkspace.setState((s) => ({
        tabs: s.tabs.map((tab) => ({ ...tab, chatSessionId: 77 }))
      }))
    })
    expect(button.getAttribute('aria-pressed')).toBe('false')
    act(() => press(button))
    expect(useAIChatPanel.getState().visible).toBe(true)
    expect(useAIChatPanel.getState().pendingTabSession?.sessionId).toBe(77)
    expect(button.getAttribute('aria-pressed')).toBe('true')
    act(() => press(button))
    expect(useAIChatPanel.getState().visible).toBe(false)
  })

  test('没有打开的对象：通用唤出，不带上次的事项', async () => {
    const button = await mount()
    act(() =>
      useAIChatPanel.setState({ matterTarget: { id: 7, publicId: 'MAT-0007', title: 'x' } })
    )
    act(() => press(button))
    expect(useAIChatPanel.getState()).toMatchObject({
      visible: true,
      matterTarget: null,
      pendingTabSession: null
    })
  })

  test('对话页上不再叠一层：没有输入框可聚焦就开一个新对话', async () => {
    const button = await mount()
    act(() => useNavShell.getState().setDomain('chats'))
    act(() => press(button))
    expect(useAIChatPanel.getState().visible).toBe(false)
    expect(useActiveChat.getState().activeChatTargetId).not.toBeNull()
  })
})

describe('助手的状态', () => {
  test('有事等决定：画点，名称带件数，压过「正在执行」', async () => {
    respond(listData([reviewDto, answerDto]))
    matters.running = 1
    const button = await mount()
    await waitFor(() => expect(button.getAttribute('aria-label')).toBe('问 AI，2 件事等你决定'))
    expect(button.querySelector('.topbar-dot')).toBeTruthy()
  })

  test('只有正在执行的：写进名称和悬停提示，不画点', async () => {
    matters.running = 1
    const button = await mount()
    expect(button.getAttribute('aria-label')).toBe('问 AI，助手正在执行')
    fireEvent.mouseEnter(button)
    expect(screen.getByRole('tooltip').textContent).toContain('助手正在执行')
    expect(button.querySelector('.topbar-dot')).toBeNull()
  })

  test('事项功能关着：两样都没有，也不查', async () => {
    matters.enabled = false
    matters.running = 1
    respond(listData([reviewDto]))
    const button = await mount()
    await act(async () => {})
    expect(button.getAttribute('aria-label')).toBe('问 AI')
    expect(button.querySelector('.topbar-dot')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('每个页面都有对话栏', () => {
  test('页面没有自己那份：外壳补上；内置浏览器页固定用侧边栏形态', async () => {
    const button = await mount(<ShellChatDock />)
    fireEvent.click(button)
    expect((await screen.findByTestId('dock')).dataset.sidebar).toBe('false')
    act(() => useTabWorkspace.setState({ active: BROWSER_TAB_ID }))
    expect(screen.getByTestId('dock').dataset.sidebar).toBe('true')
  })

  test('页面有自己那份：外壳不再补', async () => {
    const button = await mount(
      <>
        <AssistantChatDock />
        <ShellChatDock />
      </>
    )
    fireEvent.click(button)
    expect(await screen.findAllByTestId('dock')).toHaveLength(1)
  })
})
