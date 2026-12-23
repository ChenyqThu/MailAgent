// @vitest-environment happy-dom
//
// 事项页右边的对话栏：宽窗口自己打开，收起后记住；窄窗口默认收着，打开浮在上面；
// 和右侧面板占同一个位置，不会并存。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'

import { toggleAskAi } from '@shared/assistant/modal/askAi'
import { hideChatModal, useAIChatPanel } from '@shared/state/ai-chat-panel'
import { useTabWorkspace } from '@shared/state/tab-workspace'

import { caretOffset, mountLexicalEditor } from '../../helpers/lexicalEditor'

vi.mock('@shared/components/layout/TitleBar', () => ({ TitleBar: () => <div /> }))
vi.mock('@shared/components/layout/Sidebar', () => ({ Sidebar: () => <div /> }))
vi.mock('@shared/components/matters/MattersWorkspace', () => ({ MattersWorkspace: () => <div /> }))
vi.mock('@shared/assistant/modal/AssistantChatDock', () => ({
  AssistantChatDock: ({ pinned }: { pinned?: string }) => (
    <div data-testid="dock" data-pinned={pinned ?? 'none'} data-chat-dock="">
      <form />
    </div>
  )
}))

const { MattersLayout } = await import('@shared/components/layout/MattersLayout')
const { registerMatterIdentity, _resetMatterIdentityForTest } =
  await import('@shared/components/matters/matterTabIdentity')
const { resetMatterWorkspace, useMatterWorkspace } =
  await import('@shared/components/matters/matterWorkspaceStore')

let width = 1440
const listeners = new Set<() => void>()
const matches = (query: string): boolean => {
  const min = /min-width: (\d+)px/.exec(query)
  return min !== null && width >= Number(min[1])
}
function resize(next: number): void {
  width = next
  act(() => listeners.forEach((listener) => listener()))
}

const visible = (): boolean => useAIChatPanel.getState().visible
const pinned = (): string | undefined => screen.getByTestId('dock').dataset.pinned

function openMatterPage(): ReturnType<typeof render> {
  registerMatterIdentity(42, 'MAT-0042')
  useTabWorkspace.getState().openTab('matter', 42, 'Vendor launch')
  return render(<MattersLayout />)
}

beforeEach(() => {
  width = 1440
  listeners.clear()
  window.localStorage.clear()
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return matches(query)
    },
    media: query,
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener)
  }))
  useAIChatPanel.setState({
    visible: false,
    matterTarget: null,
    teamsTarget: null,
    pendingPrompt: null,
    pendingTabSession: null
  })
  useTabWorkspace.setState({ tabs: [], domain: 'matters', selected: {} })
  _resetMatterIdentityForTest()
  resetMatterWorkspace()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('事项页的对话栏', () => {
  test('宽窗口：打开事项就并排开着，带着这件事', () => {
    openMatterPage()
    expect(visible()).toBe(true)
    expect(pinned()).toBe('column')
    expect(useAIChatPanel.getState().matterTarget).toEqual({
      id: 42,
      publicId: 'MAT-0042',
      title: 'Vendor launch'
    })
  })

  test('事项页没有悬浮按钮，收起对话后也没有', () => {
    openMatterPage()
    act(() => hideChatModal())
    expect(screen.queryByTestId('chat-fab-avatar')).toBeNull()
  })

  test('用户收起后记住：重新进来仍然收着；再打开又记住打开', () => {
    const first = openMatterPage()
    act(() => toggleAskAi())
    expect(visible()).toBe(false)
    first.unmount()
    const second = render(<MattersLayout />)
    expect(visible()).toBe(false)
    act(() => toggleAskAi())
    second.unmount()
    render(<MattersLayout />)
    expect(visible()).toBe(true)
  })

  test('窄窗口：默认收着，打开时浮着；这一次开合不改宽窗口记住的选择', () => {
    width = 1100
    openMatterPage()
    expect(visible()).toBe(false)
    expect(pinned()).toBe('overlay')
    act(() => toggleAskAi())
    expect(visible()).toBe(true)
    act(() => toggleAskAi())
    resize(1440)
    expect(visible()).toBe(true)
    expect(pinned()).toBe('column')
  })

  test('「问 AI」打开的是固定停靠的这一栏，带上正在看的事项和它绑定的会话', async () => {
    width = 1100
    registerMatterIdentity(42, 'MAT-0042')
    useTabWorkspace.getState().openTab('matter', 42, 'Vendor launch')
    useTabWorkspace.getState().updateTab('matter:42', { chatSessionId: 7 })
    render(<MattersLayout />)
    expect(visible()).toBe(false)

    await act(async () => toggleAskAi())
    expect(visible()).toBe(true)
    expect(pinned()).toBe('overlay')
    expect(useAIChatPanel.getState()).toMatchObject({
      matterTarget: { id: 42, publicId: 'MAT-0042', title: 'Vendor launch' },
      pendingTabSession: { sessionId: 7 }
    })

    await act(async () => hideChatModal())
    expect(visible()).toBe(false)
  })

  test('对话栏还没加载好就换了事项：等它好了带的是现在这件', () => {
    openMatterPage()
    registerMatterIdentity(43, 'MAT-0043')
    act(() => void useTabWorkspace.getState().openTab('matter', 43, 'Hiring'))
    expect(useAIChatPanel.getState().matterTarget).toEqual({
      id: 43,
      publicId: 'MAT-0043',
      title: 'Hiring'
    })
  })

  test('窗口拉窄时收起，拉宽再回来', () => {
    openMatterPage()
    resize(1100)
    expect(visible()).toBe(false)
    resize(1440)
    expect(visible()).toBe(true)
  })

  test('打开右侧面板时对话让开，关掉面板回来；这时按「问 AI」就关掉面板', () => {
    openMatterPage()
    act(() => useMatterWorkspace.getState().setPanel('resources'))
    expect(visible()).toBe(false)
    act(() => useMatterWorkspace.getState().setPanel(null))
    expect(visible()).toBe(true)

    act(() => useMatterWorkspace.getState().setPanel('resources'))
    act(() => toggleAskAi())
    expect(visible()).toBe(true)
    expect(useMatterWorkspace.getState().panel).toBeNull()
  })

  test('重新打开时焦点进输入框，光标在草稿末尾', async () => {
    openMatterPage()
    const { editor, root } = mountLexicalEditor(
      '先写一半',
      screen.getByTestId('dock').querySelector('form')!
    )
    act(() => toggleAskAi())
    act(() => toggleAskAi())
    await waitFor(() => expect(document.activeElement).toBe(root))
    expect(caretOffset(editor)).toBe(4)
  })

  test('离开事项页时恢复成进来之前的开合', () => {
    const view = openMatterPage()
    expect(visible()).toBe(true)
    view.unmount()
    expect(visible()).toBe(false)
  })

  test('没有正在看的事项：不替用户打开', () => {
    render(<MattersLayout />)
    expect(visible()).toBe(false)
    expect(pinned()).toBe('none')
  })
})
