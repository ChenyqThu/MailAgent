// @vitest-environment happy-dom
//
// 任务页：列表和右边详情的来回、键盘、快速添加、从别处点名打开，以及空、加载、出错几种状态。

import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import type { MatterTask } from '@shared/api/matters'
import {
  resetMatterWorkspace,
  useMatterWorkspace
} from '@shared/components/matters/matterWorkspaceStore'
import { resetTasksView, useTasksView } from '@shared/components/tasks/tasksStore'
import type { DecisionItemDto } from '@shared/decisions/types'
import { __resetShortcutBus } from '@shared/hooks/useShortcut'
import i18n from '@shared/i18n'
import { useAIChatPanel } from '@shared/state/ai-chat-panel'
import { selectedTabIn, useTabWorkspace } from '@shared/state/tab-workspace'
import { __resetToastStore, useToastStore } from '@shared/state/toast'
import type { LaterSuggestionDto } from '@shared/types/openapi.gen'

import { answerDto, startTaskDto } from '../../shared/decisions/fixtures'
import { NOW, dispatch, later, task } from './fixtures'

const DAY = 86_400_000

const { mattersApi, server, navigate } = vi.hoisted(() => ({
  mattersApi: {
    get: vi.fn(),
    getUpdate: vi.fn(),
    patchItem: vi.fn(),
    createItem: vi.fn(),
    deleteItem: vi.fn(),
    listUpdates: vi.fn(async () => ({ items: [] })),
    listResources: vi.fn(async () => []),
    listStakeholders: vi.fn(async () => []),
    answerItemDispatch: vi.fn()
  },
  server: {
    tasks: [] as unknown[],
    later: [] as unknown[],
    truncated: false,
    decisions: [] as unknown[],
    /** 这些路径的结尾回 500 */
    broken: new Set<string>(),
    /** 一直不回 */
    hanging: false,
    calls: [] as { method: string; path: string; body: Record<string, unknown> }[],
    reply: null as ((path: string, method: string) => unknown) | null
  },
  navigate: vi.fn()
}))

vi.mock('@shared/components/matters/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/components/matters/hooks')>()),
  useMatterChatApi: () => ({ contextSnapshot: vi.fn(), applyUndo: vi.fn() }),
  useMattersApi: () => mattersApi,
  useMatterFlags: () => ({ mattersEnabled: true, matterAgentEnabled: true }),
  useMatterAgentProfiles: () => ({ data: [], isLoading: false }),
  useMatterItemDispatches: () => ({ data: [], isLoading: false }),
  useItemDispatchAction: () => ({ mutateAsync: vi.fn(), isPending: false })
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ chat: { listAllSessions: vi.fn(async () => []) } })
}))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useRouter: () => ({ history: { push: vi.fn() } })
}))

const { TasksPage } = await import('@shared/components/tasks/TasksPage')
const { default: TasksPeekList } = await import('@shared/components/layout/peek/TasksPeekList')
await i18n.changeLanguage('zh-CN')

let width = 1440

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  __resetShortcutBus()
  __resetToastStore()
  resetMatterWorkspace()
  useTabWorkspace.setState({
    tabs: [],
    selected: {},
    domain: 'tasks',
    closedStack: [],
    maxTabs: 10
  })
  resetTasksView()
  useAIChatPanel.setState({ visible: false, pendingPrompt: null, matterTarget: null })
  width = 1440
  Object.assign(server, {
    tasks: [],
    later: [],
    truncated: false,
    decisions: [],
    broken: new Set(),
    hanging: false,
    calls: [],
    reply: null
  })
  mattersApi.get.mockImplementation(async (id: string) => ({
    matter: { id: 42, public_id: id, title: '供应商续签', version: 3 },
    items: [],
    timeline: []
  }))
  mattersApi.answerItemDispatch.mockResolvedValue({})
  mattersApi.patchItem.mockResolvedValue({ matter: { version: 4 } })
  vi.stubGlobal('matchMedia', (query: string) => {
    const max = /max-width: (\d+)px/.exec(query)
    const min = /min-width: (\d+)px/.exec(query)
    return {
      matches: max ? width <= Number(max[1]) : min ? width >= Number(min[1]) : /reduce/.test(query),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {}
    }
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname: path } = new URL(String(input))
      const method = init?.method ?? 'GET'
      server.calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : {} })
      if (server.hanging) await new Promise(() => {})
      if ([...server.broken].some((end) => path.endsWith(end))) {
        return new Response(JSON.stringify({ detail: 'boom' }), { status: 500 })
      }
      const data = path.endsWith('/matters/tasks')
        ? { items: server.tasks, later: server.later, truncated: server.truncated }
        : path.endsWith('/decisions')
          ? { items: server.decisions, generated_at_ms: 0, truncated: false }
          : (server.reply?.(path, method) ?? { items: [] })
      return new Response(JSON.stringify({ status: 'success', data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    })
  )
})
afterEach(() => {
  vi.useRealTimers()
  cleanup()
  vi.unstubAllGlobals()
})

function mount(node: React.ReactElement = <TasksPage />): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  render(
    <StrictMode>
      <QueryClientProvider client={client}>{node}</QueryClientProvider>
    </StrictMode>
  )
  return client
}

const heading = (): string | undefined => screen.queryByRole('heading', { level: 1 })?.textContent
const opened = (title: string): Promise<void> => waitFor(() => expect(heading()).toBe(title))
const row = (key: number | string): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-task-rows] [data-task-row="${key}"]`)!
const listed = (): (string | null)[] =>
  [...document.querySelectorAll('[data-task-rows] [data-task-row]')].map((el) =>
    el.getAttribute('data-task-row')
  )
const press = (key: string, target: Element = document.activeElement ?? document.body): void => {
  act(() => void fireEvent.keyDown(target, { key }))
}
const addInput = (): HTMLInputElement => screen.getByPlaceholderText<HTMLInputElement>(/^写一件事/)

const three = (): MatterTask[] => [
  task({ id: 1, title: '甲', due_at: NOW - DAY }),
  task({ id: 2, title: '乙', due_at: NOW + 9 * DAY }),
  task({ id: 3, title: '丙' })
]
const answerCard = (over: Partial<DecisionItemDto> = {}): DecisionItemDto => ({
  ...answerDto,
  matter: { public_id: 'MAT-0042', title: '供应商续签', priority: 'p1', builtin: null },
  answer_via: { ...answerDto.answer_via, matter_public_id: 'MAT-0042', dispatch_id: 5 },
  answer: { ...answerDto.answer!, dispatch_id: 5, item_id: 7 },
  ...over
})
const asking = (): MatterTask =>
  task({
    title: '保修按几年算',
    owner_kind: 'agent',
    latest_dispatch: dispatch({ state: 'awaiting_input', question: { question: '两年还是三年' } })
  })

describe('列表和详情', () => {
  test('进来先打开最急的一条；点别的一条就换，筛掉了详情也留着', async () => {
    server.tasks = [...three(), task({ id: 4, title: '丁', owner_kind: 'agent' })]
    mount()
    await opened('甲')
    fireEvent.click(row(3))
    await opened('丙')
    fireEvent.click(screen.getByRole('tab', { name: '助手的' }))
    await waitFor(() => expect(listed()).toEqual(['4']))
    expect(heading()).toBe('丙')
  })

  test('离开再回来：选中、筛选、分组、收起来的组都还在', async () => {
    server.tasks = three()
    mount()
    await opened('甲')
    fireEvent.click(row(2))
    act(() => {
      useTasksView.getState().setGrouping('matter')
      useTasksView.getState().setFilter('mine')
    })
    cleanup()
    mount()
    await opened('乙')
    expect(document.querySelector('[data-task-group="matter:MAT-0042"]')).not.toBeNull()
    expect(screen.getByRole('tab', { name: '我的' }).getAttribute('aria-selected')).toBe('true')
  })

  test('选中的一条没了，接着看它旁边那一条', async () => {
    server.tasks = three()
    const client = mount()
    await opened('甲')
    fireEvent.click(row(2))
    await opened('乙')
    server.tasks = three().filter(({ id }) => id !== 2)
    await act(() => client.invalidateQueries())
    await opened('丙')
  })

  test('等别人的写在等谁、几天了，「写一封催的」只是交代助手写草稿', async () => {
    server.tasks = [
      task({
        title: '拿到报价',
        status: 'waiting',
        waiting_on_name: '林岚',
        waiting_since: NOW - 3 * DAY
      })
    ]
    mount()
    await screen.findByText('在等 林岚，3 天了')
    fireEvent.click(screen.getByRole('button', { name: '写一封催的' }))
    expect(useAIChatPanel.getState().pendingPrompt).toMatchObject({
      text: expect.stringContaining('不要发出去')
    })
    expect(server.calls.filter(({ method }) => method !== 'GET')).toEqual([])
  })

  test('「和它说一句」打开这件事项的对话，带上这条任务', async () => {
    server.tasks = three()
    mount()
    await opened('甲')
    const box = screen.getByPlaceholderText('和它说一句')
    fireEvent.change(box, { target: { value: '先问问法务' } })
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true })
    expect(useAIChatPanel.getState().visible).toBe(false)
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(useAIChatPanel.getState()).toMatchObject({
      visible: true,
      matterTarget: { id: 42, publicId: 'MAT-0042' }
    })
    expect(useMatterWorkspace.getState().chatTask).toMatchObject({ itemId: 1, title: '甲' })
    expect((box as HTMLInputElement).value).toBe('')
  })
})

describe('决定', () => {
  test('等着回答的任务排最前，在详情里用数字键答，Z 撤回来', async () => {
    server.tasks = [...three(), asking()]
    server.decisions = [answerCard()]
    mount()
    await opened('保修按几年算')
    expect(listed()[0]).toBe('7')
    act(() => row(7).focus())
    press('Enter')
    const region = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-matter-decision="dispatch:5"]')!
      expect(document.activeElement).toBe(el)
      return el
    })
    press('1')
    await within(region).findByText(/已选/)
    press('z')
    await waitFor(() => expect(region.querySelector('button[data-option]')).not.toBeNull())
    expect(mattersApi.answerItemDispatch).not.toHaveBeenCalled()
    press('1')
    await within(region).findByText(/已选/)
    press('j')
    await opened('甲')
  })

  test('对不上任务的建议单独一行，点开能处理', async () => {
    server.tasks = three()
    server.decisions = [startTaskDto]
    mount()
    await waitFor(() => expect(listed()[0]).toBe(startTaskDto.id))
    fireEvent.click(row(startTaskDto.id))
    await waitFor(() =>
      expect(document.querySelector(`[data-matter-decision="${startTaskDto.id}"]`)).not.toBeNull()
    )
  })

  test('焦点在决定里时 J 在要决定的几件之间换，不往下走到普通任务', async () => {
    server.tasks = [...three(), asking()]
    server.decisions = [answerCard(), startTaskDto]
    mount()
    await opened('保修按几年算')
    fireEvent.click(row(startTaskDto.id))
    const region = await waitFor(() => {
      const el = document.querySelector<HTMLElement>(`[data-matter-decision="${startTaskDto.id}"]`)
      expect(el).not.toBeNull()
      return el!
    })
    act(() => region.focus())
    press('j')
    await opened('保修按几年算')
  })

  test('决策没读到：任务照样列出来，只在上面说一句', async () => {
    server.tasks = three()
    server.broken.add('/decisions')
    mount()
    await opened('甲')
    expect(within(screen.getByRole('alert')).getByRole('button', { name: '重新加载' })).toBeTruthy()
    expect(listed()).toEqual(['1', '2', '3'])
  })
})

describe('键盘', () => {
  test('J、K 和方向键换任务，Enter 进详情，Esc 一层一层退回来', async () => {
    server.tasks = three()
    mount()
    await opened('甲')
    press('j')
    await opened('乙')
    await waitFor(() => expect(document.activeElement).toBe(row(2)))
    press('ArrowDown')
    await opened('丙')
    press('ArrowDown')
    expect(heading()).toBe('丙')
    press('k')
    await opened('乙')
    await waitFor(() => expect(document.activeElement).toBe(row(2)))
    press('Enter')
    const pane = screen.getByRole('region', { name: '任务详情' })
    await waitFor(() => expect(document.activeElement).toBe(pane))
    // 详情里方向键用来滚动
    press('ArrowDown')
    expect(heading()).toBe('乙')
    press('Escape')
    await waitFor(() => expect(document.activeElement).toBe(row(2)))
    press('Escape')
    expect(document.activeElement).toBe(document.body)
  })

  test('从行上往回一步就是勾选框：勾了先留在原处，写进它自己的事项', async () => {
    server.tasks = three()
    mount()
    await opened('甲')
    const stops = [...document.querySelectorAll<HTMLElement>('[data-task-rows] button')].filter(
      (el) => el.tabIndex >= 0
    )
    const check = stops[stops.indexOf(row(1)) - 1]!
    expect(check.getAttribute('aria-label')).toContain('甲')
    fireEvent.click(check)
    await waitFor(() =>
      expect(mattersApi.patchItem).toHaveBeenCalledWith(
        'MAT-0042',
        1,
        expect.objectContaining({ status: 'done' }),
        expect.anything()
      )
    )
    expect(listed()[0]).toBe('1')
  })

  test('A 到输入框；在输入框里打字母不触发快捷键', async () => {
    server.tasks = three()
    mount()
    await opened('甲')
    press('a')
    await waitFor(() => expect(document.activeElement).toBe(addInput()))
    press('j')
    expect(heading()).toBe('甲')
  })
})

describe('快速添加', () => {
  const added = task({
    id: 9,
    title: '订蛋糕',
    matter_public_id: 'MAT-0001',
    matter_builtin: 'inbox',
    source_kind: 'manual'
  })
  beforeEach(() => {
    server.tasks = three()
    server.reply = (path) =>
      path.endsWith('/matters/inbox')
        ? { matter: { id: 1, public_id: 'MAT-0001', version: 1 } }
        : path.endsWith('/owner')
          ? { dispatch_error_code: null }
          : null
    mattersApi.createItem.mockImplementation(async () => {
      server.tasks = [...three(), added]
      return { matter: { version: 2 }, item: { id: 9 } }
    })
  })
  const owners = (): unknown[] =>
    server.calls.filter(({ path }) => path.endsWith('/owner')).map(({ body }) => body.owner)

  test('回车进收集箱并交给助手，焦点留在输入框，加完就打开它', async () => {
    mount()
    await opened('甲')
    addInput().focus()
    fireEvent.change(addInput(), { target: { value: ' 订蛋糕 ' } })
    fireEvent.keyDown(addInput(), { key: 'Enter' })
    expect(addInput().value).toBe('')
    await opened('订蛋糕')
    await waitFor(() => expect(row(9)).not.toBeNull())
    expect(mattersApi.createItem).toHaveBeenCalledWith(
      'MAT-0001',
      { kind: 'action', title: '订蛋糕' },
      expect.anything()
    )
    expect(owners()).toEqual(['agent'])
    expect(listed().filter((key) => key?.startsWith('adding'))).toEqual([])
    expect(document.activeElement).toBe(addInput())
  })

  test('换成「我来做」以后记住，加的不派给助手', async () => {
    mount()
    await opened('甲')
    fireEvent.click(screen.getByRole('button', { name: /换谁来做/ }))
    cleanup()
    resetTasksView()
    mount()
    await opened('甲')
    expect(addInput().placeholder).toBe('写一件事，回车加上')
    fireEvent.change(addInput(), { target: { value: '订蛋糕' } })
    fireEvent.keyDown(addInput(), { key: 'Enter' })
    await waitFor(() => expect(row(9)).not.toBeNull())
    expect(owners()).toEqual([])
  })

  test('输入法上屏的回车、只有空格的，都不加', async () => {
    mount()
    await opened('甲')
    fireEvent.change(addInput(), { target: { value: '订蛋糕' } })
    fireEvent.keyDown(addInput(), { key: 'Enter', isComposing: true })
    expect(addInput().value).toBe('订蛋糕')
    fireEvent.change(addInput(), { target: { value: '  ' } })
    fireEvent.keyDown(addInput(), { key: 'Enter' })
    expect(server.calls.some(({ path }) => path.endsWith('/matters/inbox'))).toBe(false)
  })

  test('没加成：写的字放回输入框，选中的回到原来那条', async () => {
    mattersApi.createItem.mockRejectedValue(new Error('boom'))
    mount()
    await opened('甲')
    fireEvent.change(addInput(), { target: { value: '订蛋糕' } })
    fireEvent.keyDown(addInput(), { key: 'Enter' })
    await waitFor(() => expect(addInput().value).toBe('订蛋糕'))
    await opened('甲')
    expect(useToastStore.getState().items.at(-1)?.title).toBe('没有加上')
  })

  test('加上了但没交出去：不退回输入框，免得再加一遍', async () => {
    server.broken.add('/owner')
    mount()
    await opened('甲')
    fireEvent.change(addInput(), { target: { value: '订蛋糕' } })
    fireEvent.keyDown(addInput(), { key: 'Enter' })
    await waitFor(() => expect(row(9)).not.toBeNull())
    expect(addInput().value).toBe('')
    expect(useToastStore.getState().items).toHaveLength(1)
  })
})

describe('从别处点名打开', () => {
  test('筛掉的、收在「已完成」里的也打开并露出来', async () => {
    server.tasks = [...three(), task({ id: 8, title: '签完了', status: 'done', completed_at: NOW })]
    useTasksView.getState().setFilter('assistant')
    useTasksView.getState().request(8)
    mount()
    await opened('签完了')
    await waitFor(() => expect(row(8)).not.toBeNull())
    expect(useTasksView.getState().requested).toBeNull()
  })

  test('手里的清单没有就再取一次，取到了照常打开', async () => {
    server.tasks = three()
    mount()
    await opened('甲')
    server.tasks = [...three(), task({ id: 9, title: '刚派下来的' })]
    act(() => useTasksView.getState().request(9))
    await opened('刚派下来的')
    expect(useToastStore.getState().items).toEqual([])
  })

  test('再取一次也没有：说找不到，停在原来那条', async () => {
    server.tasks = three()
    mount()
    await opened('甲')
    act(() => useTasksView.getState().request(99))
    await waitFor(() => expect(useToastStore.getState().items.at(-1)?.title).toBe('找不到这条任务'))
    expect(heading()).toBe('甲')
    expect(useTasksView.getState().requested).toBeNull()
  })
})

test('任务做完的：右边写着助手的结果，新加的任务点一下就在另一个标签里打开', async () => {
  server.tasks = [
    task({
      id: 1,
      title: '甲',
      latest_dispatch: dispatch({ state: 'done', update_id: 31, update_undoable: false })
    }),
    task({ id: 2, title: '乙' })
  ]
  mattersApi.getUpdate.mockResolvedValue({
    id: 31,
    summary: '报价都核对过了',
    changes: [],
    outcome: {
      writes: [{ kind: 'item_created', title: '乙', fields: [], item_id: 2, resource_id: null }],
      dropped: [],
      reply_drafted: false,
      undone_kept: null
    }
  })
  mount()
  await waitFor(() => expect(row(1)).not.toBeNull())
  fireEvent.click(row(1))
  await opened('甲')
  await screen.findByText('报价都核对过了')
  const result = screen.getByRole('region', { name: '助手的结果' })
  fireEvent.click(within(result).getByRole('button', { name: '乙' }))
  await opened('乙')
  expect(useTabWorkspace.getState().tabs.map(({ title }) => title)).toEqual(['甲', '乙'])
  expect(screen.queryByRole('region', { name: '助手的结果' })).toBeNull()
})

describe('标签', () => {
  const ws = (): ReturnType<typeof useTabWorkspace.getState> => useTabWorkspace.getState()
  const strip = (): string[] => ws().tabs.map(({ title }) => title)
  const at = (): string | null => selectedTabIn(ws(), 'tasks')?.title ?? null
  const middleClick = (el: HTMLElement): void => {
    fireEvent(el, new MouseEvent('auxclick', { bubbles: true, button: 1 }))
  }
  const refresh = (client: QueryClient): Promise<void> => act(() => client.invalidateQueries())

  test('页面替用户选的不开标签；点了才开，再点别的和按 J 都在同一个标签里换', async () => {
    server.tasks = three()
    mount()
    await opened('甲')
    expect(strip()).toEqual([])
    fireEvent.click(row(2))
    await opened('乙')
    expect(strip()).toEqual(['乙'])
    fireEvent.click(row(3))
    await opened('丙')
    expect(strip()).toEqual(['丙'])
    press('k')
    await opened('乙')
    expect(strip()).toEqual(['乙'])
  })

  test('中键和右键菜单另开一个，已经开着的只切过去；⌘ 单击仍是多选', async () => {
    server.tasks = three()
    mount()
    await opened('甲')
    fireEvent.click(row(1))
    middleClick(row(2))
    await opened('乙')
    fireEvent.contextMenu(row(3))
    fireEvent.click(await screen.findByRole('menuitem', { name: '在新标签页打开' }))
    await opened('丙')
    expect(strip()).toEqual(['甲', '乙', '丙'])
    middleClick(row(1))
    await opened('甲')
    expect(strip()).toEqual(['甲', '乙', '丙'])
    expect(at()).toBe('甲')
    fireEvent.click(row(2), { metaKey: true })
    expect(heading()).toBe('甲')
    expect(row(2).getAttribute('aria-pressed')).toBe('true')
  })

  test('决策卡没有标签：标签条上不亮，回头点任务换的还是刚才那个标签', async () => {
    server.tasks = three()
    server.decisions = [startTaskDto]
    mount()
    await waitFor(() => expect(row(1)).not.toBeNull())
    fireEvent.click(row(1))
    await opened('甲')
    fireEvent.click(row(startTaskDto.id))
    await waitFor(() => expect(at()).toBeNull())
    expect(strip()).toEqual(['甲'])
    middleClick(row(startTaskDto.id))
    expect(strip()).toEqual(['甲'])
    fireEvent.click(row(2))
    await opened('乙')
    expect(strip()).toEqual(['乙'])
  })

  test('点标签换详情；关掉以后由别的标签接上，⌘⇧T 找回来', async () => {
    server.tasks = three()
    mount()
    await opened('甲')
    fireEvent.click(row(1))
    middleClick(row(2))
    await opened('乙')
    act(() => ws().activateTab('task:1'))
    await opened('甲')
    act(() => ws().closeTab('task:1'))
    await opened('乙')
    act(() => void ws().reopenLastClosed())
    await opened('甲')
    act(() => ws().closeTab('task:1'))
    act(() => ws().closeTab('task:2'))
    // 最后一个也关了：和刚进来时一样，不会又冒出一个标签
    await waitFor(() => expect(heading()).toBeDefined())
    expect(strip()).toEqual([])
  })

  test('改名以后标签跟着变；任务没了，它的标签也收掉，⌘⇧T 不再找回', async () => {
    server.tasks = three()
    const client = mount()
    await opened('甲')
    fireEvent.click(row(1))
    middleClick(row(2))
    middleClick(row(3))
    await opened('丙')
    server.tasks = three().map((item) => (item.id === 2 ? { ...item, title: '乙改' } : item))
    await refresh(client)
    await waitFor(() => expect(strip()).toEqual(['甲', '乙改', '丙']))
    // 一个在后台，一个正看着
    server.tasks = server.tasks.filter((item) => (item as MatterTask).id === 2)
    await refresh(client)
    await opened('乙改')
    expect(strip()).toEqual(['乙改'])
    act(() => void ws().reopenLastClosed())
    expect(strip()).toEqual(['乙改'])
  })

  test('上次开着的标签先核对：还在就打开它，不在了说一声并收掉', async () => {
    server.tasks = three()
    act(() => void ws().openTab('task', 3, '丙'))
    mount()
    await opened('丙')
    expect(useToastStore.getState().items).toEqual([])
    cleanup()
    act(() => void ws().openTab('task', 99, '很久以前的'))
    mount()
    await waitFor(() => expect(strip()).toEqual(['丙']))
    await opened('丙')
    expect(useToastStore.getState().items.at(-1)?.title).toBe('找不到这条任务')
  })

  test('核对时没取到清单：说一声，标签留着', async () => {
    server.tasks = three()
    mount()
    await opened('甲')
    server.broken.add('/matters/tasks')
    act(() => void ws().openTab('task', 99, '刚派下来的'))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(strip()).toEqual(['刚派下来的'])
    await opened('甲')
  })

  test('从别处点名的任务另开一个标签，不换掉正看着的', async () => {
    server.tasks = three()
    mount()
    await opened('甲')
    fireEvent.click(row(1))
    act(() => useTasksView.getState().request(3))
    await opened('丙')
    expect(strip()).toEqual(['甲', '丙'])
  })

  test('一句话框里有字、说明写了一半：标签锁住，点别的任务另开一个，回来字还在', async () => {
    server.tasks = three()
    mount()
    await opened('甲')
    fireEvent.click(row(1))
    const locked = (): boolean | undefined => ws().tabs.find(({ id }) => id === 'task:1')?.locked
    const box = (): HTMLInputElement => screen.getByPlaceholderText<HTMLInputElement>('和它说一句')
    fireEvent.change(box(), { target: { value: '先问问法务' } })
    await waitFor(() => expect(locked()).toBe(true))
    fireEvent.click(row(2))
    await opened('乙')
    expect(strip()).toEqual(['甲', '乙'])
    act(() => ws().activateTab('task:1'))
    await opened('甲')
    expect(box().value).toBe('先问问法务')
    fireEvent.change(box(), { target: { value: '' } })
    await waitFor(() => expect(locked()).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: '加说明' }))
    await waitFor(() => expect(locked()).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await waitFor(() => expect(locked()).toBe(false))
  })

  test('标签满了又都有没保存的内容：打不开，停在原来那条', async () => {
    server.tasks = three()
    useTabWorkspace.setState({ maxTabs: 1 })
    mount()
    await opened('甲')
    fireEvent.click(row(1))
    fireEvent.change(screen.getByPlaceholderText('和它说一句'), { target: { value: '写到一半' } })
    await waitFor(() => expect(ws().tabs[0]?.locked).toBe(true))
    fireEvent.click(row(2))
    expect(heading()).toBe('甲')
    expect(at()).toBe('甲')
    expect(useToastStore.getState().items).toHaveLength(1)
    fireEvent.change(screen.getByPlaceholderText('和它说一句'), { target: { value: '' } })
  })
})

describe('窄窗口', () => {
  test('先看列表，点开一条才进详情，返回以后焦点回到那一行', async () => {
    width = 760
    server.tasks = three()
    mount()
    await waitFor(() => expect(listed()).toEqual(['1', '2', '3']))
    expect(heading()).toBeUndefined()
    fireEvent.click(row(2))
    await opened('乙')
    fireEvent.click(screen.getByRole('button', { name: '返回列表' }))
    await waitFor(() => expect(heading()).toBeUndefined())
    await waitFor(() => expect(document.activeElement).toBe(row(2)))
  })
})

describe('各种状态', () => {
  test('一条都没有：说明任务从哪来，仍能写', async () => {
    mount()
    await screen.findByText('还没有任务')
    expect(addInput()).toBeTruthy()
  })

  test('还没读到：不说空，也不说错', async () => {
    server.hanging = true
    mount()
    await act(async () => {})
    expect(screen.queryByText('还没有任务')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(document.querySelector('.matter-skel')).not.toBeNull()
  })

  test('读不到：整页说明，重试成功就恢复', async () => {
    server.tasks = three()
    server.broken.add('/matters/tasks')
    mount()
    await screen.findByText('任务没加载出来')
    server.broken.clear()
    fireEvent.click(screen.getByRole('button', { name: /重试|重新加载/ }))
    await opened('甲')
  })

  test('刷新失败：手里的清单留着', async () => {
    server.tasks = three()
    const client = mount()
    await opened('甲')
    server.broken.add('/matters/tasks')
    await act(() => client.invalidateQueries())
    expect(heading()).toBe('甲')
    expect(listed()).toEqual(['1', '2', '3'])
    expect(screen.queryByText('任务没加载出来')).toBeNull()
  })

  test('很长的标题：列表里截断，详情里换行', async () => {
    const title = '把去年所有供应商的报价按含税价重新算一遍'.repeat(12)
    server.tasks = [task({ title })]
    mount()
    await opened(title)
    expect(within(row(7)).getByText(title).className).toMatch(/truncate|line-clamp/)
    expect(screen.getByRole('heading', { level: 1 }).className).toContain('break-words')
  })

  test('几百条只画看得见的，照样能一条条走下去', async () => {
    server.tasks = Array.from({ length: 500 }, (_, i) =>
      task({ id: i + 1, title: `第 ${i + 1} 件`, due_at: NOW + (i + 5) * DAY })
    )
    mount()
    await opened('第 1 件')
    expect(listed().length).toBeLessThan(60)
    for (let i = 0; i < 3; i++) press('j', document.body)
    await opened('第 4 件')
  })

  test('服务端只给了一部分时说明', async () => {
    server.tasks = three()
    server.truncated = true
    mount()
    await screen.findByText('没做完的任务太多，这里只列出一部分。')
  })
})

test('稍后的建议：可以现在就交给助手，也能撤回', async () => {
  const suggestion: LaterSuggestionDto = later()
  server.tasks = three()
  server.later = [suggestion]
  server.reply = (path) =>
    path.includes('/suggestions/')
      ? {
          suggestion: { ...suggestion, state: 'started', started_item_id: 9 },
          dispatch_error_code: null
        }
      : null
  mount()
  await opened('甲')
  fireEvent.click(row('later:31'))
  await opened('翻译发布说明')
  fireEvent.click(screen.getByRole('button', { name: '交给助手' }))
  await waitFor(() =>
    expect(useToastStore.getState().items.at(-1)?.title).toBe('已交给助手：翻译发布说明')
  )
  const posted = (): string[] =>
    server.calls.filter(({ method }) => method === 'POST').map(({ path }) => path.split('/').pop()!)
  expect(posted()).toEqual(['start'])
  const { items, runAction } = useToastStore.getState()
  act(() => runAction(items.at(-1)!.id))
  await waitFor(() => expect(posted()).toEqual(['start', 'undo']))
})

test('侧栏悬停的清单：按状态分组，不列做完的，点一条就去任务页打开它', async () => {
  server.tasks = [...three(), task({ id: 8, title: '签完了', status: 'done', completed_at: NOW })]
  const onNavigate = vi.fn()
  mount(<TasksPeekList onNavigate={onNavigate} />)
  const item = await screen.findByRole('button', { name: /^丙/ })
  expect(screen.getAllByRole('heading', { level: 3 }).map((el) => el.textContent)).toEqual([
    '需要我 1',
    '接下来 2'
  ])
  expect(screen.queryByText('签完了')).toBeNull()
  fireEvent.click(item)
  expect(useTasksView.getState()).toMatchObject({ selected: 3, paneOpen: true })
  expect(navigate).toHaveBeenCalledTimes(1)
  expect(onNavigate).toHaveBeenCalledTimes(1)
})
