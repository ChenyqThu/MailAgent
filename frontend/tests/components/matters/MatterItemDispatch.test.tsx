// @vitest-environment happy-dom
//
// 任务展开后的「交给助手」「停下」「我来做」和执行历史：
//
//   ① 只有行动项有，而且事项助手开着（或以前交过）时才有；
//   ② 不选也能直接交；不把「怎么做」单独传出去，服务端按这条任务自己的设置定；
//   ③ 有一轮在进行时不给「交给助手」，点了必然被拒；
//   ④「等你回答」和「失败」的说法不同，而且同一个状态只说一次；
//   ⑤ `edit_with_approval` 在词表里但不给选；
//   ⑥ 执行历史每一轮能点进那一轮的对话，配不到就没有按钮。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import type { ChatSessionListItem } from '@shared/api/types/chat'
import type { Matter, MatterItem, MatterItemDispatch } from '@shared/api/types/matter'
import i18n from '@shared/i18n'
import { __resetDeferredCommits } from '@shared/lib/deferredCommit'
import { toastInfo } from '@shared/state/toast'
import { resetMatterWorkspace } from '@shared/components/matters/matterWorkspaceStore'

const {
  mattersApi,
  dispatchMutate,
  flags,
  dispatchState,
  mailApi,
  sessionState,
  openAgentSession,
  toastPush,
  getProactiveSettings,
  setItemOwner
} = vi.hoisted(() => ({
  setItemOwner: vi.fn(),
  getProactiveSettings: vi.fn(),
  mattersApi: {
    get: vi.fn(),
    patch: vi.fn(),
    patchItem: vi.fn(),
    deleteItem: vi.fn(),
    listUpdates: vi.fn(async () => ({ items: [] })),
    getUpdate: vi.fn(),
    listResources: vi.fn(async () => []),
    listStakeholders: vi.fn(async () => []),
    cancelItemDispatch: vi.fn()
  },
  dispatchMutate: vi.fn(),
  flags: { matterAgentEnabled: true },
  dispatchState: { items: [] as MatterItemDispatch[] },
  sessionState: { rows: [] as ChatSessionListItem[] },
  mailApi: { chat: { listAllSessions: vi.fn() } },
  openAgentSession: vi.fn(),
  toastPush: vi.fn()
}))

vi.mock('@shared/components/matters/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shared/components/matters/hooks')>()
  return {
    ...actual,
    useMatterChatApi: () => ({ contextSnapshot: vi.fn(), applyUndo: vi.fn() }),
    useMattersApi: () => mattersApi,
    useMatterFlags: () => ({
      mattersEnabled: true,
      matterAgentEnabled: flags.matterAgentEnabled
    }),
    useMatterRuns: () => ({ data: undefined, isLoading: false }),
    useMatterPendingUpdates: () => ({ data: undefined, isLoading: false }),
    useStartMatterRun: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
    useMatterAgentProfiles: () => ({
      data: [{ id: 'vendor-agent', type: 'custom', enabled: true, title: '供应链 Agent' }],
      isLoading: false
    }),
    useMatterItemDispatches: () => ({ data: dispatchState.items, isLoading: false }),
    useItemDispatchAction: () => ({ mutateAsync: dispatchMutate, isPending: false })
  }
})
vi.mock('@shared/api/assistant', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/api/assistant')>()),
  getProactiveSettings,
  setItemOwner
}))
vi.mock('@shared/state/toast', () => ({
  useToastStore: { getState: () => ({ push: toastPush, dismiss: vi.fn() }) },
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastInfo: vi.fn()
}))
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => mailApi }))
vi.mock('@shared/state/ai-chat-panel', async (importOriginal) => {
  // 只换掉「打开这场会话」这一个动作 —— `useAIChatPanel` 是 MatterDetail 自己在用的真 store。
  const actual = await importOriginal<typeof import('@shared/state/ai-chat-panel')>()
  return { ...actual, requestOpenAgentSession: openAgentSession }
})
// `useRouter` 是 P2-L10 起 ResourceDrawer 走资料库深链要的（`router.history.push`）。
// 本用例不点深链，但整模块替换缺一个导出就是 import 期报错，MatterDetail 整棵树渲不出来。
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useRouter: () => ({ history: { push: vi.fn() } })
}))

const { MatterDetail } = await import('@shared/components/matters/MatterDetail')

await i18n.changeLanguage('zh-CN')

beforeEach(() => {
  vi.clearAllMocks()
  __resetDeferredCommits()
  resetMatterWorkspace()
  flags.matterAgentEnabled = true
  dispatchState.items = []
  sessionState.rows = []
  mailApi.chat.listAllSessions.mockImplementation(async () => sessionState.rows)
  dispatchMutate.mockResolvedValue({})
  setItemOwner.mockResolvedValue({})
  getProactiveSettings.mockResolvedValue({ autonomy: 'proactive' })
  mattersApi.patch.mockResolvedValue({ matter: matter() })
  mattersApi.patchItem.mockResolvedValue({ matter: matter() })
  mattersApi.listResources.mockResolvedValue([])
  mattersApi.listStakeholders.mockResolvedValue([])
})

afterEach(cleanup)

/** 派发方式、动作和执行历史都在展开的任务里 */
async function openTask(title = '推进联调'): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: title }))
}

/** 操作行里的一个按钮 */
const action = (id: string): HTMLButtonElement | null =>
  document.querySelector(`[data-action="${id}"]`)
const actionIds = (): (string | null)[] =>
  [...document.querySelectorAll('[data-action]')].map((el) => el.getAttribute('data-action'))

/** 点开「交给助手」 */
async function openHandoff(): Promise<HTMLElement> {
  fireEvent.click(action('hand-off')!)
  return screen.findByTestId('task-handoff-panel')
}

const confirmHandoff = (panel: HTMLElement): void => {
  fireEvent.click(within(panel).getByRole('button', { name: i18n.t('matters.dispatch.confirm') }))
}

describe('交给助手', () => {
  test('只有行动项有；阻塞没有', async () => {
    renderDetail({ items: [item({ id: 7 }), item({ id: 8, kind: 'blocker', title: '等排期' })] })
    await openTask()
    expect(actionIds()).toEqual(['hand-off', 'rename', 'describe', 'add-dep', 'move', 'delete'])
    fireEvent.click(screen.getByRole('button', { name: /等排期/ }))
    await waitFor(() => expect(actionIds()).toEqual(['rename', 'describe', 'move', 'delete']))
    // 阻塞说的是这件事项本身，不能单独移走。
    expect(action('move')!.getAttribute('aria-disabled')).toBe('true')
  })

  test('事项助手关着且没交过：没有这些入口', async () => {
    flags.matterAgentEnabled = false
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()
    expect(actionIds()).toEqual(['rename', 'describe', 'move', 'delete'])
  })

  test('点开不用选就能交；成功后收起', async () => {
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()
    confirmHandoff(await openHandoff())
    await waitFor(() => expect(setItemOwner).toHaveBeenCalledWith('MAT-0042', 7, 'agent'))
    expect(dispatchMutate).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByTestId('task-handoff-panel')).toBeNull())
  })

  test('选了自定义 Agent：派给它再改归属，不传「怎么做」', async () => {
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()
    const panel = await openHandoff()
    fireEvent.click(within(panel).getByLabelText(i18n.t('matters.dispatch.executor')))
    fireEvent.click(await screen.findByRole('option', { name: '供应链 Agent' }))
    confirmHandoff(panel)
    await waitFor(() => expect(setItemOwner).toHaveBeenCalledWith('MAT-0042', 7, 'agent'))
    expect(dispatchMutate).toHaveBeenCalledWith({
      matterId: 'MAT-0042',
      itemId: 7,
      action: 'dispatch',
      executorId: 'vendor-agent'
    })
    expect(dispatchMutate.mock.invocationCallOrder[0]).toBeLessThan(
      setItemOwner.mock.invocationCallOrder[0]!
    )
  })

  test('换了执行者，「怎么做」跟着它单独设的档位', async () => {
    getProactiveSettings.mockResolvedValue({
      autonomy: 'proactive',
      agent_autonomy: { 'vendor-agent': 'careful' }
    })
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()
    const panel = await openHandoff()
    const profile = await screen.findByLabelText(i18n.t('matters.dispatch.profile'))
    await waitFor(() =>
      expect(profile.textContent).toContain(i18n.t('matters.dispatch.profiles.autonomous'))
    )
    fireEvent.click(within(panel).getByLabelText(i18n.t('matters.dispatch.executor')))
    fireEvent.click(await screen.findByRole('option', { name: '供应链 Agent' }))
    expect(profile.textContent).toContain(i18n.t('matters.dispatch.profiles.propose_only'))
  })

  test('没交成功：说明原因，选项不收起，也不改归属', async () => {
    dispatchMutate.mockRejectedValue(
      Object.assign(new Error('item 7 already has an active dispatch'), {
        code: 'E_DISPATCH_ACTIVE'
      })
    )
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()
    const panel = await openHandoff()
    fireEvent.click(within(panel).getByLabelText(i18n.t('matters.dispatch.executor')))
    fireEvent.click(await screen.findByRole('option', { name: '供应链 Agent' }))
    confirmHandoff(panel)
    await waitFor(() => expect(toastPush).toHaveBeenCalledTimes(1))
    expect(toastPush.mock.calls[0]![0]).toMatchObject({
      title: i18n.t('matters.dispatch.actionFailed'),
      detail: i18n.t('matters.errors.dispatchActive')
    })
    expect(screen.getByTestId('task-handoff-panel')).toBeTruthy()
    expect(setItemOwner).not.toHaveBeenCalled()
  })

  test('归属改了但没能开始：单独提示一句', async () => {
    setItemOwner.mockResolvedValue({ dispatch_error_code: 'E_DISPATCH_FAILED' })
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()
    confirmHandoff(await openHandoff())
    await waitFor(() => expect(toastPush).toHaveBeenCalledTimes(1))
    expect(toastPush.mock.calls[0]![0]).toMatchObject({
      title: i18n.t('matters.assistant.owner.dispatchFailed')
    })
  })

  test('进行中不能再点', async () => {
    let finish!: (value: unknown) => void
    setItemOwner.mockReturnValue(new Promise((resolve) => (finish = resolve)))
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()
    const panel = await openHandoff()
    confirmHandoff(panel)
    await waitFor(() => expect(action('hand-off')!.disabled).toBe(true))
    confirmHandoff(panel)
    expect(setItemOwner).toHaveBeenCalledTimes(1)
    await act(async () => finish({}))
  })

  test('做完的任务没有这些入口', async () => {
    renderDetail({ items: [item({ id: 7, status: 'done', owner_kind: 'agent' })] })
    fireEvent.click(await screen.findByRole('button', { name: /^已完成/ }))
    await openTask()
    expect(actionIds()).toEqual(['rename', 'describe', 'add-dep', 'move', 'delete'])
  })

  test('只给两种做法：edit_with_approval 不给选', async () => {
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()
    const panel = await openHandoff()
    fireEvent.click(within(panel).getByLabelText(i18n.t('matters.dispatch.profile')))
    expect(await screen.findAllByRole('option')).toHaveLength(2)
    expect(screen.queryByText(i18n.t('matters.dispatch.profiles.edit_with_approval'))).toBeNull()
  })

  test.each([
    ['主动', 'proactive', undefined, 'autonomous'],
    ['谨慎', 'careful', undefined, 'propose_only'],
    ['主动，但任务上选过只提案', 'proactive', 'propose_only', 'propose_only'],
    ['谨慎，但任务上选过自动采纳', 'careful', 'autonomous', 'autonomous']
  ] as const)(
    '「怎么做」显示的是实际会生效的那一档：%s',
    async (_label, autonomy, chosen, shown) => {
      getProactiveSettings.mockResolvedValue({ autonomy })
      renderDetail({ items: [item({ id: 7, exec_profile: chosen })] })
      await openTask()
      await openHandoff()
      const trigger = await screen.findByLabelText(i18n.t('matters.dispatch.profile'))
      await waitFor(() =>
        expect(trigger.textContent).toContain(i18n.t(`matters.dispatch.profiles.${shown}`))
      )
    }
  )

  test('设置没读到时只说按助手设置，不猜是哪一档', async () => {
    getProactiveSettings.mockRejectedValue(new Error('offline'))
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()
    await openHandoff()
    const trigger = await screen.findByLabelText(i18n.t('matters.dispatch.profile'))
    await waitFor(() => expect(getProactiveSettings).toHaveBeenCalled())
    expect(trigger.textContent).toContain(i18n.t('matters.dispatch.profileFromSettings'))
  })
})

describe('任务是怎么来的', () => {
  test.each([
    ['助手直接加的', { found_by: 'triage', created_by_kind: 'system' }, '助手加的'],
    ['助手建议、我开始的', { found_by: 'triage', created_by_kind: 'user' }, '助手建议'],
    ['快速添加的', { found_by: 'quick_add', created_by_kind: 'user' }, '快速添加']
  ] as const)('%s：展开后写一处', async (_label, from, text) => {
    renderDetail({ items: [item({ id: 7, ...from })] })
    await openTask()
    expect(screen.getAllByText(text)).toHaveLength(1)
  })
})

describe('进行中的一轮', () => {
  const rowText = (): string => document.querySelector('[data-item="7"]')!.textContent ?? ''
  const times = (text: string): number => rowText().split(text).length - 1

  test('等你回答和失败的说法不同，展开后也只说一次', async () => {
    dispatchState.items = [dispatchRow({ id: 31, item_id: 7, state: 'awaiting_input' })]
    const view = renderDetail({ items: [item({ id: 7, owner_kind: 'agent' })] })
    await openTask()
    expect(times(i18n.t('matters.dispatch.state.awaiting_input'))).toBe(1)
    // 停在等你：能收回来自己做，不能再交一次
    expect(actionIds().slice(0, 2)).toEqual(['take-back', 'rename'])
    view.unmount()
    resetMatterWorkspace()

    dispatchState.items = [
      dispatchRow({ id: 32, item_id: 7, state: 'failed', question: null, ended_at: 9 })
    ]
    renderDetail({ items: [item({ id: 7, owner_kind: 'agent' })] })
    await openTask()
    expect(times(i18n.t('matters.dispatch.state.failed'))).toBe(1)
    expect(rowText()).not.toContain(i18n.t('matters.dispatch.state.awaiting_input'))
    // 已经结束：可以再交一次，也可以自己做
    expect(actionIds().slice(0, 2)).toEqual(['hand-off', 'take-back'])
    expect(action('hand-off')!.textContent).toBe(i18n.t('matters.dispatch.restart'))
  })

  test('没在进行的任务点「我来做」：直接改归属', async () => {
    renderDetail({ items: [item({ id: 7, owner_kind: 'agent' })] })
    await openTask()
    fireEvent.click(action('take-back')!)
    await waitFor(() => expect(setItemOwner).toHaveBeenCalledWith('MAT-0042', 7, 'me'))
    expect(mattersApi.cancelItemDispatch).not.toHaveBeenCalled()
  })

  test('等你回答时点「我来做」：过了撤销时间才让助手停下，停下之后改归属', async () => {
    dispatchState.items = [dispatchRow({ id: 31, item_id: 7, state: 'awaiting_input' })]
    mattersApi.cancelItemDispatch.mockResolvedValue({})
    renderDetail({ items: [item({ id: 7, owner_kind: 'agent' })] })
    await openTask()
    fireEvent.click(action('take-back')!)
    expect(setItemOwner).not.toHaveBeenCalled()
    const toast = toastPush.mock.calls[0]![0] as { onClose(reason: string): void }
    await act(async () => toast.onClose('timeout'))
    expect(mattersApi.cancelItemDispatch).toHaveBeenCalledWith('MAT-0042', 31)
    await waitFor(() => expect(setItemOwner).toHaveBeenCalledWith('MAT-0042', 7, 'me'))
  })

  test('停下：先显示「正在停下」，撤销则不发请求', async () => {
    dispatchState.items = [dispatchRow({ id: 31, item_id: 7, state: 'running' })]
    renderDetail({ items: [item({ id: 7, owner_kind: 'agent' })] })
    await openTask()
    expect(actionIds().slice(0, 2)).toEqual(['stop', 'rename'])

    fireEvent.click(action('stop')!)
    expect(rowText()).toContain(i18n.t('matters.dispatch.canceling'))
    expect(action('stop')).toBeNull()
    const toast = toastPush.mock.calls[0]![0] as {
      title: string
      action: { onClick(): void }
    }
    expect(toast.title).toBe(i18n.t('matters.dispatch.canceled', { title: '推进联调' }))

    act(() => toast.action.onClick())
    expect(mattersApi.cancelItemDispatch).not.toHaveBeenCalled()
    expect(rowText()).not.toContain(i18n.t('matters.dispatch.canceling'))
    expect(action('stop')).not.toBeNull()
  })

  test('停下：窗口结束才发出去；这一轮已经自己结束时作罢，不报失败', async () => {
    dispatchState.items = [dispatchRow({ id: 31, item_id: 7, state: 'running' })]
    mattersApi.cancelItemDispatch.mockRejectedValueOnce(
      Object.assign(new Error('cannot cancel a dispatch in state done'), {
        code: 'E_INVALID_STATE'
      })
    )
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()
    fireEvent.click(action('stop')!)
    expect(mattersApi.cancelItemDispatch).not.toHaveBeenCalled()

    const toast = toastPush.mock.calls[0]![0] as { onClose(reason: string): void }
    await act(async () => toast.onClose('timeout'))
    expect(mattersApi.cancelItemDispatch).toHaveBeenCalledWith('MAT-0042', 31)
    await waitFor(() =>
      expect(toastInfo).toHaveBeenCalledWith(i18n.t('matters.dispatch.cancelSkipped'))
    )
    expect(toastPush).toHaveBeenCalledTimes(1)
  })

  test('真的没能停下：说明原因，这一行恢复', async () => {
    dispatchState.items = [dispatchRow({ id: 31, item_id: 7, state: 'running' })]
    mattersApi.cancelItemDispatch.mockRejectedValueOnce(new Error('down'))
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()
    fireEvent.click(action('stop')!)
    const toast = toastPush.mock.calls[0]![0] as { onClose(reason: string): void }
    await act(async () => toast.onClose('timeout'))
    await waitFor(() => expect(toastPush).toHaveBeenCalledTimes(2))
    expect(toastPush.mock.calls[1]![0]).toMatchObject({
      title: i18n.t('matters.dispatch.cancelFailed')
    })
    expect(rowText()).not.toContain(i18n.t('matters.dispatch.canceling'))
  })

  test('执行历史按派发史逐行列出', async () => {
    dispatchState.items = [
      dispatchRow({ id: 33, item_id: 7, state: 'running', question: null, attempt_count: 2 }),
      dispatchRow({
        id: 32,
        item_id: 7,
        state: 'failed',
        question: null,
        ended_at: 9,
        error: { code: 'no_report' }
      })
    ]
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()

    fireEvent.click(screen.getByText(i18n.t('matters.dispatch.history', { count: 2 })))
    await waitFor(() => expect(screen.getByTestId('item-dispatch-history')).toBeTruthy())
    // 失败原因写在行上 —— 「挂了但不说为什么」正是这一批要修的东西。
    // 错误码不上屏，悬停也不露。
    expect(screen.getByText(i18n.t('runErrors.no_report')).getAttribute('title')).toBeNull()
    expect(screen.queryByText('no_report')).toBeNull()
  })

  test('执行历史用显示名说执行器，不露内部编号', async () => {
    dispatchState.items = [
      dispatchRow({ id: 35, item_id: 7, state: 'done', question: null, executor_id: 'gone-agent' }),
      dispatchRow({
        id: 34,
        item_id: 7,
        state: 'done',
        question: null,
        executor_id: 'vendor-agent'
      }),
      dispatchRow({ id: 33, item_id: 7, state: 'done', question: null })
    ]
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()
    fireEvent.click(screen.getByText(i18n.t('matters.dispatch.history', { count: 3 })))
    const history = await screen.findByTestId('item-dispatch-history')
    expect(history.textContent).toContain(i18n.t('matters.dispatch.builtinExecutor'))
    expect(history.textContent).toContain('供应链 Agent')
    expect(history.textContent).toContain(i18n.t('matters.dispatch.customExecutor'))
    expect(history.textContent).not.toMatch(/matter_followup|vendor-agent|gone-agent/)
  })

  test('最新一轮失败：第二行当场说出原因，不露原始码和原始报错', async () => {
    dispatchState.items = [
      dispatchRow({
        id: 32,
        item_id: 7,
        state: 'failed',
        question: null,
        ended_at: 9,
        error: { code: 'claim_expired', message: 'lease expired at 12:03' }
      })
    ]
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()
    const reason = screen.getByText(new RegExp(i18n.t('runErrors.claim_expired')))
    expect(reason.getAttribute('title')).toBeNull()
    expect(screen.queryByText(/lease expired/)).toBeNull()
    expect(screen.queryByText('claim_expired')).toBeNull()
  })
})

describe('执行历史 → 会话跳转', () => {
  test('配得到会话的轮次给跳转钮，点了打开的是**那一轮**的会话', async () => {
    dispatchState.items = [
      dispatchRow({ id: 33, item_id: 7, state: 'done', question: null, async_job_id: 901 }),
      dispatchRow({ id: 32, item_id: 7, state: 'failed', question: null, async_job_id: 900 })
    ]
    // 🔴 会话行的 agent_job_id 是 TEXT，派发行的 async_job_id 是 number —— 配对必须跨类型成立。
    sessionState.rows = [
      sessionRow({ id: 5001, agent_job_id: '900' }),
      sessionRow({ id: 5002, agent_job_id: '901' })
    ]
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()

    fireEvent.click(screen.getByText(i18n.t('matters.dispatch.history', { count: 2 })))
    await waitFor(() => expect(screen.getAllByTestId('item-dispatch-session')).toHaveLength(2))
    expect(mailApi.chat.listAllSessions).toHaveBeenCalledWith({ itemId: 7 })

    const buttons = screen.getAllByTestId('item-dispatch-session')
    // 历史是 newest-first：第一行 = job 901。
    expect(buttons[0]!.getAttribute('data-session')).toBe('5002')
    fireEvent.click(buttons[1]!)
    expect(openAgentSession).toHaveBeenCalledWith(5001)
  })

  test('配不到会话的轮次不画钮（点了什么都不发生的入口比没有更糟）', async () => {
    dispatchState.items = [
      dispatchRow({ id: 33, item_id: 7, state: 'done', question: null, async_job_id: 901 }),
      // 还没起 run（queued，没有 job）—— 恒配不到。
      dispatchRow({ id: 34, item_id: 7, state: 'queued', question: null, async_job_id: null })
    ]
    sessionState.rows = [sessionRow({ id: 5001, agent_job_id: '777' })]
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()

    fireEvent.click(screen.getByText(i18n.t('matters.dispatch.history', { count: 2 })))
    await waitFor(() => expect(screen.getByTestId('item-dispatch-history')).toBeTruthy())
    await waitFor(() => expect(mailApi.chat.listAllSessions).toHaveBeenCalled())
    expect(screen.queryAllByTestId('item-dispatch-session')).toHaveLength(0)
  })

  test('各轮的对话没读出来：说明原因，可以重新加载', async () => {
    dispatchState.items = [
      dispatchRow({ id: 33, item_id: 7, state: 'done', question: null, async_job_id: 901 })
    ]
    mailApi.chat.listAllSessions.mockRejectedValue(new Error('offline'))
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()
    fireEvent.click(screen.getByText(i18n.t('matters.dispatch.history', { count: 1 })))
    expect(await screen.findByText(i18n.t('matters.dispatch.sessionsLoadFailed'))).toBeTruthy()
    const calls = mailApi.chat.listAllSessions.mock.calls.length
    const history = screen.getByTestId('item-dispatch-history')
    fireEvent.click(within(history).getByRole('button', { name: i18n.t('common.reload') }))
    await waitFor(() => expect(mailApi.chat.listAllSessions.mock.calls.length).toBe(calls + 1))
  })

  test('各轮的对话还在读：显示加载中，读完才出跳转钮', async () => {
    dispatchState.items = [
      dispatchRow({ id: 33, item_id: 7, state: 'done', question: null, async_job_id: 901 })
    ]
    let resolve: (rows: unknown[]) => void = () => {}
    mailApi.chat.listAllSessions.mockImplementation(
      () => new Promise((done) => (resolve = done as (rows: unknown[]) => void))
    )
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()
    fireEvent.click(screen.getByText(i18n.t('matters.dispatch.history', { count: 1 })))
    expect(await screen.findByText(i18n.t('common.loading'))).toBeTruthy()
    resolve([{ id: 55, agent_job_id: '901' }])
    expect(
      await screen.findByRole('button', { name: i18n.t('matters.dispatch.openSession') })
    ).toBeTruthy()
    expect(screen.queryByText(i18n.t('common.loading'))).toBeNull()
  })

  test('没展开历史就不查会话（一屏十几条行动项，挂载即查 = 十几个请求）', async () => {
    dispatchState.items = [dispatchRow({ id: 33, item_id: 7, state: 'done', question: null })]
    renderDetail({ items: [item({ id: 7 })] })
    await openTask()
    expect(mailApi.chat.listAllSessions).not.toHaveBeenCalled()
  })
})

function sessionRow(over: Partial<ChatSessionListItem> = {}): ChatSessionListItem {
  return {
    id: 5001,
    email_id: null,
    anchor_type: 'matter',
    anchor_id: 42,
    backend_kind: 'ai-sdk',
    backend_model: null,
    backend_agent_page_id: null,
    title: null,
    archived: false,
    created_at: 1,
    updated_at: 2,
    origin: 'agent',
    agent_job_id: '900',
    item_id: 7,
    first_user_message: null,
    message_count: 2,
    email_subject: null,
    email_sender: null,
    ...over
  }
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
