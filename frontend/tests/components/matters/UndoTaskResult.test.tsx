// @vitest-environment happy-dom
//
// 助手的结果：展开任务就看得到做了什么、写进了什么、没写进去的和原因，能撤销、能去看那次对话。
// 撤销：入口只跟着服务端给的 `update_undoable`，后来自己改过的说清楚没动。

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import type {
  Matter,
  MatterItem,
  MatterItemDispatch,
  MatterProposalChange,
  MatterResourceListItem,
  MatterUpdateOutcome
} from '@shared/api/types/matter'
import { resetMatterWorkspace } from '@shared/components/matters/matterWorkspaceStore'
import i18n from '@shared/i18n'
import { useAIChatPanel } from '@shared/state/ai-chat-panel'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

const { mattersApi, undoAutoAcceptedUpdate } = vi.hoisted(() => ({
  mattersApi: {
    get: vi.fn(),
    getUpdate: vi.fn(),
    patchItem: vi.fn(),
    listUpdates: vi.fn(async () => ({ items: [] })),
    listResources: vi.fn(async () => [] as unknown[]),
    listStakeholders: vi.fn(async () => [])
  },
  undoAutoAcceptedUpdate: vi.fn()
}))
const dispatches = vi.hoisted(() => ({ current: [] as unknown[] }))
const { listAllSessions, navigate } = vi.hoisted(() => ({
  listAllSessions: vi.fn(async () => [] as unknown[]),
  navigate: vi.fn()
}))

vi.mock('@shared/api/matters', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/api/matters')>()),
  undoAutoAcceptedUpdate
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ chat: { listAllSessions } })
}))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigate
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

const EMPTY: MatterUpdateOutcome = {
  writes: [],
  dropped: [],
  reply_drafted: false,
  undone_kept: null
}
const write = (
  kind: string,
  patch: Partial<MatterUpdateOutcome['writes'][number]> = {}
): MatterUpdateOutcome['writes'][number] => ({
  kind,
  title: null,
  fields: [],
  item_id: null,
  resource_id: null,
  ...patch
})
function result(
  outcome: Partial<MatterUpdateOutcome>,
  summary: string | null = '查完了',
  changes: MatterProposalChange[] = []
): void {
  mattersApi.getUpdate.mockResolvedValue({
    id: 31,
    summary,
    changes,
    outcome: { ...EMPTY, ...outcome }
  })
}

function mount(
  item: Partial<MatterItem>,
  latest: MatterItemDispatch,
  props: { initialItemId?: number } = {},
  others: Partial<MatterItem>[] = []
): void {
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
      },
      ...others
    ],
    timeline: []
  })
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <MatterDetail matterId="MAT-0042" onBack={vi.fn()} onRemoved={vi.fn()} {...props} />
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
  listAllSessions.mockResolvedValue([])
  mattersApi.listResources.mockResolvedValue([])
  result({})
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

const block = (): HTMLElement => screen.getByRole('region', { name: '助手的结果' })

test('从通知点进来：不用再点就看到总结全文、写进了什么、没写进去的和原因、撤销', async () => {
  const summary = '第一段。\n\n' + '很长的一句。'.repeat(200) + '\n\n最后一句。'
  const other = {
    id: 8,
    matter_id: 42,
    kind: 'action',
    title: '约法务',
    status: 'open',
    checklist: [],
    deleted_at: null,
    created_at: 1
  } as unknown as MatterItem
  result(
    {
      writes: [
        write('item_updated', { fields: ['description', 'status', 'completed_at'], item_id: 7 }),
        write('item_created', { title: '约法务', item_id: 8 }),
        write('progress_added', { title: '对方已回签' }),
        write('progress_added', { title: '报价降了' }),
        write('resource_linked', { title: '报价表', resource_id: 5 }),
        write('summary')
      ],
      dropped: [
        { kind: 'resource', reason: 'resource_key_invalid', label: '合同扫描件' },
        { kind: 'fact', reason: 'fact_without_source', label: '听说要涨价' },
        { kind: 'fact', reason: null, label: '老记录里的一条' },
        { kind: 'x', reason: 'something_new', label: null }
      ]
    },
    summary
  )
  mount(DONE, dispatch(), { initialItemId: 7 }, [other])
  await screen.findByText('最后一句。')
  const text = block().textContent!
  expect(text).toContain('很长的一句。'.repeat(200))
  for (const line of [
    '标成了完成',
    '改了补充说明',
    '4 条没写进去',
    '加了 1 条任务',
    '记了 2 条进展',
    '对方已回签',
    '关联了 1 份资料',
    '报价表',
    '把总结写成了事项的当前状态',
    '资料编号的格式不对',
    '这条事实没有可用的来源',
    '老记录里的一条',
    '内容没有通过检查'
  ]) {
    expect(text).toContain(line)
  }
  expect(text).not.toContain('resource_key_invalid')
  expect(text).not.toContain('和状态')
  // 行上那个撤销收起来了，整页只有结果里这一个
  expect(screen.getAllByRole('button', { name: UNDO })).toHaveLength(1)
  expect(within(block()).getByRole('button', { name: UNDO })).toBeTruthy()

  fireEvent.click(within(block()).getByRole('button', { name: '约法务' }))
  await waitFor(() =>
    expect(document.querySelector('[data-item="8"]')?.hasAttribute('data-open')).toBe(true)
  )
})

test('没写进去的默认收成一行，点开才列原因；悬停能看到原始码', async () => {
  result({ dropped: [{ kind: 'resource', reason: 'resource_key_invalid', label: '合同' }] })
  mount({}, dispatch(), { initialItemId: 7 })
  const toggle = await screen.findByRole('button', { name: '1 条没写进去' })
  const reasons = document.getElementById(toggle.getAttribute('aria-controls')!)!
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(reasons.hasAttribute('inert')).toBe(true)
  fireEvent.click(toggle)
  expect(toggle.getAttribute('aria-expanded')).toBe('true')
  expect(reasons.hasAttribute('inert')).toBe(false)
  fireEvent.focus(await screen.findByText('资料编号的格式不对'))
  await screen.findByText('resource_key_invalid')
})

test('改了状态但现在不是已完成：还是说改了状态', async () => {
  result({ writes: [write('item_updated', { fields: ['status'], item_id: 7 })] })
  mount({ status: 'waiting' }, dispatch(), { initialItemId: 7 })
  await screen.findByText('改了状态')
  expect(block().textContent).not.toContain('标成了完成')
})

const RESOURCES = [
  { id: 5, kind: 'doc', provider: 'notion', external_key: 'page:1', title: '报价表' },
  { id: 6, kind: 'email', provider: 'mailagent', external_key: 'email:9', title: '供应商来信' }
].map((resource) => ({
  link: { id: resource.id, resource_id: resource.id, confirmed: true, provenance: {} },
  resource: { ...resource, canonical_url: null, metadata: {}, permission_state: null }
})) as unknown as MatterResourceListItem[]
const fact = (id: string, patch: Partial<MatterProposalChange> = {}): MatterProposalChange => ({
  id,
  kind: 'fact',
  text: `事实 ${id}`,
  sources: [],
  ...patch
})

test('查到的：排在写进去的前面，推断标明，来源能点开，这次才关联的资料也认得出', async () => {
  mattersApi.listResources.mockResolvedValue(RESOURCES)
  result({ writes: [write('item_created', { title: '约法务' })] }, '查完了', [
    {
      id: 'r',
      kind: 'resource',
      resource: { provider: 'mailagent', kind: 'email', external_key: 'email:9' }
    },
    fact('a', { sources: [{ resource_id: 5 }] }),
    fact('b', { sources: [{ change_id: 'r' }, { resource_id: 404 }] }),
    fact('c', { kind: 'inference', text: '大概月底能签' })
  ])
  mount({}, dispatch(), { initialItemId: 7 })
  const source = await screen.findByRole('button', { name: '供应商来信' })
  const text = block().textContent!
  expect(text.indexOf('查完了')).toBeLessThan(text.indexOf('查到的'))
  expect(text.indexOf('事实 a')).toBeLessThan(text.indexOf('写进去的'))
  expect(source.closest('li')!.textContent).toBe('事实 b供应商来信')
  expect(screen.getByText('大概月底能签').textContent).toBe('推断大概月底能签')
  expect(within(block()).queryByText(/其余/)).toBeNull()

  fireEvent.click(within(block()).getByRole('button', { name: '报价表' }))
  await screen.findByRole('dialog')
})

test('查到的多：前 5 条直接看得到，其余点开；撤销之后照样在', async () => {
  result(
    { undone_kept: NONE },
    '查完了',
    ['1', '2', '3', '4', '5', '6', '7'].map((id) => fact(id))
  )
  mount({}, dispatch({ update_undoable: false }), { initialItemId: 7 })
  const toggle = await screen.findByRole('button', { name: '其余 2 条' })
  const rest = document.getElementById(toggle.getAttribute('aria-controls')!)!
  expect(rest.contains(screen.getByText('事实 5'))).toBe(false)
  expect(rest.contains(screen.getByText('事实 6'))).toBe(true)
  expect(rest.hasAttribute('inert')).toBe(true)
  fireEvent.click(toggle)
  expect(rest.hasAttribute('inert')).toBe(false)
  expect(block().textContent).toContain('已撤销')
})

test('收着的时候不显示，也不去取', async () => {
  mount({}, dispatch())
  await row()
  expect(screen.queryByRole('region', { name: '助手的结果' })).toBeNull()
  expect(mattersApi.getUpdate).not.toHaveBeenCalled()
})

test.each(['failed', 'canceled', 'running', 'awaiting_input'] as const)(
  '%s 的派发没有结果可看',
  async (state) => {
    mount({}, dispatch({ state, update_undoable: false }), { initialItemId: 7 })
    await screen.findByRole('button', { name: '编辑标题' })
    expect(screen.queryByRole('region', { name: '助手的结果' })).toBeNull()
  }
)

test('交了提案还没看：说明没写进去；写好的回信只提一句', async () => {
  result({ reply_drafted: true })
  mount({}, dispatch({ state: 'proposed', update_undoable: false }), { initialItemId: 7 })
  await screen.findByText('这些改动还没写进去，等你看过提案再定。')
  expect(block().textContent).toContain('写好一封回信')
})

test('已撤销：说清楚，不再列写进去的，也没有撤销', async () => {
  result({
    writes: [write('item_updated', { fields: ['title'], item_id: 7 })],
    undone_kept: { ...NONE, fields: ['title'] }
  })
  mount({}, dispatch({ update_undoable: false }), { initialItemId: 7 })
  await screen.findByText('已撤销，写进来的内容改回去了 · 你改过的标题没有动')
  expect(block().textContent).not.toContain('写进去的改了')
  expect(screen.queryByRole('button', { name: UNDO })).toBeNull()
})

test('没读到：说明并能重试，撤销照样能用', async () => {
  mattersApi.getUpdate.mockRejectedValue(new Error('offline'))
  mount({}, dispatch(), { initialItemId: 7 })
  await screen.findByText('没读到这次的结果')
  expect(screen.getByRole('button', { name: UNDO })).toBeTruthy()
  result({}, '读到了')
  fireEvent.click(within(block()).getByRole('button', { name: '重新加载' }))
  await screen.findByText('读到了')
})

test('看完整过程：打开那一轮的对话；配不到对话就没有这个入口', async () => {
  listAllSessions.mockResolvedValue([{ id: 88, agent_job_id: '12' }])
  mount({}, dispatch({ async_job_id: 12 }), { initialItemId: 7 })
  fireEvent.click(await screen.findByRole('button', { name: '看完整过程' }))
  expect(navigate).toHaveBeenCalledWith({ to: '/sessions' })
  expect(useAIChatPanel.getState().pendingAgentSessionId).toBe(88)
  cleanup()
  mount({}, dispatch({ async_job_id: 13 }), { initialItemId: 7 })
  await screen.findByText('查完了')
  expect(screen.queryByRole('button', { name: '看完整过程' })).toBeNull()
})
