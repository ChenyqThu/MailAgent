// @vitest-environment happy-dom
//
// 事项页的「需要你」、任务行上的助手步骤和标记（阶段 1B 契约 5、7）：
// 没有别的作答入口；「去回答」「审阅」和 R 只把卡提到牌堆最前；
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
  reminderDto,
  reviewDto
} from '../../../shared/decisions/fixtures'

const { mattersApi, dispatchMutate, dispatchState, pending, navigate, listNav } = vi.hoisted(
  () => ({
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
  })
)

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
  pending.updates = []
  pending.decisions = []
  pending.steps = []
  dispatchState.items = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = new URL(String(input)).pathname
      const data = path.endsWith('/decisions')
        ? { items: pending.decisions, generated_at_ms: 0, truncated: false }
        : { items: pending.steps }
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

/** 把焦点放进牌堆，等它认领键盘 */
async function focusDeck(): Promise<HTMLElement> {
  const deck = document.querySelector<HTMLElement>('[data-deck]')!
  act(() => deck.focus())
  await waitFor(() => expect(deck.getAttribute('data-keyboard')).toBe('claimed'))
  return deck
}

const frontCardId = (): string | null =>
  document.querySelector('[data-slot="0"] [data-card]')?.getAttribute('data-card') ?? null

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
  { strict = false, items = [item()] }: { strict?: boolean; items?: MatterItem[] } = {}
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
        <MatterDetail matterId={MATTER_ID} onBack={vi.fn()} onRemoved={vi.fn()} />
      </QueryClientProvider>
    </SharedMotionContext.Provider>
  )
  // 产品的两个入口都包着 StrictMode：开发模式下新出现的元素会多走一遍 ref 的清理和设置
  const view = render(strict ? <StrictMode>{tree}</StrictMode> : tree)
  return { client, unmount: view.unmount }
}

describe('需要你', () => {
  test('提案条和回答框都没有了；有待办时「需要我」里是这件事项自己的牌', async () => {
    pending.updates = [{ id: 41, change_count: 3, created_at: 1, agent_run_id: 9, summary: null }]
    pending.decisions = [proposalCard(41)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    renderDetail()
    await screen.findByText('推进联调')
    const deck = await screen.findByTestId('matter-needs-me')
    expect(within(deck).getByText('截止顺延到下周二，加上法务干系人')).toBeTruthy()

    expect(screen.queryByText(/提出了/)).toBeNull()
    fireEvent.click(screen.getByText(i18n.t('agentActivity.goAnswer')))
    expect(screen.queryByTestId('item-dispatch-answer')).toBeNull()
    expect(screen.queryByLabelText('回答 Agent 的提问')).toBeNull()
    expect(dispatchMutate).not.toHaveBeenCalled()
  })

  test('没有待办时整节不显示', async () => {
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    expect(screen.queryByTestId('matter-needs-me')).toBeNull()
  })

  test('「去回答」把这条派发的卡提到最前，焦点进牌堆，不发出任何作答', async () => {
    pending.decisions = [proposalCard(41), answerCard(5, 7)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(frontCardId()).toBe('proposal:41'))

    fireEvent.click(screen.getByText(i18n.t('agentActivity.goAnswer')))
    await waitFor(() => expect(frontCardId()).toBe('dispatch:5'))
    expect(document.activeElement?.closest('[data-deck]')).not.toBeNull()
    expect(dispatchMutate).not.toHaveBeenCalled()
  })

  test('牌堆里没有那张卡（还没读到、或已不在待办里）：点「去回答」什么也不发生', async () => {
    pending.decisions = [proposalCard(41)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(frontCardId()).toBe('proposal:41'))

    fireEvent.click(screen.getByText(i18n.t('agentActivity.goAnswer')))
    expect(frontCardId()).toBe('proposal:41')
    expect(screen.queryByTestId('item-dispatch-answer')).toBeNull()
  })

  test('焦点不在牌堆里时键归事项页：body 上按 J 牌堆不动，按 S 打开改状态而不是把前牌放一边', async () => {
    pending.decisions = [proposalCard(41), answerCard(5, 7)]
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(frontCardId()).toBe('proposal:41'))
    document.body.focus()

    fireEvent.keyDown(document.body, { key: 'j' })
    expect(frontCardId()).toBe('proposal:41')
    fireEvent.keyDown(document.body, { key: 's' })
    expect(frontCardId()).toBe('proposal:41')
    expect(document.querySelector('[data-deck-notice]')).toBeNull()
    expect(await screen.findByRole('menu')).toBeTruthy()
  })

  test('焦点进了牌堆才接键；焦点离开牌堆后不再接键', async () => {
    pending.decisions = [proposalCard(41), answerCard(5, 7)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(frontCardId()).toBe('proposal:41'))

    fireEvent.click(screen.getByText(i18n.t('agentActivity.goAnswer')))
    await waitFor(() => expect(frontCardId()).toBe('dispatch:5'))
    const deck = document.querySelector<HTMLElement>('[data-deck]')!
    await waitFor(() => expect(deck.getAttribute('data-keyboard')).toBe('claimed'))
    fireEvent.keyDown(document.activeElement ?? deck, { key: 'j' })
    await waitFor(() => expect(frontCardId()).toBe('proposal:41'))

    act(() => (document.activeElement as HTMLElement).blur())
    await waitFor(() => expect(deck.getAttribute('data-keyboard')).toBeNull())
    fireEvent.keyDown(document.body, { key: 'j' })
    expect(frontCardId()).toBe('proposal:41')
  })

  test('放一边的卡：点「去回答」取回到最前，焦点进牌堆（这一节原先是隐藏的）', async () => {
    pending.decisions = [answerCard(5, 7)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(frontCardId()).toBe('dispatch:5'))
    const deck = await focusDeck()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fireEvent.keyDown(deck, { key: 's' })
    // 放一边也有撤销窗口，过了以后这一节才没有东西可显示
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000)
    })
    vi.useRealTimers()
    await waitFor(() => expect(screen.queryByTestId('matter-needs-me')).toBeNull())

    fireEvent.click(screen.getByText(i18n.t('agentActivity.goAnswer')))
    await waitFor(() => expect(frontCardId()).toBe('dispatch:5'))
    await waitFor(() => expect(document.activeElement?.closest('[data-deck]')).not.toBeNull())
  })

  test('StrictMode 下取回放一边的卡：这一节重新出现后，牌堆认领键盘', async () => {
    pending.decisions = [answerCard(5, 7)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    renderDetail({}, { strict: true })
    await screen.findByText('推进联调')
    await waitFor(() => expect(frontCardId()).toBe('dispatch:5'))
    const deck = await focusDeck()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fireEvent.keyDown(deck, { key: 's' })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000)
    })
    vi.useRealTimers()
    await waitFor(() => expect(screen.queryByTestId('matter-needs-me')).toBeNull())

    fireEvent.click(screen.getByText(i18n.t('agentActivity.goAnswer')))
    await waitFor(() => expect(frontCardId()).toBe('dispatch:5'))
    await waitFor(() => expect(document.activeElement?.closest('[data-deck]')).not.toBeNull())
    await waitFor(() =>
      expect(document.querySelector('[data-deck]')?.getAttribute('data-keyboard')).toBe('claimed')
    )
  })

  test('用鼠标点选项作答后焦点留在牌堆里，不掉到 body；焦点离开后 J 归事项页', async () => {
    pending.decisions = [proposalCard(41), answerCard(5, 7)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(frontCardId()).toBe('proposal:41'))
    const front = document.querySelector<HTMLElement>('[data-slot="0"]')!
    const accept = within(front).getByRole('button', {
      name: new RegExp(i18n.t('decisions.option.accept'))
    })
    // 真实的鼠标点击会先让按钮拿到焦点
    act(() => accept.focus())
    fireEvent.click(accept)
    await waitFor(() => expect(frontCardId()).toBe('dispatch:5'))
    await waitFor(() =>
      expect(document.querySelectorAll('[data-card="proposal:41"]')).toHaveLength(0)
    )
    // 带着焦点的按钮随卡片移除时，牌堆把焦点接回自己的容器：键盘归属不靠残留的状态
    await waitFor(() => expect(document.activeElement?.closest('[data-deck]')).not.toBeNull())
    expect(document.querySelector('[data-deck]')?.getAttribute('data-keyboard')).toBe('claimed')

    act(() => (document.activeElement as HTMLElement).blur())
    await waitFor(() =>
      expect(document.querySelector('[data-deck]')?.getAttribute('data-keyboard')).toBeNull()
    )
    listNav.mockClear()
    fireEvent.keyDown(document.body, { key: 'j' })
    expect(listNav).toHaveBeenCalledWith(1)
    expect(frontCardId()).toBe('dispatch:5')
  })

  test('只剩一张不可作答的卡：放一边后这一节还在，有「撤销」，点了卡片回来', async () => {
    pending.decisions = [goneApproveCard()]
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(frontCardId()).toBe('run:302'))
    const front = document.querySelector<HTMLElement>('[data-slot="0"]')!
    fireEvent.click(
      within(front).getByRole('button', { name: i18n.t('decisions.deck.exit.later') })
    )
    await waitFor(() => expect(document.querySelectorAll('[data-card="run:302"]')).toHaveLength(0))

    const section = screen.getByTestId('matter-needs-me')
    fireEvent.click(
      within(section).getByRole('button', { name: i18n.t('decisions.deck.undo.undo') })
    )
    await waitFor(() => expect(frontCardId()).toBe('run:302'))
  })

  test('最后一张卡普通作答：撤销窗口里有「撤销」，窗口结束交给出口后这一节照旧消失', async () => {
    pending.decisions = [answerCard(5, 7)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(frontCardId()).toBe('dispatch:5'))
    const deck = await focusDeck()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    fireEvent.keyDown(deck, { key: '1' })
    const section = screen.getByTestId('matter-needs-me')
    expect(
      within(section).getByRole('button', { name: i18n.t('decisions.deck.undo.undo') })
    ).toBeTruthy()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000)
    })
    vi.useRealTimers()
    await waitFor(() => expect(mattersApi.answerItemDispatch).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByTestId('matter-needs-me')).toBeNull())
  })

  test('作答在撤销窗口里时点「去回答」：不出第二张', async () => {
    pending.decisions = [answerCard(5, 7)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(frontCardId()).toBe('dispatch:5'))
    const deck = await focusDeck()
    fireEvent.keyDown(deck, { key: '1' })
    await waitFor(() =>
      expect(document.querySelectorAll('[data-card="dispatch:5"]')).toHaveLength(0)
    )
    expect(mattersApi.answerItemDispatch).not.toHaveBeenCalled()

    fireEvent.click(screen.getByText(i18n.t('agentActivity.goAnswer')))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(document.querySelectorAll('[data-card="dispatch:5"]')).toHaveLength(0)
  })

  test('最后一张卡作答后，撤销窗口里这一节还在，按 Z 能撤回', async () => {
    pending.decisions = [answerCard(5, 7)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(frontCardId()).toBe('dispatch:5'))
    const deck = await focusDeck()
    fireEvent.keyDown(deck, { key: '1' })
    await waitFor(() =>
      expect(document.querySelectorAll('[data-card="dispatch:5"]')).toHaveLength(0)
    )
    // 牌堆里已经没有卡，但作答还在撤销窗口里：这一节不能消失
    expect(screen.getByTestId('matter-needs-me')).toBeTruthy()

    fireEvent.keyDown(deck, { key: 'z' })
    await waitFor(() => expect(frontCardId()).toBe('dispatch:5'))
    expect(mattersApi.answerItemDispatch).not.toHaveBeenCalled()
  })

  /** 在牌堆里选第一个备选项，等撤销窗口过完、出口返回 */
  async function answerFirstOption(): Promise<void> {
    const deck = await focusDeck()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      fireEvent.keyDown(deck, { key: '1' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000)
      })
    } finally {
      vi.useRealTimers()
    }
  }

  test('只有一张卡，作答后出口说「已在别处处理」：这一节消失，出全局提示带卡片标题', async () => {
    pending.decisions = [answerCard(5, 7)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    mattersApi.answerItemDispatch.mockRejectedValue(
      Object.assign(new Error('x'), { code: 'E_INVALID_STATE' })
    )
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(frontCardId()).toBe('dispatch:5'))
    await answerFirstOption()

    await waitFor(() => expect(mattersApi.answerItemDispatch).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.queryByTestId('matter-needs-me')).toBeNull())
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(useToastStore.getState().items[0]!.title).toContain('看板数据用哪个口径')
  })

  test('还有别的卡时被撤下一张：紧凑牌堆不显示通知，同样出全局提示', async () => {
    pending.decisions = [proposalCard(41), answerCard(5, 7)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    mattersApi.answerItemDispatch.mockImplementation(async () => {
      // 别处已经处理了：读模型不再列这张卡
      pending.decisions = [proposalCard(41)]
      throw Object.assign(new Error('x'), { code: 'E_INVALID_STATE' })
    })
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(frontCardId()).toBe('proposal:41'))
    fireEvent.click(screen.getByText(i18n.t('agentActivity.goAnswer')))
    await waitFor(() => expect(frontCardId()).toBe('dispatch:5'))
    await answerFirstOption()

    await waitFor(() => expect(mattersApi.answerItemDispatch).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(useToastStore.getState().items[0]!.title).toContain('看板数据用哪个口径')
    // 另一张卡还在牌堆里
    expect(frontCardId()).toBe('proposal:41')
  })

  test('事项页的提醒卡：处理完了、改期、忽略，没有「去事项页」', async () => {
    pending.decisions = [reminderCard()]
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(frontCardId()).toBe('signal:77'))
    const deck = screen.getByTestId('matter-needs-me')
    const front = deck.querySelector<HTMLElement>('[data-slot="0"]')!
    fireEvent.click(
      within(front).getByRole('button', { name: i18n.t('decisions.deck.option.more') })
    )
    const items = (await within(front).findAllByRole('menuitem')).map((el) => el.textContent ?? '')
    expect(items.some((text) => text.includes(i18n.t('decisions.option.snooze')))).toBe(true)
    expect(items.some((text) => text.includes(i18n.t('decisions.option.dismiss')))).toBe(true)
    expect(front.textContent).toContain(i18n.t('decisions.option.resolve'))
    expect(deck.textContent).not.toContain(i18n.t('decisions.option.openMatter'))
  })

  test('事项页的提案卡：打开选项叫「逐项看」，点它打开审阅弹窗', async () => {
    pending.decisions = [proposalCard(41)]
    mattersApi.getUpdate.mockResolvedValue(reviewUpdate)
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(frontCardId()).toBe('proposal:41'))
    const front = screen
      .getByTestId('matter-needs-me')
      .querySelector<HTMLElement>('[data-slot="0"]')!
    fireEvent.click(
      within(front).getByRole('button', { name: i18n.t('decisions.deck.option.more') })
    )
    fireEvent.click(
      await within(front).findByRole('menuitem', {
        name: new RegExp(`^${i18n.t('decisions.option.reviewItems')}`)
      })
    )
    await waitFor(() => expect(mattersApi.getUpdate).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('dialog', {}, { timeout: 3000 })).toBeTruthy()
  })

  test('牌堆消失时焦点还在里面的按钮上：之后牌堆再出现，焦点在 body 上，键仍归事项页', async () => {
    pending.decisions = [answerCard(5, 7)]
    dispatchState.items = [dispatchRow({ id: 5, state: 'awaiting_input' })]
    const { client } = renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(frontCardId()).toBe('dispatch:5'))
    const deck = await focusDeck()
    // 焦点落在牌面的按钮上，答完这张卡后这个按钮会随这一节一起从文档里移除
    const button = deck.querySelector<HTMLElement>('[data-slot="0"] button[data-option]')!
    act(() => button.focus())
    expect(document.activeElement).toBe(button)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      pending.decisions = []
      fireEvent.keyDown(button, { key: '1' })
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6000)
      })
    } finally {
      vi.useRealTimers()
    }
    await waitFor(() => expect(screen.queryByTestId('matter-needs-me')).toBeNull())
    expect(document.activeElement).toBe(document.body)

    pending.decisions = [proposalCard(41)]
    await act(async () => {
      await client.invalidateQueries()
    })
    await waitFor(() => expect(frontCardId()).toBe('proposal:41'))
    expect(document.activeElement).toBe(document.body)

    fireEvent.keyDown(document.body, { key: 'j' })
    expect(listNav).toHaveBeenCalledWith(1)
    expect(document.querySelector('[data-deck]')?.getAttribute('data-keyboard')).toBeNull()
    fireEvent.keyDown(document.body, { key: 's' })
    expect(await screen.findByRole('menu')).toBeTruthy()
    expect(document.querySelector('[data-deck-notice]')).toBeNull()
  })

  test('审阅弹窗开着时，J、K 和数字键不动牌堆', async () => {
    pending.decisions = [proposalCard(41), answerCard(5, 7)]
    mattersApi.getUpdate.mockResolvedValue(reviewUpdate)
    renderDetail()
    await screen.findByText('推进联调')
    await waitFor(() => expect(frontCardId()).toBe('proposal:41'))
    const deck = screen.getByTestId('matter-needs-me')
    fireEvent.click(
      within(deck).getByRole('button', { name: i18n.t('decisions.deck.option.more') })
    )
    fireEvent.click(
      await within(deck).findByRole('menuitem', {
        name: new RegExp(i18n.t('decisions.option.reviewItems'))
      })
    )
    const dialog = await screen.findByRole('dialog', {}, { timeout: 3000 })

    fireEvent.keyDown(dialog, { key: 'j' })
    fireEvent.keyDown(dialog, { key: '2' })
    fireEvent.keyDown(dialog, { key: 'k' })
    expect(frontCardId()).toBe('proposal:41')
    expect(dispatchMutate).not.toHaveBeenCalled()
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

  test('归档事项的提案没有卡：行动项行的「去看提案」直接打开审阅弹窗', async () => {
    mattersApi.listUpdates.mockResolvedValue({ items: [proposalSummary()] } as never)
    mattersApi.getUpdate.mockResolvedValue(reviewUpdate)
    dispatchState.items = [dispatchRow({ id: 5, state: 'proposed', update_id: 41, question: null })]
    renderDetail({ archived_at: 5 })
    await screen.findByText('推进联调')
    fireEvent.click(await screen.findByText(i18n.t('matters.dispatch.review')))
    await waitFor(() => expect(mattersApi.getUpdate).toHaveBeenCalledTimes(1))
    expect(await screen.findByRole('dialog', {}, { timeout: 3000 })).toBeTruthy()
  })

  test('活跃事项里没过期、但不在牌堆里的提案：什么都不做', async () => {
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
