// @vitest-environment happy-dom
//
// 清单只加载一页时不许假装那就是全部：要说明、能继续加载，搜索要查到没加载的事项，从链接
// 打开没加载 / 已归档的事项要真的打开。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '@shared/i18n'
import type { Matter, MatterListOptions } from '@shared/api/types/matter'

await i18n.changeLanguage('zh-CN')

const { api, state } = vi.hoisted(() => ({
  api: {
    list: vi.fn(),
    get: vi.fn(),
    listTags: async () => ({ items: [] })
  },
  state: { signals: [] as unknown[] }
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
    useGlobalAttention: () => ({ data: { items: state.signals }, isError: false })
  }
})
vi.mock('@shared/components/matters/MatterDetail', () => ({
  MatterDetail: (props: { matterId: string }) => (
    <div data-testid="matter-detail" data-matter-id={props.matterId} />
  )
}))
vi.mock('@shared/components/matters/MatterCreateDialog', () => ({
  MatterCreateDialog: ({ open }: { open: boolean }) =>
    open ? <div data-testid="matter-create-dialog" /> : null
}))

const { MattersWorkspace } = await import('@shared/components/matters/MattersWorkspace')
const { useMatterNavigation } = await import('@shared/components/matters/navigation')
const { resetMatterWorkspace, useMatterWorkspace } =
  await import('@shared/components/matters/matterWorkspaceStore')
const { useTabWorkspace } = await import('@shared/state/tab-workspace')
const { _resetMatterIdentityForTest } = await import('@shared/components/matters/matterTabIdentity')
const { __resetToastStore, useToastStore } = await import('@shared/state/toast')

function matter(id: number, title: string, overrides: Partial<Matter> = {}): Matter {
  return {
    id,
    public_id: `MAT-${String(id).padStart(4, '0')}`,
    title,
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
    updated_at: 1,
    ...overrides
  } as Matter
}

const FIRST = matter(1, '第一页事项')
const SECOND = matter(2, '第二页事项')
const ARCHIVED = matter(3, '归档事项', { archived_at: 5 })

/** 活跃列表两页；服务端检索「合同」只命中第二页那条（命中在备注里，本地字段对不上）。 */
async function twoPages(options: MatterListOptions = {}): Promise<unknown> {
  if (options.q !== undefined) {
    const items = options.q === '合同' ? [SECOND] : []
    return { items, next_cursor: null, total: items.length }
  }
  if (options.view === 'archived') return { items: [], next_cursor: null, total: 0 }
  // 后续页的 total 带着游标条件，数的是剩余行 —— 与真实服务端一致。
  return options.cursor === 'c1'
    ? { items: [SECOND], next_cursor: null, total: 1 }
    : { items: [FIRST], next_cursor: 'c1', total: 2 }
}

function renderWorkspace(): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MattersWorkspace />
    </QueryClientProvider>
  )
}

const rowTitle = (title: string): HTMLElement | null =>
  screen.queryAllByText(title).find((node) => node.closest('button')) ?? null
const typeSearch = (value: string): void => {
  fireEvent.change(screen.getByPlaceholderText('在「全部」里搜索…'), { target: { value } })
}

beforeEach(() => {
  api.list.mockReset().mockImplementation(twoPages)
  api.get.mockReset()
  state.signals = []
  useMatterNavigation.setState({ targetPublicId: null })
  resetMatterWorkspace()
  useTabWorkspace.setState({ tabs: [], domain: 'today', selected: {}, closedStack: [] })
  _resetMatterIdentityForTest()
  __resetToastStore()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('清单没有加载全部', () => {
  // 有筛选的清单会自动取完剩下的页；这里看的是没有筛选的清单。
  test('说明只加载了多少，「加载更多事项」取下一页，取完说明消失', async () => {
    renderWorkspace()
    expect(await screen.findByText(/已加载最近更新的 1 个事项/)).toBeTruthy()
    expect(rowTitle('第二页事项')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '加载更多事项' }))
    await waitFor(() => expect(rowTitle('第二页事项')).toBeTruthy())
    expect(rowTitle('第一页事项')).toBeTruthy()
    expect(screen.queryByText(/已加载最近更新的/)).toBeNull()
  })

  test('加载更多失败：就地说明计数只覆盖已加载的，给「重新加载」，已有的行不消失', async () => {
    renderWorkspace()
    const more = await screen.findByRole('button', { name: '加载更多事项' })
    api.list.mockRejectedValue(new Error('down'))
    fireEvent.click(more)

    expect(
      await screen.findByText(/没能加载剩余的事项，计数和筛选只覆盖已加载的 1 个/)
    ).toBeTruthy()
    expect(rowTitle('第一页事项')).toBeTruthy()
    expect(useToastStore.getState().items).toHaveLength(0)

    api.list.mockImplementation(twoPages)
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    await waitFor(() => expect(rowTitle('第二页事项')).toBeTruthy())
  })
})

describe('清单最上面的收集箱', () => {
  const INBOX = matter(9, 'Inbox', { builtin: 'inbox' })
  const inboxRow = (): HTMLElement | null => document.querySelector('[data-matter-inbox]')
  const withInbox = async (options: MatterListOptions = {}): Promise<unknown> => ({
    ...((await twoPages(options)) as object),
    inbox: { matter: INBOX, open_item_count: 4 }
  })

  test('筛选、分组、搜索都不影响它；它也不算进事项的数量', async () => {
    api.list.mockImplementation(withInbox)
    renderWorkspace()
    await waitFor(() => expect(rowTitle('第一页事项')).toBeTruthy())
    expect(inboxRow()?.textContent).toContain('4')
    expect(screen.getByText(/已加载最近更新的 1 个事项/)).toBeTruthy()

    const store = useMatterWorkspace.getState()
    act(() => store.setQuery({ ...store.query, priorities: ['p3'], group: 'tag' }))
    await waitFor(() => expect(rowTitle('第一页事项')).toBeNull())
    expect(inboxRow()).toBeTruthy()

    act(() => store.setQuery({ ...store.query, scope: 'archived' }))
    fireEvent.change(screen.getByPlaceholderText(/里搜索…$/), { target: { value: '不存在' } })
    expect(inboxRow()?.textContent).toContain('收集箱')
    expect(document.querySelectorAll('[data-matter-inbox]')).toHaveLength(1)
  })

  test('点开它：详情是收集箱，换筛选不会把它收走，也不说它被挡住', async () => {
    api.list.mockImplementation(withInbox)
    renderWorkspace()
    await waitFor(() => expect(rowTitle('第一页事项')).toBeTruthy())
    fireEvent.click(inboxRow()!.querySelector('button')!)
    const shown = (): string | null =>
      screen.getByTestId('matter-detail').getAttribute('data-matter-id')
    expect(shown()).toBe(INBOX.public_id)

    const store = useMatterWorkspace.getState()
    act(() => store.setQuery({ ...store.query, scope: 'archived', priorities: ['p0'] }))
    await waitFor(() => expect(rowTitle('第一页事项')).toBeNull())
    expect(shown()).toBe(INBOX.public_id)
    expect(screen.queryByText('正在查看的事项不在当前筛选结果里')).toBeNull()
  })
})

describe('筛选覆盖没加载的事项', () => {
  test('有筛选时自动取完剩下的页，第二页里符合的也筛得出来', async () => {
    const store = useMatterWorkspace.getState()
    store.setQuery({ ...store.query, priorities: ['p1'] })
    renderWorkspace()
    await waitFor(() => expect(rowTitle('第二页事项')).toBeTruthy())
    expect(rowTitle('第一页事项')).toBeTruthy()
    expect(screen.queryByText(/已加载最近更新的/)).toBeNull()
  })
})

describe('搜索覆盖没加载的事项', () => {
  test('服务端命中会列出来；点开后清空搜索，详情不会被收走', async () => {
    renderWorkspace()
    await waitFor(() => expect(rowTitle('第一页事项')).toBeTruthy())
    typeSearch('合同')
    // 服务端回来之前不说「没有匹配」。
    expect(screen.queryByText('没有匹配「合同」的事项')).toBeNull()
    await waitFor(() => expect(rowTitle('第二页事项')).toBeTruthy())
    expect(rowTitle('第一页事项')).toBeNull()

    fireEvent.click(rowTitle('第二页事项') as HTMLElement)
    typeSearch('')
    await waitFor(() => expect(rowTitle('第一页事项')).toBeTruthy())
    expect(screen.getByTestId('matter-detail').getAttribute('data-matter-id')).toBe('MAT-0002')
  })

  test('服务端也没有命中，才说没有匹配', async () => {
    renderWorkspace()
    await waitFor(() => expect(rowTitle('第一页事项')).toBeTruthy())
    typeSearch('不存在')
    expect(await screen.findByText('没有匹配「不存在」的事项')).toBeTruthy()
  })

  test('检索失败不说「没有匹配」，给重新加载', async () => {
    renderWorkspace()
    await waitFor(() => expect(rowTitle('第一页事项')).toBeTruthy())
    api.list.mockRejectedValue(new Error('down'))
    typeSearch('合同')
    expect(await screen.findByText('搜索没有完成')).toBeTruthy()
    expect(screen.queryByText('没有匹配「合同」的事项')).toBeNull()
  })
})

describe('从链接打开不在清单里的事项', () => {
  test('已归档：切到「已归档」并打开详情，归档清单里没有它也不收走', async () => {
    api.get.mockResolvedValue({ matter: ARCHIVED, items: [], progress: [], timeline: [] })
    useMatterNavigation.getState().open(ARCHIVED.public_id)
    renderWorkspace()

    const detail = await screen.findByTestId('matter-detail')
    expect(detail.getAttribute('data-matter-id')).toBe(ARCHIVED.public_id)
    expect(useMatterWorkspace.getState().query.scope).toBe('archived')
    expect(useMatterNavigation.getState().targetPublicId).toBeNull()
    await screen.findByText('「已归档」里没有事项')
    expect(screen.getByTestId('matter-detail')).toBeTruthy()

    // 换筛选后它就是普通选中，不在可见集里照旧收起。
    act(() => useMatterWorkspace.getState().applyQuickFilter('due'))
    await waitFor(() => expect(screen.queryByTestId('matter-detail')).toBeNull())
  })

  test('已永久删除：说找不到，目标清掉，冷启动照常选中第一条', async () => {
    api.get.mockRejectedValue(
      Object.assign(new Error('missing'), { code: 'E_MATTER_NOT_FOUND', httpStatus: 404 })
    )
    useMatterNavigation.getState().open('MAT-9999')
    renderWorkspace()

    await waitFor(() =>
      expect(useToastStore.getState().items.map((toast) => toast.title)).toEqual(['找不到这个事项'])
    )
    expect(useMatterNavigation.getState().targetPublicId).toBeNull()
    await waitFor(() => expect(useMatterWorkspace.getState().selectedId).toBe(FIRST.public_id))
  })

  test('连不上后台：说没能打开，不说它被删了', async () => {
    api.get.mockRejectedValue(Object.assign(new Error('down'), { code: 'E_NETWORK' }))
    useMatterNavigation.getState().open('MAT-0002')
    renderWorkspace()
    await waitFor(() =>
      expect(useToastStore.getState().items.map((toast) => toast.title)).toEqual([
        '没能打开这个事项'
      ])
    )
  })
})

describe('进入事项页之前留下的状态', () => {
  test('先在速览里点开一个已归档事项，首次进入事项页不换成第一条', async () => {
    useMatterWorkspace.getState().revealMatter(ARCHIVED)
    renderWorkspace()
    await screen.findByText('「已归档」里没有事项')
    expect(screen.getByTestId('matter-detail').getAttribute('data-matter-id')).toBe(
      ARCHIVED.public_id
    )
  })

  test('速览请求的新建弹窗会打开；离开事项页后不再留着', async () => {
    useMatterWorkspace.getState().setDialog('create')
    renderWorkspace()
    expect(await screen.findByTestId('matter-create-dialog')).toBeTruthy()

    cleanup()
    renderWorkspace()
    await waitFor(() => expect(rowTitle('第一页事项')).toBeTruthy())
    expect(screen.queryByTestId('matter-create-dialog')).toBeNull()
  })
})

describe('一件活跃的事项都没有', () => {
  test('一个事项都没有：说明事项是什么并给新建的入口', async () => {
    api.list.mockResolvedValue({ items: [], next_cursor: null, total: 0 })
    renderWorkspace()
    // 清单里一句，详情区是说明和按钮。
    expect(await screen.findAllByText('还没有事项')).toHaveLength(2)
    fireEvent.click(screen.getAllByRole('button', { name: '新建事项' }).at(-1)!)
    expect(screen.getByTestId('matter-create-dialog')).toBeTruthy()
  })

  test('事项都归档了：不当成第一次用，给出查看已归档的入口', async () => {
    api.list.mockImplementation(async (options: MatterListOptions = {}) => {
      const items = options.view === 'archived' && options.q === undefined ? [ARCHIVED] : []
      return { items, next_cursor: null, total: items.length }
    })
    renderWorkspace()
    expect(await screen.findAllByText('没有进行中的事项')).toHaveLength(2)
    expect(screen.queryByText('还没有事项')).toBeNull()
    // 搜索框里留着的词不能把归档清单也筛空。
    typeSearch('不存在')
    fireEvent.click(screen.getByRole('button', { name: '查看已归档' }))
    await waitFor(() => expect(rowTitle(ARCHIVED.title)).toBeTruthy())
    expect(useMatterWorkspace.getState().query.scope).toBe('archived')
  })
})

describe('有筛选时自动取剩下的页', () => {
  test('自动加载失败：停下来，说明是出错了、计数只覆盖已加载的，给「重新加载」', async () => {
    api.list.mockImplementation(async (options: MatterListOptions = {}) => {
      if (options.cursor === 'c1') throw new Error('down')
      return twoPages(options)
    })
    const store = useMatterWorkspace.getState()
    store.setQuery({ ...store.query, priorities: ['p1'] })
    renderWorkspace()
    expect(
      await screen.findByText(/没能加载剩余的事项，计数和筛选只覆盖已加载的 1 个/)
    ).toBeTruthy()
    expect(api.list.mock.calls.filter(([options]) => options?.cursor === 'c1')).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: '重新加载' }).length).toBeGreaterThan(0)
  })
})

describe('「此刻」会走时', () => {
  test('跨过午夜，今天到期的事项改归「逾期」', async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 9, 23, 59, 30), shouldAdvanceTime: true })
    const due = matter(1, '今天到期', { due_at: new Date(2026, 11, 9, 12).getTime() })
    api.list.mockResolvedValue({ items: [due], next_cursor: null, total: 1 })
    useMatterWorkspace.setState((prev) => ({ query: { ...prev.query, group: 'due' } }))
    renderWorkspace()
    await waitFor(() => expect(rowTitle('今天到期')).toBeTruthy())
    expect(screen.queryByText('昨天到期')).toBeNull()

    await act(() => vi.advanceTimersByTimeAsync(61_000))
    expect(screen.getByText('昨天到期')).toBeTruthy()
  })
})
