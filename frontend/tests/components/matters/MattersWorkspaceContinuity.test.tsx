// @vitest-environment happy-dom
//
// 处理完一条事项后接着看哪一条、筛选挡住正在看的事项时怎么办，以及清单的键盘操作。
// 清单用真的，详情换成两个按钮：归档成功、归档被撤销。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import type { Matter, MatterListOptions } from '@shared/api/types/matter'

await i18n.changeLanguage('zh-CN')

const { api, detailProps } = vi.hoisted(() => ({
  detailProps: { current: null as { onLifecycleLeave(id: string): void } | null },
  api: {
    list: vi.fn(),
    get: vi.fn(),
    create: vi.fn(),
    archive: vi.fn(),
    patch: vi.fn(),
    listTags: async () => ({ items: [] }),
    duplicateCandidates: async () => []
  }
}))

vi.mock('@shared/components/matters/matterLastSelected', () => ({
  readLastSelectedMatterId: () => null,
  writeLastSelectedMatterId: () => {}
}))
vi.mock('@shared/components/matters/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/components/matters/hooks')>()
  return {
    ...actual,
    useMattersApi: () => api,
    useMatterFlags: () => ({ mattersEnabled: true, matterAgentEnabled: false }),
    useGlobalAttention: () => ({ data: { items: [] }, isError: false })
  }
})
vi.mock('@shared/components/matters/MatterDetail', () => ({
  MatterDetail: (props: {
    matterId: string
    onLifecycleLeave(id: string): void
    onLifecycleUndone(id: string, cause: 'failed' | 'undone'): void
  }) => {
    detailProps.current = props
    return (
      <div data-testid="matter-detail" data-matter-id={props.matterId}>
        <button onClick={() => props.onLifecycleLeave(props.matterId)}>离开</button>
        <button onClick={() => props.onLifecycleUndone('MAT-0002', 'undone')}>撤销归档</button>
      </div>
    )
  }
}))

const { MattersWorkspace } = await import('@shared/components/matters/MattersWorkspace')
const { resetMatterWorkspace, useMatterWorkspace } =
  await import('@shared/components/matters/matterWorkspaceStore')
const { resetMatterCreateDrafts } = await import('@shared/components/matters/matterCreateDraft')
const { selectActiveId, useTabWorkspace } = await import('@shared/state/tab-workspace')
const { _resetMatterIdentityForTest, registerMatterIdentity } =
  await import('@shared/components/matters/matterTabIdentity')
const { useComposeNewStore } = await import('@shared/state/compose-new')
const { useNavShell } = await import('@shared/state/nav-shell')
const { qk } = await import('@shared/lib/queryKeys')
const { __resetShortcutBus } = await import('@shared/hooks/useShortcut')
const { __resetToastStore, undoLatestToast, useToastStore } = await import('@shared/state/toast')

const makeMatter = (id: number, overrides: Partial<Matter> = {}): Matter =>
  ({
    id,
    public_id: `MAT-000${id}`,
    title: `事项${id}`,
    background: '',
    goal: '',
    matter_type: null,
    tags: [],
    status: 'active',
    health: 'on_track',
    priority: 'p1',
    due_at: null,
    current_summary: null,
    archived_at: null,
    deleted_at: null,
    purge_after: null,
    created_at: 1,
    updated_at: 10 - id,
    ...overrides
  }) as Matter

let server: Matter[] = []
let client: QueryClient

const store = (): ReturnType<typeof useMatterWorkspace.getState> => useMatterWorkspace.getState()
const selected = (): string | null => store().selectedId
const shownDetail = (): string | null | undefined =>
  screen.queryByTestId('matter-detail')?.getAttribute('data-matter-id')
const row = (id: string): HTMLElement | null => document.querySelector(`[data-matter-row="${id}"]`)
/** 行里可聚焦的那颗按钮 */
const rowButton = (id: string): HTMLElement => row(id)!.querySelector('button')!
const press = (key: string, target: Element = document.body): void =>
  void fireEvent.keyDown(target, { key })
const searchBox = (): HTMLInputElement => screen.getByPlaceholderText(/里搜索…$/)
const hiddenNotice = (): HTMLElement | null =>
  screen.queryByText('正在查看的事项不在当前筛选结果里')
const refetch = (): Promise<void> =>
  act(() => client.invalidateQueries({ queryKey: qk.matters.all() }))

async function open(id = 'MAT-0002'): Promise<void> {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MattersWorkspace />
    </QueryClientProvider>
  )
  await waitFor(() => expect(row(id)).toBeTruthy())
  fireEvent.click(row(id)!)
  await waitFor(() => expect(shownDetail()).toBe(id))
}

beforeEach(() => {
  server = [makeMatter(1), makeMatter(2), makeMatter(3)]
  api.list.mockReset().mockImplementation(async (options: MatterListOptions = {}) => {
    const items = server.filter((item) =>
      options.view === 'archived' ? item.archived_at !== null : item.archived_at === null
    )
    const hits = options.q ? items.filter((item) => item.title.includes(options.q!)) : items
    return { items: hits, next_cursor: null, total: hits.length }
  })
  api.get.mockReset()
  api.create.mockReset()
  api.archive.mockReset()
  api.patch.mockReset()
  resetMatterWorkspace()
  resetMatterCreateDrafts()
  useTabWorkspace.setState({ tabs: [], domain: 'today', selected: {}, closedStack: [] })
  _resetMatterIdentityForTest()
  __resetToastStore()
})
afterEach(() => {
  cleanup()
  __resetShortcutBus()
  useComposeNewStore.setState({ open: false })
})

describe('归档之后', () => {
  const archive = async (id: string): Promise<void> => {
    server = server.map((item) => (item.public_id === id ? { ...item, archived_at: 5 } : item))
    await refetch()
    fireEvent.click(screen.getByText('离开'))
  }

  test('前进到下一条，沿用同一个标签；撤销回到原来那条', async () => {
    await open()
    const before = useTabWorkspace.getState().tabs.length
    await archive('MAT-0002')
    expect(selected()).toBe('MAT-0003')
    const tabs = useTabWorkspace.getState().tabs.map((tab) => tab.id)
    expect(tabs).toHaveLength(before)
    expect(tabs).toContain('matter:3')
    expect(tabs).not.toContain('matter:2')

    server = server.map((item) => ({ ...item, archived_at: null }))
    await refetch()
    fireEvent.click(screen.getByText('撤销归档'))
    expect(selected()).toBe('MAT-0002')
  })

  test('是最后一条时退到上一条', async () => {
    await open('MAT-0003')
    await archive('MAT-0003')
    expect(selected()).toBe('MAT-0002')
  })

  test('写入返回之前人已经去看别的页面：不把他拽回来', async () => {
    await open()
    cleanup()
    useTabWorkspace.getState().openTab('email', 7, '邮件')
    detailProps.current!.onLifecycleLeave('MAT-0002')
    expect(selectActiveId(useTabWorkspace.getState())).toBe('email:7')
    expect(selected()).toBe('MAT-0002')
  })

  test('一条都不剩：收起详情，标签也不留', async () => {
    server = [makeMatter(2)]
    await open()
    await archive('MAT-0002')
    expect(selected()).toBeNull()
    expect(useTabWorkspace.getState().tabs).toEqual([])
  })
})

describe('清单行的右键菜单', () => {
  const menuItem = (name: RegExp | string): HTMLElement => screen.getByRole('menuitem', { name })

  test('右键能改状态、归档、移到废纸篓、复制编号；⇧F10 也能打开', async () => {
    await open()
    fireEvent.contextMenu(row('MAT-0001')!)
    expect(screen.getByRole('menu', { name: '事项1' })).toBeTruthy()
    for (const name of [/^改状态/, /^归档/, /^移到废纸篓/, /^复制编号/])
      expect(menuItem(name)).toBeTruthy()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    fireEvent.keyDown(rowButton('MAT-0003'), { key: 'F10', shiftKey: true })
    expect(screen.getByRole('menu', { name: '事项3' })).toBeTruthy()
  })

  test('只有正在看的那一行标出 ⇧E / ⌘⌫：这两个键作用于正在看的事项', async () => {
    await open()
    expect(selected()).toBe('MAT-0002')
    fireEvent.contextMenu(row('MAT-0001')!)
    expect(menuItem(/^归档/).getAttribute('aria-keyshortcuts')).toBeNull()
    expect(menuItem(/^移到废纸篓/).getAttribute('aria-keyshortcuts')).toBeNull()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    fireEvent.contextMenu(row('MAT-0002')!)
    expect(menuItem(/^归档/).getAttribute('aria-keyshortcuts')).not.toBeNull()
    expect(menuItem(/^移到废纸篓/).getAttribute('aria-keyshortcuts')).not.toBeNull()
  })

  test('归档：服务器返回之前就从清单里拿掉并换到下一条；失败放回、选中换回并说明', async () => {
    let fail: (error: Error) => void = () => {}
    api.archive.mockImplementation(() => new Promise((_resolve, reject) => (fail = reject)))
    await open()
    fireEvent.contextMenu(row('MAT-0002')!)
    fireEvent.click(menuItem(/^归档/))
    await waitFor(() => expect(row('MAT-0002')).toBeNull())
    expect(selected()).toBe('MAT-0003')
    expect(api.archive).toHaveBeenCalledWith('MAT-0002', expect.anything())

    await act(async () => fail(new Error('down')))
    await waitFor(() => expect(row('MAT-0002')).toBeTruthy())
    expect(selected()).toBe('MAT-0002')
    expect(useToastStore.getState().items.map((item) => item.title)).toContain('没能归档「事项2」')
  })

  test('归档失败时人已经点到别的事项：只说明失败，不把选中拉回去', async () => {
    let fail: (error: Error) => void = () => {}
    api.archive.mockImplementation(() => new Promise((_resolve, reject) => (fail = reject)))
    await open()
    fireEvent.contextMenu(row('MAT-0002')!)
    fireEvent.click(menuItem(/^归档/))
    await waitFor(() => expect(selected()).toBe('MAT-0003'))
    fireEvent.click(row('MAT-0001')!)
    await waitFor(() => expect(selected()).toBe('MAT-0001'))

    await act(async () => fail(new Error('down')))
    await waitFor(() => expect(row('MAT-0002')).toBeTruthy())
    expect(selected()).toBe('MAT-0001')
    expect(useToastStore.getState().items.map((item) => item.title)).toContain('没能归档「事项2」')
  })

  test('归档失败、选中被另一个事项标签接管、人没再点：失败时换回原来那条', async () => {
    server = [makeMatter(2)]
    let fail: (error: Error) => void = () => {}
    api.archive.mockImplementation(() => new Promise((_resolve, reject) => (fail = reject)))
    await open()
    registerMatterIdentity(5, 'MAT-0005')
    act(() => void useTabWorkspace.getState().openTab('matter', 5, '事项5'))
    act(() => useTabWorkspace.getState().activateTab('matter:2'))
    await waitFor(() => expect(selected()).toBe('MAT-0002'))
    fireEvent.contextMenu(row('MAT-0002')!)
    fireEvent.click(menuItem(/^归档/))
    await waitFor(() => expect(selected()).toBe('MAT-0005'))

    await act(async () => fail(new Error('down')))
    await waitFor(() => expect(selected()).toBe('MAT-0002'))
  })

  test('改状态：成功后给撤销', async () => {
    api.patch.mockImplementation(async (id: string, input: Pick<Matter, 'status'>) => {
      server = server.map((item) => (item.public_id === id ? { ...item, ...input } : item))
      return {
        matter: server.find((item) => item.public_id === id),
        undo: {
          tool: 'matter_update',
          label: '撤销事项更新',
          input: {
            public_id: id,
            operation: 'patch',
            patch: { status: 'active' },
            expected_version: 2,
            reverses_event_id: 9
          }
        }
      }
    })
    await open()
    fireEvent.contextMenu(row('MAT-0001')!)
    fireEvent.click(menuItem(/^改状态/))
    fireEvent.click(await screen.findByRole('menuitemradio', { name: /已完成/ }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1))
    const toast = await waitFor(() => {
      const item = useToastStore.getState().items.find((entry) => entry.action?.kind === 'undo')
      expect(item?.title).toBe('已把「事项1」改为「已完成」')
      return item!
    })
    expect(toast).toBeTruthy()
  })

  test('归档没在看的那一行：选中不动，成功后报结果', async () => {
    api.archive.mockImplementation(async (id: string) => {
      server = server.map((item) => (item.public_id === id ? { ...item, archived_at: 5 } : item))
      return { matter: { ...server.find((item) => item.public_id === id) } }
    })
    await open()
    fireEvent.contextMenu(row('MAT-0001')!)
    fireEvent.click(menuItem(/^归档/))
    await waitFor(() => expect(row('MAT-0001')).toBeNull())
    expect(selected()).toBe('MAT-0002')
    await waitFor(() =>
      expect(useToastStore.getState().items.map((item) => item.title)).toContain(
        '已归档「事项1」· 状态不变，可在「已归档」范围里找回'
      )
    )
    expect(row('MAT-0001')).toBeNull()
  })
})

describe('⌘K 里的事项页命令', () => {
  const pageGroup = async () => {
    const { useCommandContext } = await import('@shared/state/command-context')
    return useCommandContext
      .getState()
      .registrations.find((registration) => registration.title === '事项')!
  }

  test('看各个范围、管理标签、全部快捷筛选；没有单独的今日看板', async () => {
    await open()
    const group = await pageGroup()
    expect(group.level).toBe('page')
    expect(group.commands.map((command) => command.label)).toEqual([
      '查看已归档的事项',
      '查看废纸篓',
      '管理事项标签',
      '筛选：需关注',
      '筛选：我在等对方',
      '筛选：7 天内到期 / 逾期',
      '筛选：P0–P1',
      '筛选：有待审阅提案',
      '筛选：缺少下一步',
      '范围：进行中',
      '范围：已完成',
      '打开筛选与排序菜单'
    ])
    act(() => group.commands[0].run())
    expect(store().query.scope).toBe('archived')
  })

  test('按「今日看板」搜到的是四个统计对应的筛选，执行后清单就按它筛', async () => {
    await open()
    const board = (await pageGroup()).commands.filter((command) =>
      command.keywords?.includes('今日看板')
    )
    expect(board.map((command) => command.id)).toEqual(
      expect.arrayContaining(['quick-attn', 'quick-proposal', 'quick-due', 'quick-nonext'])
    )
    act(() => void board.find((command) => command.id === 'quick-due')!.run())
    expect(store().query.quick).toEqual(['due'])
  })

  test('有筛选时才出「清除全部筛选」，执行后筛选清空、范围不动', async () => {
    await open()
    act(() =>
      store().setQuery({ ...store().query, scope: 'open', priorities: ['p0'], tags: ['x'] })
    )
    const clear = (await pageGroup()).commands.find((command) => command.id === 'clearFilters')!
    act(() => void clear.run())
    expect(store().query).toMatchObject({ scope: 'open', priorities: [], tags: [], quick: [] })
    expect((await pageGroup()).commands.some((command) => command.id === 'clearFilters')).toBe(
      false
    )
  })

  test('「打开筛选与排序菜单」打开清单的筛选菜单', async () => {
    await open()
    const command = (await pageGroup()).commands.find((item) => item.id === 'openFilterMenu')!
    act(() => void command.run())
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: /筛选/ })[0].getAttribute('aria-expanded')).toBe(
        'true'
      )
    )
  })
})

describe('正在看的事项不在清单里', () => {
  test('被筛选挡住：详情留着并说明，清除筛选后回到清单', async () => {
    await open()
    act(() => store().setQuery({ ...store().query, priorities: ['p0'] }))
    expect(hiddenNotice()).toBeTruthy()
    expect(shownDetail()).toBe('MAT-0002')

    const notice = hiddenNotice()!.parentElement!
    fireEvent.click(notice.querySelector('button')!)
    expect(hiddenNotice()).toBeNull()
    expect(row('MAT-0002')).toBeTruthy()
    expect(selected()).toBe('MAT-0002')
  })

  test('只放宽挡住它的那一项，提示里能换回原来的筛选', async () => {
    await open()
    act(() => store().setQuery({ ...store().query, statusGroups: ['needyou'], priorities: ['p0'] }))
    fireEvent.click(screen.getByRole('button', { name: '放宽筛选以显示它' }))
    expect(store().query).toMatchObject({ statusGroups: ['needyou'], priorities: [] })
    expect(row('MAT-0002')).toBeTruthy()
    const toast = useToastStore.getState().items[0]
    expect(toast.title).toBe('已调整筛选以显示「事项2」')
    act(() => toast.action!.onClick())
    expect(store().query.priorities).toEqual(['p0'])
    expect(selected()).toBe('MAT-0002')
  })

  test('切换范围：它不在新范围里就收起', async () => {
    await open()
    act(() => store().setQuery({ ...store().query, scope: 'archived' }))
    await waitFor(() => expect(selected()).toBeNull())
    expect(hiddenNotice()).toBeNull()
  })

  test.each(['all', 'open'] as const)(
    '范围是 %s 时别的事项更新把它挤出已加载的页：详情留着，不说是筛选挡住的',
    async (scope) => {
      await open()
      client.setQueryData(qk.matters.detail('MAT-0002'), { matter: server[1], items: [] })
      act(() => store().setQuery({ ...store().query, scope }))
      server = server.filter((item) => item.public_id !== 'MAT-0002')
      await refetch()
      await waitFor(() => expect(row('MAT-0002')).toBeNull())
      expect(shownDetail()).toBe('MAT-0002')
      expect(hiddenNotice()).toBeNull()
    }
  )
})

test('正在看的事项被别处归档，范围是「进行中」：说明它不在结果里', async () => {
  await open()
  act(() => store().setQuery({ ...store().query, scope: 'open' }))
  client.setQueryData(qk.matters.detail('MAT-0002'), {
    matter: { ...server[1], archived_at: 5 },
    items: []
  })
  server = server.filter((item) => item.public_id !== 'MAT-0002')
  await refetch()
  await waitFor(() => expect(hiddenNotice()).toBeTruthy())
  expect(shownDetail()).toBe('MAT-0002')
})

describe('键盘', () => {
  test('J / K 逐条走，到头停住，不增加标签', async () => {
    await open('MAT-0001')
    press('j')
    expect(selected()).toBe('MAT-0002')
    press('j')
    press('j')
    expect(selected()).toBe('MAT-0003')
    press('k')
    expect(selected()).toBe('MAT-0002')
    expect(useTabWorkspace.getState().tabs).toHaveLength(1)
    expect(rowButton('MAT-0002').getAttribute('aria-current')).toBe('true')
    expect(rowButton('MAT-0001').hasAttribute('aria-current')).toBe(false)
  })

  test('正在看的那条被筛掉之后，J 从它原来的位置接着走', async () => {
    server = [makeMatter(1), makeMatter(2, { priority: 'p2' }), makeMatter(3)]
    store().setQuery({ ...store().query, sort: 'updated', group: 'none' })
    await open()
    act(() => store().setQuery({ ...store().query, priorities: ['p1'] }))
    press('j')
    expect(selected()).toBe('MAT-0003')
  })

  test('写新邮件、菜单、新建弹窗开着，或正在输入时不响应', async () => {
    await open('MAT-0001')
    press('j', searchBox())
    act(() => useComposeNewStore.setState({ open: true }))
    press('j')
    act(() => useComposeNewStore.setState({ open: false }))

    fireEvent.click(screen.getByRole('button', { name: /^筛选/ }))
    press('j')
    expect(selected()).toBe('MAT-0001')
    fireEvent.click(screen.getByRole('button', { name: /^筛选/ }))
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    press('n')
    expect(store().dialog).toBe('create')
    press('j')
    expect(selected()).toBe('MAT-0001')
  })

  test('/ 聚焦搜索框，清单列收起时先展开；Esc 先清空再离开；↓ 进清单', async () => {
    await open()
    act(() => useNavShell.getState().setCollapsed('matters', true))
    press('/')
    expect(useNavShell.getState().prefs.matters?.collapsed).toBe(false)
    await waitFor(() => expect(document.activeElement).toBe(searchBox()))

    fireEvent.change(searchBox(), { target: { value: '事项' } })
    press('Escape', searchBox())
    expect(searchBox().value).toBe('')
    expect(document.activeElement).toBe(searchBox())
    press('ArrowDown', searchBox())
    await waitFor(() => expect(document.activeElement).toBe(rowButton('MAT-0002')))
    // 焦点在行上时跟着选中走。
    press('j', rowButton('MAT-0002'))
    await waitFor(() => expect(document.activeElement).toBe(rowButton('MAT-0003')))

    searchBox().focus()
    press('Escape', searchBox())
    expect(document.activeElement).not.toBe(searchBox())
  })
})

describe('新建', () => {
  test('搜不到时用搜索词新建；创建后搜索词被换掉，可以恢复', async () => {
    await open()
    fireEvent.change(searchBox(), { target: { value: '续签' } })
    fireEvent.click(await screen.findByRole('button', { name: '以「续签」新建事项' }))
    const title = screen.getByRole<HTMLInputElement>('textbox', { name: '标题' })
    expect(title.value).toBe('续签')
    fireEvent.change(title, { target: { value: '合同' } })

    const created = makeMatter(4, { title: '合同' })
    api.create.mockImplementation(async () => {
      server = [...server, created]
      return { matter: created }
    })
    fireEvent.keyDown(title, { key: 'Enter' })
    await waitFor(() => expect(selected()).toBe('MAT-0004'))
    expect(store().search).toBe('')
    const toasts = useToastStore.getState().items
    expect(toasts.map((toast) => toast.detail)).toEqual(['已调整筛选以显示「合同」'])
    act(() => toasts[0].action!.onClick())
    expect(store().search).toBe('续签')
    expect(shownDetail()).toBe('MAT-0004')
  })

  test('创建成功：不等清单重拉完，新事项马上出现并选中', async () => {
    await open()
    press('n')
    const title = screen.getByRole<HTMLInputElement>('textbox', { name: '标题' })
    fireEvent.change(title, { target: { value: '合同' } })
    const created = makeMatter(4, { title: '合同' })
    api.create.mockResolvedValue({ matter: created })
    // 清单重拉卡住：服务端还没把它列出来。
    api.list.mockImplementation(() => new Promise(() => {}))
    fireEvent.keyDown(title, { key: 'Enter' })
    await waitFor(() => expect(selected()).toBe('MAT-0004'))
    expect(row('MAT-0004')).toBeTruthy()
    expect(useToastStore.getState().items.map((toast) => toast.title)).toEqual([
      '事项已创建 · 只有标题是必填的，其余可以随后补齐'
    ])
  })

  test('创建失败：弹窗和内容都在', async () => {
    api.create.mockRejectedValue(new Error('down'))
    await open()
    press('n')
    const title = screen.getByRole<HTMLInputElement>('textbox', { name: '标题' })
    fireEvent.change(title, { target: { value: '合同' } })
    fireEvent.keyDown(title, { key: 'Enter' })
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(store().dialog).toBe('create')
    expect(title.value).toBe('合同')
  })
})

test('从链接打开被筛选挡住的事项：说明调整了筛选，点「恢复原来的筛选」换回来，⌘Z 不碰它', async () => {
  const { useMatterNavigation } = await import('@shared/components/matters/navigation')
  await open('MAT-0001')
  act(() => store().setQuery({ ...store().query, priorities: ['p0'], sort: 'due' }))
  act(() => useMatterNavigation.getState().open('MAT-0003'))
  await waitFor(() => expect(selected()).toBe('MAT-0003'))
  expect(store().query).toMatchObject({ priorities: [], sort: 'due' })
  expect(useToastStore.getState().items.map((toast) => toast.title)).toEqual([
    '已调整筛选以显示「事项3」'
  ])
  act(() => void undoLatestToast())
  expect(store().query.priorities).toEqual([])
  const toast = useToastStore.getState().items[0]
  expect(toast.action?.label).toBe('恢复原来的筛选')
  act(() => toast.action?.onClick())
  expect(store().query.priorities).toEqual(['p0'])
})
