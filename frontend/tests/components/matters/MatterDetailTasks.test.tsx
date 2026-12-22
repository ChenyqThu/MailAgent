// @vitest-environment happy-dom
//
// 事项页上任务这一块的行为：分组、展开和对话标记联动、从别处跳进来、键盘、已完成收起。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import type { Matter, MatterItem } from '@shared/api/types/matter'
import {
  resetMatterWorkspace,
  useMatterWorkspace
} from '@shared/components/matters/matterWorkspaceStore'
import { useMatterShortcuts } from '@shared/components/matters/useMatterShortcuts'
import { __resetShortcutBus } from '@shared/hooks/useShortcut'
import i18n from '@shared/i18n'
import { useAIChatPanel } from '@shared/state/ai-chat-panel'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

const { mattersApi } = vi.hoisted(() => ({
  mattersApi: {
    get: vi.fn(),
    patchItem: vi.fn(),
    createItem: vi.fn(),
    listUpdates: vi.fn(async () => ({ items: [] })),
    getUpdate: vi.fn(),
    listResources: vi.fn(async () => []),
    listStakeholders: vi.fn(async () => [])
  }
}))

vi.mock('@shared/components/matters/hooks', () => ({
  useMatterChatApi: () => ({ contextSnapshot: vi.fn(), applyUndo: vi.fn() }),
  useMattersApi: () => mattersApi,
  useMatterFlags: () => ({ mattersEnabled: true, matterAgentEnabled: false }),
  useMatterRuns: () => ({ data: undefined, isLoading: false }),
  useMatterPendingUpdates: () => ({ data: undefined, isLoading: false }),
  useStartMatterRun: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useMatterAgentProfiles: () => ({ data: [], isLoading: false }),
  useMatterItemDispatches: () => ({ data: [], isLoading: false }),
  useItemDispatchAction: () => ({ mutateAsync: vi.fn(), isPending: false })
}))

const { MatterDetail } = await import('@shared/components/matters/MatterDetail')

await i18n.changeLanguage('zh-CN')

const listNav = vi.fn()
const press = (key: string, target: Element = document.activeElement ?? document.body): void =>
  void fireEvent.keyDown(target, { key })
const row = (id: number): HTMLElement => document.querySelector(`[data-task-row="${id}"]`)!
const expanded = (id: number): boolean => row(id).getAttribute('aria-expanded') === 'true'
const group = (id: string): number[] =>
  [...document.querySelectorAll(`[data-task-group="${id}"] [data-item]`)].map((el) =>
    Number(el.getAttribute('data-item'))
  )

beforeEach(() => {
  vi.clearAllMocks()
  __resetShortcutBus()
  __resetToastStore()
  resetMatterWorkspace()
  useAIChatPanel.setState({ visible: false })
})
afterEach(cleanup)

const TASKS = (): MatterItem[] => [
  item(7, { title: '推进联调', status: 'in_progress' }),
  item(8, { title: '整理报价' }),
  item(9, { title: '等法务', status: 'waiting' }),
  item(10, { title: '开过会', status: 'done', completed_at: 5 })
]

describe('分组', () => {
  test('有内容的组才出现；已完成默认收着，点开才看到', async () => {
    renderDetail()
    await screen.findByText('推进联调')
    expect(
      [...document.querySelectorAll('[data-task-group]')].map((el) =>
        el.getAttribute('data-task-group')
      )
    ).toEqual(['mine', 'next', 'others', 'done'])
    expect([group('mine'), group('next'), group('others')]).toEqual([[7], [8], [9]])
    expect(group('done')).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: /^已完成/ }))
    expect(group('done')).toEqual([10])
  })

  test('没有要你决定的事就没有决定区', async () => {
    renderDetail()
    await screen.findByText('推进联调')
    expect(document.querySelector('[data-matter-decision]')).toBeNull()
  })
})

describe('展开一条任务', () => {
  test('对话的标记跟着走：换一条就换，收起就没有', async () => {
    renderDetail()
    await screen.findByText('推进联调')
    const chatTask = (): number | undefined => useMatterWorkspace.getState().chatTask?.itemId
    fireEvent.click(row(7))
    expect(expanded(7)).toBe(true)
    expect(chatTask()).toBe(7)
    fireEvent.click(row(8))
    expect([expanded(7), expanded(8)]).toEqual([false, true])
    expect(chatTask()).toBe(8)
    fireEvent.click(row(8))
    expect(expanded(8)).toBe(false)
    expect(chatTask()).toBeUndefined()
  })

  test('在别处改了标题：对话里的标记跟着改', async () => {
    const { client } = renderDetail()
    await screen.findByText('推进联调')
    fireEvent.click(row(7))
    serve(TASKS().map((task) => (task.id === 7 ? { ...task, title: '推进二期联调' } : task)))
    await client.invalidateQueries({ queryKey: ['matters', 'detail', 'MAT-0042'] })
    await waitFor(() => expect(useMatterWorkspace.getState().chatTask?.title).toBe('推进二期联调'))
  })
})

describe('从别处跳进来', () => {
  test('跳到一条任务：展开它、焦点落在它上面，并报告已经打开', async () => {
    const onItemOpened = vi.fn()
    renderDetail({ initialItemId: 8, onItemOpened })
    await waitFor(() => expect(expanded(8)).toBe(true))
    await waitFor(() => expect(document.activeElement).toBe(row(8)))
    expect(onItemOpened).toHaveBeenCalledTimes(1)
  })

  test('跳到已完成的任务：那一组打开', async () => {
    renderDetail({ initialItemId: 10 })
    await waitFor(() => expect(group('done')).toEqual([10]))
    expect(expanded(10)).toBe(true)
  })

  test('那条任务已经不在了：说一声，不展开别的', async () => {
    renderDetail({ initialItemId: 99 })
    await waitFor(() =>
      expect(useToastStore.getState().items.map((toast) => toast.title)).toEqual([
        i18n.t('matters.tasks.notFound')
      ])
    )
    expect(document.querySelector('[data-task-row][aria-expanded="true"]')).toBeNull()
  })

  test('跳到一份提案：打开审阅弹窗', async () => {
    mattersApi.getUpdate.mockResolvedValue({
      id: 41,
      matter_id: 42,
      review_status: 'pending',
      summary: '新的概述',
      created_at: 2,
      change_count: 0,
      is_stale: false,
      agent_run_id: 9,
      confidence: null,
      created_by_kind: 'agent',
      from_event_id: 1,
      to_event_id: 4,
      original_proposal: { open_questions: [] },
      reviewed_result: null,
      changes: []
    })
    renderDetail({ initialReviewId: 41 })
    expect(await screen.findByRole('dialog', {}, { timeout: 3000 })).toBeTruthy()
    expect(mattersApi.getUpdate.mock.calls[0]).toContain(41)
  })
})

describe('键盘', () => {
  test('焦点在任务里时 J、K 在任务间移动；不在时仍然换事项', async () => {
    renderDetail()
    await screen.findByText('推进联调')
    press('j', document.body)
    expect(listNav).toHaveBeenCalledWith(1)
    listNav.mockClear()

    row(7).focus()
    press('j')
    expect(document.activeElement).toBe(row(8))
    press('k')
    expect(document.activeElement).toBe(row(7))
    expect(listNav).not.toHaveBeenCalled()
  })

  test('Esc 一次只退一层：先关面板，再收起任务，再把焦点还回去', async () => {
    renderDetail()
    await screen.findByText('推进联调')
    fireEvent.click(row(7))
    fireEvent.click(screen.getByRole('button', { name: i18n.t('matters.page.panels.resources') }))
    expect(screen.getByTestId('matter-side-panel')).toBeTruthy()
    press('Escape')
    expect(screen.queryByTestId('matter-side-panel')).toBeNull()
    expect(expanded(7)).toBe(true)

    row(7).focus()
    press('Escape')
    expect(expanded(7)).toBe(false)
    expect(document.activeElement).toBe(row(7))
    press('Escape')
    expect(document.activeElement).toBe(document.body)
  })
})

describe('右侧面板', () => {
  test('打开面板时任务还在；换一个面板直接换', async () => {
    renderDetail()
    await screen.findByText('推进联调')
    for (const id of ['stakeholders', 'resources', 'progress', 'brief'] as const) {
      const name = i18n.t(`matters.page.panels.${id}`)
      fireEvent.click(screen.getByRole('button', { name: new RegExp(`^${name}`) }))
      expect(
        within(screen.getByTestId('matter-side-panel')).getByRole('heading', { name })
      ).toBeTruthy()
      expect(row(7)).toBeTruthy()
    }
  })
})

/** 事项清单的 J、K 在 MattersWorkspace 里挂；这里挂同一个钩子 */
function ListKeys(): null {
  useMatterShortcuts({ enabled: true, onNavigate: listNav, onCreate: vi.fn(), onSearch: vi.fn() })
  return null
}

function serve(items: MatterItem[]): void {
  mattersApi.get.mockResolvedValue({ matter: matter(), items, timeline: [] })
}

function renderDetail(props: Partial<React.ComponentProps<typeof MatterDetail>> = {}): {
  client: QueryClient
} {
  serve(TASKS())
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  render(
    <QueryClientProvider client={client}>
      <ListKeys />
      <MatterDetail matterId="MAT-0042" onBack={vi.fn()} onRemoved={vi.fn()} {...props} />
    </QueryClientProvider>
  )
  return { client }
}

function item(id: number, overrides: Partial<MatterItem> = {}): MatterItem {
  return {
    id,
    matter_id: 42,
    kind: 'action',
    title: `任务 ${id}`,
    description: null,
    position: id,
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
