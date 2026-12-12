// @vitest-environment happy-dom
//
// 隐藏 / 改判 / 标记「我」的撤销：写回的必须是后端返回的旧值，不是前端猜的。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const api = vi.hoisted(() => ({
  list: vi.fn(),
  hide: vi.fn(),
  setKind: vi.fn(),
  setSelf: vi.fn(),
  backfillProgress: vi.fn(),
  agentStatus: vi.fn()
}))
const captured = vi.hoisted(() => ({
  actions: null as null | {
    onSetKind(item: object, kind: string): void
    onToggleSelf(item: object): void
    onToggleHidden(item: object): void
  }
}))

vi.mock('@shared/api/contacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/api/contacts')>()),
  createContactsApi: () => api
}))
vi.mock('@shared/components/contacts/ContactDetail', () => ({
  ContactDetail: (props: { actions: typeof captured.actions }) => {
    captured.actions = props.actions
    return null
  }
}))
vi.mock('@shared/components/contacts/ContactListPane', () => ({
  ContactListPane: (props: {
    rows: ReadonlyArray<{ type: string; item?: { id: number } }>
    total: number
    loading: boolean
    onViewChange(view: string): void
  }) => (
    <div
      data-testid="list"
      data-loading={props.loading}
      onClick={() => props.onViewChange('all')}
    >
      {props.rows.flatMap((row) => (row.item ? [row.item.id] : [])).join(',')} / {props.total}
    </div>
  )
}))
vi.mock('@shared/components/contacts/ContactAgentDrawer', () => ({ ContactAgentDrawer: () => null }))
vi.mock('@shared/components/contacts/MergeContactsDialog', () => ({
  MergeContactsDialog: () => null
}))

import i18n from '@shared/i18n'
import { ContactsWorkspace } from '@shared/components/contacts/ContactsWorkspace'
import { useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const row = (id: number, name: string): object => ({
  id,
  display_name: name,
  primary_email: `${id}@x.com`,
  kind: 'person',
  is_self: false,
  hidden_at: null,
  organization: null,
  mail_count: 1,
  sent_to_count: 0
})
const target = { id: 2, display_name: '李娜', kind: 'person', is_self: false, hidden_at: null }

let people: object[]

let client: QueryClient

async function mount(): Promise<void> {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ContactsWorkspace />
    </QueryClientProvider>
  )
  await waitFor(() => expect(screen.getByTestId('list').textContent).toBe('1,2,3 / 3'))
}
const toast = () => useToastStore.getState().items[0]!
const list = (): string | null => screen.getByTestId('list').textContent

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  useToastStore.setState({ items: [] })
  people = [row(1, '张伟'), row(2, '李娜'), row(3, '王强')]
  api.list.mockImplementation(async () => ({
    items: people,
    total: people.length,
    next_cursor: null
  }))
  api.backfillProgress.mockResolvedValue({ scanned: 1, total: 1, drained: true })
  api.agentStatus.mockResolvedValue({ pending_count: 0 })
})
afterEach(cleanup)

describe('隐藏', () => {
  test('行立刻从列表消失、总数减一；撤销后回到原位', async () => {
    let finish!: () => void
    api.hide.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => {
            people = people.filter((item) => (item as { id: number }).id !== 2)
            resolve({ hidden: true, previous_hidden_at: null })
          }
        })
    )
    await mount()
    captured.actions!.onToggleHidden(target)
    await waitFor(() => expect(list()).toBe('1,3 / 2'))
    finish()
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(toast().title).toBe('已隐藏「李娜」')

    api.hide.mockImplementationOnce(async () => {
      people = [row(1, '张伟'), row(2, '李娜'), row(3, '王强')]
      return { hidden: false, previous_hidden_at: 5 }
    })
    toast().action!.onClick()
    await waitFor(() => expect(api.hide).toHaveBeenLastCalledWith(2, false))
    await waitFor(() => expect(list()).toBe('1,2,3 / 3'))
  })

  test('失败：行回来，只提示失败', async () => {
    api.hide.mockRejectedValueOnce(new Error('x'))
    await mount()
    captured.actions!.onToggleHidden(target)
    await waitFor(() => expect(toast()?.variant).toBe('error'))
    expect(list()).toBe('1,2,3 / 3')
  })

  test('撤销「取消隐藏」写回当初的隐藏时间', async () => {
    api.hide.mockResolvedValue({ hidden: false, previous_hidden_at: 1234 })
    await mount()
    captured.actions!.onToggleHidden({ ...target, hidden_at: 1234 })
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    toast().action!.onClick()
    await waitFor(() => expect(api.hide).toHaveBeenLastCalledWith(2, true, 1234))
  })
})

test('改判：撤销写回原类型和原来的锁定状态（没锁就是 null）', async () => {
  api.setKind.mockResolvedValue({
    kind: 'robot',
    previous_kind: 'person',
    previous_kind_locked_at: null
  })
  await mount()
  captured.actions!.onSetKind(target, 'robot')
  await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
  expect(api.setKind).toHaveBeenCalledWith(2, 'robot')
  expect(toast().title).toBe('已把「李娜」改判为机器人')
  toast().action!.onClick()
  await waitFor(() => expect(api.setKind).toHaveBeenLastCalledWith(2, 'person', null))
})

describe('标记「我」', () => {
  test('顶掉了原来的「我」：说出来，撤销还给原来那位', async () => {
    api.setSelf.mockResolvedValue({ is_self: true, previous_self_id: 9 })
    await mount()
    captured.actions!.onToggleSelf(target)
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(toast().detail).toBe('「我」只能有一个，原先那条的标记已取消')
    toast().action!.onClick()
    await waitFor(() => expect(api.setSelf).toHaveBeenLastCalledWith(9, true))
  })

  test('请求还没返回，档案和列表里就已经是「我」；失败退回', async () => {
    let fail!: (err: Error) => void
    api.setSelf.mockImplementation(() => new Promise((_resolve, reject) => (fail = reject)))
    await mount()
    client.setQueryData(['contacts', 'detail', 2], { ...target, emails: [] })
    captured.actions!.onToggleSelf(target)
    const isSelf = (): unknown =>
      (client.getQueryData(['contacts', 'detail', 2]) as { is_self: boolean }).is_self
    const listed = (): unknown =>
      (
        client.getQueriesData<{ pages: Array<{ items: Array<{ id: number; is_self: boolean }> }> }>(
          { queryKey: ['contacts', 'list', 'paged'] }
        )[0]![1]!.pages[0]!.items.find((item) => item.id === 2) as { is_self: boolean }
      ).is_self
    await waitFor(() => expect(isSelf()).toBe(true))
    expect(listed()).toBe(true)
    fail(new Error('boom'))
    await waitFor(() => expect(isSelf()).toBe(false))
    await waitFor(() => expect(toast().variant).toBe('error'))
  })

  test('原来没有「我」：不说取消过谁，撤销就是取消标记', async () => {
    api.setSelf.mockResolvedValue({ is_self: true, previous_self_id: null })
    await mount()
    captured.actions!.onToggleSelf(target)
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(toast().detail).toBe('会在「全部」视图置顶显示')
    toast().action!.onClick()
    await waitFor(() => expect(api.setSelf).toHaveBeenLastCalledWith(2, false))
  })
})

test('切到另一个视图、新数据还没到时仍算加载中，不拿上一个视图的数据说「没有」', async () => {
  await mount()
  expect(screen.getByTestId('list').dataset.loading).toBe('false')
  api.list.mockReturnValue(new Promise(() => {}))
  fireEvent.click(screen.getByTestId('list'))
  await waitFor(() => expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ view: 'all' })))
  expect(screen.getByTestId('list').dataset.loading).toBe('true')
})
