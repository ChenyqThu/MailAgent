// @vitest-environment happy-dom
//
// 助手直接写进任务的结果可以撤销：入口只跟着服务端给的 `update_undoable`，后来自己改过的说清楚没动。

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import type { Matter, MatterItem, MatterItemDispatch } from '@shared/api/types/matter'
import { resetMatterWorkspace } from '@shared/components/matters/matterWorkspaceStore'
import i18n from '@shared/i18n'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

const { mattersApi, undoAutoAcceptedUpdate } = vi.hoisted(() => ({
  mattersApi: {
    get: vi.fn(),
    patchItem: vi.fn(),
    listUpdates: vi.fn(async () => ({ items: [] })),
    listResources: vi.fn(async () => []),
    listStakeholders: vi.fn(async () => [])
  },
  undoAutoAcceptedUpdate: vi.fn()
}))
const dispatches = vi.hoisted(() => ({ current: [] as unknown[] }))

vi.mock('@shared/api/matters', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/api/matters')>()),
  undoAutoAcceptedUpdate
}))
vi.mock('@shared/components/matters/hooks', () => ({
  useMatterChatApi: () => ({ contextSnapshot: vi.fn(), applyUndo: vi.fn() }),
  useMattersApi: () => mattersApi,
  useMatterFlags: () => ({ mattersEnabled: true, matterAgentEnabled: true }),
  useMatterRuns: () => ({ data: undefined, isLoading: false }),
  useMatterPendingUpdates: () => ({ data: undefined, isLoading: false }),
  useStartMatterRun: () => ({ mutate: vi.fn(), isPending: false }),
  useMatterAgentProfiles: () => ({ data: [], isLoading: false }),
  useMatterItemDispatches: () => ({ data: dispatches.current, isLoading: false }),
  useItemDispatchAction: () => ({ mutateAsync: vi.fn(), isPending: false })
}))

const { MatterDetail } = await import('@shared/components/matters/MatterDetail')
await i18n.changeLanguage('zh-CN')

const NONE = { fields: [], item_ids: [], progress_ids: [], resource_ids: [] }
const UNDO = '撤销写进「整理报价」的结果'

const MATTER: Matter = {
  id: 42,
  public_id: 'MAT-0042',
  title: '供应商',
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

function dispatch(patch: Partial<MatterItemDispatch> = {}): MatterItemDispatch {
  return {
    id: 5,
    item_id: 7,
    state: 'done',
    update_id: 31,
    update_undoable: true,
    created_at: Date.now(),
    ended_at: Date.now(),
    ...patch
  } as MatterItemDispatch
}

function mount(item: Partial<MatterItem>, latest: MatterItemDispatch): void {
  dispatches.current = [latest]
  mattersApi.get.mockResolvedValue({
    matter: MATTER,
    items: [
      {
        id: 7,
        matter_id: 42,
        kind: 'action',
        title: '整理报价',
        status: 'open',
        checklist: [],
        deleted_at: null,
        completed_at: null,
        due_at: null,
        source_resource_id: null,
        waiting_on_stakeholder_id: null,
        owner_kind: 'agent',
        created_at: 1,
        updated_at: 1,
        ...item
      }
    ],
    timeline: []
  })
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MatterDetail matterId="MAT-0042" onBack={vi.fn()} onRemoved={vi.fn()} />
    </QueryClientProvider>
  )
}

const DONE = { status: 'done', completed_at: Date.now() } as const
const row = async (): Promise<HTMLElement> =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>('[data-task-row="7"]')
    expect(el).not.toBeNull()
    return el!
  })

beforeEach(() => {
  vi.clearAllMocks()
  __resetToastStore()
  resetMatterWorkspace()
  undoAutoAcceptedUpdate.mockResolvedValue({ restored: NONE, kept: NONE })
})
afterEach(cleanup)

test('做完的那一行：能撤结果时撤的是写进来的内容，不是只改回没做完', async () => {
  mount(DONE, dispatch())
  await row()
  fireEvent.click(screen.getByRole('button', { name: UNDO }))
  await waitFor(() => expect(undoAutoAcceptedUpdate).toHaveBeenCalledTimes(1))
  expect(undoAutoAcceptedUpdate.mock.calls[0]!.slice(1)).toEqual(['MAT-0042', 31])
  expect(mattersApi.patchItem).not.toHaveBeenCalled()
})

test('服务端说不能撤：展开后没有这个入口，做完的那一行还是改回没做完', async () => {
  mount(DONE, dispatch({ update_undoable: false }))
  fireEvent.click(await row())
  await screen.findByRole('button', { name: '编辑标题' })
  expect(screen.queryByText('结果已经写进这条任务')).toBeNull()
  expect(screen.queryByRole('button', { name: UNDO })).toBeNull()
  expect(screen.getByRole('button', { name: '撤销「整理报价」的完成' })).toBeTruthy()
})

test('自己改过的部分没动，提示里写清楚是哪几样', async () => {
  undoAutoAcceptedUpdate.mockResolvedValue({
    restored: NONE,
    kept: { ...NONE, fields: ['title', 'description'], progress_ids: [3] }
  })
  mount({}, dispatch())
  fireEvent.click(await row())
  fireEvent.click(await screen.findByRole('button', { name: UNDO }))
  await waitFor(() =>
    expect(useToastStore.getState().items[0]).toMatchObject({
      title: '已撤销「整理报价」的结果',
      detail: '你改过的标题、补充说明和进展没有动'
    })
  )
})
