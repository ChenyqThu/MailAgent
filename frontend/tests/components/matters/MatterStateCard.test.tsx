// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import type { Matter } from '@shared/api/types/matter'
import i18n from '@shared/i18n'

const { mattersApi, matterAgentEnabled } = vi.hoisted(() => ({
  mattersApi: {
    get: vi.fn(),
    patch: vi.fn(),
    listUpdates: vi.fn(async () => ({ items: [] })),
    getUpdate: vi.fn(),
    listResources: vi.fn(async () => []),
    listStakeholders: vi.fn(async () => [])
  },
  matterAgentEnabled: { value: false }
}))

vi.mock('@shared/components/matters/hooks', () => ({
  // G-33 —— `useMatterUndoToast` 经这条通道执行撤销；本用例不点撤销，给个哑实现即可。
  useMatterChatApi: () => ({ contextSnapshot: vi.fn(), applyUndo: vi.fn() }),
  useMattersApi: () => mattersApi,
  useMatterFlags: () => ({
    mattersEnabled: true,
    matterAgentEnabled: matterAgentEnabled.value
  }),
  useMatterRuns: () => ({ data: undefined, isLoading: false }),
  useMatterPendingUpdates: () => ({ data: undefined, isLoading: false }),
  useStartMatterRun: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useMatterAgentProfiles: () => ({ data: [], isLoading: false }),
  // L4 批次3：行动项执行契约的取数口（详情页整块挂 matterAgentEnabled）。
  useMatterItemDispatches: () => ({ data: [], isLoading: false })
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
  matterAgentEnabled.value = false
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: !query.includes('1400'),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false
    }))
  })
  mattersApi.patch.mockResolvedValue({ matter: matter() })
  mattersApi.listResources.mockResolvedValue([])
  mattersApi.listStakeholders.mockResolvedValue([])
})

afterEach(cleanup)

describe('当前状态、完成标志和截止日期', () => {
  test('shows summary provenance and patches direct summary edits', async () => {
    renderDetail({
      current_summary: '等待客户签署合同',
      summary_at: new Date(2026, 7, 9, 10, 30).getTime(),
      summary_by_kind: 'agent'
    })

    fireEvent.click(await screen.findByRole('button', { name: '等待客户签署合同' }))
    // 时间跟界面语言走，不跟操作系统语言走。
    const zhTime = new Date(2026, 7, 9, 10, 30).toLocaleString('zh-CN')
    expect(screen.getByText(/更新于/).textContent).toContain(zhTime)
    expect(screen.getByText('由跟进 Agent 更新')).toBeTruthy()
    expect(screen.queryByText(/跟进 Agent 只能提出提案/)).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '当前状态 编辑' }))
    expect(screen.getByText(/跟进 Agent 只能提出提案/)).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: '当前状态' }), {
      target: { value: '已签署，等待归档' }
    })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() =>
      expect(mattersApi.patch).toHaveBeenCalledWith(
        'MAT-0042',
        { current_summary: '已签署，等待归档' },
        { expectedVersion: 3 }
      )
    )
  })

  test('patches completion criteria add, toggle, and delete without changing status', async () => {
    renderDetail({
      goal_checks: [
        { t: '合同签署', done: false },
        { t: '开票完成', done: true }
      ]
    })

    fireEvent.click(await screen.findByRole('button', { name: '完成标志 1/2' }))

    expect(screen.getByRole('button', { name: '开票完成', pressed: true })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '合同签署', pressed: false }))
    await waitFor(() =>
      expect(mattersApi.patch).toHaveBeenCalledWith(
        'MAT-0042',
        {
          goal_checks: [
            { t: '合同签署', done: true },
            { t: '开票完成', done: true }
          ]
        },
        { expectedVersion: 3 }
      )
    )
    expect(mattersApi.patch).not.toHaveBeenCalledWith(
      'MAT-0042',
      expect.objectContaining({ status: 'done' }),
      expect.anything()
    )

    fireEvent.click(screen.getAllByRole('button', { name: '删除这条完成标志' })[0])
    await waitFor(() =>
      expect(mattersApi.patch).toHaveBeenCalledWith(
        'MAT-0042',
        { goal_checks: [{ t: '开票完成', done: true }] },
        { expectedVersion: 3 }
      )
    )
    // 删除钮是整行切换钮的**兄弟节点**，不是嵌在它里面（嵌套 button 非法，而且点删除
    // 会顺带冒泡触发一次切换）—— 两次点击就该只有两次 patch。
    expect(mattersApi.patch).toHaveBeenCalledTimes(2)
  })

  test('adds a completion criterion from the empty state and only prompts when all are done', async () => {
    renderDetail({ goal_checks: [] })

    fireEvent.click(await screen.findByRole('button', { name: '加完成标志' }))
    fireEvent.change(screen.getByPlaceholderText('例：合同双方已签署'), {
      target: { value: '客户书面确认上线' }
    })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() =>
      expect(mattersApi.patch).toHaveBeenCalledWith(
        'MAT-0042',
        { goal_checks: [{ t: '客户书面确认上线', done: false }] },
        { expectedVersion: 3 }
      )
    )

    cleanup()
    renderDetail({ goal_checks: [{ t: '客户书面确认上线', done: true }] })
    fireEvent.click(await screen.findByRole('button', { name: '完成标志 1/1' }))
    expect(await screen.findByText('完成标志已全部满足，可以把这件事推进到「已完成」')).toBeTruthy()
  })

  // G-10 —— 新鲜度指示 + 「运行一轮跟进」入口（agent flag 关时只留指示）。
  test('summary freshness: >14 天 warn 态；agent flag 开时出现跟进入口', async () => {
    matterAgentEnabled.value = true
    renderDetail({
      current_summary: '等待客户签署合同',
      summary_at: Date.now() - 30 * 86_400_000,
      summary_by_kind: 'agent'
    })

    expect(await screen.findByText(/已 \d+ 天未更新/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '等待客户签署合同' }))
    expect(screen.getByRole('button', { name: '运行一轮跟进' })).toBeTruthy()

    cleanup()
    matterAgentEnabled.value = false
    renderDetail({
      current_summary: '等待客户签署合同',
      summary_at: Date.now() - 2 * 3_600_000,
      summary_by_kind: 'user'
    })
    fireEvent.click(await screen.findByRole('button', { name: '等待客户签署合同' }))
    expect(screen.queryByText(/天未更新/)).toBeNull()
    expect(screen.queryByRole('button', { name: '运行一轮跟进' })).toBeNull()
  })

  // 写入的是本地零点的 epoch 毫秒（服务端 `_require_epoch_ms` 拒秒级）。
  test('patches due_at from the calendar popover and can clear it', async () => {
    renderDetail({ due_at: null })

    await openDue()
    // 「明天」恒在当月网格里（42 格 ≥ 6 天前导 + 31 天，末尾至少还剩 5 格），
    // 于是不必依赖跑测试那天是几号，也不用翻月。
    const today = new Date()
    const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1).getTime()
    fireEvent.click(document.querySelector(`[data-day="${tomorrow}"]`) as HTMLButtonElement)

    await waitFor(() =>
      expect(mattersApi.patch).toHaveBeenCalledWith(
        'MAT-0042',
        { due_at: tomorrow },
        { expectedVersion: 3 }
      )
    )

    cleanup()
    mattersApi.patch.mockClear()
    renderDetail({ due_at: new Date(2026, 7, 31).getTime() })

    expect(await screen.findByText(/^截止/)).toBeTruthy()
    await openDue()
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('matters.datePicker.clear') }))

    await waitFor(() =>
      expect(mattersApi.patch).toHaveBeenCalledWith(
        'MAT-0042',
        { due_at: null },
        { expectedVersion: 3 }
      )
    )
  })
})

async function openDue(): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: '更多' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: /^截止日期/ }))
}

function renderDetail(overrides: Partial<Matter> = {}): ReturnType<typeof render> {
  mattersApi.get.mockResolvedValue({
    matter: matter(overrides),
    items: [],
    timeline: []
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  return render(
    <QueryClientProvider client={client}>
      <MatterDetail matterId="MAT-0042" onBack={vi.fn()} onRemoved={vi.fn()} />
    </QueryClientProvider>
  )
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
