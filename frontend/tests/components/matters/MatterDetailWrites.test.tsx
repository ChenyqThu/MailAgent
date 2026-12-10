// @vitest-environment happy-dom
//
// 事项详情的加载失败、点一下就生效的写入（先改界面、失败回滚、连续操作不自撞版本），
// 以及删除和清除之后的撤销。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import type { Matter, MatterItem, MatterUpdateSummary } from '@shared/api/types/matter'
import { refreshMatter } from '@shared/components/matters/matterMutation'
import i18n from '@shared/i18n'
import { __resetToastStore, undoLatestToast, useToastStore } from '@shared/state/toast'

const { mattersApi, applyUndo, pending } = vi.hoisted(() => ({
  mattersApi: {
    get: vi.fn(),
    patch: vi.fn(),
    archive: vi.fn(),
    patchItem: vi.fn(),
    deleteItem: vi.fn(),
    listUpdates: vi.fn(async () => ({ items: [] })),
    getUpdate: vi.fn(),
    listResources: vi.fn(async () => []),
    listStakeholders: vi.fn(async () => [])
  },
  applyUndo: vi.fn(),
  pending: { updates: [] as unknown[] }
}))

vi.mock('@shared/components/matters/hooks', () => ({
  useMatterChatApi: () => ({ contextSnapshot: vi.fn(), applyUndo }),
  useMattersApi: () => mattersApi,
  useMatterFlags: () => ({ mattersEnabled: true, matterAgentEnabled: pending.updates.length > 0 }),
  useMatterRuns: () => ({ data: undefined, isLoading: false }),
  useMatterPendingUpdates: () => ({ data: pending.updates, isLoading: false }),
  useStartMatterRun: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useMatterAgentProfiles: () => ({ data: [], isLoading: false }),
  useMatterItemDispatches: () => ({ data: [], isLoading: false }),
  useItemDispatchAction: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useMatterAttention: () => ({ data: undefined, isLoading: false })
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ chat: { listAllSessions: vi.fn(async () => []) } })
}))

const { MatterDetail } = await import('@shared/components/matters/MatterDetail')

await i18n.changeLanguage('zh-CN')

interface Server {
  matter: Matter
  items: MatterItem[]
}
let server: Server
const toasts = (): ReturnType<typeof useToastStore.getState>['items'] =>
  useToastStore.getState().items
const codeError = (code: string): Error => Object.assign(new Error('backend text'), { code })

/** 一次先不返回的写入：`land` 让它成功并推进服务端，`fail` 让它失败。 */
interface Held {
  version: number
  land(): void
  fail(error: Error): void
}
let held: Held[] = []
const hold = (expectedVersion: number, apply: () => void): Promise<unknown> =>
  new Promise((resolve, reject) => {
    held.push({
      version: expectedVersion,
      land: () => {
        apply()
        server.matter = { ...server.matter, version: server.matter.version + 1 }
        resolve({ matter: server.matter, undo: null })
      },
      fail: reject
    })
  })

const descriptor = (input: object): object => ({
  tool: 'matter_update',
  label: '撤销',
  input: { public_id: 'MAT-0042', operation: 'patch', expected_version: 4, ...input }
})

beforeEach(() => {
  vi.clearAllMocks()
  __resetToastStore()
  held = []
  pending.updates = []
  server = { matter: matter(), items: [] }
  mattersApi.get.mockImplementation(async () => ({ ...server, timeline: [] }))
  mattersApi.listResources.mockResolvedValue([])
  mattersApi.listStakeholders.mockResolvedValue([])
  applyUndo.mockResolvedValue({})
})
afterEach(cleanup)

describe('详情读取失败', () => {
  test('说清没能打开，可以重新加载，也可以回到清单', async () => {
    mattersApi.get.mockRejectedValue(codeError('E_INTERNAL'))
    const { onBack } = renderDetail()
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('这个事项没能打开')
    expect(alert.textContent).not.toContain('backend text')
    expect(screen.queryByTestId('matter-detail-skeleton')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '返回事项清单' }))
    expect(onBack).toHaveBeenCalledTimes(1)

    mattersApi.get.mockImplementation(async () => ({ ...server, timeline: [] }))
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.reload') }))
    expect(await screen.findByText('Vendor launch')).toBeTruthy()
  })

  test('切到一条读不出来的事项：不停在压暗的上一条', async () => {
    const view = renderDetail()
    await screen.findByText('Vendor launch')
    mattersApi.get.mockRejectedValue(codeError('E_INTERNAL'))
    view.show('MAT-0043')
    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.queryByText('Vendor launch')).toBeNull()
    expect(document.querySelector('[aria-busy="true"]')).toBeNull()
  })
})

describe('点一下就生效的写入', () => {
  const statusButton = (): HTMLElement => screen.getByRole('button', { name: '事项状态' })
  const toggle = (title: string): HTMLElement =>
    screen
      .getAllByRole('button', { name: title })
      .find((button) => button.hasAttribute('aria-pressed'))!
  const pickStatus = async (label: string): Promise<void> => {
    fireEvent.click(statusButton())
    const dialog = await screen.findByRole('dialog', { name: '更改业务状态' })
    fireEvent.click(
      [...dialog.querySelectorAll('button')].find((button) => button.textContent?.includes(label))!
    )
  }

  beforeEach(() => {
    mattersApi.patch.mockImplementation((_id: string, input: object, options) =>
      hold(options.expectedVersion, () => {
        server.matter = { ...server.matter, ...input }
      })
    )
    mattersApi.patchItem.mockImplementation((_id: string, itemId: number, input: object, options) =>
      hold(options.expectedVersion, () => {
        server.items = server.items.map((row) => (row.id === itemId ? { ...row, ...input } : row))
      })
    )
  })

  test('改状态：返回之前界面就变了；失败回滚并说清后果', async () => {
    renderDetail()
    await screen.findByText('Vendor launch')
    await pickStatus('受阻')
    await waitFor(() => expect(statusButton().textContent).toContain('受阻'))
    expect(held).toHaveLength(1)

    act(() => held[0]!.fail(codeError('E_VERSION_CONFLICT')))
    await waitFor(() => expect(statusButton().textContent).toContain('进行中'))
    expect(toasts().map((item) => [item.title, item.detail])).toEqual([
      ['事项更新失败', i18n.t('matters.toast.conflict')]
    ])
  })

  test('连着勾两条再改状态：逐个写入、版本接着走，中途的重拉不让后面的闪回', async () => {
    server.items = [item({ id: 7 }), item({ id: 8, title: '整理报价' })]
    const { client } = renderDetail()
    await screen.findByText('推进联调')
    fireEvent.click(toggle('推进联调'))
    fireEvent.click(toggle('整理报价'))
    await pickStatus('受阻')
    const shown = (): unknown[] => [
      toggle('推进联调').getAttribute('aria-pressed'),
      toggle('整理报价').getAttribute('aria-pressed'),
      statusButton().textContent?.includes('受阻')
    ]
    await waitFor(() => expect(shown()).toEqual(['true', 'true', true]))
    expect(held.map((write) => write.version)).toEqual([3])

    act(() => held[0]!.land())
    await waitFor(() => expect(held).toHaveLength(2))
    // 服务端推送的变更通知也会触发重拉，这时后两次写入还没落库。
    await act(async () => {
      await refreshMatter(client, 'MAT-0042')
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    expect(shown()).toEqual(['true', 'true', true])

    act(() => held[1]!.land())
    await waitFor(() => expect(held).toHaveLength(3))
    act(() => held[2]!.land())
    await waitFor(() => expect(client.isMutating()).toBe(0))
    expect(held.map((write) => write.version)).toEqual([3, 4, 5])
    expect(shown()).toEqual(['true', 'true', true])
    expect(toasts()).toEqual([])
    // 队列清空后补上推迟的那次重拉。
    await waitFor(() =>
      expect(client.getQueryState(['matters', 'detail', 'MAT-0042'])?.fetchStatus).toBe('idle')
    )
    expect(mattersApi.get.mock.calls.length).toBeGreaterThan(1)
  })

  test('中间夹了别人的修改：后一次写入按用户看到的版本发，由服务端判冲突', async () => {
    server.items = [item({ id: 7 })]
    renderDetail()
    await screen.findByText('推进联调')
    fireEvent.click(toggle('推进联调'))
    await waitFor(() => expect(held).toHaveLength(1))
    await pickStatus('受阻')
    server.matter = { ...server.matter, version: 4 }
    act(() => held[0]!.land())
    await waitFor(() => expect(held).toHaveLength(2))
    expect(held[1]!.version).toBe(3)
  })

  test('标签没有保存：回滚，并说清是标签', async () => {
    server.matter = matter({ tags: ['法务'] })
    renderDetail()
    await screen.findByText('Vendor launch')
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('matters.actions.removeTag', { tag: '法务' }) })
    )
    await waitFor(() => expect(screen.queryByText('法务')).toBeNull())
    act(() => held[0]!.fail(codeError('E_INTERNAL')))
    await waitFor(() => expect(screen.getByText('法务')).toBeTruthy())
    expect(toasts().map((toast) => toast.title)).toEqual(['标签没有保存'])
  })

  test('正在勾选的只锁自己那一行', async () => {
    server.items = [item({ id: 7 }), item({ id: 8, title: '整理报价' })]
    renderDetail()
    await screen.findByText('推进联调')
    fireEvent.click(toggle('推进联调'))
    await waitFor(() => expect(held).toHaveLength(1))
    const disabled = screen
      .getAllByRole<HTMLButtonElement>('button', { name: '删除条目' })
      .map((button) => button.disabled)
    expect(disabled).toEqual([true, false])
  })
})

describe('删除和清除之后可以撤销', () => {
  test('删除条目', async () => {
    server.items = [item({ id: 7 })]
    const undo = {
      tool: 'matter_item_mutate',
      label: '恢复',
      input: { public_id: 'MAT-0042', operation: 'restore', item_id: 7, expected_version: 4 }
    }
    mattersApi.deleteItem.mockResolvedValue({ matter: matter({ version: 4 }), undo })
    renderDetail()
    await screen.findByText('推进联调')
    fireEvent.click(screen.getByRole('button', { name: '删除条目' }))
    await waitFor(() =>
      expect(toasts().map((toast) => toast.title)).toEqual(['已删除条目「推进联调」'])
    )
    undoLatestToast()
    await waitFor(() => expect(applyUndo).toHaveBeenCalledWith(undo, { reason: '撤销' }))
  })

  test('删除完成标志；勾选完成标志不出撤销提示', async () => {
    server.matter = matter({ goal_checks: [{ t: '合同已签', done: false }] })
    const undo = descriptor({ changes: { goal_checks: [{ t: '合同已签', done: false }] } })
    mattersApi.patch.mockResolvedValue({ matter: matter({ version: 4 }), undo })
    renderDetail()
    fireEvent.click(await screen.findByText('合同已签'))
    await waitFor(() => expect(mattersApi.patch).toHaveBeenCalledTimes(1))
    expect(toasts()).toEqual([])

    const row = screen.getByText('合同已签').closest('li')!
    await waitFor(() =>
      expect(
        row.querySelector<HTMLButtonElement>(`[aria-label="${i18n.t('matters.actions.trash')}"]`)!
          .disabled
      ).toBe(false)
    )
    fireEvent.click(row.querySelector(`[aria-label="${i18n.t('matters.actions.trash')}"]`)!)
    await waitFor(() => expect(toasts().map((toast) => toast.title)).toEqual(['已删除完成标志']))
  })

  test('清除等待原因和截止时间', async () => {
    server.matter = matter({ waiting_context: { note: '等法务' }, due_at: 1_900_000_000_000 })
    mattersApi.patch.mockImplementation(async (_id: string, input: object) => ({
      matter: matter({ version: 4 }),
      undo: descriptor({ changes: input })
    }))
    renderDetail()
    await screen.findByText('Vendor launch')
    fireEvent.click(screen.getByRole('button', { name: '清除等待原因' }))
    await waitFor(() => expect(toasts().map((toast) => toast.title)).toEqual(['已清除等待原因']))
    expect(toasts()[0]!.action?.kind).toBe('undo')
    fireEvent.click(screen.getByRole('button', { name: '未设截止时间' }))
    await waitFor(() =>
      expect(toasts().some((toast) => toast.title === '已清除截止时间')).toBe(true)
    )
  })
})

describe('归档', () => {
  test('写入成功就通知事项页，不等刷新；撤销之后再通知一次', async () => {
    const undo = {
      tool: 'matter_update',
      label: '恢复',
      input: { public_id: 'MAT-0042', operation: 'reopen', expected_version: 4 }
    }
    mattersApi.archive.mockResolvedValue({ matter: matter({ version: 4 }), undo })
    const { onLeave, onUndone } = renderDetail()
    await screen.findByText('Vendor launch')
    let finishRefresh = (): void => {}
    mattersApi.get.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRefresh = () => resolve({ ...server, timeline: [] })
        })
    )
    fireEvent.click(screen.getByRole('button', { name: i18n.t('matters.detail.more') }))
    fireEvent.click(await screen.findByText(i18n.t('matters.actions.archive')))
    await waitFor(() => expect(onLeave).toHaveBeenCalledWith('MAT-0042'))
    act(() => finishRefresh())
    await waitFor(() => expect(toasts()).toHaveLength(1))
    expect(onUndone).not.toHaveBeenCalled()
    undoLatestToast()
    await waitFor(() => expect(onUndone).toHaveBeenCalledWith('MAT-0042'))
  })
})

describe('查看提案', () => {
  const buttons = (): HTMLButtonElement[] => [
    screen.getByRole<HTMLButtonElement>('button', { name: i18n.t('matters.runs.review') }),
    screen.getByRole<HTMLButtonElement>('button', {
      name: i18n.t('matters.state.pendingProposals', { count: 1 })
    })
  ]

  test('读取中两个入口都显示进行中；没打开就说明，再点会重新请求', async () => {
    pending.updates = [
      { id: 11, change_count: 2, created_at: 1, agent_run_id: 5, summary: null }
    ] satisfies Partial<MatterUpdateSummary>[]
    let failOpen: (error: Error) => void = () => {}
    mattersApi.getUpdate.mockImplementation(
      () => new Promise((_resolve, reject) => (failOpen = reject))
    )
    renderDetail()
    await screen.findByText('Vendor launch')
    fireEvent.click(buttons()[0]!)
    await waitFor(() => expect(buttons().map((button) => button.disabled)).toEqual([true, true]))

    act(() => failOpen(codeError('E_CHILD_NOT_FOUND')))
    await waitFor(() =>
      expect(toasts().map((toast) => [toast.title, toast.detail])).toEqual([
        ['提案没能打开', i18n.t('matters.errors.childNotFound')]
      ])
    )
    await waitFor(() => expect(buttons().map((button) => button.disabled)).toEqual([false, false]))
    fireEvent.click(buttons()[1]!)
    await waitFor(() => expect(mattersApi.getUpdate).toHaveBeenCalledTimes(2))
  })

  test('提案还没打开就切到别的事项：不拿上一条的提案去请求，也不弹失败提示', async () => {
    pending.updates = [
      { id: 11, change_count: 2, created_at: 1, agent_run_id: 5, summary: null }
    ] satisfies Partial<MatterUpdateSummary>[]
    mattersApi.getUpdate.mockImplementation((matterId: string) =>
      matterId === 'MAT-0042'
        ? new Promise(() => {})
        : Promise.reject(codeError('E_CHILD_NOT_FOUND'))
    )
    const { client, show } = renderDetail()
    await screen.findByText('Vendor launch')
    fireEvent.click(buttons()[0]!)
    await waitFor(() => expect(mattersApi.getUpdate).toHaveBeenCalledTimes(1))

    server.matter = matter({ id: 43, public_id: 'MAT-0043', title: 'Next one' })
    show('MAT-0043')
    await screen.findByText('Next one')
    await waitFor(() =>
      expect(client.isFetching({ queryKey: ['matters', 'detail', 'MAT-0043'] })).toBe(0)
    )
    expect(mattersApi.getUpdate).toHaveBeenCalledTimes(1)
    expect(toasts()).toEqual([])
  })
})

function renderDetail(): {
  client: QueryClient
  onBack: ReturnType<typeof vi.fn>
  onLeave: ReturnType<typeof vi.fn>
  onUndone: ReturnType<typeof vi.fn>
  show(matterId: string): void
} {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  const onBack = vi.fn()
  const onLeave = vi.fn()
  const onUndone = vi.fn()
  const tree = (matterId: string): React.ReactElement => (
    <QueryClientProvider client={client}>
      <MatterDetail
        matterId={matterId}
        onBack={onBack}
        onRemoved={vi.fn()}
        onLifecycleLeave={onLeave}
        onLifecycleUndone={onUndone}
      />
    </QueryClientProvider>
  )
  const view = render(tree('MAT-0042'))
  return { client, onBack, onLeave, onUndone, show: (matterId) => view.rerender(tree(matterId)) }
}

function item(overrides: Partial<MatterItem> = {}): MatterItem {
  return {
    id: 7,
    matter_id: 42,
    kind: 'action',
    title: '推进联调',
    description: null,
    position: 0,
    status: 'open',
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

function matter(overrides: Partial<Matter> = {}): Matter {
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
    updated_at: 1,
    ...overrides
  }
}
