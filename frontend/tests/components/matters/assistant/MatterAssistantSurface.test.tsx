// @vitest-environment happy-dom
//
// 事项页的「需要你」、任务行上的助手步骤和标记（阶段 1B 契约 5、7）：
// 要你决定的在那条任务里处理，对不上任务的单独一行；答完到下一件，不抢用户自己展开的；
// 步骤流按快照和实时事件显示，工作说明只当纯文本。

import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import { SharedMotionContext, defaultMotionEnv } from '@shared/agent-activity'
import type { Matter, MatterItem, MatterItemDispatch } from '@shared/api/types/matter'
import { useMatterShortcuts } from '@shared/components/matters/useMatterShortcuts'
import { resetMatterWorkspace } from '@shared/components/matters/matterWorkspaceStore'
import { applyRunStepMessage } from '@shared/components/matters/steps/runSteps'
import type { DecisionItemDto } from '@shared/decisions/types'
import { __resetShortcutBus } from '@shared/hooks/useShortcut'
import i18n from '@shared/i18n'
import { __resetToastStore, useToastStore } from '@shared/state/toast'
import type { MatterRunStepsSnapshotDto } from '@shared/types/openapi.gen'

import {
  answerDto,
  approveGoneDto,
  closeDto,
  reminderDto,
  reviewDto,
  organizeDto,
  sendDto,
  startTaskDto
} from '../../../shared/decisions/fixtures'

const { mattersApi, assistantApi, dispatchMutate, dispatchState, pending, navigate, listNav } =
  vi.hoisted(() => ({
    /** `/api/assistant` 的请求；返回 null 的按别的接口处理 */
    assistantApi: vi.fn((_path: string, _init?: RequestInit): unknown => null),
    mattersApi: {
      get: vi.fn(),
      patch: vi.fn(),
      patchItem: vi.fn(),
      deleteItem: vi.fn(),
      listUpdates: vi.fn(async () => ({ items: [] })),
      getUpdate: vi.fn(),
      listResources: vi.fn(async () => []),
      listStakeholders: vi.fn(async () => []),
      cancelItemDispatch: vi.fn(),
      answerItemDispatch: vi.fn(async () => ({}))
    },
    dispatchMutate: vi.fn(),
    dispatchState: { items: [] as unknown[] },
    pending: {
      updates: [] as unknown[],
      decisions: [] as unknown[],
      steps: [] as unknown[]
    },
    navigate: vi.fn(),
    listNav: vi.fn()
  }))

vi.mock('@shared/components/matters/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/components/matters/hooks')>()
  return {
    ...actual,
    useMatterChatApi: () => ({ contextSnapshot: vi.fn(), applyUndo: vi.fn() }),
    useMattersApi: () => mattersApi,
    useMatterFlags: () => ({ mattersEnabled: true, matterAgentEnabled: true }),
    useMatterRuns: () => ({ data: undefined, isLoading: false }),
    useMatterPendingUpdates: () => ({ data: pending.updates, isLoading: false }),
    useStartMatterRun: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
    useMatterAgentProfiles: () => ({ data: [], isLoading: false }),
    useMatterItemDispatches: () => ({ data: dispatchState.items, isLoading: false }),
    useItemDispatchAction: () => ({ mutateAsync: dispatchMutate, isPending: false })
  }
})
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ chat: { listAllSessions: vi.fn(async () => []) } })
}))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useRouter: () => ({ history: { push: vi.fn() } })
}))

const { MatterDetail } = await import('@shared/components/matters/MatterDetail')

await i18n.changeLanguage('zh-CN')

const MATTER_ID = 'MAT-0042'

beforeEach(() => {
  vi.clearAllMocks()
  __resetShortcutBus()
  __resetToastStore()
  resetMatterWorkspace()
  mattersApi.answerItemDispatch.mockReset()
  mattersApi.answerItemDispatch.mockResolvedValue({})
  mattersApi.listUpdates.mockResolvedValue({ items: [] })
  mattersApi.getUpdate.mockReset()
  assistantApi.mockReset().mockReturnValue(null)
  pending.updates = []
  pending.decisions = []
  pending.steps = []
  dispatchState.items = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname
      const data = path.endsWith('/decisions')
        ? { items: pending.decisions, generated_at_ms: 0, truncated: false }
        : (assistantApi(path, init) ?? { items: pending.steps })
      return new Response(JSON.stringify({ status: 'success', data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    })
  )
  mattersApi.listResources.mockResolvedValue([])
  mattersApi.listStakeholders.mockResolvedValue([])
})

afterEach(() => {
  vi.useRealTimers()
  cleanup()
  vi.unstubAllGlobals()
})

const proposalCard = (updateId: number): DecisionItemDto => ({
  ...reviewDto,
  id: `proposal:${updateId}`,
  matter: { public_id: MATTER_ID, title: 'Vendor launch', priority: 'p1', builtin: null },
  answer_via: { ...reviewDto.answer_via, matter_public_id: MATTER_ID, update_id: updateId },
  review: { ...reviewDto.review!, update_id: updateId }
})

const reminderCard = (): DecisionItemDto => ({
  ...reminderDto,
  matter: { public_id: MATTER_ID, title: 'Vendor launch', priority: 'p1', builtin: null },
  answer_via: { ...reminderDto.answer_via, matter_public_id: MATTER_ID }
})

const answerCard = (dispatchId: number, itemId: number): DecisionItemDto => ({
  ...answerDto,
  id: `dispatch:${dispatchId}`,
  matter: { public_id: MATTER_ID, title: 'Vendor launch', priority: 'p1', builtin: null },
  answer_via: { ...answerDto.answer_via, matter_public_id: MATTER_ID, dispatch_id: dispatchId },
  answer: { ...answerDto.answer!, dispatch_id: dispatchId, item_id: itemId }
})

const inMatter = (dto: DecisionItemDto): DecisionItemDto => ({
  ...dto,
  matter: { public_id: MATTER_ID, title: 'Vendor launch', priority: 'p1', builtin: null },
  answer_via: { ...dto.answer_via, matter_public_id: MATTER_ID }
})

const closeCard = (itemIds: number[]): DecisionItemDto => {
  const card = inMatter(closeDto)
  return {
    ...card,
    close: {
      ...card.close!,
      items: itemIds.map((id) => ({ ...card.close!.items[0]!, item_id: id }))
    }
  }
}

/** 说的是一条任务过期了 */
const itemReminderCard = (itemId: number): DecisionItemDto => {
  const card = reminderCard()
  return {
    ...card,
    reminder: {
      ...card.reminder!,
      reason: { code: 'action_overdue', params: { days: 2, item_id: itemId } }
    }
  }
}

const sendCard = (over: Partial<NonNullable<DecisionItemDto['send']>> = {}): DecisionItemDto => ({
  ...inMatter(sendDto),
  send: { ...sendDto.send!, item_id: 7, ...over }
})

const startCard = (): DecisionItemDto => inMatter(startTaskDto)
const organizeCard = (): DecisionItemDto =>
  inMatter({
    ...organizeDto,
    start: { ...organizeDto.start!, organize_items: [{ item_id: 7, item_title: '推进联调' }] }
  })

/** 查不到审批的批准卡：不可作答，「放一边」只在本地移走，没有撤销窗口 */
const goneApproveCard = (): DecisionItemDto => ({
  ...approveGoneDto,
  matter: { public_id: MATTER_ID, title: 'Vendor launch', priority: 'p1', builtin: null },
  answer_via: { ...approveGoneDto.answer_via, matter_public_id: MATTER_ID }
})

const reviewUpdate = {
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
}

const region = (cardId: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-matter-decision="${cardId}"]`)

/** 这张卡等着作答的决定区 */
const openRegion = (cardId: string): Promise<HTMLElement> =>
  waitFor(() => {
    const el = region(cardId)
    expect(el?.querySelector('button[data-option]')).toBeTruthy()
    return el!
  })

/** 把焦点放进决定区，等它认领键盘 */
async function focusRegion(cardId: string): Promise<HTMLElement> {
  const el = await openRegion(cardId)
  await act(async () => el.focus())
  return el
}

const keysOf = (selector: string): (string | null)[] =>
  [...document.querySelectorAll(selector)].map((el) => el.getAttribute('data-task-row'))
const rowKeys = (): (string | null)[] => keysOf('[data-task-group="mine"] [data-task-row]')
const openRows = (): (string | null)[] => keysOf('[data-task-row][aria-expanded="true"]')

/** 在决定区里选第一个选项，等撤销窗口过完、出口返回 */
async function answerFirstOption(cardId: string): Promise<void> {
  const el = await focusRegion(cardId)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    fireEvent.keyDown(el, { key: '1' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000)
    })
  } finally {
    vi.useRealTimers()
  }
}

function snapshot(over: Partial<MatterRunStepsSnapshotDto> = {}): MatterRunStepsSnapshotDto {
  return {
    run_id: 'job:900',
    job_id: 900,
    dispatch_id: 5,
    item_id: 7,
    dispatch_state: 'running',
    outcome: 'running',
    error_code: null,
    started_at_ms: 1000,
    ended_at_ms: null,
    seq: 2,
    steps: [
      {
        call_id: 'c1',
        tool_name: 'email_search',
        caption: '<b>查最近的报价邮件</b>',
        state: 'running',
        started_at_ms: 1000,
        duration_ms: null
      }
    ],
    ...over
  }
}

/** 事项清单的 J、K 在 MattersWorkspace 里挂；这里挂同一个钩子，看键有没有到事项页 */
function ListKeys(): null {
  useMatterShortcuts({
    enabled: true,
    onNavigate: listNav,
    onCreate: vi.fn(),
    onSearch: vi.fn()
  })
  return null
}

function renderDetail(
  matterOverrides: Partial<Matter> = {},
  {
    strict = false,
    items = [item()],
    links = {}
  }: {
    strict?: boolean
    items?: MatterItem[]
    links?: Partial<React.ComponentProps<typeof MatterDetail>>
  } = {}
): {
  client: QueryClient
  unmount(): void
} {
  mattersApi.get.mockResolvedValue({
    matter: matter(matterOverrides),
    items,
    timeline: []
  })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } }
  })
  const tree = (
    <SharedMotionContext.Provider value={defaultMotionEnv(true)}>
      <QueryClientProvider client={client}>
        <ListKeys />
        <MatterDetail matterId={MATTER_ID} onBack={vi.fn()} onRemoved={vi.fn()} {...links} />
      </QueryClientProvider>
    </SharedMotionContext.Provider>
  )
  // 产品的两个入口都包着 StrictMode：开发模式下新出现的元素会多走一遍 ref 的清理和设置
  const view = render(strict ? <StrictMode>{tree}</StrictMode> : tree)
  return { client, unmount: view.unmount }
}

describe('需要你', () => {
  test('只有任务列表里这一组：没有牌堆，数字就是这一组的行数', async () => {
    pending.decisions = [proposalCard(41), answerCard(5, 7), reminderCard()]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    renderDetail({}, { items: [item(), item({ id: 8, title: '签合同', status: 'blocked' })] })
    await waitFor(() => expect(region('proposal:41')).not.toBeNull())

    expect(document.querySelector('[data-deck]')).toBeNull()
    expect(screen.getAllByText(i18n.t('matters.tasks.groups.mine'))).toHaveLength(1)
    const group = document.querySelector<HTMLElement>('[data-task-group="mine"]')!
    expect(within(group).getByRole('heading').textContent).toBe(
      `${i18n.t('matters.tasks.groups.mine')}${group.querySelectorAll('li').length}`
    )
    // 对得上的在任务里，对不上的各占一行，先后按读模型
    expect(rowKeys()).toEqual(['proposal:41', '7', 'signal:77'])
  })

  test('没有待办时这一组只有任务自己', async () => {
    dispatchState.items = []
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    expect(document.querySelector('[data-matter-decision]')).toBeNull()
  })

  test('队列没读出来：说明原因，可以重新加载', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 500 }))
    )
    renderDetail()
    await screen.findByText('推进联调')
    expect(await screen.findByText(i18n.t('matters.error.decisionsTitle'))).toBeTruthy()
  })

  describe('卡片落在哪一行', () => {
    const cases: [string, () => DecisionItemDto, MatterItemDispatch[]][] = [
      ['回答', () => answerCard(5, 7), [dispatchRow({ id: 5, state: 'awaiting_input' })]],
      [
        '提案',
        () => proposalCard(41),
        [dispatchRow({ id: 5, state: 'proposed', update_id: 41, question: null })]
      ],
      ['确认关闭一条', () => closeCard([7]), []],
      ['写好的回信', () => sendCard(), []],
      ['这条任务的到期提醒', () => itemReminderCard(7), []]
    ]
    test.each(cases)('%s：在那条任务里', async (_label, card, dispatches) => {
      pending.decisions = [card()]
      dispatchState.items = dispatches
      renderDetail()
      await waitFor(() => expect(region(card().id)).not.toBeNull())
      expect(region(card().id)!.closest('li')!.getAttribute('data-item')).toBe('7')
      expect(rowKeys()).toEqual(['7'])
    })

    const loose: [string, () => DecisionItemDto][] = [
      ['整件事项的提案', () => proposalCard(41)],
      ['事项的提醒', () => reminderCard()],
      ['助手建议', () => startCard()],
      ['整理收集箱的提议', () => organizeCard()],
      ['一次确认几条', () => closeCard([7, 8])],
      ['说的任务已经不在列表里', () => closeCard([99])]
    ]
    test.each(loose)('%s：单独一行，没有勾选框', async (_label, card) => {
      pending.decisions = [card()]
      renderDetail()
      const found = await waitFor(() => {
        const el = region(card().id)
        expect(el).not.toBeNull()
        return el!
      })
      const row = found.closest('li')!
      expect(row.hasAttribute('data-item')).toBe(false)
      expect(row.querySelector('[aria-pressed]')).toBeNull()
    })
  })

  test('打开事项时展开最急的那一件，不抢焦点', async () => {
    pending.decisions = [proposalCard(41), answerCard(5, 7)]
    renderDetail()
    await waitFor(() => expect(openRows()).toEqual(['proposal:41']))
    expect(document.activeElement).toBe(document.body)
  })

  test('回答类：问题、每个选项、自己写和放一边都在任务里；选了就交给出口', async () => {
    pending.decisions = [answerCard(5, 7)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    renderDetail()
    const box = await openRegion('dispatch:5')
    expect(within(box).getByText('周报看板上客流有两个口径，用哪个')).toBeTruthy()
    expect(
      within(box).getByRole('button', { name: i18n.t('decisions.deck.exit.later') })
    ).toBeTruthy()

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const input = within(box).getByRole('textbox')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '按进店口径' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000)
    })
    vi.useRealTimers()
    await waitFor(() => expect(mattersApi.answerItemDispatch).toHaveBeenCalledTimes(1))
    expect(mattersApi.answerItemDispatch.mock.calls[0]).toContain('按进店口径')
  })

  test('处理完一件，过了撤销时间展开下一件，焦点跟过去', async () => {
    pending.decisions = [answerCard(5, 7), proposalCard(41)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    renderDetail()
    const box = await focusRegion('dispatch:5')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fireEvent.keyDown(box, { key: '1' })
    // 撤销窗口里还停在这一行，焦点也在
    expect(openRows()).toEqual(['7'])
    expect(region('dispatch:5')!.contains(document.activeElement)).toBe(true)
    expect(mattersApi.answerItemDispatch).not.toHaveBeenCalled()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000)
    })
    vi.useRealTimers()
    await waitFor(() => expect(openRows()).toEqual(['proposal:41']))
    await waitFor(() => expect(region('proposal:41')!.contains(document.activeElement)).toBe(true))
    expect(mattersApi.answerItemDispatch).toHaveBeenCalledTimes(1)
  })

  test('撤销时间里用户展开了别的：不换走', async () => {
    pending.decisions = [answerCard(5, 7), proposalCard(41)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    renderDetail({}, { items: [item(), item({ id: 8, title: '签合同' })] })
    const box = await focusRegion('dispatch:5')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fireEvent.keyDown(box, { key: '1' })
    fireEvent.click(screen.getByRole('button', { name: '签合同' }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000)
    })
    vi.useRealTimers()
    await waitFor(() => expect(mattersApi.answerItemDispatch).toHaveBeenCalledTimes(1))
    expect(openRows()).toEqual(['8'])
  })

  test('鼠标点选项后焦点留在这一块，不掉到 body', async () => {
    pending.decisions = [answerCard(5, 7)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    renderDetail()
    const box = await openRegion('dispatch:5')
    const button = box.querySelector<HTMLElement>('button[data-option]')!
    act(() => button.focus())
    fireEvent.click(button)
    await waitFor(() => expect(within(box).getByRole('status')).toBeTruthy())
    expect(document.activeElement).toBe(box)
  })

  test('答完那一行说明选了什么；点「撤销」或按 Z 都能撤回，什么也没发出去', async () => {
    pending.decisions = [answerCard(5, 7)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    renderDetail()
    const box = await focusRegion('dispatch:5')
    fireEvent.keyDown(box, { key: '1' })
    fireEvent.click(
      await within(box).findByRole('button', {
        name: new RegExp(i18n.t('decisions.deck.undo.undo'))
      })
    )
    await waitFor(() => expect(box.querySelector('button[data-option]')).not.toBeNull())

    fireEvent.keyDown(await focusRegion('dispatch:5'), { key: '1' })
    await within(box).findByRole('status')
    // 已经答了，行上不再写「等你回答」
    expect(screen.queryByText(i18n.t('matters.dispatch.state.awaiting_input'))).toBeNull()
    fireEvent.keyDown(box, { key: 'z' })
    await waitFor(() => expect(box.querySelector('button[data-option]')).not.toBeNull())
    expect(mattersApi.answerItemDispatch).not.toHaveBeenCalled()
  })

  test('刚答完时数字键不会落到别的卡上', async () => {
    pending.decisions = [answerCard(5, 7), answerCard(6, 8)]
    renderDetail({}, { items: [item(), item({ id: 8, title: '签合同' })] })
    const box = await focusRegion('dispatch:5')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fireEvent.keyDown(box, { key: '1' })
    fireEvent.keyDown(box, { key: '1' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000)
    })
    vi.useRealTimers()
    await waitFor(() => expect(mattersApi.answerItemDispatch).toHaveBeenCalledTimes(1))
    expect(mattersApi.answerItemDispatch.mock.calls[0]).toContain(5)
  })

  test('放一边：过了撤销时间收起，不发请求；再展开那条任务又能处理', async () => {
    pending.decisions = [answerCard(5, 7)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    renderDetail()
    const box = await focusRegion('dispatch:5')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fireEvent.keyDown(box, { key: 's' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000)
    })
    vi.useRealTimers()
    await waitFor(() => expect(openRows()).toEqual([]))
    expect(mattersApi.answerItemDispatch).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '推进联调' }))
    await openRegion('dispatch:5')
  })

  test('不可作答的卡放一边：没有撤销窗口，也能撤回', async () => {
    pending.decisions = [goneApproveCard()]
    renderDetail()
    const box = await openRegion('run:302')
    fireEvent.click(within(box).getByRole('button', { name: i18n.t('decisions.deck.exit.later') }))
    fireEvent.click(
      await within(box).findByRole('button', {
        name: new RegExp(i18n.t('decisions.deck.undo.undo'))
      })
    )
    await waitFor(() => expect(box.querySelector('button[data-option]')).not.toBeNull())
  })

  test('没发出去：卡片回到原来那一行，出全局提示，再点能重发', async () => {
    pending.decisions = [answerCard(5, 7), proposalCard(41)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    mattersApi.answerItemDispatch.mockRejectedValueOnce(new Error('down'))
    renderDetail()
    await answerFirstOption('dispatch:5')
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    await waitFor(() => expect(openRows()).toEqual(['proposal:41']))

    fireEvent.click(screen.getByRole('button', { name: '推进联调' }))
    const box = await openRegion('dispatch:5')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fireEvent.click(box.querySelector('button[data-option]')!)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000)
    })
    vi.useRealTimers()
    await waitFor(() => expect(mattersApi.answerItemDispatch).toHaveBeenCalledTimes(2))
    expect(mattersApi.answerItemDispatch.mock.calls[1]).toContain(5)
  })

  test('在别处已经处理了：这一行没有决定了，出全局提示带标题', async () => {
    pending.decisions = [answerCard(5, 7)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    mattersApi.answerItemDispatch.mockRejectedValue(
      Object.assign(new Error('x'), { code: 'E_INVALID_STATE' })
    )
    renderDetail()
    await answerFirstOption('dispatch:5')
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(useToastStore.getState().items[0]!.title).toContain('看板数据用哪个口径')
    await waitFor(() => expect(region('dispatch:5')).toBeNull())
  })

  test('StrictMode 下答完再到下一件，键盘照样归决定区', async () => {
    pending.decisions = [answerCard(5, 7), answerCard(6, 8)]
    renderDetail({}, { strict: true, items: [item(), item({ id: 8, title: '签合同' })] })
    await answerFirstOption('dispatch:5')
    await waitFor(() => expect(openRows()).toEqual(['8']))
    await waitFor(() => expect(region('dispatch:6')!.contains(document.activeElement)).toBe(true))
    fireEvent.keyDown(region('dispatch:6')!, { key: '1' })
    await within(region('dispatch:6')!).findByRole('status')
  })

  test('提醒：处理完了、改期、忽略，没有「去事项页」，也不多出一个放一边', async () => {
    pending.decisions = [reminderCard()]
    renderDetail()
    const box = await openRegion('signal:77')
    expect(
      within(box)
        .getAllByRole('button')
        .map((el) => el.textContent)
    ).toEqual([
      i18n.t('decisions.option.resolve'),
      i18n.t('decisions.option.snooze'),
      i18n.t('decisions.option.dismiss')
    ])
  })

  test('提案：「逐项看」打开审阅弹窗；弹窗开着时按键不动这里', async () => {
    pending.decisions = [proposalCard(41), answerCard(5, 7)]
    mattersApi.getUpdate.mockResolvedValue(reviewUpdate)
    renderDetail()
    const box = await openRegion('proposal:41')
    fireEvent.click(
      within(box).getByRole('button', { name: i18n.t('decisions.option.reviewItems') })
    )
    await waitFor(() => expect(mattersApi.getUpdate).toHaveBeenCalledTimes(1))
    const dialog = await screen.findByRole('dialog', {}, { timeout: 3000 })
    fireEvent.keyDown(dialog, { key: 'j' })
    fireEvent.keyDown(dialog, { key: '2' })
    expect(openRows()).toEqual(['proposal:41'])
    expect(within(box).queryByRole('status')).toBeNull()
  })

  test('R 展开最早那份提案所在的一行，焦点过去', async () => {
    pending.updates = [
      { id: 41, change_count: 3, created_at: 1, agent_run_id: 9, summary: null, is_stale: false }
    ]
    pending.decisions = [answerCard(5, 7), proposalCard(41)]
    renderDetail()
    await openRegion('dispatch:5')
    fireEvent.keyDown(document.body, { key: 'r' })
    await waitFor(() => expect(openRows()).toEqual(['proposal:41']))
    await waitFor(() => expect(document.activeElement).toBe(region('proposal:41')))
  })

  describe('从别处跳进来', () => {
    test('点名一份提案：打开审阅，同时展开它所在的那一行而不是最急的', async () => {
      pending.decisions = [answerCard(5, 7), proposalCard(41)]
      mattersApi.getUpdate.mockResolvedValue(reviewUpdate)
      const onReviewOpened = vi.fn()
      renderDetail({}, { links: { initialReviewId: 41, onReviewOpened } })
      expect(await screen.findByRole('dialog', {}, { timeout: 3000 })).toBeTruthy()
      await waitFor(() => expect(openRows()).toEqual(['proposal:41']))
      expect(onReviewOpened).toHaveBeenCalledTimes(1)
    })

    test('点名一条任务：展开它，里面就是要决定的内容', async () => {
      pending.decisions = [proposalCard(41), answerCard(5, 7)]
      renderDetail({}, { links: { initialItemId: 7 } })
      await openRegion('dispatch:5')
      expect(openRows()).toEqual(['7'])
    })
  })

  describe('键盘', () => {
    test('焦点在决定区里：J 去下一件，E 去写一句，Esc 先出输入框再收起', async () => {
      pending.decisions = [proposalCard(41), answerCard(5, 7)]
      renderDetail()
      fireEvent.keyDown(await focusRegion('proposal:41'), { key: 'j' })
      await waitFor(() => expect(openRows()).toEqual(['7']))
      await waitFor(() => expect(document.activeElement).toBe(region('dispatch:5')))
      expect(listNav).not.toHaveBeenCalled()

      const box = region('dispatch:5')!
      fireEvent.keyDown(box, { key: 'e' })
      const input = within(box).getByRole('textbox')
      await waitFor(() => expect(document.activeElement).toBe(input))
      fireEvent.keyDown(input, { key: 'Escape' })
      expect(document.activeElement).toBe(box)
      expect(openRows()).toEqual(['7'])
      fireEvent.keyDown(box, { key: 'Escape' })
      await waitFor(() => expect(openRows()).toEqual([]))
      expect(document.activeElement?.getAttribute('data-task-row')).toBe('7')
    })

    test('焦点不在决定区里：J 归事项清单，S 打开改状态', async () => {
      pending.decisions = [proposalCard(41), answerCard(5, 7)]
      renderDetail()
      await openRegion('proposal:41')
      fireEvent.keyDown(document.body, { key: 'j' })
      expect(listNav).toHaveBeenCalledWith(1)
      expect(openRows()).toEqual(['proposal:41'])
      fireEvent.keyDown(document.body, { key: 's' })
      expect(await screen.findByRole('menu')).toBeTruthy()
      expect(within(region('proposal:41')!).queryByRole('status')).toBeNull()
    })
  })
})

describe('写好的回信', () => {
  const CARD = 'item_draft:6'
  const sendBtn = (box: HTMLElement): HTMLElement =>
    box.querySelector<HTMLElement>('button[data-option="send"]')!
  const posts = (): [string, unknown][] =>
    assistantApi.mock.calls.flatMap(([path, init]) =>
      init?.method === 'POST'
        ? [[path.split('/').at(-1)!, JSON.parse(String(init.body)).body] as [string, unknown]]
        : []
    )
  /** 服务端：交出去以后队列里就没有这张卡，撤回才回来 */
  const serve = (settled: Record<string, unknown> = { state: 'sent' }): void => {
    const card = pending.decisions[0]
    assistantApi.mockImplementation((path) => {
      if (path.endsWith('/item-drafts/6/send')) {
        pending.decisions = pending.decisions.filter((row) => row !== card)
        return { state: 'sending', undo_ms: 10_000 }
      }
      if (path.endsWith('/item-drafts/6/undo')) {
        pending.decisions = [card, ...pending.decisions]
        return { state: 'ready' }
      }
      return path.endsWith('/item-drafts/6/settle') ? settled : null
    })
  }
  /** 刚展开的卡有一小段时间不接受发送 */
  const settleGuard = (): Promise<void> =>
    act(async () => void (await new Promise((done) => setTimeout(done, 450))))
  const run = (ms: number): Promise<void> =>
    act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

  test('收件人、抄送、主题、原消息和全文都在任务里；行上写明回信写好了', async () => {
    pending.decisions = [sendCard()]
    dispatchState.items = [dispatchRow({ id: 5, state: 'done', question: null })]
    renderDetail()
    const box = await openRegion(CARD)
    expect(within(box).getByText('林若溪：交换机什么时候能到？')).toBeTruthy()
    expect(within(box).getByText('发给 林若溪 · 抄送 苏蔓')).toBeTruthy()
    expect(within(box).getByText('Re: 交换机到货时间')).toBeTruthy()
    expect(within(box).getByText('不带附件')).toBeTruthy()
    expect(box.textContent).toContain(sendDto.send!.body)
    const row = box.closest('li')!
    expect(row.textContent).toContain(i18n.t('matters.tasks.replyReady'))
    expect(row.textContent).not.toContain(i18n.t('matters.tasks.assistantDone'))
    // 归我的任务，但等着我看的是助手写的；改标题、删除这些收进「更多」
    expect(
      within(row).getByRole('img', { name: i18n.t('matters.tasks.who.agentAsks') })
    ).toBeTruthy()
    expect(row.querySelector('[data-action="delete"]')).toBeNull()
  })

  test('按一次就交出去，原地倒数，撤回后改过的正文还在', async () => {
    pending.decisions = [sendCard(), proposalCard(41)]
    serve()
    renderDetail()
    const box = await openRegion(CARD)
    fireEvent.click(box.querySelector('button[data-option="edit"]')!)
    const input = within(box).getByRole('textbox')
    expect(document.activeElement).toBe(input)
    fireEvent.change(input, { target: { value: '周五到。' } })
    await settleGuard()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fireEvent.click(sendBtn(box))
    await run(3000)
    expect(posts()).toEqual([['send', '周五到。']])
    // 队列里已经没有这张卡，这一行还在原处
    expect(rowKeys()).toEqual(['7', 'proposal:41'])
    expect(openRows()).toEqual(['7'])
    expect(within(region(CARD)!).getByRole('status').textContent).toContain(
      '已排队 · 7 秒后发送 · 发给林若溪的邮件'
    )

    fireEvent.click(within(region(CARD)!).getByRole('button'))
    await run(100)
    vi.useRealTimers()
    expect(posts().map(([verb]) => verb)).toEqual(['send', 'undo'])
    expect(region(CARD)!.textContent).toContain('周五到。')
    expect(sendBtn(region(CARD)!)).toBeTruthy()
    expect(openRows()).toEqual(['7'])
  })

  test('倒数完就撤不回了，接着展开下一件；发出后不再问结果', async () => {
    pending.decisions = [sendCard(), proposalCard(41)]
    serve()
    renderDetail()
    const box = await focusRegion(CARD)
    await settleGuard()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fireEvent.keyDown(box, { key: 'Enter' })
    fireEvent.keyDown(box, { key: 'Enter' })
    await run(10_050)
    expect(openRows()).toEqual(['proposal:41'])
    await run(30_000)
    vi.useRealTimers()
    expect(posts().map(([verb]) => verb)).toEqual(['send', 'settle'])
    expect(region(CARD)).toBeNull()
  })

  test('没发出去：卡片回来，写明原因', async () => {
    pending.decisions = [sendCard()]
    const card = pending.decisions[0]
    serve()
    const send = assistantApi.getMockImplementation()!
    assistantApi.mockImplementation((path, init) => {
      if (!path.endsWith('/settle')) return send(path, init)
      pending.decisions = [card]
      return { state: 'ready', error_code: 'E_UPSTREAM', error_message: 'SMTP 554' }
    })
    renderDetail()
    const box = await openRegion(CARD)
    await settleGuard()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fireEvent.click(sendBtn(box))
    await run(12_000)
    vi.useRealTimers()
    expect(rowKeys()).toEqual(['7'])
    expect(useToastStore.getState().items).toHaveLength(1)
    fireEvent.click(document.querySelector('[data-task-row="7"]')!)
    expect(sendBtn(await openRegion(CARD))).toBeTruthy()
  })

  test('Esc 从正文里退出来：改动留着，这一行不收起', async () => {
    pending.decisions = [sendCard()]
    renderDetail()
    const box = await focusRegion(CARD)
    fireEvent.keyDown(box, { key: 'e' })
    const input = within(box).getByRole('textbox')
    fireEvent.change(input, { target: { value: '周五到。' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(within(box).queryByRole('textbox')).toBeNull()
    expect(box.textContent).toContain('周五到。')
    expect(openRows()).toEqual(['7'])
    expect(document.activeElement).toBe(box)
  })
})

describe('助手自己加进来的任务', () => {
  const added = { found_by: 'triage', created_by_kind: 'system', undo_suggestion_id: 31 } as const

  test('展开后能撤销添加，撤完刷新并提示', async () => {
    assistantApi.mockImplementation((path) => (path.endsWith('/undo') ? {} : null))
    const { client } = renderDetail({}, { items: [item(added)] })
    const refetch = vi.spyOn(client, 'invalidateQueries')
    fireEvent.click(await screen.findByRole('button', { name: '推进联调' }))
    fireEvent.click(await screen.findByRole('button', { name: i18n.t('matters.tasks.undoAdd') }))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(assistantApi.mock.calls.map(([path]) => path)).toContain(
      '/api/assistant/suggestions/31/undo'
    )
    expect(refetch).toHaveBeenCalled()
  })

  test('用户自己加的没有这个入口', async () => {
    renderDetail({}, { items: [item({ undo_suggestion_id: null })] })
    fireEvent.click(await screen.findByRole('button', { name: '推进联调' }))
    expect(
      await screen.findByRole('button', { name: i18n.t('matters.item.deleteItem') })
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: i18n.t('matters.tasks.undoAdd') })).toBeNull()
  })
})

describe('不进决策队列的提案', () => {
  const proposalSummary = (over: object = {}): object => ({
    id: 41,
    change_count: 3,
    created_at: 1,
    agent_run_id: 9,
    summary: null,
    is_stale: false,
    ...over
  })

  test('过期的提案没有卡：按 R 直接打开审阅弹窗', async () => {
    pending.updates = [proposalSummary({ is_stale: true })]
    mattersApi.getUpdate.mockResolvedValue({ ...reviewUpdate, is_stale: true })
    renderDetail()
    await screen.findByText('推进联调')
    fireEvent.keyDown(document.body, { key: 'r' })
    await waitFor(() => expect(mattersApi.getUpdate).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('dialog', {}, { timeout: 3000 })).toBeTruthy()
  })

  test('归档事项的提案没有卡：任务行的「去看提案」直接打开审阅弹窗', async () => {
    mattersApi.listUpdates.mockResolvedValue({ items: [proposalSummary()] } as never)
    mattersApi.getUpdate.mockResolvedValue(reviewUpdate)
    dispatchState.items = [dispatchRow({ id: 5, state: 'proposed', update_id: 41, question: null })]
    renderDetail({ archived_at: 5 })
    await screen.findByText('推进联调')
    fireEvent.click(await screen.findByText(i18n.t('matters.dispatch.review')))
    await waitFor(() => expect(mattersApi.getUpdate).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('dialog', {}, { timeout: 3000 })).toBeTruthy()
  })

  test('活跃事项里没过期、但不在队列里的提案：什么都不做', async () => {
    pending.updates = [proposalSummary()]
    pending.decisions = []
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    fireEvent.keyDown(document.body, { key: 'r' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(mattersApi.getUpdate).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('助手的步骤写在任务下面', () => {
  test('没有运行时不显示', async () => {
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    expect(screen.queryByTestId('matter-task-steps')).toBeNull()
  })

  test('按快照显示步骤；实时事件推进它；工作说明里的标记只当文本', async () => {
    pending.steps = [snapshot()]
    dispatchState.items = [dispatchRow({ id: 5, state: 'running', question: null })]
    const { client } = renderDetail()
    const section = await screen.findByTestId('matter-task-steps')
    expect(section.closest('[data-item="7"]')).not.toBeNull()
    expect(document.querySelector('[data-task-group="agent"] [data-item="7"]')).not.toBeNull()
    const work = await waitFor(() => {
      const el = section.querySelector('[data-work-text]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(work.textContent).toBe('<b>查最近的报价邮件</b>')
    expect(section.querySelector('b')).toBeNull()

    act(() =>
      applyRunStepMessage(
        client,
        {
          public_id: MATTER_ID,
          item_id: 7,
          dispatch_id: 5,
          run_id: 'job:900',
          events: [
            { seq: 3, at_ms: 2000, call_id: 'c1', type: 'tool-end', ok: true, duration_ms: 400 },
            { seq: 4, at_ms: 2001, call_id: 'c1', type: 'step-done' }
          ]
        },
        i18n.t.bind(i18n)
      )
    )
    await waitFor(() =>
      expect(section.querySelector('[data-step-id="c1"]')?.getAttribute('data-step-status')).toBe(
        'done'
      )
    )
  })

  test('跑完的一轮：任务行写「助手做完了」并能撤销，展开看到一行摘要', async () => {
    pending.steps = [
      snapshot({
        dispatch_state: 'done',
        outcome: 'completed',
        ended_at_ms: 3000,
        steps: [
          {
            call_id: 'c1',
            tool_name: 'email_search',
            caption: null,
            state: 'done',
            started_at_ms: 1000,
            duration_ms: 300
          }
        ]
      })
    ]
    dispatchState.items = [dispatchRow({ id: 5, state: 'done', question: null, ended_at: 3 })]
    mattersApi.patchItem.mockResolvedValue({ matter: matter(), undo: null })
    renderDetail({}, { items: [item({ status: 'done', completed_at: Date.now() })] })
    // 「已完成」默认收着，但助手刚做完的这一条要露出来
    const row = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-task-group="done"] [data-item="7"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(row.textContent).toContain('助手做完了')
    expect(screen.queryByTestId('matter-task-steps')).toBeNull()

    fireEvent.click(within(row).getByRole('button', { name: '推进联调' }))
    await waitFor(() => expect(row.querySelectorAll('[data-run-summary]')).toHaveLength(1))

    fireEvent.click(within(row).getByRole('button', { name: '撤销「推进联调」的完成' }))
    await waitFor(() =>
      expect(mattersApi.patchItem).toHaveBeenCalledWith(
        MATTER_ID,
        7,
        { status: 'open', completed_at: null },
        { expectedVersion: 3 }
      )
    )
  })

  test('在等同一件事里的另一轮：任务行写明在等', async () => {
    pending.steps = [
      snapshot({
        dispatch_state: 'queued',
        outcome: 'queued',
        waiting_on: 'same_matter',
        steps: []
      })
    ]
    dispatchState.items = [dispatchRow({ id: 5, state: 'queued', question: null })]
    renderDetail()
    expect(await screen.findByText(i18n.t('assistant.task.waitingSameMatter'))).toBeTruthy()
  })

  test('排队但没有在等别的一轮：只写排队中', async () => {
    dispatchState.items = [dispatchRow({ id: 5, state: 'queued', question: null })]
    renderDetail()
    expect(await screen.findByText(i18n.t('matters.dispatch.state.queued'))).toBeTruthy()
    expect(screen.queryByText(i18n.t('assistant.task.waitingSameMatter'))).toBeNull()
  })

  test('任务行的助手标记：有快照的行按快照的状态画，没有快照也没有徽标的行不画', async () => {
    pending.steps = [snapshot()]
    dispatchState.items = [dispatchRow({ id: 5, state: 'running', question: null })]
    renderDetail()
    await screen.findByTestId('matter-task-steps')
    const block = document.querySelector('[data-item="7"]')!
    await waitFor(() =>
      expect(block.querySelector('.aa-root[data-state]')?.getAttribute('data-state')).toBe(
        'running'
      )
    )
  })
})

function dispatchRow(over: Partial<MatterItemDispatch> = {}): MatterItemDispatch {
  return {
    id: 31,
    matter_id: 42,
    item_id: 7,
    state: 'awaiting_input',
    executor_kind: 'agent',
    executor_id: 'matter_followup',
    exec_profile: 'propose_only',
    question: { question: '要按哪一版报价发？' },
    answers: [],
    update_id: null,
    async_job_id: 900,
    attempt_count: 1,
    error: null,
    created_by_kind: 'user',
    created_by_id: null,
    dispatched_at: 1,
    awaiting_since: 2,
    delivered_at: null,
    ended_at: null,
    created_at: 1,
    updated_at: 2,
    ...over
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
    public_id: MATTER_ID,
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
