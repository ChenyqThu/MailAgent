// @vitest-environment happy-dom
//
// 0813 dogfood #17b —— 详情头的「在对话中跟进」改成开一场对话（owner：「类似邮件详情页的创建事项，
// 直接进入 AI Chat 浮窗，输入指令直接进行对话，也好有个记录」）。
//
// 🔴 两条断言缺一不可：① 唤出 dock 时带**这件事**的身份（否则那场对话指着空气）；② 不再发起
// 无人值守 run（改造前它是唯一行为，回潮了这个 UX 就白改）。失效提案上的「重新跑一轮」仍走
// run —— 那颗按钮要的是一份新提案，见 MatterDetailRerun.test.tsx。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import i18n from '@shared/i18n'
import { resetMatterWorkspace } from '@shared/components/matters/matterWorkspaceStore'
import type { Matter } from '@shared/api/types/matter'
import { useAIChatPanel } from '@shared/state/ai-chat-panel'
import { useCommandContext } from '@shared/state/command-context'

const { mattersApi, startRunMutate } = vi.hoisted(() => ({
  mattersApi: {
    get: vi.fn(),
    list: vi.fn(),
    patch: vi.fn(),
    getUpdate: vi.fn(),
    listUpdates: vi.fn(async () => ({ items: [] })),
    listResources: vi.fn(async () => []),
    listStakeholders: vi.fn(async () => [])
  },
  startRunMutate: vi.fn()
}))

vi.mock('@shared/components/matters/hooks', () => ({
  useMattersApi: () => mattersApi,
  useMatterChatApi: () => ({ contextSnapshot: vi.fn() }),
  useMattersEnabled: () => true,
  useMatterFlags: () => ({ mattersEnabled: true, matterAgentEnabled: true }),
  useMatterRuns: () => ({ data: undefined, isLoading: false }),
  useMatterPendingUpdates: () => ({ data: undefined, isLoading: false }),
  useStartMatterRun: () => ({ mutate: startRunMutate, mutateAsync: vi.fn(), isPending: false }),
  useMatterAgentProfiles: () => ({ data: [], isLoading: false }),
  // L4 批次3：行动项执行契约的取数口（详情页整块挂 matterAgentEnabled）。
  useMatterItemDispatches: () => ({ data: [], isLoading: false }),
  useGlobalAttention: () => ({ data: undefined, isLoading: false })
}))
vi.mock('@shared/api/chat_api', () => ({
  createChatRuntime: vi.fn(),
  listSessionsForMatter: vi.fn(async () => [])
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    chat: { listAllSessions: vi.fn(async () => []), listMessages: vi.fn(async () => []) }
  })
}))
vi.mock('@shared/state/toast', () => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastInfo: vi.fn()
}))

const { MatterDetail } = await import('@shared/components/matters/MatterDetail')

await i18n.changeLanguage('zh-CN')

function matter(): Matter {
  return {
    id: 42,
    public_id: 'MAT-0042',
    title: 'Vendor launch',
    background: '',
    goal: '',
    matter_type: null,
    tags: [],
    status: 'active',
    health: 'on_track',
    priority: 'p1',
    owner_id: null,
    source: 'desktop_ui',
    due_at: null,
    waiting_context: null,
    next_attention_at: null,
    attention_reason: null,
    last_activity_at: null,
    latest_accepted_update_id: null,
    current_summary: null,
    summary_at: null,
    summary_by_kind: null,
    summary_by_id: null,
    version: 3,
    archived_at: null,
    archived_by_kind: null,
    archived_by_id: null,
    deleted_at: null,
    deleted_by_kind: null,
    deleted_by_id: null,
    purge_after: null,
    created_at: 1,
    updated_at: 1
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  resetMatterWorkspace()
  useAIChatPanel.setState({ visible: false, matterTarget: null, pendingPrompt: null })
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false
  })) as unknown as typeof window.matchMedia
  mattersApi.list.mockResolvedValue({ items: [matter()] })
  mattersApi.get.mockResolvedValue({ matter: matter(), items: [], timeline: [] })
  mattersApi.patch.mockResolvedValue({ matter: matter() })
})

afterEach(cleanup)

describe('MatterDetail — 「在对话中跟进」走 AI 对话', () => {
  test('唤出带本事项身份的 dock + 递一条跟进指令，且不发起无人值守 run', async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    })
    render(
      <QueryClientProvider client={client}>
        <MatterDetail matterId="MAT-0042" onBack={vi.fn()} onRemoved={vi.fn()} />
      </QueryClientProvider>
    )

    fireEvent.click(await screen.findByRole('button', { name: i18n.t('matters.detail.more') }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /在对话中跟进/ }))

    const state = useAIChatPanel.getState()
    expect(state.visible).toBe(true)
    // ① 这场对话挂在这件事上（chip 的种子）。
    expect(state.matterTarget).toEqual({ id: 42, publicId: 'MAT-0042', title: 'Vendor launch' })
    // ② 指令是一条普通用户消息，且不等任何邮件 chip 就位（emailId=null）。
    expect(state.pendingPrompt?.emailId).toBeNull()
    expect(state.pendingPrompt?.text).toContain('MAT-0042')
    expect(state.pendingPrompt?.text).toContain('Vendor launch')
    // ③ 不再顺手起一轮 headless run。
    expect(startRunMutate).not.toHaveBeenCalled()
  })
})

describe('MatterDetail — ⌘K 里这个事项的命令', () => {
  function renderDetail(): ReturnType<typeof render> {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    })
    return render(
      <QueryClientProvider client={client}>
        <MatterDetail matterId="MAT-0042" onBack={vi.fn()} onRemoved={vi.fn()} />
      </QueryClientProvider>
    )
  }
  const command = (id: string): { run(): void | Promise<void> } | undefined =>
    useCommandContext.getState().registrations[0]?.commands.find((c) => c.id === id)

  test('「记一笔」在右侧打开进展和输入区；卸载后撤下', async () => {
    // happy-dom 没有 offsetParent，gsap 会因此把节点摘下再插回去，焦点随之丢失。
    Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
      configurable: true,
      get: () => document.body
    })
    const { unmount } = renderDetail()
    await waitFor(() => expect(command('addProgress')).toBeTruthy())
    expect(useCommandContext.getState().registrations[0].title).toBe('这个事项 · Vendor launch')
    act(() => void command('addProgress')!.run())
    const input = await screen.findByLabelText(i18n.t('matters.progress.titleLabel'))
    expect(screen.getByTestId('matter-side-panel').contains(input)).toBe(true)
    expect(document.activeElement).toBe(input)
    delete (HTMLElement.prototype as { offsetParent?: unknown }).offsetParent
    unmount()
    expect(useCommandContext.getState().registrations).toEqual([])
  })

  test('写了一半收起面板再打开，内容还在', async () => {
    renderDetail()
    await waitFor(() => expect(command('addProgress')).toBeTruthy())
    act(() => void command('addProgress')!.run())
    const title = await screen.findByLabelText(i18n.t('matters.progress.titleLabel'))
    fireEvent.change(title, { target: { value: '供应商回电' } })
    const entry = document.querySelector('[data-panel-entry="progress"]')!
    fireEvent.click(entry)
    expect(screen.queryByTestId('matter-side-panel')).toBeNull()
    fireEvent.click(entry)
    expect(
      (screen.getByLabelText(i18n.t('matters.progress.titleLabel')) as HTMLInputElement).value
    ).toBe('供应商回电')
  })

  test('已归档的事项不能添加条目或记进展，仍可问 AI', async () => {
    mattersApi.get.mockResolvedValue({
      matter: { ...matter(), archived_at: 1 },
      items: [],
      timeline: []
    })
    renderDetail()
    await waitFor(() => expect(command('askAi')).toBeTruthy())
    expect(command('addItem')).toBeUndefined()
    expect(command('addProgress')).toBeUndefined()
    act(() => void command('askAi')!.run())
    expect(useAIChatPanel.getState().matterTarget).toEqual({
      id: 42,
      publicId: 'MAT-0042',
      title: 'Vendor launch'
    })
    expect(useAIChatPanel.getState().pendingPrompt).toBeNull()
  })
})
