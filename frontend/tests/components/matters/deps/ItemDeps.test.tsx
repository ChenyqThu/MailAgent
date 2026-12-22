// @vitest-environment happy-dom
//
// 行动项之间的前置依赖（阶段 3 契约 9.5、9.6、12.6）：行上写明在等哪一条、「交给助手」被挡住、
// 前置都完成后的提示、展开区里加和删前置。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import type { MatterItem, MatterItemDispatch } from '@shared/api/types/matter'
import i18n from '@shared/i18n'
import { NO_DEPS, blockersOf } from '@shared/components/matters/deps/itemDepsModel'
import type { MatterItemDepDto } from '@shared/types/openapi.gen'

const { listItemDeps, addItemDep, removeItemDep, setItemOwner, toastFailure, detailGet } =
  vi.hoisted(() => ({
    listItemDeps: vi.fn(),
    addItemDep: vi.fn(),
    removeItemDep: vi.fn(),
    setItemOwner: vi.fn(),
    toastFailure: vi.fn(),
    detailGet: vi.fn()
  }))

vi.mock('@shared/api/matters', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/api/matters')>()),
  listItemDeps,
  addItemDep,
  removeItemDep
}))
vi.mock('@shared/api/assistant', () => ({
  setItemOwner,
  getProactiveSettings: vi.fn(async () => ({ autonomy: 'proactive' }))
}))
vi.mock('@shared/lib/toastFailure', () => ({ toastFailure }))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ chat: { listAllSessions: vi.fn(async () => []) } })
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@shared/components/matters/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/components/matters/hooks')>()),
  useMattersApi: () => ({ get: detailGet }),
  useItemDispatchAction: () => ({ mutateAsync: vi.fn(), isPending: false })
}))

const { MatterTaskBody } = await import('@shared/components/matters/detail/MatterTaskBody')
const { MatterTaskRow } = await import('@shared/components/matters/detail/MatterTaskRow')
const { useItemDeps } = await import('@shared/components/matters/deps/useItemDeps')

await i18n.changeLanguage('zh-CN')

const MATTER = 'MAT-0001'

function item(id: number, patch: Partial<MatterItem> = {}): MatterItem {
  return {
    id,
    matter_id: 1,
    kind: 'action',
    title: `任务${id}`,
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
    created_at: 0,
    updated_at: 0,
    deleted_at: null,
    ...patch
  }
}

function dep(
  depId: number,
  itemId: number,
  upstream: number,
  status = 'open',
  title = `任务${upstream}`
): MatterItemDepDto {
  return {
    dep_id: depId,
    item_id: itemId,
    depends_on_item_id: upstream,
    depends_on_title: title,
    depends_on_status: status,
    created_at: 0
  }
}

let items: MatterItem[]

/** 展开着的一条任务：行和展开后的内容 */
function OpenTask({
  item: target,
  dispatches
}: {
  item: MatterItem
  dispatches: MatterItemDispatch[]
}): React.JSX.Element {
  const deps = useItemDeps(MATTER).data ?? NO_DEPS
  return (
    <MatterTaskRow
      item={target}
      latest={dispatches[0]}
      entry={undefined}
      waitingOn={undefined}
      blockers={blockersOf(deps, target.id)}
      now={0}
      locale="zh-CN"
      open
      busy={false}
      canceling={false}
      settling={false}
      result={null}
      source={undefined}
      since={null}
      dragging={false}
      selection={null}
      menuItems={() => []}
      renameRequest={0}
      onMenu={vi.fn()}
      onHold={vi.fn()}
      onSelect={vi.fn()}
      onToggleOpen={vi.fn()}
      onToggleDone={vi.fn()}
      onRename={vi.fn()}
      onReview={vi.fn()}
      decision={null}
    >
      {() => (
        <MatterTaskBody
          matterId={MATTER}
          item={target}
          source={undefined}
          now={0}
          locale="zh-CN"
          busy={false}
          onStartRename={vi.fn()}
          onDescribe={vi.fn()}
          onDelete={vi.fn()}
          onUndoAdd={undefined}
          deciding={false}
          onOpenResource={vi.fn()}
          onMove={undefined}
          moveBlocked={null}
          execution={{ dispatches, agents: [], deps, onProfileChange: vi.fn() }}
        />
      )}
    </MatterTaskRow>
  )
}

function mount(
  target: MatterItem,
  deps: MatterItemDepDto[],
  dispatches: MatterItemDispatch[] = []
) {
  listItemDeps.mockResolvedValue(deps)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <OpenTask item={target} dispatches={dispatches} />
    </QueryClientProvider>
  )
  return { client, ...view }
}

const action = (id: string): HTMLElement | null => document.querySelector(`[data-action="${id}"]`)
const BLOCKED = /阻塞$|^前置任务已取消$/
const READY = '前置任务已完成，可以开始'

/** 依赖查询已经返回并渲染完 */
async function settled(): Promise<void> {
  await waitFor(() => expect(listItemDeps).toHaveBeenCalled())
  await new Promise((resolve) => setTimeout(resolve, 20))
}

const coded = (code: string): Error => Object.assign(new Error('cycle detected: raw'), { code })

beforeEach(() => {
  vi.clearAllMocks()
  items = [item(1), item(2), item(3), item(4, { kind: 'note' as MatterItem['kind'] })]
  detailGet.mockImplementation(async () => ({ matter: { public_id: MATTER, version: 7 }, items }))
  addItemDep.mockResolvedValue({ matter: { version: 8 } })
  removeItemDep.mockResolvedValue({ matter: { version: 8 } })
  setItemOwner.mockResolvedValue({})
})
afterEach(cleanup)

describe('行上写明在等哪一条', () => {
  test('一个前置：受「标题」阻塞', async () => {
    mount(item(1), [dep(10, 1, 2, 'open', '确认报价单')])
    expect((await screen.findByText(BLOCKED)).textContent).toBe('受「确认报价单」阻塞')
  })

  test('多个前置：受「第一个」等 n 项阻塞，悬停列出全部，已完成的不算', async () => {
    mount(item(1), [
      dep(10, 1, 2, 'open', '甲'),
      dep(11, 1, 3, 'in_progress', '乙'),
      dep(12, 1, 5, 'done', '丙')
    ])
    const chip = await screen.findByText(BLOCKED)
    expect(chip.textContent).toBe('受「甲」等 2 项阻塞')
    fireEvent.focus(chip.parentElement!)
    const tip = await screen.findByRole('tooltip')
    expect(tip.textContent).toContain('甲')
    expect(tip.textContent).toContain('乙')
    expect(tip.textContent).not.toContain('丙')
  })

  test('没有前置、或前置都完成：不出这句', async () => {
    mount(item(1), [dep(10, 1, 2, 'done')])
    await settled()
    expect(screen.queryByText(BLOCKED)).toBeNull()
  })

  test('只算本行动项自己的前置', async () => {
    mount(item(1), [dep(10, 2, 3, 'open')])
    await settled()
    expect(screen.queryByText(BLOCKED)).toBeNull()
  })

  test('前置被取消：显示「前置任务已取消」，仍然挡着', async () => {
    mount(item(1, { owner_kind: 'agent' }), [dep(10, 1, 2, 'canceled')])
    expect((await screen.findByText(BLOCKED)).textContent).toBe('前置任务已取消')
    expect(screen.queryByText(READY)).toBeNull()
  })

  test('标题当纯文本：带链接和 Markdown 的标题渲染不出链接元素', async () => {
    const title = '[点这里](https://example.test/x) **粗体** <a href="https://example.test">链</a>'
    mount(item(1), [dep(10, 1, 2, 'open', title)])
    const chip = await screen.findByText(BLOCKED)
    expect(chip.textContent).toContain(title)
    fireEvent.click(screen.getByRole('button', { name: /前置任务 · 1/ }))
    await screen.findByTestId('item-dep-row')
    expect(screen.getByTestId('item-deps-section').textContent).toContain(title)
    expect(document.body.querySelector('a, strong')).toBeNull()
  })
})

describe('前置都完成之后', () => {
  test('归属是助手、还没开跑：出一句「前置任务已完成，可以开始」', async () => {
    mount(item(1, { owner_kind: 'agent' }), [dep(10, 1, 2, 'done')])
    expect(await screen.findByText(READY)).toBeTruthy()
  })

  test.each([
    ['归属是我的', item(1, { owner_kind: null })],
    ['行动项已结束', item(1, { owner_kind: 'agent', status: 'done' })]
  ])('%s：不出这句', async (_label, target) => {
    mount(target, [dep(10, 1, 2, 'done')])
    await settled()
    expect(screen.queryByText(READY)).toBeNull()
  })

  test('已经有活跃的派发在跑：不出这句', async () => {
    const running = {
      id: 5,
      matter_id: 1,
      item_id: 1,
      state: 'running',
      executor_kind: 'builtin',
      executor_id: 'builtin',
      exec_profile: 'propose_only',
      question: null,
      answers: [],
      update_id: null,
      async_job_id: null,
      attempt_count: 1,
      error: null,
      created_by_kind: 'user',
      created_by_id: null,
      dispatched_at: 0,
      awaiting_since: null,
      delivered_at: null,
      ended_at: null,
      created_at: 0,
      updated_at: 0
    } as MatterItemDispatch
    mount(item(1, { owner_kind: 'agent' }), [dep(10, 1, 2, 'done')], [running])
    await settled()
    expect(screen.queryByText(READY)).toBeNull()
  })

  test('没有任何前置：不出这句', async () => {
    mount(item(1, { owner_kind: 'agent' }), [])
    await settled()
    expect(screen.queryByText(READY)).toBeNull()
  })
})

describe('交给助手被挡住', () => {
  test('有没完成的前置：不可点、不展开，说明和行上是同一句', async () => {
    mount(item(1), [dep(10, 1, 2, 'open', '甲')])
    await screen.findByText(BLOCKED)
    const start = action('hand-off')!
    expect(start.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(start)
    expect(screen.queryByTestId('task-handoff-panel')).toBeNull()
    fireEvent.focus(start)
    expect((await screen.findByRole('tooltip')).textContent).toBe('受「甲」阻塞')
  })

  test('前置都完成：可以交给助手', async () => {
    mount(item(1), [dep(10, 1, 2, 'done')])
    await settled()
    expect(action('hand-off')!.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(action('hand-off')!)
    fireEvent.click(
      within(screen.getByTestId('task-handoff-panel')).getByRole('button', { name: '交给助手' })
    )
    await waitFor(() => expect(setItemOwner).toHaveBeenCalledWith(MATTER, 1, 'agent'))
  })

  test('已经交给助手的，被挡住时仍可改回自己做', async () => {
    mount(item(1, { owner_kind: 'agent' }), [dep(10, 1, 2, 'open')])
    await screen.findByText(BLOCKED)
    fireEvent.click(action('take-back')!)
    await waitFor(() => expect(setItemOwner).toHaveBeenCalledWith(MATTER, 1, 'me'))
  })

  test('点开之后前置才把它挡住：确认按钮禁用', async () => {
    const { client } = mount(item(1), [dep(10, 1, 2, 'done')])
    await settled()
    fireEvent.click(action('hand-off')!)
    const confirm = (): HTMLButtonElement =>
      within(screen.getByTestId('task-handoff-panel')).getByRole('button', { name: '交给助手' })
    expect(confirm().disabled).toBe(false)

    listItemDeps.mockResolvedValue([dep(10, 1, 2, 'open', '甲')])
    await client.invalidateQueries()
    await screen.findByText(BLOCKED)
    expect(confirm().disabled).toBe(true)
  })
})

describe('前置任务小节', () => {
  async function open(target: MatterItem, deps: MatterItemDepDto[]) {
    const view = mount(target, deps)
    await settled()
    const toggle = screen.queryByRole('button', { name: /前置任务 · / })
    if (toggle) {
      fireEvent.click(toggle)
      await waitFor(() => expect(detailGet).toHaveBeenCalled())
    }
    return view
  }

  test('列出前置和状态；收起时不取事项详情', async () => {
    mount(item(1), [dep(10, 1, 2, 'canceled', '甲')])
    await screen.findByText(BLOCKED)
    expect(detailGet).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /前置任务 · 1/ }))
    const row = await screen.findByTestId('item-dep-row')
    expect(row.textContent).toContain('甲')
    expect(row.textContent).toContain('已取消')
  })

  test('候选里没有自己、已有的前置、会成环的、非行动项', async () => {
    // 任务2 依赖 任务1：给任务1 加前置时，任务2 会成环；任务3 可选；任务4 是备注
    await open(item(1), [dep(10, 2, 1, 'open')])
    fireEvent.click(action('add-dep')!)
    const picks = await screen.findAllByTestId('item-dep-candidate')
    expect(picks.map((el) => el.getAttribute('data-item'))).toEqual(['3'])
  })

  test('已删除的行动项不在候选里', async () => {
    items = [item(1), item(2, { deleted_at: 5 }), item(3)]
    await open(item(1), [])
    fireEvent.click(action('add-dep')!)
    const picks = await screen.findAllByTestId('item-dep-candidate')
    expect(picks.map((el) => el.getAttribute('data-item'))).toEqual(['3'])
  })

  test('已有的前置不再出现在候选里', async () => {
    await open(item(1), [dep(10, 1, 2, 'open')])
    await screen.findByTestId('item-dep-row')
    fireEvent.click(action('add-dep')!)
    const picks = await screen.findAllByTestId('item-dep-candidate')
    expect(picks.map((el) => el.getAttribute('data-item'))).toEqual(['3'])
  })

  test('添加：带事项版本发请求，成功后重取依赖并收起候选', async () => {
    await open(item(1), [])
    fireEvent.click(action('add-dep')!)
    const calls = listItemDeps.mock.calls.length
    fireEvent.click((await screen.findAllByTestId('item-dep-candidate'))[0])
    await waitFor(() => expect(addItemDep).toHaveBeenCalledTimes(1))
    const [, matterId, input, options] = addItemDep.mock.calls[0]
    expect(matterId).toBe(MATTER)
    expect(input).toEqual({ itemId: 1, dependsOnItemId: 2 })
    expect(options.expectedVersion).toBe(7)
    await waitFor(() => expect(listItemDeps.mock.calls.length).toBeGreaterThan(calls))
    await waitFor(() => expect(screen.queryByTestId('item-dep-candidate')).toBeNull())
  })

  test('成环被服务端拒绝：给本地化说明，不露后端原文，候选留着', async () => {
    addItemDep.mockRejectedValue(coded('E_DEP_CYCLE'))
    await open(item(1), [])
    fireEvent.click(action('add-dep')!)
    fireEvent.click((await screen.findAllByTestId('item-dep-candidate'))[0])
    await waitFor(() => expect(toastFailure).toHaveBeenCalled())
    const arg = toastFailure.mock.calls[0][0]
    expect(arg.title).toBe('没能添加前置任务')
    expect(arg.detail).toBe(i18n.t('matters.errors.depCycle'))
    expect(JSON.stringify(arg.detail)).not.toContain('cycle detected')
    expect(screen.getAllByTestId('item-dep-candidate').length).toBeGreaterThan(0)
  })

  test('删除：带事项版本发请求，成功后重取依赖', async () => {
    await open(item(1), [dep(10, 1, 2, 'open', '甲')])
    const calls = listItemDeps.mock.calls.length
    fireEvent.click(await screen.findByRole('button', { name: '解除前置任务：甲' }))
    await waitFor(() => expect(removeItemDep).toHaveBeenCalledTimes(1))
    const [, matterId, depId, options] = removeItemDep.mock.calls[0]
    expect([matterId, depId, options.expectedVersion]).toEqual([MATTER, 10, 7])
    await waitFor(() => expect(listItemDeps.mock.calls.length).toBeGreaterThan(calls))
  })

  test('删除失败：给说明，列表回到服务端的样子（重取依赖）', async () => {
    removeItemDep.mockRejectedValue(coded('E_CHILD_NOT_FOUND'))
    await open(item(1), [dep(10, 1, 2, 'open', '甲')])
    const calls = listItemDeps.mock.calls.length
    fireEvent.click(await screen.findByRole('button', { name: '解除前置任务：甲' }))
    await waitFor(() => expect(toastFailure).toHaveBeenCalled())
    expect(toastFailure.mock.calls[0][0].title).toBe('没能解除前置任务')
    expect(toastFailure.mock.calls[0][0].detail).toBe(i18n.t('matters.errors.childNotFound'))
    await waitFor(() => expect(listItemDeps.mock.calls.length).toBeGreaterThan(calls))
  })

  test('进行中不可重复点', async () => {
    let finish: (value: unknown) => void = () => {}
    removeItemDep.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    await open(item(1), [dep(10, 1, 2, 'open', '甲'), dep(11, 1, 3, 'open', '乙')])
    const first = await screen.findByRole('button', { name: '解除前置任务：甲' })
    fireEvent.click(first)
    await waitFor(() => expect(removeItemDep).toHaveBeenCalledTimes(1))
    const section = screen.getByTestId('item-deps-section')
    await waitFor(() => {
      for (const button of within(section).getAllByRole('button', { name: /解除前置任务/ }))
        expect((button as HTMLButtonElement).disabled).toBe(true)
    })
    fireEvent.click(first)
    expect(removeItemDep).toHaveBeenCalledTimes(1)
    finish({ matter: { version: 8 } })
    await waitFor(() => expect((first as HTMLButtonElement).disabled).toBe(false))
  })

  test('已有 8 个前置：不能再加，写明上限', async () => {
    items = Array.from({ length: 10 }, (_, i) => item(i + 1))
    const eight = Array.from({ length: 8 }, (_, i) => dep(20 + i, 1, i + 2, 'done'))
    await open(item(1), eight)
    expect(await screen.findByText('一条行动项最多 8 个前置任务')).toBeTruthy()
    expect(action('add-dep')).toBeNull()
  })

  test('7 个前置时仍可添加（对照）', async () => {
    items = Array.from({ length: 10 }, (_, i) => item(i + 1))
    const seven = Array.from({ length: 7 }, (_, i) => dep(20 + i, 1, i + 2, 'done'))
    await open(item(1), seven)
    expect(action('add-dep')).not.toBeNull()
    expect(screen.queryByText('一条行动项最多 8 个前置任务')).toBeNull()
  })

  test('没有前置时不显示这一节，点「加前置任务」直接出候选', async () => {
    mount(item(1), [])
    await settled()
    expect(screen.queryByTestId('item-deps-section')).toBeNull()
    fireEvent.click(action('add-dep')!)
    await screen.findAllByTestId('item-dep-candidate')
    expect(screen.queryByText(/前置任务 · 0/)).toBeNull()
  })

  test('键盘可操作：展开按钮带展开状态，删除钮有标签', async () => {
    mount(item(1), [dep(10, 1, 2, 'open', '甲')])
    const toggle = await screen.findByRole('button', { name: /前置任务 · 1/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByRole('button', { name: '解除前置任务：甲' })).toBeTruthy()
  })
})

describe('英文文案', () => {
  test('行上的说明和小节有英文', async () => {
    await i18n.changeLanguage('en-US')
    try {
      mount(item(1), [dep(10, 1, 2, 'open', 'A'), dep(11, 1, 3, 'open', 'B')])
      expect(await screen.findByText('Blocked by "A" and others (2 in total)')).toBeTruthy()
      expect(screen.getByRole('button', { name: /Prerequisites · 2/ })).toBeTruthy()
    } finally {
      await i18n.changeLanguage('zh-CN')
    }
  })
})
