// @vitest-environment happy-dom
//
// 把任务移到别的事项：行菜单、多选后的操作条、拖到左侧清单，三条路发出的是同一个请求；不能移的
// 写明原因；移完能撤销，为此新建的事项随撤销一起收走。收集箱用同一个列表。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import type { Matter, MatterItem, MatterItemDispatch } from '@shared/api/types/matter'
import { resetMatterWorkspace } from '@shared/components/matters/matterWorkspaceStore'
import {
  TASK_DROP_ATTR,
  TASK_DROP_INBOX,
  useTaskDrag
} from '@shared/components/matters/move/taskDrag'
import { __resetShortcutBus } from '@shared/hooks/useShortcut'
import i18n from '@shared/i18n'
import { useAIChatPanel } from '@shared/state/ai-chat-panel'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

const { mattersApi, moveItems, applyUndo, state } = vi.hoisted(() => ({
  moveItems: vi.fn(),
  applyUndo: vi.fn(),
  state: { dispatches: [] as unknown[] },
  mattersApi: {
    get: vi.fn(),
    list: vi.fn(),
    create: vi.fn(),
    trash: vi.fn(),
    createItem: vi.fn(),
    listUpdates: vi.fn(async () => ({ items: [] })),
    listResources: vi.fn(async () => []),
    listStakeholders: vi.fn(async () => [])
  }
}))

vi.mock('@shared/api/matters', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/api/matters')>()),
  moveMatterItems: moveItems
}))
vi.mock('@shared/components/matters/hooks', () => ({
  useMatterChatApi: () => ({ contextSnapshot: vi.fn(), applyUndo }),
  useMattersApi: () => mattersApi,
  useMatterFlags: () => ({ mattersEnabled: true, matterAgentEnabled: false }),
  useMatterRuns: () => ({ data: undefined, isLoading: false }),
  useMatterPendingUpdates: () => ({ data: undefined, isLoading: false }),
  useStartMatterRun: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useMatterAgentProfiles: () => ({ data: [], isLoading: false }),
  useMatterItemDispatches: () => ({ data: state.dispatches, isLoading: false }),
  useItemDispatchAction: () => ({ mutateAsync: vi.fn(), isPending: false })
}))

const { MatterDetail } = await import('@shared/components/matters/MatterDetail')

await i18n.changeLanguage('zh-CN')

const TASKS = [
  item(7, { title: '订场地' }),
  item(8, { title: '确认讲师' }),
  item(9, { title: '比报价' }),
  item(10, { title: '物业没批', kind: 'blocker' })
]
const row = (id: number): HTMLElement => document.querySelector(`[data-task-row="${id}"]`)!
const toasts = (): (string | undefined)[] => useToastStore.getState().items.map((it) => it.title)
const picker = (): HTMLElement =>
  screen.getByRole('combobox', { name: /归到哪个事项|新事项的名字/ })
const openMenu = (id: number): HTMLElement => {
  fireEvent.contextMenu(row(id))
  return screen.getByRole('menu', { name: TASKS.find((task) => task.id === id)!.title })
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetShortcutBus()
  __resetToastStore()
  resetMatterWorkspace()
  useAIChatPanel.setState({ visible: false })
  state.dispatches = []
  mattersApi.list.mockResolvedValue({
    items: [
      matter(42, { title: '眼前这件' }),
      matter(43, { title: '客户培训' }),
      matter(44, { title: '已经结束的', status: 'done' })
    ],
    total: 3
  })
  mattersApi.create.mockImplementation(async ({ title }: { title: string }) => ({
    matter: matter(50, { title, version: 1 })
  }))
  mattersApi.trash.mockResolvedValue({})
  applyUndo.mockResolvedValue({})
  moveItems.mockImplementation(
    async (_base: string, from: string, ids: number[], target: string | null) => ({
      matter: matter(42),
      target:
        target === null
          ? matter(1, { builtin: 'inbox', title: 'Inbox' })
          : matter(43, { public_id: target, title: '客户培训' }),
      item_ids: ids,
      removed_dependency_count: 0,
      warnings: [],
      undo: {
        tool: 'matter_item_mutate',
        label: '撤销移动',
        input: {
          operation: 'move',
          public_id: target ?? 'MAT-0001',
          item_ids: ids,
          target_public_id: from,
          expected_version: 2,
          reverses_event_id: 5
        }
      }
    })
  )
})
afterEach(cleanup)

describe('三种移动方式', () => {
  test('行菜单：选事项的浮层里没有自己和已结束的事项，选中就移', async () => {
    await open()
    fireEvent.click(within(openMenu(7)).getByRole('menuitem', { name: '移到事项…' }))
    const target = await screen.findByRole('option', { name: '客户培训' })
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      '收集箱',
      '客户培训',
      '新建事项'
    ])
    fireEvent.click(target)
    await waitFor(() => expect(moveItems).toHaveBeenCalledTimes(1))
    expect(moveItems.mock.calls[0]!.slice(1)).toEqual([
      'MAT-0042',
      [7],
      'MAT-0043',
      { expectedVersion: 3 }
    ])
    await waitFor(() => expect(toasts()).toEqual(['「订场地」已移到「客户培训」']))
  })

  test('行上的「更多」和右键是同一套项', async () => {
    await open()
    const names = (menu: HTMLElement): (string | null)[] =>
      within(menu)
        .getAllByRole('menuitem')
        .map((entry) => entry.textContent)
    const fromRight = names(openMenu(7))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    fireEvent.click(
      within(row(7).closest('li')!).getByRole('button', { name: i18n.t('common.more') })
    )
    expect(names(screen.getByRole('menu'))).toEqual(fromRight)
  })

  test('多选：勾两条，从操作条一起移；移完退出多选', async () => {
    await open()
    fireEvent.click(screen.getByRole('button', { name: '多选' }))
    fireEvent.click(row(7))
    fireEvent.click(row(8))
    const bar = screen.getByRole('toolbar', { name: '选中的任务' })
    expect(bar.textContent).toContain('选了 2 件')
    // 多选时点一行是勾选，不展开。
    expect(document.querySelector('[data-open]')).toBeNull()
    fireEvent.click(within(bar).getByRole('button', { name: '移到事项…' }))
    fireEvent.click(await screen.findByRole('option', { name: '客户培训' }))
    await waitFor(() => expect(moveItems.mock.calls[0]?.[2]).toEqual([7, 8]))
    await waitFor(() => expect(toasts()).toEqual(['2 件任务已移到「客户培训」']))
    expect(screen.queryByRole('toolbar', { name: '选中的任务' })).toBeNull()
  })

  test('多选：⇧ 单击连着选，Esc 退出', async () => {
    await open()
    fireEvent.click(row(7), { metaKey: true })
    fireEvent.click(row(9), { shiftKey: true })
    expect([7, 8, 9].map((id) => row(id).getAttribute('aria-pressed'))).toEqual([
      'true',
      'true',
      'true'
    ])
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('toolbar', { name: '选中的任务' })).toBeNull()
    expect(row(7).getAttribute('aria-pressed')).toBeNull()
  })

  test('拖到左侧的事项上松手就移；拖回自己所在的事项、按 Esc 都不移', async () => {
    await open()
    drag(7, 'MAT-0042').drop()
    expect(moveItems).not.toHaveBeenCalled()

    const canceled = drag(7, 'MAT-0043')
    expect(useTaskDrag.getState()).toMatchObject({ ids: [7], over: 'MAT-0043' })
    act(() => void fireEvent.keyDown(window, { key: 'Escape' }))
    canceled.drop()
    expect(moveItems).not.toHaveBeenCalled()

    drag(7, 'MAT-0043').drop()
    await waitFor(() => expect(moveItems.mock.calls[0]?.slice(2, 4)).toEqual([[7], 'MAT-0043']))
    expect(useTaskDrag.getState().ids).toBeNull()
    // 松手补发的那一次点击不把行点开。
    expect(row(8).getAttribute('aria-expanded')).toBe('false')
  })

  test('拖到收集箱：目标写 null，由服务端找到收集箱', async () => {
    await open()
    drag(8, TASK_DROP_INBOX).drop()
    await waitFor(() => expect(moveItems.mock.calls[0]?.[3]).toBeNull())
    await waitFor(() => expect(toasts()).toEqual(['「确认讲师」已移到「收集箱」']))
  })

  test('没移成：说明没移过去，任务还在', async () => {
    moveItems.mockRejectedValue(Object.assign(new Error('x'), { code: 'E_ITEM_MOVE_BLOCKED' }))
    await open()
    drag(7, 'MAT-0043').drop()
    await waitFor(() => expect(toasts()).toEqual(['没能移过去']))
    expect(row(7)).toBeTruthy()
  })
})

describe('不能移的写明原因', () => {
  test.each([
    ['running', '助手正在做，做完或停下后才能移'],
    ['queued', '助手正在做，做完或停下后才能移'],
    ['awaiting_input', '助手在等你回答，答完才能移'],
    ['proposed', '有改动等你审，审完才能移']
  ])('%s：菜单项置灰，多选时选不上', async (dispatchState, reason) => {
    state.dispatches = [dispatch(7, dispatchState)]
    await open()
    const entry = within(openMenu(7)).getByRole('menuitem', { name: /移到事项…/ })
    expect(entry.getAttribute('aria-disabled') ?? entry.hasAttribute('disabled')).toBeTruthy()
    expect(entry.textContent).toContain(reason)
    fireEvent.click(
      within(screen.getByRole('menu')).getByRole('menuitem', { name: '选择多个任务' })
    )
    fireEvent.click(row(7))
    expect(screen.getByRole('toolbar', { name: '选中的任务' }).textContent).toContain('选了 0 件')
    expect(row(7).closest('li')!.textContent).toContain(reason)
  })

  test('拖它时标签写原因，松手什么也不做', async () => {
    state.dispatches = [dispatch(7, 'running')]
    await open()
    const held = drag(7, 'MAT-0043')
    expect(useTaskDrag.getState().over).toBeNull()
    expect(screen.getByTestId('task-drag-ghost').textContent).toBe('助手正在做，做完或停下后才能移')
    held.drop()
    expect(moveItems).not.toHaveBeenCalled()
  })

  test('做完、失败的派发不挡；阻塞和待解问题不能单独移', async () => {
    state.dispatches = [dispatch(7, 'failed')]
    await open()
    expect(within(openMenu(7)).getByRole('menuitem', { name: '移到事项…' })).toBeTruthy()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    fireEvent.contextMenu(row(10))
    expect(screen.getByRole('menuitem', { name: /移到事项…/ }).textContent).toContain(
      '不能单独移走'
    )
  })
})

describe('撤销和当场新建', () => {
  const undo = (): Promise<void> =>
    act(async () => {
      useToastStore.getState().items.at(-1)!.action!.onClick()
    })

  test('撤销：反向移回来', async () => {
    await open()
    drag(7, 'MAT-0043').drop()
    await waitFor(() => expect(toasts()).toEqual(['「订场地」已移到「客户培训」']))
    await undo()
    await waitFor(() => expect(applyUndo).toHaveBeenCalledTimes(1))
    expect(applyUndo.mock.calls[0]![0]).toMatchObject({
      input: { operation: 'move', item_ids: [7], target_public_id: 'MAT-0042' }
    })
    expect(mattersApi.trash).not.toHaveBeenCalled()
  })

  test('新建事项并移过去；撤销先移回来，再把新事项收走', async () => {
    await open()
    fireEvent.click(within(openMenu(7)).getByRole('menuitem', { name: '移到事项…' }))
    await screen.findByRole('option', { name: '客户培训' })
    fireEvent.click(screen.getByRole('option', { name: '新建事项' }))
    // 名字先填好任务的标题，可以改。
    expect((picker() as HTMLInputElement).value).toBe('订场地')
    fireEvent.change(picker(), { target: { value: '年会' } })
    fireEvent.keyDown(picker(), { key: 'Enter' })
    await waitFor(() => expect(moveItems.mock.calls[0]?.slice(2, 4)).toEqual([[7], 'MAT-0050']))
    expect(mattersApi.create).toHaveBeenCalledWith({ title: '年会' })

    const order: string[] = []
    applyUndo.mockImplementation(async () => void order.push('move back'))
    mattersApi.trash.mockImplementation(async () => void order.push('trash'))
    await waitFor(() => expect(toasts()).toHaveLength(1))
    await undo()
    await waitFor(() => expect(order).toEqual(['move back', 'trash']))
    // 移回去以后版本变了，用重新取到的那个。
    expect(mattersApi.trash).toHaveBeenCalledWith('MAT-0050', { expectedVersion: 3 })
  })

  test('事项建好了但没移成：把空事项收走，只说没移过去', async () => {
    moveItems.mockRejectedValue(new Error('down'))
    await open()
    fireEvent.click(within(openMenu(7)).getByRole('menuitem', { name: '移到事项…' }))
    fireEvent.change(picker(), { target: { value: '年会' } })
    fireEvent.click(await screen.findByRole('option', { name: '新建「年会」' }))
    await waitFor(() => expect(toasts()).toEqual(['没能移过去']))
    expect(mattersApi.trash).toHaveBeenCalledWith('MAT-0050', { expectedVersion: 1 })
  })

  test('浮层里 Esc 一次退一层：先放弃起名，再清搜索，最后关上', async () => {
    await open()
    fireEvent.click(within(openMenu(7)).getByRole('menuitem', { name: '移到事项…' }))
    fireEvent.click(await screen.findByRole('option', { name: '新建事项' }))
    fireEvent.keyDown(picker(), { key: 'Escape' })
    expect(picker().getAttribute('aria-label')).toBe('归到哪个事项')
    fireEvent.change(picker(), { target: { value: '客户' } })
    fireEvent.keyDown(picker(), { key: 'Escape' })
    expect((picker() as HTMLInputElement).value).toBe('')
    fireEvent.keyDown(picker(), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('combobox')).toBeNull())
  })
})

describe('收集箱', () => {
  test('只有任务：没有目标、状态、面板和归档这些；最上面直接加，只加行动项', async () => {
    mattersApi.createItem.mockResolvedValue({ matter: matter(42) })
    await open({ builtin: 'inbox', title: 'Inbox' })
    expect(screen.getByRole('heading', { name: '收集箱' })).toBeTruthy()
    for (const name of ['写下目标', '加完成标志', '标为完成', '资料', '干系人', '进展']) {
      expect(screen.queryByRole('button', { name: new RegExp(`^${name}`) })).toBeNull()
    }
    const input = screen.getByRole('textbox', { name: '写一件事，回车就记下' })
    fireEvent.change(input, { target: { value: '续工位' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(mattersApi.createItem).toHaveBeenCalledTimes(1))
    expect(mattersApi.createItem.mock.calls[0]![1]).toMatchObject({
      kind: 'action',
      title: '续工位'
    })
  })

  test('对话说的是收集箱；移走时选项里没有收集箱自己', async () => {
    await open({ builtin: 'inbox', title: 'Inbox' })
    fireEvent.click(within(openMenu(7)).getByRole('menuitem', { name: '移到事项…' }))
    await screen.findByRole('option', { name: '客户培训' })
    expect(screen.queryByRole('option', { name: '收集箱' })).toBeNull()
  })

  test('一件都没有时说一句，输入框还在', async () => {
    await open({ builtin: 'inbox', title: 'Inbox' }, [])
    expect(await screen.findByText('都有着落了')).toBeTruthy()
    expect(screen.getByRole('textbox', { name: '写一件事，回车就记下' })).toBeTruthy()
  })
})

/** 按住一条任务拖到清单里的一行上；`drop` 松手并补发浏览器的那次点击。 */
function drag(id: number, target: string): { drop(): void } {
  const zone = document.querySelector(`[${TASK_DROP_ATTR}="${target}"]`)!
  document.elementFromPoint = () => zone
  const at = (x: number): object => ({ button: 0, clientX: x, clientY: 10, pointerType: 'mouse' })
  act(() => {
    fireEvent.pointerDown(row(id), at(300))
    fireEvent.pointerMove(window, at(100))
  })
  return {
    drop: () =>
      act(() => {
        fireEvent.pointerUp(window, at(100))
        fireEvent.click(row(id))
      })
  }
}

async function open(patch: Partial<Matter> = {}, items: MatterItem[] = TASKS): Promise<void> {
  mattersApi.get.mockImplementation(async (id: string) => ({
    matter: id === 'MAT-0042' ? matter(42, patch) : matter(50, { version: 3 }),
    items,
    timeline: []
  }))
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  render(
    <QueryClientProvider client={client}>
      {['MAT-0042', 'MAT-0043', TASK_DROP_INBOX].map((id) => (
        <div key={id} {...{ [TASK_DROP_ATTR]: id }} />
      ))}
      <MatterDetail matterId="MAT-0042" onBack={vi.fn()} onRemoved={vi.fn()} />
    </QueryClientProvider>
  )
  await waitFor(() => expect(document.querySelector('[data-task-list]')).toBeTruthy())
}

function dispatch(itemId: number, dispatchState: string): MatterItemDispatch {
  return {
    id: 100 + itemId,
    matter_id: 42,
    item_id: itemId,
    state: dispatchState,
    executor_kind: 'agent',
    executor_id: 'matter_followup',
    question: null,
    answers: [],
    update_id: null,
    error: null,
    dispatched_at: 1,
    ended_at: null,
    created_at: 1,
    updated_at: 1
  } as unknown as MatterItemDispatch
}

function item(id: number, overrides: Partial<MatterItem> = {}): MatterItem {
  return {
    id,
    matter_id: 42,
    kind: 'action',
    title: `任务 ${id}`,
    description: null,
    position: id,
    status: overrides.kind ? null : 'open',
    priority: null,
    owner_kind: null,
    owner_id: null,
    waiting_on_stakeholder_id: null,
    due_at: null,
    completed_at: null,
    checklist: [],
    source_resource_id: null,
    source_locator: null,
    created_at: 1,
    updated_at: 1,
    deleted_at: null,
    ...overrides
  }
}

function matter(id: number, overrides: Partial<Matter> = {}): Matter {
  return {
    id,
    public_id: `MAT-${String(id).padStart(4, '0')}`,
    title: `事项 ${id}`,
    background: '',
    goal: '',
    matter_type: null,
    tags: [],
    status: 'active',
    health: 'on_track',
    priority: 'p2',
    due_at: null,
    waiting_context: null,
    current_summary: null,
    summary_at: null,
    version: 3,
    archived_at: null,
    deleted_at: null,
    purge_after: null,
    created_at: 1,
    updated_at: 1,
    ...overrides
  } as Matter
}
