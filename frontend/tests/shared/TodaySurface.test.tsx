// @vitest-environment happy-dom
//
// 今日页主区的渲染闸（L4 批次 2 起；P4c 起主区是**五节**，例外面装在 decide/due/out 里）。
// 分组算法本身在 `todayGroups.test.ts` / `todaySections.test.ts` 单测，这里钉的是**页面真的
// 接得起来**，以及几条最容易做假的行为 ——
//
//   🔴 `paused_pending` 行的可操作性由 live 查 `/approval/pending` 决定，miss（gateway 重启 /
//      TTL 过期）必须**诚实降级**成「已失效」，不能画一个按了没反应的批准入口。
//   🔴 派发的「等你回答」与「失败」必须长得不一样（不同组 + 不同徽标）。
//   🔴 二级栏计数与主区行数**同源**（P4c）：两处各数一遍必然漂开。
//   🔴 组装不出「为什么是今天」的行**不渲染那一行**，不兜底成一句套话。
//
// 读端点全 mock 在 hook 边界（与 sidebar-contract 同款做法）：真实网络在 happy-dom 下
// 只会变成一屏 CORS 噪声，测不出任何东西。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider
} from '@tanstack/react-router'

import i18n from '../../src/shared/i18n'
import { useToastStore } from '../../src/shared/state/toast'
import { useActiveEmail } from '../../src/shared/state/active-email'
import { useCalendarFocus } from '../../src/shared/state/calendar-focus'
import { useComposeStore } from '../../src/shared/state/compose'
import { useTodaySection } from '../../src/shared/state/today-section'
import { useCommandContext, type PaletteCommand } from '../../src/shared/state/command-context'
import { useTabWorkspace } from '../../src/shared/state/tab-workspace'
import { openObjectTab, saveObjectTabDraft } from '../../src/shared/state/tab-workspace-bridge'
import { __resetShortcutBus } from '../../src/shared/hooks/useShortcut'
import { __resetDeferredCommits } from '../../src/shared/lib/deferredCommit'
import { clearMatterEditDraft } from '../../src/shared/components/matters/detail/matterEditDrafts'
import type {
  AgendaEntry,
  AgentRunHistoryItem,
  ReportListItem,
  TodayData,
  TodayReplyItem
} from '../../src/shared/api/types'
import type {
  MatterAttentionSignal,
  MatterItemDispatch,
  MatterPendingUpdatesEntry
} from '../../src/shared/api/types/matter'

const {
  state,
  attentionMutate,
  dispatchMutate,
  cancelDispatch,
  refetchSignals,
  refetchAgenda,
  replyDismiss
} = vi.hoisted(() => ({
  state: {
    /** 事项列表缓存（提案行按它取所属事项的标题）。 */
    matters: [] as Array<{ public_id: string; title: string }>,
    runs: [] as AgentRunHistoryItem[],
    proposals: [] as MatterPendingUpdatesEntry[],
    signals: [] as MatterAttentionSignal[],
    dispatches: [] as MatterItemDispatch[],
    /** P4c 三条新源：日历当天窗口 / `GET /api/today` / 当天报告。 */
    agenda: [] as AgendaEntry[],
    today: { reply: [], nextHardPoint: null } as TodayData,
    reports: [] as ReportListItem[],
    /** `fetchPendingApproval` 的返回：null = stash miss（gateway 重启 / 已被别处消费）。 */
    pending: null as { approvalId: string; toolName: string; inputPreview: string } | null,
    /** `fetchPendingApproval` 抛错（网关没连上）。 */
    pendingError: false,
    /** 读失败开关：运行记录 / 报告 / 事项信号 / 日历 agenda / `GET /api/today`。 */
    runsError: false,
    reportsError: false,
    signalsError: false,
    agendaError: false,
    todayError: false
  },
  refetchSignals: vi.fn(),
  refetchAgenda: vi.fn(),
  // 单独 hoist：`useAttentionAction` 的 mock 每次都要返回**同一个**间谍，测试才断言得到调用。
  attentionMutate: vi.fn(),
  dispatchMutate: vi.fn(async (..._args: unknown[]) => undefined),
  cancelDispatch: vi.fn(async (..._args: unknown[]) => ({})),
  replyDismiss: vi.fn(async (..._args: unknown[]) => ({ operationId: 'op-r' }))
}))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    report: {
      listRuns: vi.fn(async () => {
        if (state.runsError) throw new Error('down')
        return { items: state.runs, total: state.runs.length }
      }),
      list: vi.fn(async () => {
        if (state.reportsError) throw new Error('down')
        return { items: state.reports, total: state.reports.length }
      }),
      getConfig: vi.fn(async () => [
        { id: 'weekly-digest', type: 'custom', enabled: true, title: '周报 Agent' }
      ])
    },
    today: {
      get: vi.fn(async () => {
        if (state.todayError) throw Object.assign(new Error('down'), { code: 'E_NETWORK' })
        return state.today
      }),
      dismiss: replyDismiss,
      undo: vi.fn(async () => ({ operationId: 'op-r' }))
    }
  })
}))

// 日历 agenda hook 走 mock：真实的那个会打 IPC/HTTP。`localOlsonTz` 也从这个模块出，
// 一并给个确定值（换机器时区不该让断言飘）。
vi.mock('@shared/components/calendar/hooks/useCalendarAgenda', () => ({
  localOlsonTz: () => 'Asia/Shanghai',
  useCalendarAgenda: () => ({
    data: state.agendaError ? undefined : state.agenda,
    isLoading: false,
    isFetching: false,
    isError: state.agendaError,
    refetch: refetchAgenda
  })
}))

vi.mock('@shared/components/matters/hooks', () => ({
  useMattersEnabled: () => true,
  matterLiveListOptions: () => ({
    queryKey: ['matters', 'list'],
    queryFn: async () => ({ items: state.matters, next_cursor: null }),
    initialPageParam: undefined,
    getNextPageParam: () => undefined
  }),
  usePendingMatterUpdates: () => ({
    data: { items: state.proposals },
    isPending: false,
    isError: false
  }),
  useGlobalAttention: () => ({
    data: state.signalsError ? undefined : { items: state.signals },
    isPending: false,
    isError: state.signalsError,
    refetch: refetchSignals
  }),
  useAttentionAction: () => ({ mutate: attentionMutate }),
  useMattersApi: () => ({ cancelItemDispatch: cancelDispatch }),
  // L4 批次3 第四源。
  useLiveItemDispatches: () => ({
    data: { items: state.dispatches },
    isPending: false,
    isError: false
  }),
  useItemDispatchAction: () => ({
    mutate: dispatchMutate,
    mutateAsync: dispatchMutate,
    isPending: false
  })
}))

vi.mock('@shared/assistant/approvalRecordClient', () => ({
  fetchPendingApproval: vi.fn(async () => {
    if (state.pendingError) throw new Error('E_UPSTREAM')
    return state.pending
  }),
  postApprovalDecide: vi.fn(),
  postRememberWebPolicy: vi.fn()
}))

// Importing after the mocks are registered.
import { TodaySurface } from '../../src/shared/components/today/TodaySurface'
import { TodayNavPanel } from '../../src/shared/components/today/TodayNavPanel'

function run(over: Partial<AgentRunHistoryItem> & { state: AgentRunHistoryItem['state'] }) {
  return {
    jobId: 1,
    agentId: 'weekly-digest',
    createdAt: Date.now() / 1000 - 300,
    ...over
  } satisfies AgentRunHistoryItem
}

function signal(over: Partial<MatterAttentionSignal> = {}): MatterAttentionSignal {
  return {
    id: 11,
    kind: 'wait_overdue',
    state: 'open',
    severity: 'warn',
    why: '等待「供应商报价」已 5 天',
    first_opened_at: Date.now() - 120_000,
    matter: {
      public_id: 'm-abc',
      title: '供应商比价',
      status: 'active',
      health: 'on_track',
      priority: 'p1'
    },
    ...over
  } satisfies MatterAttentionSignal
}

async function renderSurface(): Promise<void> {
  const rootRoute = createRootRoute({
    component: () => (
      <I18nextProvider i18n={i18n}>
        <TodayNavPanel />
        <TodaySurface />
        <Outlet />
      </I18nextProvider>
    )
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren(
      ['/today', '/matters', '/sessions', '/', '/admin/calendar', '/reports/$reportId'].map(
        (path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null })
      )
    ),
    history: createMemoryHistory({ initialEntries: ['/today'] })
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <RouterProvider router={router as any} />
    </QueryClientProvider>
  )
  await waitFor(() => {
    expect(screen.getByText(i18n.t('today.title'))).toBeTruthy()
  })
}

/**
 * 主区（左列）作用域。
 *
 * 🔴 P5 起右侧多了「今天的时间线」列，它按契约把**同一批条目换一根轴再渲染一遍**（标题 +
 * 副行），于是「标题」「why / triageLogic」这些串在页面上天然各有两份。全局 `getByText`
 * 会撞 multiple-elements —— 正解是说清问的是哪一列，**不是**换成 `getAllByText()[0]`
 * （那会把「主区真的渲染了两遍」这类回归一起放过去）。
 *
 * 时间线自己那一列的断言走 `getByTestId('today-timeline')`（见本文件末尾两条）。
 */
function main(): ReturnType<typeof within> {
  return within(screen.getByTestId('today-main'))
}

function dispatch(over: Partial<MatterItemDispatch> = {}): MatterItemDispatch {
  return {
    id: 31,
    matter_id: 12,
    item_id: 44,
    state: 'awaiting_input',
    executor_kind: 'agent',
    executor_id: 'matter_followup',
    exec_profile: 'propose_only',
    question: { question: '要按哪一版报价发？', options: ['第 2 版', '第 3 版'] },
    answers: [],
    update_id: null,
    async_job_id: 900,
    attempt_count: 1,
    error: null,
    created_by_kind: 'user',
    created_by_id: null,
    dispatched_at: Date.now() - 300_000,
    awaiting_since: Date.now() - 90_000,
    delivered_at: null,
    ended_at: null,
    created_at: Date.now() - 300_000,
    updated_at: Date.now() - 90_000,
    matter_public_id: 'm-abc',
    matter_title: '供应商比价',
    item_title: '把报价单发给财务',
    item_kind: 'action',
    ...over
  } satisfies MatterItemDispatch
}

beforeEach(async () => {
  state.runs = []
  state.matters = []
  state.proposals = []
  state.signals = []
  state.dispatches = []
  state.agenda = []
  state.today = { reply: [], nextHardPoint: null }
  state.reports = []
  state.pending = null
  state.pendingError = false
  state.runsError = false
  state.reportsError = false
  state.signalsError = false
  state.agendaError = false
  state.todayError = false
  refetchSignals.mockClear()
  refetchAgenda.mockClear()
  attentionMutate.mockClear()
  replyDismiss.mockClear()
  dispatchMutate.mockReset()
  dispatchMutate.mockResolvedValue(undefined)
  cancelDispatch.mockReset()
  cancelDispatch.mockResolvedValue({})
  __resetDeferredCommits()
  useToastStore.getState().clear()
  __resetShortcutBus()
  useTodaySection.setState({ section: 'decide', nonce: 0 })
  for (const id of [31, 32]) clearMatterEditDraft(`dispatch-answer:${id}`)
  await i18n.changeLanguage('zh-CN')
})

afterEach(() => cleanup())

describe('页眉', () => {
  test('kicker 显示当天日期（随界面语言），不是英文大写的 TODAY', async () => {
    await renderSurface()
    const kicker = screen.getByTestId('today-kicker')
    const expected = (lng: string): string =>
      new Intl.DateTimeFormat(lng, { month: 'long', day: 'numeric', weekday: 'short' }).format(
        new Date()
      )
    expect(kicker.textContent).toBe(expected('zh-CN'))
    expect(kicker.textContent).not.toContain('TODAY')

    cleanup()
    await i18n.changeLanguage('en-US')
    await renderSurface()
    expect(screen.getByTestId('today-kicker').textContent).toBe(expected('en-US'))
  })
})

describe('五节主区渲染', () => {
  test('全部源为空 → 引导空态，不渲染任何节', async () => {
    await renderSurface()
    await waitFor(() => {
      expect(screen.getByText(i18n.t('today.empty.title'))).toBeTruthy()
    })
    expect(screen.queryAllByTestId('today-group')).toHaveLength(0)
    expect(screen.queryAllByTestId('today-section')).toHaveLength(0)
  })

  test('五节按固定节序渲染；临期信号落 due 节、失败 run 落 out 节', async () => {
    state.runs = [
      run({ jobId: 2, state: 'failed', finishedAt: Date.now() / 1000 - 60 }),
      run({ jobId: 3, state: 'paused_pending', finishedAt: Date.now() / 1000 - 30, sessionId: 9 })
    ]
    state.signals = [
      {
        id: 11,
        kind: 'wait_overdue',
        state: 'open',
        severity: 'warn',
        why: '等待「供应商报价」已 5 天',
        first_opened_at: Date.now() - 120_000,
        matter: {
          public_id: 'm-abc',
          title: '供应商比价',
          status: 'active',
          health: 'on_track',
          priority: 'p1'
        }
      }
    ]
    await renderSurface()
    await waitFor(() => {
      expect(screen.getAllByTestId('today-group').length).toBeGreaterThan(0)
    })
    // 🔴 三条源分别落三节：paused_pending run → decide、`wait_overdue` 信号 → due
    // （它是「临期」kind，不再混在等你拍板里）、failed run → out。
    expect(
      screen.getAllByTestId('today-section').map((el) => el.getAttribute('data-section'))
    ).toEqual(['decide', 'due', 'out'])
    expect(
      screen
        .getAllByTestId('today-group')
        .map((el) => `${el.getAttribute('data-in-section')}/${el.getAttribute('data-group')}`)
    ).toEqual(['decide/waiting', 'due/waiting', 'out/attention'])
    // 信号的 `why` 直通成 triage 说明（一等字段，行上直读）。
    expect(main().getByText('等待「供应商报价」已 5 天')).toBeTruthy()
    // agent 名（而不是 agentId）当标题。两条 run → 主区恰好两行（时间线那份另计）。
    expect(main().getAllByText('周报 Agent').length).toBe(2)
  })

  test('🔴 stash 命中 → 行上出服务端审批 preview（不是模型自述）', async () => {
    state.runs = [
      run({ jobId: 4, state: 'paused_pending', finishedAt: Date.now() / 1000 - 30, sessionId: 9 })
    ]
    state.pending = {
      approvalId: 'ap-1',
      toolName: 'email_send',
      inputPreview: '发送给 alice@example.test · 主题「本周进展」'
    }
    await renderSurface()
    await waitFor(() => {
      expect(screen.getByText('发送给 alice@example.test · 主题「本周进展」')).toBeTruthy()
    })
    expect(screen.queryByTestId('today-stash-miss')).toBeNull()
  })

  test('探测失败 → 说「没能确认」并给「重新加载」，不说已失效', async () => {
    state.runs = [
      run({ jobId: 5, state: 'paused_pending', finishedAt: Date.now() / 1000 - 30, sessionId: 9 })
    ]
    state.pendingError = true
    await renderSurface()
    await waitFor(() => {
      expect(screen.getByTestId('today-stash-check-failed')).toBeTruthy()
    })
    expect(screen.queryByTestId('today-stash-miss')).toBeNull()
    state.pendingError = false
    state.pending = { approvalId: 'appr_1', toolName: 'send_email', inputPreview: 'x' }
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.reload') }))
    await waitFor(() => {
      expect(screen.queryByTestId('today-stash-check-failed')).toBeNull()
    })
    expect(screen.queryByTestId('today-stash-miss')).toBeNull()
  })

  test('🔴 stash miss → 诚实降级成「已失效」，不给批准入口', async () => {
    state.runs = [
      run({ jobId: 5, state: 'paused_pending', finishedAt: Date.now() / 1000 - 30, sessionId: 9 })
    ]
    state.pending = null
    await renderSurface()
    await waitFor(() => {
      expect(screen.getByTestId('today-stash-miss')).toBeTruthy()
    })
    expect(screen.getByTestId('today-stash-miss').textContent).toBe(i18n.t('today.run.stashMiss'))
    // 分组仍由后端读态决定 —— 探测失败不把这条挪去「已失效」组（那是前端自行推导 state）。
    expect(screen.getAllByTestId('today-group').map((el) => el.getAttribute('data-group'))).toEqual(
      ['waiting']
    )
  })
})

// ───────────── 信号处理：三个动作都是一键，理由可选 ─────────────
//
// 失败提示、重试和撤销在共用的 `useAttentionAction` 里，见 attentionActionUndo.test.tsx。

describe('信号菜单', () => {
  async function openSignalMenu(): Promise<void> {
    state.signals = [signal()]
    await renderSurface()
    await waitFor(() => expect(main().getByText('供应商比价')).toBeTruthy())
    fireEvent.click(screen.getByLabelText(i18n.t('today.menu.trigger')))
    await waitFor(() => expect(screen.getByRole('menuitem', { name: '忽略' })).toBeTruthy())
  }
  async function openReasonForm(): Promise<HTMLTextAreaElement> {
    fireEvent.click(screen.getByRole('menuitem', { name: '忽略并写原因…' }))
    return (await screen.findByLabelText('忽略理由（可选）')) as HTMLTextAreaElement
  }

  test.each([
    ['标为已处理', 'resolved'],
    ['稍后提醒', 'snoozed'],
    ['忽略', 'dismissed']
  ])('「%s」点一下就生效，不再确认', async (name, action) => {
    await openSignalMenu()
    fireEvent.click(screen.getByRole('menuitem', { name }))
    expect(attentionMutate).toHaveBeenCalledTimes(1)
    expect(attentionMutate).toHaveBeenCalledWith({ matterId: 'm-abc', signalId: 11, action })
    expect(screen.queryByLabelText('忽略理由（可选）')).toBeNull()
  })

  test('菜单项标出单键：处理 E、稍后 Z、忽略 D', async () => {
    await openSignalMenu()
    const items = screen.getAllByRole('menuitem')
    const shortcutOf = (name: string): string | null | undefined =>
      items.find((el) => el.textContent?.startsWith(name))?.querySelector('kbd')?.textContent
    expect(shortcutOf('标为已处理')).toBe('E')
    expect(shortcutOf('稍后提醒')).toBe('Z')
    expect(shortcutOf('忽略')).toBe('D')
  })

  test('「忽略并写原因…」先展开理由框，确认时带上理由', async () => {
    await openSignalMenu()
    const box = await openReasonForm()
    expect(attentionMutate).not.toHaveBeenCalled()
    fireEvent.change(box, { target: { value: '下周对方才有报价，先不用管' } })
    fireEvent.click(screen.getByText('忽略这条'))
    expect(attentionMutate).toHaveBeenCalledWith({
      matterId: 'm-abc',
      signalId: 11,
      action: 'dismissed',
      reason: '下周对方才有报价，先不用管'
    })
  })

  test('理由留空 → reason 是 undefined（不是空字符串上线）', async () => {
    await openSignalMenu()
    await openReasonForm()
    fireEvent.click(screen.getByText('忽略这条'))
    expect(attentionMutate).toHaveBeenCalledWith({
      matterId: 'm-abc',
      signalId: 11,
      action: 'dismissed',
      reason: undefined
    })
  })

  test.each([
    ['点「返回」', () => fireEvent.click(screen.getByText('返回'))],
    ['按 Esc', (box: HTMLElement) => fireEvent.keyDown(box, { key: 'Escape' })]
  ] as const)('%s 回到菜单，不提交也不留存草稿', async (_name, back) => {
    await openSignalMenu()
    const box = await openReasonForm()
    fireEvent.change(box, { target: { value: '先草稿' } })
    back(box)
    await waitFor(() => expect(screen.getByRole('menuitem', { name: '忽略' })).toBeTruthy())
    expect((await openReasonForm()).value).toBe('')
    expect(attentionMutate).not.toHaveBeenCalled()
  })
})

// ───────────── L4 批次3 · 第四源：行动项派发（prd 验收标准 3 / 5） ─────────────
//
// 钉三件事：
//   ① 「等你回答」进「等我处理」组、「失败」进「需要留意」组 —— 两者在屏幕上必须
//      长得不一样（这一整批的卖点）；
//   ② 回答是两步式：点行先展开回答框，填了才提交；
//   ③ 取消派发只在还能取消的态上给入口（`failed` 是终态，服务端会 CAS 拒）。

describe('行动项派发（例外面第四源）', () => {
  test('awaiting_input → 「等我处理」；failed → 「需要留意」，两组分开', async () => {
    state.dispatches = [
      dispatch({ id: 31, item_id: 44, state: 'awaiting_input' }),
      dispatch({
        id: 32,
        item_id: 45,
        state: 'failed',
        question: null,
        item_title: '整理会议纪要',
        error: { code: 'no_report', message: '这一轮没有交付任何东西' },
        awaiting_since: null,
        ended_at: Date.now() - 60_000
      })
    ]
    await renderSurface()
    await waitFor(() => expect(screen.getAllByTestId('today-item').length).toBe(2))
    expect(screen.getAllByTestId('today-group').map((el) => el.getAttribute('data-group'))).toEqual(
      ['waiting', 'attention']
    )
    // 标题是**行动项**，事项名另占一行。
    expect(main().getByText('把报价单发给财务')).toBeTruthy()
    expect(main().getAllByText('供应商比价').length).toBeGreaterThan(0)
    // triage 说明：等你回答 → 反问原文；挂了 → 服务端写的 message。
    expect(main().getByText('要按哪一版报价发？')).toBeTruthy()
    // 和事项详情同一套说法；后端原文不上行。
    expect(main().getByText('这一轮没做完：Agent 跑完了，但没有交回结果')).toBeTruthy()
    expect(main().queryByText('这一轮没有交付任何东西')).toBeNull()
    // 🔴 两个态的徽标不同 —— 「在等人」与「死了」分得开。
    expect(
      screen.getAllByTestId('dispatch-state-badge').map((el) => el.getAttribute('data-state'))
    ).toEqual(['awaiting_input', 'failed'])
  })

  test('还在跑 / 已交提案 / 已完成的派发不进面（proposed 由提案源覆盖）', async () => {
    state.dispatches = [
      dispatch({ id: 33, item_id: 46, state: 'running' }),
      dispatch({ id: 34, item_id: 47, state: 'proposed', update_id: 77 }),
      dispatch({ id: 35, item_id: 48, state: 'done', ended_at: Date.now() })
    ]
    await renderSurface()
    await waitFor(() => expect(screen.getByText(i18n.t('today.empty.title'))).toBeTruthy())
    expect(screen.queryAllByTestId('today-item')).toHaveLength(0)
  })

  test('点行先展开回答框，不立即提交；填了才调 answer', async () => {
    state.dispatches = [dispatch()]
    await renderSurface()
    await waitFor(() => expect(main().getByText('把报价单发给财务')).toBeTruthy())
    // 🔴 必须点**主区**那一行：时间线那一列按契约没有点击语义（它是一览，不是第二个入口）。
    fireEvent.click(main().getByText('把报价单发给财务'))
    await waitFor(() => expect(screen.getByTestId('today-dispatch-answer')).toBeTruthy())
    expect(dispatchMutate).not.toHaveBeenCalled()

    // 备选项只**填充**输入框（人可以改），不直接提交。
    fireEvent.click(screen.getByText('第 3 版'))
    expect(dispatchMutate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(i18n.t('today.dispatch.answerConfirm')))
    expect(dispatchMutate).toHaveBeenCalledWith({
      matterId: 'm-abc',
      dispatchId: 31,
      action: 'answer',
      text: '第 3 版'
    })
  })

  test('🔴 回答发送失败：表单和已写的内容留着，弹提示，行仍在待处理里', async () => {
    state.dispatches = [dispatch()]
    dispatchMutate.mockRejectedValueOnce(Object.assign(new Error('down'), { code: 'E_NETWORK' }))
    await renderSurface()
    await waitFor(() => expect(main().getByText('把报价单发给财务')).toBeTruthy())
    fireEvent.click(main().getByText('把报价单发给财务'))
    await waitFor(() => expect(screen.getByTestId('today-dispatch-answer')).toBeTruthy())
    const box = screen.getByPlaceholderText(
      i18n.t('today.dispatch.answerPlaceholder')
    ) as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: '按第 3 版发' } })
    fireEvent.click(screen.getByText(i18n.t('today.dispatch.answerConfirm')))

    await waitFor(() =>
      expect(
        useToastStore
          .getState()
          .items.some((x) => x.title === i18n.t('today.dispatch.answerFailed'))
      ).toBe(true)
    )
    // 走统一的失败出口：原始报错只在「复制详情」里。
    const failure = useToastStore
      .getState()
      .items.find((x) => x.title === i18n.t('today.dispatch.answerFailed'))
    expect(failure?.action?.label).toBe(i18n.t('common.copyDetails'))
    const kept = screen.getByPlaceholderText(
      i18n.t('today.dispatch.answerPlaceholder')
    ) as HTMLTextAreaElement
    expect(kept.value).toBe('按第 3 版发')
    expect(document.activeElement).toBe(kept)
    // 发送中的文案已经退回「回答」，可以再发一次。
    expect(screen.getByText(i18n.t('today.dispatch.answerConfirm'))).toBeTruthy()
  })

  test('回答发送成功后才收起表单', async () => {
    state.dispatches = [dispatch()]
    let resolve: () => void = () => {}
    dispatchMutate.mockReturnValueOnce(
      new Promise<undefined>((r) => (resolve = () => r(undefined)))
    )
    await renderSurface()
    await waitFor(() => expect(main().getByText('把报价单发给财务')).toBeTruthy())
    fireEvent.click(main().getByText('把报价单发给财务'))
    await waitFor(() => expect(screen.getByTestId('today-dispatch-answer')).toBeTruthy())
    fireEvent.change(screen.getByPlaceholderText(i18n.t('today.dispatch.answerPlaceholder')), {
      target: { value: '第 2 版' }
    })
    fireEvent.click(screen.getByText(i18n.t('today.dispatch.answerConfirm')))
    // 在途：表单还在，按钮换成「发送中」且点不了。
    const sending = screen.getByText(i18n.t('today.dispatch.answerSending')) as HTMLButtonElement
    expect(sending.disabled).toBe(true)
    expect(screen.getByTestId('today-dispatch-answer')).toBeTruthy()
    resolve()
    await waitFor(() => expect(screen.queryByTestId('today-dispatch-answer')).toBeNull())
  })

  test('🔴 A 行还在发送时展开了 B 行：A 成功不收起 B，也不动 B 里写的内容', async () => {
    state.dispatches = [dispatch(), dispatch({ id: 32, item_title: '确认交期' })]
    let resolve: () => void = () => {}
    dispatchMutate.mockReturnValueOnce(
      new Promise<undefined>((r) => (resolve = () => r(undefined)))
    )
    const placeholder = i18n.t('today.dispatch.answerPlaceholder')
    await renderSurface()
    await waitFor(() => expect(main().getByText('把报价单发给财务')).toBeTruthy())
    fireEvent.click(main().getByText('把报价单发给财务'))
    fireEvent.change(await screen.findByPlaceholderText(placeholder), { target: { value: 'A' } })
    fireEvent.click(screen.getByText(i18n.t('today.dispatch.answerConfirm')))

    fireEvent.click(main().getByText('确认交期'))
    fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value: 'B 写了一半' } })
    await act(async () => resolve())
    expect((screen.getByPlaceholderText(placeholder) as HTMLTextAreaElement).value).toBe(
      'B 写了一半'
    )
  })

  test('🔴 发送途中收起了表单、随后失败：重新展开时写好的内容还在', async () => {
    state.dispatches = [dispatch()]
    let reject: (err: Error) => void = () => {}
    dispatchMutate.mockReturnValueOnce(new Promise<undefined>((_r, rej) => (reject = rej)))
    const placeholder = i18n.t('today.dispatch.answerPlaceholder')
    await renderSurface()
    await waitFor(() => expect(main().getByText('把报价单发给财务')).toBeTruthy())
    fireEvent.click(main().getByText('把报价单发给财务'))
    fireEvent.change(await screen.findByPlaceholderText(placeholder), {
      target: { value: '按第 3 版发' }
    })
    fireEvent.click(screen.getByText(i18n.t('today.dispatch.answerConfirm')))
    fireEvent.click(main().getByText('把报价单发给财务'))
    expect(screen.queryByPlaceholderText(placeholder)).toBeNull()
    await act(async () => reject(new Error('down')))

    fireEvent.click(main().getByText('把报价单发给财务'))
    expect((screen.getByPlaceholderText(placeholder) as HTMLTextAreaElement).value).toBe(
      '按第 3 版发'
    )
  })

  test('取消派发失败（窗口结束后）→ 弹提示，这一行恢复', async () => {
    state.dispatches = [dispatch()]
    cancelDispatch.mockRejectedValueOnce(new Error('409'))
    await renderSurface()
    await waitFor(() => expect(main().getByText('把报价单发给财务')).toBeTruthy())
    fireEvent.click(screen.getByLabelText(i18n.t('today.menu.trigger')))
    await waitFor(() =>
      expect(screen.getByText(i18n.t('today.dispatch.cancelDispatch'))).toBeTruthy()
    )
    fireEvent.click(screen.getByText(i18n.t('today.dispatch.cancelDispatch')))
    const undoToast = useToastStore.getState().items.find((x) => x.action?.kind === 'undo')
    act(() => useToastStore.getState().dismiss(undoToast!.id))
    await waitFor(() =>
      expect(
        useToastStore
          .getState()
          .items.some((x) => x.title === i18n.t('matters.dispatch.cancelFailed'))
      ).toBe(true)
    )
    expect(main().queryByText(i18n.t('matters.dispatch.canceling'))).toBeNull()
  })

  test('取消派发：8 秒内显示「正在取消」并可撤销；failed（终态）没有入口', async () => {
    state.dispatches = [dispatch()]
    await renderSurface()
    await waitFor(() => expect(main().getByText('把报价单发给财务')).toBeTruthy())
    fireEvent.click(screen.getByLabelText(i18n.t('today.menu.trigger')))
    await waitFor(() =>
      expect(screen.getByText(i18n.t('today.dispatch.cancelDispatch'))).toBeTruthy()
    )
    fireEvent.click(screen.getByText(i18n.t('today.dispatch.cancelDispatch')))
    expect(cancelDispatch).not.toHaveBeenCalled()
    expect(main().getByText(i18n.t('matters.dispatch.canceling'))).toBeTruthy()
    // 正在取消时不再给回答入口和菜单。
    expect(screen.queryByLabelText(i18n.t('today.menu.trigger'))).toBeNull()
    const undoToast = useToastStore.getState().items.find((x) => x.action?.kind === 'undo')
    expect(undoToast?.title).toBe(
      i18n.t('matters.dispatch.canceled', { title: '把报价单发给财务' })
    )
    act(() => undoToast!.action!.onClick())
    expect(cancelDispatch).not.toHaveBeenCalled()
    expect(main().queryByText(i18n.t('matters.dispatch.canceling'))).toBeNull()

    fireEvent.click(screen.getByLabelText(i18n.t('today.menu.trigger')))
    await waitFor(() =>
      expect(screen.getByText(i18n.t('today.dispatch.cancelDispatch'))).toBeTruthy()
    )
    fireEvent.click(screen.getByText(i18n.t('today.dispatch.cancelDispatch')))
    const second = useToastStore.getState().items.find((x) => x.action?.kind === 'undo')
    await act(async () => useToastStore.getState().dismiss(second!.id))
    expect(cancelDispatch).toHaveBeenCalledWith('m-abc', 31)

    cleanup()
    state.dispatches = [
      dispatch({ id: 32, state: 'failed', question: null, ended_at: Date.now() - 1000 })
    ]
    await renderSurface()
    await waitFor(() => expect(main().getByText('把报价单发给财务')).toBeTruthy())
    expect(screen.queryByLabelText(i18n.t('today.menu.trigger'))).toBeNull()
  })
})

// ───────────── L4 P4c · 五节 + 硬时间点 ─────────────
//
// 钉四件事：
//   ① 二级栏计数与主区行数**同源** —— 两处各数一遍必然漂开（一处算了过滤、一处没算）。
//   ② 组装不出「为什么是今天」的行**不渲染那一行**，不兜底成一句套话。
//   ③ 「下一个硬时间点」没有时整条不出现（空占一条会把这一行的「现在就看」磨没）。
//   ④ 待回邮件是**要动手**那一档（accent 描边 + 动作钮），会与报告是知会档。

function reply(over: Partial<TodayReplyItem> = {}): TodayReplyItem {
  return {
    id: 'mail:5001',
    source: 'mail',
    title: '关于 6.5 版本兼容表',
    action: '需要回复',
    why: '需要回复 · 等了 26 小时',
    meta: '张三',
    atIso: new Date(Date.now() - 26 * 3600_000).toISOString(),
    waitedMs: 26 * 3600_000,
    actionable: true,
    link: { kind: 'mail', internalId: 5001 },
    ...over
  }
}

function endOfToday(): number {
  const d = new Date()
  d.setHours(23, 59, 0, 0)
  return d.getTime()
}

function agendaEntry(over: Partial<AgendaEntry> = {}): AgendaEntry {
  return {
    id: 'mail:uid-1::2026-08-31T06:00:00+00:00',
    source: 'mail',
    hot: false,
    title: 'AW Catch Up · SaaS 2026 Plan',
    startIso: new Date(Date.now() + 90 * 60_000).toISOString(),
    endIso: null,
    allDay: false,
    multiDay: false,
    ...over
  }
}

/** 二级栏那一行的计数徽标（`data-today-nav-count`）。没有 = 那一节是 0 条。 */
function navCount(section: string): number | null {
  const el = document.querySelector(`[data-today-nav-count="${section}"]`)
  return el === null ? null : Number(el.textContent)
}

describe('P4c 五节', () => {
  test('🔴 二级栏计数 = 主区那一节的行数（同源，不是各数一遍）', async () => {
    state.today = {
      reply: [reply(), reply({ id: 'mail:5002', link: { kind: 'mail', internalId: 5002 } })],
      nextHardPoint: null
    }
    state.agenda = [agendaEntry(), agendaEntry({ id: 'mail:uid-2::x', title: '周会' })]
    state.runs = [
      run({ jobId: 3, state: 'paused_pending', finishedAt: Date.now() / 1000 - 30, sessionId: 9 })
    ]
    await renderSurface()
    await waitFor(() => expect(screen.getAllByTestId('today-section').length).toBe(3))

    for (const id of ['decide', 'meet', 'reply'] as const) {
      const section = document.querySelector(`[data-section="${id}"]`)
      expect(section, `缺 ${id} 节`).toBeTruthy()
      const rows =
        (section?.querySelectorAll('[data-testid="today-item"]').length ?? 0) +
        (section?.querySelectorAll('[data-testid="today-section-item"]').length ?? 0)
      expect(navCount(id), `${id}：二级栏计数与主区行数不一致`).toBe(rows)
    }
  })

  test('🔴 组装不出「为什么是今天」→ 那一行不渲染 why，不兜底成套话', async () => {
    state.today = {
      reply: [reply({ action: '', why: '', title: '没有理由的那一封' })],
      nextHardPoint: null
    }
    await renderSurface()
    await waitFor(() => expect(screen.getByText('没有理由的那一封')).toBeTruthy())
    const row = screen.getByTestId('today-section-item')
    // 行里只剩标题与 meta 两段文本；why 那一段整个缺席。
    expect(row.textContent).toContain('没有理由的那一封')
    expect(row.textContent).toContain('张三')
    expect(row.textContent).not.toContain('需要回复')
  })

  test('待回邮件是「要动手」档（有动作钮）；报告是知会档（没有）', async () => {
    state.today = { reply: [reply()], nextHardPoint: null }
    state.reports = [
      {
        id: 'rp-1',
        agent_id: 'daily',
        cadence: 'daily',
        report_date: '2026-08-31',
        window_start: '',
        window_end: '',
        status: 'ready',
        counts: { total: 0, attention: 0, handled: 0, fyi: 0 },
        headline: '今天的日报',
        model: null,
        input_tokens: null,
        output_tokens: null,
        cost_usd: null,
        error: null,
        created_at: Date.now() / 1000,
        generated_at: Date.now() / 1000
      } as ReportListItem
    ]
    await renderSurface()
    await waitFor(() => expect(screen.getAllByTestId('today-section-item').length).toBe(2))
    const rows = screen.getAllByTestId('today-section-item')
    const byActionable = rows.map((el) => el.getAttribute('data-actionable'))
    expect(byActionable).toContain('true')
    expect(byActionable).toContain('false')
    expect(screen.getByText(i18n.t('today.action.openMail'))).toBeTruthy()
    expect(screen.queryByText(i18n.t('today.action.openReport'))).toBeNull()
  })

  test('「下一个硬时间点」：有就出条、没有整条不渲染', async () => {
    state.today = { reply: [reply()], nextHardPoint: null }
    await renderSurface()
    await waitFor(() => expect(screen.getAllByTestId('today-section-item').length).toBe(1))
    expect(screen.queryByTestId('today-next-hard-point')).toBeNull()

    cleanup()
    state.today = {
      reply: [reply()],
      nextHardPoint: agendaEntry({ title: 'AW Catch Up · SaaS 2026 Plan' })
    }
    await renderSurface()
    await waitFor(() => expect(screen.getByTestId('today-next-hard-point')).toBeTruthy())
    const bar = screen.getByTestId('today-next-hard-point')
    expect(bar.textContent).toContain('AW Catch Up · SaaS 2026 Plan')
    // 「还剩多久」是现算的。不断言到分钟：`nowMs` 是 react-query 的落地时刻，比
    // fixture 造出来的 startIso 晚几十毫秒，写死 30 分会变成 flaky（29 分）。
    // 分钟档的逐档取值由 `remainingLabel` 的纯单测钉（todaySections.test.ts）。
    expect(bar.textContent).toMatch(/1 小时/)
    expect(bar.textContent).not.toContain(i18n.t('today.next.started'))
  })

  // ── P5 右侧时间线列 ──
  //
  // 算法在 `todayTimelineRows.test.ts` 单测；这里只钉「它真的接上了这一页」：列在场 · 条目
  // 用的是五节那份数据（不是第二个源）· 一条都没有时说清为什么空。

  test('时间线列在场，且吃的是五节那份数据（不另开源）', async () => {
    // 时间线只收「今天」的条目：默认 fixture 的 +90 分钟在本地 22:30 之后会跨到明天而闪断
    //（2026-09-02 全量闸复现），这里钳在今天 23:59 之内。别的用例要的是「还有 1 小时」的相对时长，
    // 默认值不动。
    state.agenda = [
      agendaEntry({
        title: 'AW Catch Up · SaaS 2026 Plan',
        startIso: new Date(Math.min(Date.now() + 90 * 60_000, endOfToday())).toISOString()
      })
    ]
    await renderSurface()
    await waitFor(() => expect(screen.getByTestId('today-timeline')).toBeTruthy())
    const column = screen.getByTestId('today-timeline')
    expect(column.textContent).toContain(i18n.t('today.timeline.title'))
    expect(column.textContent).toContain('AW Catch Up · SaaS 2026 Plan')
    // 「现在」那条线恒在场（下一条还没到 → 插在它前面）。
    expect(screen.getByTestId('today-timeline-now')).toBeTruthy()
  })

  test('今天没有带时刻的条目 → 空态说清为什么，不是「暂无」', async () => {
    // 待回邮件的 atMs 是它**到达**的时刻：26 小时前那封落在昨天，进不了今天的时间线。
    state.today = { reply: [reply()], nextHardPoint: null }
    await renderSurface()
    await waitFor(() => expect(screen.getByTestId('today-timeline')).toBeTruthy())
    expect(screen.getByTestId('today-timeline').textContent).toContain(
      i18n.t('today.timeline.empty')
    )
    expect(screen.queryAllByTestId('today-timeline-row')).toHaveLength(0)
  })

  test('会议行的 why 说的是几点开始（不是空话），时刻按应用语言格式化', async () => {
    // 末尾断言时间线的「现在」线：同上，钳在今天之内，否则本地 22:30 之后会跨到明天而失败。
    const entry = agendaEntry({
      startIso: new Date(Math.min(Date.now() + 90 * 60_000, endOfToday())).toISOString()
    })
    state.agenda = [entry]
    state.today = { reply: [], nextHardPoint: entry }
    await renderSurface()
    await waitFor(() => expect(screen.getByTestId('today-section-item')).toBeTruthy())
    // 测试进程的系统语言是英文（02:30 PM）；应用是中文时要显示 14:30。
    const time = new Date(Date.parse(state.agenda[0].startIso)).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit'
    })
    expect(main().getByText(i18n.t('today.why.meetUpcoming', { time }))).toBeTruthy()
    expect(screen.getByTestId('today-next-hard-point').textContent).toContain(time)
    expect(screen.getByTestId('today-timeline-now').textContent).not.toMatch(/AM|PM/)
  })

  test('提案行写明属于哪件事项', async () => {
    state.matters = [{ public_id: 'm-abc', title: '供应商比价' }]
    state.proposals = [
      {
        matter_public_id: 'm-abc',
        updates: [
          {
            id: 77,
            review_status: 'pending',
            summary: '更新截止日期并补充负责人',
            created_at: Date.now() - 60_000,
            change_count: 2,
            is_stale: false,
            agent_run_id: 9,
            confidence: null,
            anchored_matter_version: 4,
            created_by_kind: 'agent',
            matter_id: 12,
            from_event_id: null,
            to_event_id: null,
            original_proposal: {},
            reviewed_result: null,
            changes: [],
            accepted_change_ids: null,
            citations: [],
            stale_at: null,
            stale_reason: null
          }
        ]
      }
    ]
    await renderSurface()
    await waitFor(() => expect(main().getByText('更新截止日期并补充负责人')).toBeTruthy())
    const row = main().getByText('更新截止日期并补充负责人').closest('[data-testid="today-item"]')
    await waitFor(() => expect(row?.textContent).toContain('供应商比价'))
  })

  test('中文副标题：一条都没有时不说「0 条」', async () => {
    await renderSurface()
    await waitFor(() => expect(screen.getByText(i18n.t('today.empty.title'))).toBeTruthy())
    expect(screen.queryByText(/^0 条/)).toBeNull()
    expect(screen.getByText('没有等你看的')).toBeTruthy()
  })
})

describe('跳转到具体对象', () => {
  beforeEach(() => {
    useCalendarFocus.setState({ pending: null })
    useComposeStore.setState({ open: false, internalId: null })
  })

  test('点会议行 → 请求日历定位到那一场并打开详情', async () => {
    const entry = agendaEntry({
      title: '供应商评审会',
      icalUid: 'uid-7',
      recurrenceId: '2026-08-31T06:00:00Z'
    })
    state.agenda = [entry]
    await renderSurface()
    await waitFor(() => expect(main().getByText('供应商评审会')).toBeTruthy())
    fireEvent.click(main().getByText('供应商评审会'))
    expect(useCalendarFocus.getState().pending).toEqual({
      dateIso: entry.startIso,
      icalUid: 'uid-7',
      recurrenceId: '2026-08-31T06:00:00Z',
      openDrawer: true
    })
  })

  test('会议没有 icalUid（定位不到具体一场）→ 只进日历，不留悬空的定位请求', async () => {
    state.agenda = [agendaEntry({ title: '没有 uid 的会' })]
    await renderSurface()
    await waitFor(() => expect(main().getByText('没有 uid 的会')).toBeTruthy())
    fireEvent.click(main().getByText('没有 uid 的会'))
    expect(useCalendarFocus.getState().pending).toBeNull()
  })

  test('页首「下一个硬时间点」同样定位到那一场', async () => {
    const entry = agendaEntry({ title: '下一场会', icalUid: 'uid-9', recurrenceId: null })
    state.today = { reply: [], nextHardPoint: entry }
    await renderSurface()
    await waitFor(() => expect(screen.getByTestId('today-next-hard-point')).toBeTruthy())
    fireEvent.click(screen.getByTestId('today-next-hard-point'))
    expect(useCalendarFocus.getState().pending).toMatchObject({
      icalUid: 'uid-9',
      recurrenceId: null,
      openDrawer: true
    })
  })

  test('「去回复」直接打开那封信的回复编辑器', async () => {
    state.today = {
      reply: [reply({ link: { kind: 'mail', internalId: 5001 } })],
      nextHardPoint: null
    }
    await renderSurface()
    await waitFor(() => expect(screen.getByText(i18n.t('today.action.openMail'))).toBeTruthy())
    fireEvent.click(screen.getByText(i18n.t('today.action.openMail')))
    expect(useComposeStore.getState()).toMatchObject({
      open: true,
      internalId: 5001,
      mode: 'reply'
    })
  })

  test('点信的那一行只打开信，不进回复', async () => {
    state.today = { reply: [reply()], nextHardPoint: null }
    await renderSurface()
    await waitFor(() => expect(main().getByText('关于 6.5 版本兼容表')).toBeTruthy())
    fireEvent.click(main().getByText('关于 6.5 版本兼容表'))
    expect(useActiveEmail.getState().activeInternalId).toBe(5001)
    expect(useComposeStore.getState().open).toBe(false)
  })

  test('🔴 这封信已有写了一半的「回复全部」：「去回复」接着写它，不换成「回复」把它丢掉', async () => {
    openObjectTab('email', 5001)
    saveObjectTabDraft('email', 5001, {
      kind: 'compose',
      mode: 'reply-all',
      to: ['a@corp.test'],
      cc: [],
      bcc: [],
      subject: 'Re: 兼容表',
      bodyHtml: '<p>写了一半</p>',
      dirty: true
    })
    state.today = { reply: [reply()], nextHardPoint: null }
    await renderSurface()
    await waitFor(() => expect(screen.getByText(i18n.t('today.action.openMail'))).toBeTruthy())
    fireEvent.click(screen.getByText(i18n.t('today.action.openMail')))
    expect(useComposeStore.getState()).toMatchObject({ internalId: 5001, mode: 'reply-all' })
    useTabWorkspace.setState({ tabs: [] })
  })
})

// ───────────── 键盘 ─────────────
//
// 单键只在今日页挂载、焦点不在输入框和弹层里时生效（D6）。行与行之间用 j/k 移动焦点，
// 信号行上 e / z / d 对应 解决 / 稍后 / 忽略。

describe('键盘', () => {
  function key(target: Element | Document, init: KeyboardEventInit): void {
    fireEvent.keyDown(target, init)
  }
  function rowButton(id: string): HTMLElement {
    const el = document.querySelector<HTMLElement>(`[data-today-row="${id}"]`)
    if (el === null) throw new Error(`no row ${id}`)
    return el
  }

  beforeEach(() => {
    const w = window as unknown as { electron?: unknown }
    w.electron = { process: { platform: 'darwin' } }
  })
  afterEach(() => {
    delete (window as unknown as { electron?: unknown }).electron
  })

  test('1–5 跳到对应的节', async () => {
    state.signals = [signal()]
    await renderSurface()
    await waitFor(() => expect(screen.getAllByTestId('today-section').length).toBeGreaterThan(0))
    key(document.body, { key: '2' })
    expect(useTodaySection.getState().section).toBe('meet')
    key(document.body, { key: '5' })
    expect(useTodaySection.getState().section).toBe('out')
  })

  test('j / k 在行之间移动焦点，到头不越界', async () => {
    state.today = {
      reply: [
        reply({ id: 'mail:1', title: '第一封', link: { kind: 'mail', internalId: 1 } }),
        reply({ id: 'mail:2', title: '第二封', link: { kind: 'mail', internalId: 2 } })
      ],
      nextHardPoint: null
    }
    await renderSurface()
    await waitFor(() => expect(screen.getAllByTestId('today-section-item').length).toBe(2))
    key(document.body, { key: 'j' })
    expect(document.activeElement).toBe(rowButton('mail:1'))
    key(document.activeElement as Element, { key: 'j' })
    expect(document.activeElement).toBe(rowButton('mail:2'))
    key(document.activeElement as Element, { key: 'j' })
    expect(document.activeElement).toBe(rowButton('mail:2'))
    key(document.activeElement as Element, { key: 'k' })
    expect(document.activeElement).toBe(rowButton('mail:1'))
  })

  test('按数字跳节后，j 从那一节往下走，不回到页首', async () => {
    state.signals = [signal({ id: 11 })]
    state.today = {
      reply: [
        reply({ id: 'mail:1', link: { kind: 'mail', internalId: 1 } }),
        reply({ id: 'mail:2', link: { kind: 'mail', internalId: 2 } })
      ],
      nextHardPoint: null
    }
    await renderSurface()
    await waitFor(() => expect(screen.getAllByTestId('today-section-item').length).toBe(2))
    key(document.body, { key: '3' })
    expect(document.activeElement).toBe(rowButton('mail:1'))
    key(document.activeElement as Element, { key: 'j' })
    expect(document.activeElement).toBe(rowButton('mail:2'))
  })

  test('焦点在行内的其他按钮上时，j 去下一行而不是第一行', async () => {
    state.today = {
      reply: [1, 2, 3].map((n) =>
        reply({ id: `mail:${n}`, link: { kind: 'mail', internalId: n } })
      ),
      nextHardPoint: null
    }
    await renderSurface()
    await waitFor(() => expect(screen.getAllByTestId('today-section-item').length).toBe(3))
    const action = screen.getAllByText(i18n.t('today.action.openMail'))[1]
    action.focus()
    key(action, { key: 'j' })
    expect(document.activeElement).toBe(rowButton('mail:3'))
  })

  test('🔴 按住 e 不放（连发）只处理一条', async () => {
    state.signals = [signal({ id: 11 }), signal({ id: 12 })]
    await renderSurface()
    await waitFor(() => expect(screen.getAllByTestId('today-item').length).toBe(2))
    rowButton('signal:11').focus()
    key(rowButton('signal:11'), { key: 'e' })
    await waitFor(() => expect(document.activeElement).toBe(rowButton('signal:12')))
    key(rowButton('signal:12'), { key: 'e', repeat: true })
    expect(attentionMutate).toHaveBeenCalledTimes(1)
  })

  test('d 忽略当前行，焦点接到下一行', async () => {
    state.signals = [signal({ id: 11 }), signal({ id: 12 })]
    await renderSurface()
    await waitFor(() => expect(screen.getAllByTestId('today-item').length).toBe(2))
    rowButton('signal:11').focus()
    key(rowButton('signal:11'), { key: 'd' })
    expect(attentionMutate).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(document.activeElement).toBe(rowButton('signal:12')))
  })

  test('🔴 输入法选词时按 Esc 只取消候选，不收起回答框；真正的 Esc 把焦点还给这一行', async () => {
    state.dispatches = [dispatch()]
    await renderSurface()
    await waitFor(() => expect(main().getByText('把报价单发给财务')).toBeTruthy())
    fireEvent.click(main().getByText('把报价单发给财务'))
    const box = await screen.findByPlaceholderText(i18n.t('today.dispatch.answerPlaceholder'))
    key(box, { key: 'Escape', isComposing: true })
    expect(screen.getByTestId('today-dispatch-answer')).toBeTruthy()
    key(box, { key: 'Escape' })
    expect(screen.queryByTestId('today-dispatch-answer')).toBeNull()
    expect(document.activeElement).toBe(rowButton('dispatch:31'))
  })

  test('焦点在输入框里时 j 照常打字，不移动行焦点', async () => {
    state.dispatches = [dispatch()]
    await renderSurface()
    await waitFor(() => expect(main().getByText('把报价单发给财务')).toBeTruthy())
    fireEvent.click(main().getByText('把报价单发给财务'))
    const box = await screen.findByPlaceholderText(i18n.t('today.dispatch.answerPlaceholder'))
    const notPrevented = fireEvent.keyDown(box, { key: 'j' })
    expect(notPrevented).toBe(true)
    expect(document.activeElement).toBe(box)
  })

  test('焦点在信号行：e 标为已处理、z 稍后、d 忽略，都是一键', async () => {
    state.signals = [signal({ id: 11 })]
    await renderSurface()
    await waitFor(() => expect(screen.getAllByTestId('today-item').length).toBe(1))
    const row = rowButton('signal:11')

    row.focus()
    key(row, { key: 'e' })
    expect(attentionMutate).toHaveBeenLastCalledWith({
      matterId: 'm-abc',
      signalId: 11,
      action: 'resolved',
      reason: undefined
    })
    key(row, { key: 'z' })
    expect(attentionMutate).toHaveBeenLastCalledWith({
      matterId: 'm-abc',
      signalId: 11,
      action: 'snoozed',
      reason: undefined
    })

    key(row, { key: 'd' })
    expect(attentionMutate).toHaveBeenLastCalledWith({
      matterId: 'm-abc',
      signalId: 11,
      action: 'dismissed',
      reason: undefined
    })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  test('焦点在待回邮件行：e 标为无需回复（整条线程），焦点接到下一行', async () => {
    state.today = {
      reply: [
        reply({ id: 'mail:1', link: { kind: 'mail', internalId: 1 } }),
        reply({ id: 'mail:2', link: { kind: 'mail', internalId: 2 } })
      ],
      nextHardPoint: null
    }
    await renderSurface()
    await waitFor(() => expect(screen.getAllByTestId('today-section-item').length).toBe(2))
    rowButton('mail:1').focus()
    key(rowButton('mail:1'), { key: 'e' })
    await waitFor(() => expect(replyDismiss).toHaveBeenCalledWith([1]))
    await waitFor(() => expect(document.activeElement).toBe(rowButton('mail:2')))
    key(rowButton('mail:2'), { key: 'e', repeat: true })
    expect(replyDismiss).toHaveBeenCalledTimes(1)
  })

  test('待回邮件的「无需回复」菜单项标出 E', async () => {
    state.today = { reply: [reply()], nextHardPoint: null }
    await renderSurface()
    await waitFor(() => expect(screen.getAllByTestId('today-section-item').length).toBe(1))
    fireEvent.click(screen.getByRole('button', { name: '待回邮件操作' }))
    const item = await screen.findByRole('menuitem', { name: /无需回复/ })
    expect(item.querySelector('kbd')?.textContent).toBe('E')
  })

  test('焦点不在信号行（或在别的行型上）时 e / z / d 什么都不做', async () => {
    state.signals = [signal({ id: 11 })]
    state.today = { reply: [reply()], nextHardPoint: null }
    await renderSurface()
    await waitFor(() => expect(screen.getAllByTestId('today-item').length).toBe(1))
    key(document.body, { key: 'e' })
    const mailRow = rowButton('mail:5001')
    mailRow.focus()
    key(mailRow, { key: 'z' })
    key(mailRow, { key: 'd' })
    expect(attentionMutate).not.toHaveBeenCalled()
    // 待回邮件行只认 E（无需回复），Z / D 不作用于它。
    expect(replyDismiss).not.toHaveBeenCalled()
  })

  test('回答框：⌘↩ 提交，Esc 返回', async () => {
    state.dispatches = [dispatch()]
    await renderSurface()
    await waitFor(() => expect(main().getByText('把报价单发给财务')).toBeTruthy())
    fireEvent.click(main().getByText('把报价单发给财务'))
    const box = await screen.findByPlaceholderText(i18n.t('today.dispatch.answerPlaceholder'))
    fireEvent.change(box, { target: { value: '第 2 版' } })
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true })
    expect(dispatchMutate).toHaveBeenCalledWith({
      matterId: 'm-abc',
      dispatchId: 31,
      action: 'answer',
      text: '第 2 版'
    })
    await waitFor(() => expect(screen.queryByTestId('today-dispatch-answer')).toBeNull())

    // 再展开一次：Esc 收起，且不提交。
    dispatchMutate.mockClear()
    fireEvent.click(main().getByText('把报价单发给财务'))
    const again = await screen.findByPlaceholderText(i18n.t('today.dispatch.answerPlaceholder'))
    fireEvent.change(again, { target: { value: '写了一半' } })
    fireEvent.keyDown(again, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByTestId('today-dispatch-answer')).toBeNull())
    expect(dispatchMutate).not.toHaveBeenCalled()
  })

  test('空回答时 ⌘↩ 不提交', async () => {
    state.dispatches = [dispatch()]
    await renderSurface()
    await waitFor(() => expect(main().getByText('把报价单发给财务')).toBeTruthy())
    fireEvent.click(main().getByText('把报价单发给财务'))
    const box = await screen.findByPlaceholderText(i18n.t('today.dispatch.answerPlaceholder'))
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true })
    expect(dispatchMutate).not.toHaveBeenCalled()
  })
})

// ───────────── 读失败（today_contacts-v1 / 08） ─────────────
//
// 🔴 读失败时绝不能说「今天没有需要你的事」——用户会据此不回邮件、错过会议。
// 横幅只点名真正失败的那几节，不再一律说成「事项数据加载失败」。

describe('读失败', () => {
  test('🔴 全空 + 有一路失败 → 失败态而不是「今天没有需要你的事」，重试只重拉失败的那一路', async () => {
    state.signalsError = true
    await renderSurface()
    await waitFor(() => expect(screen.getByText(i18n.t('today.loadFailed.title'))).toBeTruthy())
    expect(screen.queryByText(i18n.t('today.empty.title'))).toBeNull()
    expect(screen.getByText(i18n.t('today.subtitlePartial'))).toBeTruthy()
    expect(screen.queryByText(i18n.t('today.subtitle', { count: 0 }))).toBeNull()

    fireEvent.click(screen.getByText(i18n.t('common.reload')))
    expect(refetchSignals).toHaveBeenCalledTimes(1)
    expect(refetchAgenda).not.toHaveBeenCalled()
  })

  test('待回邮件端点失败 → 横幅点名「待回邮件」，那一节留节头并标「没加载出来」', async () => {
    state.todayError = true
    state.agenda = [agendaEntry()]
    await renderSurface()
    const reply = i18n.t('today.nav.reply')
    await waitFor(() =>
      expect(screen.getByText(i18n.t('today.error', { sections: reply }))).toBeTruthy()
    )
    const section = document.querySelector('[data-section="reply"]')
    expect(section).toBeTruthy()
    expect(section?.textContent).toContain(i18n.t('today.sectionFailed'))
    // 没失败的那一节照常显示，也不挂失败标。
    expect(document.querySelector('[data-section="meet"]')?.textContent).not.toContain(
      i18n.t('today.sectionFailed')
    )
    // 横幅不再一律怪到事项头上。
    expect(screen.queryByText(/事项数据加载失败/)).toBeNull()
  })

  test('🔴 运行记录失败 → 点名「拍板」和「产出」两节，重试成功后补上', async () => {
    state.runsError = true
    state.agenda = [agendaEntry()]
    await renderSurface()
    const sections = new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format([
      i18n.t('today.nav.decide'),
      i18n.t('today.nav.out')
    ])
    await waitFor(() => expect(screen.getByText(i18n.t('today.error', { sections }))).toBeTruthy())
    state.runsError = false
    fireEvent.click(screen.getByText(i18n.t('common.reload')))
    await waitFor(() => expect(screen.queryByText(i18n.t('today.error', { sections }))).toBeNull())
  })

  test('报告失败 → 只点名「产出」那一节', async () => {
    state.reportsError = true
    state.agenda = [agendaEntry()]
    await renderSurface()
    await waitFor(() =>
      expect(
        screen.getByText(i18n.t('today.error', { sections: i18n.t('today.nav.out') }))
      ).toBeTruthy()
    )
  })

  test('日历失败 → 横幅点名「今天的会」', async () => {
    state.agendaError = true
    state.today = { reply: [reply()], nextHardPoint: null }
    await renderSurface()
    const meet = i18n.t('today.nav.meet')
    await waitFor(() =>
      expect(screen.getByText(i18n.t('today.error', { sections: meet }))).toBeTruthy()
    )
    fireEvent.click(screen.getByText(i18n.t('common.reload')))
    expect(refetchAgenda).toHaveBeenCalledTimes(1)
  })
})

// ───────────── ⌘K ─────────────
//
// 单键能做的行动作在 ⌘K 里也搜得到，作用于打开面板之前拿着焦点的那一行。

describe('⌘K 命令', () => {
  function todayCommands(): PaletteCommand[] {
    return useCommandContext
      .getState()
      .registrations.filter((r) => r.key.startsWith('today:'))
      .flatMap((r) => r.commands)
  }
  const byId = (id: string): PaletteCommand | undefined =>
    todayCommands().find((command) => command.id === id)

  test('焦点在信号行上：标为已处理带 E 键，执行后作用于这一行', async () => {
    state.signals = [signal({ id: 11 })]
    await renderSurface()
    await waitFor(() => expect(screen.getAllByTestId('today-item').length).toBe(1))
    // 还没有行拿过焦点：行动作不出现。
    expect(byId('resolveSignal')).toBeUndefined()
    act(() => {
      document.querySelector<HTMLElement>('[data-today-row="signal:11"]')!.focus()
    })
    await waitFor(() => expect(byId('resolveSignal')).toBeDefined())
    expect(byId('resolveSignal')!.shortcut).toBe('todayResolve')
    expect(byId('snoozeSignal')!.shortcut).toBe('todaySnooze')
    expect(byId('dismissSignal')!.shortcut).toBe('todayDismiss')
    // 待回邮件的「无需回复」这时不出现。
    expect(byId('replyDone')).toBeUndefined()
    // 打开面板后焦点离开了行，命令仍作用于那一行。
    ;(document.activeElement as HTMLElement).blur()
    void byId('snoozeSignal')!.run()
    expect(attentionMutate).toHaveBeenCalledWith({
      matterId: 'm-abc',
      signalId: 11,
      action: 'snoozed',
      reason: undefined
    })
  })

  test('焦点在待回邮件行上：有「回复」这一条，执行后打开那封信的回复编辑器', async () => {
    state.today = {
      reply: [reply({ link: { kind: 'mail', internalId: 5001 } })],
      nextHardPoint: null
    }
    await renderSurface()
    await waitFor(() => expect(main().getByText('关于 6.5 版本兼容表')).toBeTruthy())
    expect(byId('replyTo')).toBeUndefined()
    act(() => {
      document.querySelector<HTMLElement>('[data-today-row]')!.focus()
    })
    await waitFor(() => expect(byId('replyTo')).toBeDefined())
    expect(byId('replyTo')!.label).toContain('关于 6.5 版本兼容表')
    ;(document.activeElement as HTMLElement).blur()
    act(() => void byId('replyTo')!.run())
    expect(useComposeStore.getState()).toMatchObject({
      open: true,
      internalId: 5001,
      mode: 'reply'
    })
  })

  test('读失败时有「重新加载没读出来的分区」', async () => {
    state.todayError = true
    state.signals = [signal()]
    await renderSurface()
    await waitFor(() => expect(byId('retrySources')).toBeDefined())
    state.todayError = false
    state.signalsError = false
  })

  test('跳到下一节：切到下一个有内容的节', async () => {
    state.signals = [signal({ id: 11 })]
    state.today = { reply: [reply()], nextHardPoint: null }
    await renderSurface()
    await waitFor(() => expect(screen.getAllByTestId('today-section').length).toBeGreaterThan(1))
    const before = useTodaySection.getState().section
    act(() => void byId('nextSection')!.run())
    expect(useTodaySection.getState().section).not.toBe(before)
  })
})
