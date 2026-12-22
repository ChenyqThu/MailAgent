// @vitest-environment happy-dom
//
// 任务行（标题 / 谁在做 / 到期）和展开后的编辑（改标题 / 删除）
// + G-08 等待条（展示 / 就地编辑 / 清除）。写路径必须是用户直接操作（patchItem /
// deleteItem / patch，带乐观锁），不是 Agent 提案。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import type { Matter, MatterItem, MatterStakeholder } from '@shared/api/types/matter'
import { resetMatterWorkspace } from '@shared/components/matters/matterWorkspaceStore'
import i18n from '@shared/i18n'

const { mattersApi } = vi.hoisted(() => ({
  mattersApi: {
    get: vi.fn(),
    patch: vi.fn(),
    patchItem: vi.fn(),
    deleteItem: vi.fn(),
    listUpdates: vi.fn(async () => ({ items: [] })),
    getUpdate: vi.fn(),
    listResources: vi.fn(async () => []),
    listStakeholders: vi.fn(async () => [] as MatterStakeholder[])
  }
}))

vi.mock('@shared/components/matters/hooks', () => ({
  // G-33 —— `useMatterUndoToast` 经这条通道执行撤销；本用例不点撤销，给个哑实现即可。
  useMatterChatApi: () => ({ contextSnapshot: vi.fn(), applyUndo: vi.fn() }),
  useMattersApi: () => mattersApi,
  useMatterFlags: () => ({ mattersEnabled: true, matterAgentEnabled: false }),
  useMatterRuns: () => ({ data: undefined, isLoading: false }),
  useMatterPendingUpdates: () => ({ data: undefined, isLoading: false }),
  useStartMatterRun: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useMatterAgentProfiles: () => ({ data: [], isLoading: false }),
  // L4 批次3：行动项执行契约的取数口（详情页整块挂 matterAgentEnabled）。
  useMatterItemDispatches: () => ({ data: [], isLoading: false }),
  useItemDispatchAction: () => ({ mutateAsync: vi.fn(), isPending: false })
}))
vi.mock('@shared/state/toast', () => ({
  useToastStore: { getState: () => ({ push: vi.fn(), dismiss: vi.fn() }) },
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastInfo: vi.fn()
}))

const { MatterDetail } = await import('@shared/components/matters/MatterDetail')

await i18n.changeLanguage('zh-CN')

beforeEach(() => {
  vi.clearAllMocks()
  resetMatterWorkspace()
  mattersApi.patch.mockResolvedValue({ matter: matter() })
  mattersApi.patchItem.mockResolvedValue({ matter: matter() })
  mattersApi.deleteItem.mockResolvedValue({ matter: matter() })
  mattersApi.listResources.mockResolvedValue([])
  mattersApi.listStakeholders.mockResolvedValue([])
})

afterEach(cleanup)

describe('任务行和展开后的编辑', () => {
  test('收起的一行只写标题、谁在做和 7 天内的到期；更远的到期展开才看得到', async () => {
    mattersApi.listStakeholders.mockResolvedValue([stakeholder({ is_waiting_on: false })])
    renderDetail({
      items: [
        item({
          id: 7,
          waiting_on_stakeholder_id: 31,
          due_at: Date.now() + 40 * 86_400_000
        }),
        item({ id: 8, title: '整理报价', due_at: Date.now() + 2 * 86_400_000 + 60_000 })
      ]
    })

    await screen.findByText('推进联调')
    const row = (id: number): HTMLElement => document.querySelector(`[data-item="${id}"]`)!
    await waitFor(() => expect(within(row(7)).getByText(/谭工/)).toBeTruthy())
    expect(row(7).textContent).not.toMatch(/天后|截止/)
    expect(row(8).textContent).toMatch(/2\s*天后|后天/)

    openTask('推进联调')
    expect(within(row(7)).getByText(/^截止/)).toBeTruthy()
  })

  test('行内改标题走 patchItem（用户直接操作 + 乐观锁）', async () => {
    renderDetail({ items: [item({ id: 7 })] })
    await screen.findByText('推进联调')

    openTask('推进联调')
    fireEvent.click(screen.getByRole('button', { name: '编辑标题' }))
    const input = screen.getByRole('textbox', { name: '编辑标题' })
    fireEvent.change(input, { target: { value: '推进二期联调' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() =>
      expect(mattersApi.patchItem).toHaveBeenCalledWith(
        'MAT-0042',
        7,
        { title: '推进二期联调' },
        { expectedVersion: 3 }
      )
    )
  })

  test('action 条目的勾选钮是带可及名的 aria-pressed 切换钮，点它写 done + completed_at', async () => {
    renderDetail({ items: [item({ id: 7, status: 'open' })] })
    await screen.findByText('推进联调')

    fireEvent.click(screen.getByRole('button', { name: '做完：推进联调', pressed: false }))
    await waitFor(() =>
      expect(mattersApi.patchItem).toHaveBeenCalledWith(
        'MAT-0042',
        7,
        { status: 'done', completed_at: expect.any(Number) },
        { expectedVersion: 3 }
      )
    )
  })

  test('记录归到进展里，阻塞和待解问题在任务里带文字标记、没有勾选框', async () => {
    renderDetail({
      items: [
        item({ id: 8, kind: 'note', title: '会议纪要' }),
        item({ id: 9, kind: 'blocker', title: '等排期' }),
        item({ id: 10, kind: 'question', title: '谁来验收' })
      ]
    })
    await screen.findByText('会议纪要')

    const tasks = screen.getByRole('region', { name: '任务' })
    expect(within(tasks).queryByText('会议纪要')).toBeNull()
    expect(
      within(screen.getByRole('region', { name: '最近的进展' })).getByText('会议纪要')
    ).toBeTruthy()
    expect(within(tasks).getByRole('button', { name: /^阻塞\s*等排期$/ })).toBeTruthy()
    expect(within(tasks).getByRole('button', { name: /^待解问题\s*谁来验收$/ })).toBeTruthy()
    expect(within(tasks).queryByRole('button', { name: /^做完/ })).toBeNull()
  })

  test('删除条目走 deleteItem（软删，后端留恢复通道）', async () => {
    renderDetail({ items: [item({ id: 7 })] })
    await screen.findByText('推进联调')

    openTask('推进联调')
    fireEvent.click(screen.getByRole('button', { name: '删除条目' }))
    await waitFor(() =>
      expect(mattersApi.deleteItem).toHaveBeenCalledWith('MAT-0042', 7, { expectedVersion: 3 })
    )
  })
})

describe('G-08 — 等待条', () => {
  test('waiting_context 与等待中干系人合成一处', async () => {
    mattersApi.listStakeholders.mockResolvedValue([stakeholder()])
    renderDetail({ matterOverrides: { waiting_context: { note: '等法务意见' } } })

    const waiting = (await screen.findByText(/谭工 · 等法务意见/)).closest('button')!
    expect(waiting.textContent).toMatch(/^在等/)
  })

  test('就地编辑保存为 {note} dict；清除写 null（DIRECT_PATCH_FIELDS 通道）', async () => {
    renderDetail({ matterOverrides: { waiting_context: { note: '等报价' } } })
    // 等待条的说明在悬停提示里，按钮的名字就是等待原因本身。
    const bar = (await screen.findByText(/等报价/)).closest('button')!

    fireEvent.click(bar)
    const input = screen.getByRole('textbox', { name: '编辑等待原因' })
    fireEvent.change(input, { target: { value: '等法务意见' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() =>
      expect(mattersApi.patch).toHaveBeenCalledWith(
        'MAT-0042',
        { waiting_context: { note: '等法务意见' } },
        { expectedVersion: 3 }
      )
    )

    mattersApi.patch.mockClear()
    fireEvent.click(screen.getByRole('button', { name: '清除等待原因' }))
    await waitFor(() =>
      expect(mattersApi.patch).toHaveBeenCalledWith(
        'MAT-0042',
        { waiting_context: null },
        { expectedVersion: 3 }
      )
    )
  })

  test('没有等待事实时整条不渲染', async () => {
    renderDetail({})
    await screen.findByRole('heading', { name: 'Vendor launch' })
    expect(screen.queryByRole('button', { name: '清除等待原因' })).toBeNull()
  })
})

describe('编辑中切换事项', () => {
  // 详情不随事项重新挂载（占位数据连续），曾让 A 的草稿留在 B 的页面上：点保存就用
  // B 的 id 和版本号把 A 的文字整段写进 B。
  test('换到 B 显示 B 自己的内容、不会把 A 的草稿写进 B；回到 A 草稿还在且不抢焦点', async () => {
    const a = matter({ title: '事项 A', background: 'A 的背景' })
    const b = matter({
      id: 43,
      public_id: 'MAT-0043',
      title: '事项 B',
      background: 'B 的背景',
      version: 5
    })
    mattersApi.get.mockImplementation(async (id: string) => ({
      matter: id === 'MAT-0043' ? b : a,
      items: [],
      timeline: []
    }))
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    })
    const view = (id: string): React.ReactElement => (
      <QueryClientProvider client={client}>
        <MatterDetail matterId={id} onBack={vi.fn()} onRemoved={vi.fn()} />
      </QueryClientProvider>
    )
    const { rerender } = render(view('MAT-0042'))
    await screen.findByText('事项 A')
    openBrief()
    await screen.findByText('A 的背景')
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.change(screen.getByLabelText('背景'), { target: { value: 'A 的新背景（未保存）' } })

    rerender(view('MAT-0043'))
    expect(await screen.findByText('B 的背景')).toBeTruthy()
    expect(screen.queryByDisplayValue('A 的新背景（未保存）')).toBeNull()
    expect(mattersApi.patch).not.toHaveBeenCalled()

    rerender(view('MAT-0042'))
    const restored = await screen.findByDisplayValue('A 的新背景（未保存）')
    expect(document.activeElement).not.toBe(restored)

    // 取消即清掉暂存：再进来是只读态。
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(await screen.findByText('A 的背景')).toBeTruthy()
  })

  function renderPair(): { show(id: string): void } {
    const a = matter({ title: '事项 A', waiting_context: { note: 'A 在等' } })
    const b = matter({
      id: 43,
      public_id: 'MAT-0043',
      title: '事项 B',
      version: 5,
      waiting_context: { note: 'B 在等' }
    })
    mattersApi.get.mockImplementation(async (id: string) => ({
      matter: id === 'MAT-0043' ? b : a,
      items: [],
      timeline: []
    }))
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
    })
    const view = (id: string): React.ReactElement => (
      <QueryClientProvider client={client}>
        <MatterDetail matterId={id} onBack={vi.fn()} onRemoved={vi.fn()} />
      </QueryClientProvider>
    )
    const { rerender } = render(view('MAT-0042'))
    return { show: (id) => rerender(view(id)) }
  }

  test('改了一半的标题不会写到新事项上；回到原事项草稿还在', async () => {
    const { show } = renderPair()
    fireEvent.click(await screen.findByRole('button', { name: '编辑事项标题' }))
    fireEvent.change(screen.getByRole('textbox', { name: '事项标题' }), {
      target: { value: '事项 A 的新标题' }
    })

    show('MAT-0043')
    expect(await screen.findByRole('heading', { name: '事项 B' })).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: '事项标题' })).toBeNull()
    expect(mattersApi.patch).not.toHaveBeenCalled()

    show('MAT-0042')
    const restored = await screen.findByDisplayValue('事项 A 的新标题')
    expect(document.activeElement).not.toBe(restored)
    fireEvent.keyDown(restored, { key: 'Enter' })
    await waitFor(() =>
      expect(mattersApi.patch).toHaveBeenCalledWith(
        'MAT-0042',
        { title: '事项 A 的新标题' },
        { expectedVersion: 3 }
      )
    )
  })

  test('新事项还没读出来时按 Enter 不写入任何一条', async () => {
    const { show } = renderPair()
    fireEvent.click(await screen.findByRole('button', { name: '编辑事项标题' }))
    const input = screen.getByRole('textbox', { name: '事项标题' })
    fireEvent.change(input, { target: { value: '事项 A 的新标题' } })

    show('MAT-0043')
    fireEvent.keyDown(input, { key: 'Enter' })
    await screen.findByRole('heading', { name: '事项 B' })
    expect(mattersApi.patch).not.toHaveBeenCalled()
  })

  test('等待原因改了一半切走，编辑框不留在新事项上', async () => {
    const { show } = renderPair()
    fireEvent.click((await screen.findByText(/A 在等/)).closest('button')!)
    fireEvent.change(screen.getByRole('textbox', { name: '编辑等待原因' }), {
      target: { value: 'A 的新原因' }
    })

    show('MAT-0043')
    expect(await screen.findByText(/B 在等/)).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: '编辑等待原因' })).toBeNull()
  })
})

/** 点标题展开一条任务 */
function openTask(title: string): void {
  fireEvent.click(screen.getByRole('button', { name: title }))
}

/** 打开「助手该知道什么」：背景和目标在这里改 */
function openBrief(): void {
  fireEvent.click(screen.getByRole('button', { name: '助手该知道什么' }))
}

function renderDetail({
  items = [],
  matterOverrides = {}
}: {
  items?: MatterItem[]
  matterOverrides?: Partial<Matter>
}): ReturnType<typeof render> {
  mattersApi.get.mockResolvedValue({ matter: matter(matterOverrides), items, timeline: [] })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  return render(
    <QueryClientProvider client={client}>
      <MatterDetail matterId="MAT-0042" onBack={vi.fn()} onRemoved={vi.fn()} />
    </QueryClientProvider>
  )
}

function stakeholder(overrides: Partial<MatterStakeholder> = {}): MatterStakeholder {
  return {
    id: 31,
    matter_id: 42,
    person_key: 'pk-31',
    display_name: '谭工',
    email_normalized: 'tan@b.test',
    organization: null,
    role: null,
    relationship: null,
    is_waiting_on: true,
    last_contact_at: null,
    source_resource_id: null,
    contact_id: null,
    deleted_at: null,
    created_at: 1,
    updated_at: 1,
    ...overrides
  }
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
