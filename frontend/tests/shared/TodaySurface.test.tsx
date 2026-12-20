// @vitest-environment happy-dom
//
// 今日页主区的渲染闸（L4 批次 2 起；P4c 起主区是**五节**；阶段 1B 起「需要我」是决策牌堆）。
// 分组算法本身在 `todayGroups.test.ts` / `todaySections.test.ts` 单测，这里钉的是**页面真的
// 接得起来**，以及几条最容易做假的行为 ——
//
//   🔴 牌堆以外没有任何作答入口：没有接受、拒绝、处理、改期、忽略、回答框，也没有批准按钮；
//      「已失效」只有「打开」，「临期事项」只读（阶段 1B 契约 4.6、9.1）。
//   🔴 焦点在牌堆里（或不在任何元素上）时键归牌堆，在列表里时归「今天」（契约 4.7）。
//   🔴 二级栏计数与主区行数**同源**（P4c）：两处各数一遍必然漂开。
//   🔴 组装不出「为什么是今天」的行**不渲染那一行**，不兜底成一句套话。
//
// 读端点 mock 在 hook 边界（与 sidebar-contract 同款做法）；决策读模型走 fetch 桩，牌堆和
// 读模型的查询都是真的。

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
import { useAIChatPanel } from '../../src/shared/state/ai-chat-panel'
import { openObjectTab, saveObjectTabDraft } from '../../src/shared/state/tab-workspace-bridge'
import { useMatterNavigation } from '../../src/shared/components/matters/navigation'
import { __resetShortcutBus } from '../../src/shared/hooks/useShortcut'
import { __resetDeferredCommits } from '../../src/shared/lib/deferredCommit'
import type {
  AgendaEntry,
  AgentRunHistoryItem,
  ReportListItem,
  TodayData,
  TodayReplyItem
} from '../../src/shared/api/types'
import type { MatterItemDispatch } from '../../src/shared/api/types/matter'
import type { DecisionItemDto, DecisionListData } from '../../src/shared/decisions/types'
import {
  answerDto,
  approveChatDto,
  approveExpiredDto,
  approveRunDto,
  listData,
  reminderDto,
  reviewDto
} from './decisions/fixtures'

const {
  state,
  fetchMock,
  mattersApi,
  refetchDispatches,
  refetchAgenda,
  replyDismiss,
  fetchPendingApproval
} = vi.hoisted(() => {
  const calls: Record<string, (...args: unknown[]) => Promise<unknown>> = {}
  return {
    state: {
      runs: [] as AgentRunHistoryItem[],
      /** 服务端缺省态那条派发读面（失败的走这里）。 */
      dispatches: [] as MatterItemDispatch[],
      /** 排队中 / 执行中那条派发读面。 */
      running: [] as MatterItemDispatch[],
      /** 决策读模型 `GET /api/decisions` 的响应。 */
      decisions: null as DecisionListData | null,
      /** P4c 三条源：日历当天窗口 / `GET /api/today` / 当天报告。 */
      agenda: [] as AgendaEntry[],
      today: { reply: [], nextHardPoint: null } as TodayData,
      reports: [] as ReportListItem[],
      /** 读失败开关。 */
      runsError: false,
      reportsError: false,
      dispatchesError: false,
      agendaError: false,
      todayError: false,
      decisionsError: false
    },
    fetchMock: vi.fn<typeof fetch>(),
    /** 牌堆的作答出口用到的事项写口：任何方法都是一个记下调用的间谍。 */
    mattersApi: new Proxy(calls, {
      get: (target, key: string) => (target[key] ??= vi.fn(async () => ({})))
    }),
    refetchDispatches: vi.fn(),
    refetchAgenda: vi.fn(),
    replyDismiss: vi.fn(async (..._args: unknown[]) => ({ operationId: 'op-r' })),
    fetchPendingApproval: vi.fn(async () => null)
  }
})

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
  useMattersApi: () => mattersApi,
  globalAttentionKey: () => ['matters', 'attention', 'open'],
  matterAttentionKey: (id: string) => ['matters', 'attention', id],
  useLiveItemDispatches: () => ({
    data: state.dispatchesError ? undefined : { items: state.dispatches },
    isPending: false,
    isError: state.dispatchesError,
    refetch: refetchDispatches
  }),
  useRunningItemDispatches: () => ({
    data: { items: state.running },
    isPending: false,
    isError: false,
    refetch: vi.fn()
  })
}))

// 今日页不该再碰审批探测：留着这个桩，断言它一次都没被调用。
vi.mock('@shared/assistant/approvalRecordClient', () => ({
  fetchPendingApproval,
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

/** 最近一次 renderSurface 的路由和查询缓存：断言跳转去向、触发再次读取。 */
let currentRouter: { state: { location: { pathname: string } } } | null = null
let currentClient: QueryClient | null = null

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
  currentRouter = router
  currentClient = queryClient
  render(
    <QueryClientProvider client={queryClient}>
      {/* eslint-disable-next-line @typescript-eslint/no-explicit-any */}
      <RouterProvider router={router as any} />
    </QueryClientProvider>
  )
  await waitFor(() => {
    // 二级栏有一组也叫「今天」：按一级标题找页面标题。
    expect(screen.getByRole('heading', { level: 1, name: i18n.t('today.title') })).toBeTruthy()
  })
}

/** 等骨架退去、「需要我」一节渲染出来。 */
async function renderLoaded(): Promise<void> {
  await renderSurface()
  await waitFor(() => expect(document.querySelector('[data-section="decide"]')).toBeTruthy())
}

/**
 * 主区（左列）作用域。
 *
 * 🔴 P5 起右侧多了「今天的时间线」列，它按契约把**同一批条目换一根轴再渲染一遍**（标题 +
 * 副行），于是「标题」「why / triageLogic」这些串在页面上天然各有两份。全局 `getByText`
 * 会撞 multiple-elements —— 正解是说清问的是哪一列，**不是**换成 `getAllByText()[0]`
 * （那会把「主区真的渲染了两遍」这类回归一起放过去）。
 */
function main(): ReturnType<typeof within> {
  return within(screen.getByTestId('today-main'))
}

function dispatch(over: Partial<MatterItemDispatch> = {}): MatterItemDispatch {
  return {
    id: 31,
    matter_id: 12,
    item_id: 44,
    state: 'running',
    executor_kind: 'agent',
    executor_id: 'matter_followup',
    exec_profile: 'propose_only',
    question: null,
    answers: [],
    update_id: null,
    async_job_id: 900,
    attempt_count: 1,
    error: null,
    created_by_kind: 'user',
    created_by_id: null,
    dispatched_at: Date.now() - 300_000,
    awaiting_since: null,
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

/** 牌堆的根（`[data-deck]`）和前牌（`data-slot="0"`）。 */
function deckRoot(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[data-testid="today-deck"] [data-deck]')
  if (el === null) throw new Error('no deck')
  return el
}
function frontCardText(): string {
  return document.querySelector('[data-testid="today-deck"] [data-slot="0"]')?.textContent ?? ''
}

beforeEach(async () => {
  state.runs = []
  state.dispatches = []
  state.running = []
  state.decisions = listData([])
  state.agenda = []
  state.today = { reply: [], nextHardPoint: null }
  state.reports = []
  state.runsError = false
  state.reportsError = false
  state.dispatchesError = false
  state.agendaError = false
  state.todayError = false
  state.decisionsError = false
  refetchDispatches.mockClear()
  refetchAgenda.mockClear()
  replyDismiss.mockClear()
  fetchPendingApproval.mockClear()
  fetchMock.mockReset()
  fetchMock.mockImplementation(async (input) => {
    const url = String(input instanceof Request ? input.url : input)
    if (!url.includes('/decisions')) throw new Error(`unexpected fetch ${url}`)
    if (state.decisionsError) {
      return jsonResponse({ status: 'error', error: { code: 'E_DOWN', message: 'down' } }, 500)
    }
    return jsonResponse({ status: 'success', data: state.decisions })
  })
  vi.stubGlobal('fetch', fetchMock)
  __resetDeferredCommits()
  useToastStore.getState().clear()
  __resetShortcutBus()
  useTodaySection.setState({ section: 'decide', nonce: 0 })
  await i18n.changeLanguage('zh-CN')
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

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
  test('全部源为空 → 只有「需要我」一节，牌堆显示自带的空状态', async () => {
    await renderLoaded()
    await waitFor(() => expect(document.querySelector('[data-deck-empty]')).toBeTruthy())
    expect(
      screen.getAllByTestId('today-section').map((el) => el.getAttribute('data-section'))
    ).toEqual(['decide'])
    expect(screen.queryAllByTestId('today-group')).toHaveLength(0)
    expect(screen.queryByTestId('today-expired')).toBeNull()
  })

  test('节序 = 需要我 / 助手正在做 / 今天的会 / 待回邮件 / 临期事项；二级栏同序分两组', async () => {
    state.decisions = listData([reminderDto, reviewDto])
    state.runs = [run({ jobId: 2, state: 'failed', finishedAt: Date.now() / 1000 - 60 })]
    state.agenda = [agendaEntry()]
    state.today = { reply: [reply()], nextHardPoint: null }
    await renderLoaded()
    await waitFor(() => expect(screen.getAllByTestId('today-section').length).toBe(5))
    expect(
      screen.getAllByTestId('today-section').map((el) => el.getAttribute('data-section'))
    ).toEqual(['decide', 'out', 'meet', 'reply', 'due'])
    expect(
      [...document.querySelectorAll('[data-today-nav-row]')].map((el) =>
        el.getAttribute('data-today-nav-row')
      )
    ).toEqual(['decide', 'out', 'meet', 'reply', 'due'])
    expect(document.querySelector('[data-section="decide"]')?.textContent).toContain('需要我')
    expect(document.querySelector('[data-section="out"]')?.textContent).toContain('助手正在做')
    const nav = document.querySelector('[data-today-nav]')
    expect([...(nav?.querySelectorAll('h2') ?? [])].map((el) => el.textContent)).toEqual([
      '需要你',
      '今天'
    ])
  })

  test('失败的运行进「助手正在做」；等批准和已过期的运行不进任何一节', async () => {
    state.runs = [
      run({ jobId: 2, state: 'failed', finishedAt: Date.now() / 1000 - 60 }),
      run({ jobId: 3, state: 'paused_pending', finishedAt: Date.now() / 1000 - 30, sessionId: 9 }),
      run({ jobId: 4, state: 'paused_expired', finishedAt: Date.now() / 1000 - 30, sessionId: 8 })
    ]
    await renderLoaded()
    await waitFor(() => expect(screen.getAllByTestId('today-item').length).toBe(1))
    expect(
      screen
        .getAllByTestId('today-group')
        .map((el) => `${el.getAttribute('data-in-section')}/${el.getAttribute('data-group')}`)
    ).toEqual(['out/attention'])
    // agent 名（而不是 agentId）当标题。
    expect(main().getAllByText('周报 Agent').length).toBe(1)
  })
})

// ───────────── 助手正在做 ─────────────
//
// 排队中和执行中的派发、运行，挂了的派发、运行，24 小时内的结果。行首 16px 的助手标记：
// 排队中是休息，执行中是执行中。等回答的派发是牌堆里的一张卡，不在这里。

describe('助手正在做', () => {
  test('排队中 / 执行中进「进行中」，挂了进「需要留意」；等回答、已交提案、已完成的不进', async () => {
    state.running = [
      dispatch({ id: 31, state: 'queued', item_title: '排队的那条' }),
      dispatch({ id: 32, state: 'running', item_title: '在跑的那条' })
    ]
    state.dispatches = [
      dispatch({
        id: 33,
        state: 'failed',
        item_title: '整理会议纪要',
        error: { code: 'no_report', message: '这一轮没有交付任何东西' },
        ended_at: Date.now() - 60_000
      }),
      dispatch({ id: 34, state: 'awaiting_input', item_title: '等回答的那条' }),
      dispatch({ id: 35, state: 'proposed', item_title: '交了提案的那条', update_id: 77 }),
      dispatch({ id: 36, state: 'done', item_title: '做完的那条', ended_at: Date.now() })
    ]
    await renderLoaded()
    await waitFor(() => expect(screen.getAllByTestId('today-item').length).toBe(3))
    expect(screen.getAllByTestId('today-group').map((el) => el.getAttribute('data-group'))).toEqual(
      ['inProgress', 'attention']
    )
    expect(main().queryByText('等回答的那条')).toBeNull()
    expect(main().queryByText('交了提案的那条')).toBeNull()
    expect(main().queryByText('做完的那条')).toBeNull()
    // 和事项详情同一套说法；后端原文不上行。
    expect(main().getByText('这一轮没做完：Agent 跑完了，但没有交回结果')).toBeTruthy()
    expect(main().queryByText('这一轮没有交付任何东西')).toBeNull()
    // 行首的助手标记：排队中是休息、执行中是执行中；挂了的那条用源图标。
    const markOf = (title: string): string | null | undefined =>
      main()
        .getByText(title)
        .closest('[data-testid="today-item"]')
        ?.querySelector('.aa-root')
        ?.getAttribute('data-state')
    expect(markOf('排队的那条')).toBe('resting')
    expect(markOf('在跑的那条')).toBe('running')
    expect(markOf('整理会议纪要')).toBeUndefined()
  })

  test('行上只有主动作一个按钮；点派发行去事项页', async () => {
    state.running = [dispatch({ id: 32, state: 'running' })]
    state.runs = [run({ jobId: 2, state: 'running', sessionId: 9 })]
    await renderLoaded()
    await waitFor(() => expect(screen.getAllByTestId('today-item').length).toBe(2))
    for (const row of screen.getAllByTestId('today-item')) {
      expect(row.querySelectorAll('button')).toHaveLength(1)
    }
    fireEvent.click(main().getByText('把报价单发给财务'))
    expect(useMatterNavigation.getState().targetPublicId).toBe('m-abc')
  })
})

// ───────────── 需要我：牌堆和「已失效」 ─────────────
//
// 四类待办只在牌堆里作答；牌堆以外（列表、「已失效」、「临期事项」）没有任何作答入口，
// 批准只在会话页的审批卡上作答（阶段 1B 契约 4.2、4.3、4.6、9.1）。

/** 不在牌堆里的按钮的文字。 */
function buttonsOutsideDeck(): string[] {
  return [...screen.getByTestId('today-main').querySelectorAll('button')]
    .filter((el) => el.closest('[data-testid="today-deck"]') === null)
    .map((el) => (el.textContent ?? '').trim())
}

const ANSWER_LABELS = [
  'decisions.option.accept',
  'decisions.option.reject',
  'decisions.option.resolve',
  'decisions.option.snooze',
  'decisions.option.dismiss'
].map((key) => i18n.t(key, { lng: 'zh-CN' }))

describe('需要我', () => {
  const ALL_KINDS = [reviewDto, reminderDto, answerDto, approveRunDto, approveExpiredDto]

  test('🔴 四类卡加已失效卡：牌堆以外没有接受、拒绝、处理、改期、忽略、回答框和批准按钮', async () => {
    state.decisions = listData(ALL_KINDS)
    state.today = { reply: [reply()], nextHardPoint: null }
    await renderLoaded()
    await waitFor(() => expect(screen.getByTestId('today-deck')).toBeTruthy())
    await waitFor(() => expect(screen.getByTestId('today-expired')).toBeTruthy())
    const outside = buttonsOutsideDeck()
    for (const label of ANSWER_LABELS) {
      expect(
        outside.some((text) => text.includes(label)),
        `牌堆外出现了「${label}」`
      ).toBe(false)
    }
    expect(outside.some((text) => /批准|拒绝/.test(text))).toBe(false)
    const fields = [
      ...screen.getByTestId('today-main').querySelectorAll('textarea, input, [contenteditable]')
    ].filter((el) => el.closest('[data-testid="today-deck"]') === null)
    expect(fields).toHaveLength(0)
    // 页面不再探测网关里的待批审批，也不内嵌审批卡。
    expect(fetchPendingApproval).not.toHaveBeenCalled()
    expect(screen.queryByTestId('today-stash-miss')).toBeNull()
  })

  test('「已失效」只有「打开」：显示智能体名或会话标题和「审批已过期」，点开走会话页', async () => {
    state.decisions = listData([reminderDto, approveExpiredDto])
    await renderLoaded()
    const group = await screen.findByTestId('today-expired')
    expect(group.textContent).toContain('已失效')
    const rows = within(group).getAllByTestId('today-expired-item')
    expect(rows).toHaveLength(1)
    // 会话标题按纯文本显示，不当 HTML。
    expect(rows[0].textContent).toContain('<b>整理报价</b>')
    expect(rows[0].querySelector('b')).toBeNull()
    expect(rows[0].textContent).toContain('审批已过期')
    expect([...group.querySelectorAll('button')].map((el) => el.textContent)).toEqual(['打开'])
    // 已失效的卡不进牌堆，也不算进「需要我」的条数。
    expect(screen.getByTestId('today-deck').textContent).not.toContain('<b>整理报价</b>')
    expect(document.querySelector('[data-today-nav-count="decide"]')?.textContent).toBe('1')
    // 「打开」请求打开那条会话，并跳到会话页；不发任何写请求。
    useAIChatPanel.setState({ pendingAgentSessionId: null })
    fireEvent.click(within(group).getByRole('button', { name: '打开' }))
    expect(useAIChatPanel.getState().pendingAgentSessionId).toBe(64)
    await waitFor(() => expect(currentRouter?.state.location.pathname).toBe('/sessions'))
    expect(Object.values(mattersApi).some((fn) => vi.mocked(fn).mock.calls.length > 0)).toBe(false)
  })

  test('同时有等待中和已过期的审批：「已失效」里只有过期的那条，等待中的只在牌堆里', async () => {
    const waiting: DecisionItemDto = {
      ...approveChatDto,
      approve: { ...approveChatDto.approve!, session_title: '还在等的那条' }
    }
    state.decisions = listData([waiting, approveExpiredDto])
    await renderLoaded()
    const group = await screen.findByTestId('today-expired')
    const rows = within(group).getAllByTestId('today-expired-item')
    expect(rows).toHaveLength(1)
    expect(rows[0].textContent).toContain('<b>整理报价</b>')
    expect(group.textContent).not.toContain('还在等的那条')
    await waitFor(() => expect(frontCardText()).toContain('还在等的那条'))
  })

  test('没有已失效的卡时整组不显示', async () => {
    state.decisions = listData([reminderDto])
    await renderLoaded()
    await waitFor(() => expect(screen.getByTestId('today-deck')).toBeTruthy())
    expect(screen.queryByTestId('today-expired')).toBeNull()
  })

  test('部分来源没读到：牌堆上方一行提示带「重试」，牌堆照常显示', async () => {
    state.decisions = listData(
      [reminderDto],
      [
        {
          source: 'proposal',
          status: 'failed',
          error_code: 'E_SOURCE_READ_FAILED',
          truncated: false
        },
        { source: 'attention', status: 'ok', error_code: null, truncated: false }
      ]
    )
    await renderLoaded()
    const notice = await screen.findByTestId('today-decide-partial')
    expect(notice.textContent).toContain('有些来源没有读到')
    expect(screen.getByTestId('today-deck')).toBeTruthy()
    const before = fetchMock.mock.calls.length
    fireEvent.click(within(notice).getByRole('button', { name: /重试/ }))
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(before))
  })

  test('读过一次以后再读失败：不出读失败横幅，「需要我」不标失败，牌堆照常显示上一份', async () => {
    state.decisions = listData([reminderDto])
    state.agenda = [agendaEntry()]
    await renderLoaded()
    await waitFor(() => expect(frontCardText()).toContain('下季度预算编制'))
    state.decisionsError = true
    await act(async () => {
      await currentClient!.refetchQueries()
    })
    await waitFor(() =>
      expect(
        currentClient!
          .getQueryCache()
          .findAll()
          .some((query) => query.state.status === 'error' && query.state.data !== undefined)
      ).toBe(true)
    )
    expect(screen.queryByText(i18n.t('today.loadFailed.title'))).toBeNull()
    expect(screen.queryByText(/这几节没加载出来/)).toBeNull()
    expect(screen.queryByText(i18n.t('today.decide.loadFailed'))).toBeNull()
    expect(document.querySelector('[data-section="decide"]')?.textContent).not.toContain(
      i18n.t('today.sectionFailed')
    )
    expect(frontCardText()).toContain('下季度预算编制')
  })

  test('整个读取失败且没有缓存：显示读取失败和重试，不显示牌堆', async () => {
    state.decisionsError = true
    state.today = { reply: [reply()], nextHardPoint: null }
    await renderLoaded()
    await waitFor(() => expect(screen.getByText(i18n.t('today.decide.loadFailed'))).toBeTruthy())
    expect(screen.queryByTestId('today-deck')).toBeNull()
    state.decisionsError = false
    state.decisions = listData([reminderDto])
    const section = document.querySelector<HTMLElement>('[data-section="decide"]')!
    fireEvent.click(within(section).getByRole('button', { name: /重试/ }))
    await waitFor(() => expect(screen.getByTestId('today-deck')).toBeTruthy())
  })
})

// ───────────── 临期事项 ─────────────

describe('临期事项', () => {
  test('只读行：没有动作钮，点开去事项页', async () => {
    state.decisions = listData([reminderDto, reviewDto])
    await renderLoaded()
    await waitFor(() => expect(document.querySelector('[data-section="due"]')).toBeTruthy())
    const section = document.querySelector<HTMLElement>('[data-section="due"]')!
    const rows = within(section).getAllByTestId('today-section-item')
    expect(rows).toHaveLength(1)
    expect(rows[0].getAttribute('data-actionable')).toBe('false')
    expect(rows[0].querySelectorAll('button')).toHaveLength(1)
    fireEvent.click(within(rows[0]).getByText('下季度预算编制'))
    expect(useMatterNavigation.getState().targetPublicId).toBe('MAT-0031')
  })

  test('🔴 事项名里带 <a href> 的文字按纯文本显示，不出链接', async () => {
    const hostile: DecisionItemDto = {
      ...reminderDto,
      matter: { ...reminderDto.matter!, title: '<a href="https://evil.test">点我</a>' }
    }
    state.decisions = listData([hostile])
    await renderLoaded()
    await waitFor(() => expect(document.querySelector('[data-section="due"]')).toBeTruthy())
    const section = document.querySelector<HTMLElement>('[data-section="due"]')!
    expect(section.textContent).toContain('<a href="https://evil.test">点我</a>')
    expect(section.querySelector('a')).toBeNull()
  })
})

// ───────────── 键盘分流（契约 4.7） ─────────────
//
// 焦点在牌堆里，或不在任何元素上时，牌堆优先；焦点在列表里时，「今天」的键优先。

describe('牌堆和列表的键盘分流', () => {
  function rowButton(id: string): HTMLElement {
    const el = document.querySelector<HTMLElement>(`[data-today-row="${id}"]`)
    if (el === null) throw new Error(`no row ${id}`)
    return el
  }

  beforeEach(() => {
    const w = window as unknown as { electron?: unknown }
    w.electron = { process: { platform: 'darwin' } }
    state.decisions = listData([reminderDto, reviewDto])
    state.today = {
      reply: [
        reply({ id: 'mail:1', title: '第一封', link: { kind: 'mail', internalId: 1 } }),
        reply({ id: 'mail:2', title: '第二封', link: { kind: 'mail', internalId: 2 } })
      ],
      nextHardPoint: null
    }
  })
  afterEach(() => {
    delete (window as unknown as { electron?: unknown }).electron
  })

  async function ready(): Promise<string> {
    await renderLoaded()
    await waitFor(() => expect(frontCardText()).not.toBe(''))
    // 两封待回邮件 + 「临期事项」里那条提醒。
    await waitFor(() => expect(screen.getAllByTestId('today-section-item').length).toBe(3))
    return frontCardText()
  }

  test('焦点在牌堆里按 J：牌堆换卡，列表焦点不动', async () => {
    const first = await ready()
    deckRoot().focus()
    fireEvent.keyDown(deckRoot(), { key: 'j' })
    await waitFor(() => expect(frontCardText()).not.toBe(first))
    expect(document.activeElement?.hasAttribute('data-today-row')).toBe(false)
  })

  test('焦点在列表里按 J：列表往下走，牌堆不动', async () => {
    const first = await ready()
    rowButton('mail:1').focus()
    fireEvent.keyDown(rowButton('mail:1'), { key: 'j' })
    expect(document.activeElement).toBe(rowButton('mail:2'))
    expect(frontCardText()).toBe(first)
  })

  test('焦点在牌堆里按 Z 是撤销，不是改期', async () => {
    const first = await ready()
    deckRoot().focus()
    fireEvent.keyDown(deckRoot(), { key: '1' })
    await waitFor(() => expect(frontCardText()).not.toBe(first))
    fireEvent.keyDown(document.activeElement ?? deckRoot(), { key: 'z' })
    await waitFor(() => expect(frontCardText()).toBe(first))
    // 撤销窗口里没有发出任何写请求。
    expect(Object.values(mattersApi).some((fn) => vi.mocked(fn).mock.calls.length > 0)).toBe(false)
  })

  test('按 1：在牌堆里选第一个选项，在列表里跳到第一节', async () => {
    const first = await ready()
    useTodaySection.setState({ section: 'reply', nonce: 0 })
    rowButton('mail:1').focus()
    fireEvent.keyDown(rowButton('mail:1'), { key: '1' })
    expect(useTodaySection.getState().section).toBe('decide')
    expect(frontCardText()).toBe(first)

    useTodaySection.setState({ section: 'reply', nonce: 0 })
    deckRoot().focus()
    fireEvent.keyDown(deckRoot(), { key: '1' })
    await waitFor(() => expect(frontCardText()).not.toBe(first))
    expect(useTodaySection.getState().section).toBe('reply')
  })

  test('焦点不在任何元素上（<body>）：键归牌堆', async () => {
    const first = await ready()
    fireEvent.keyDown(document.body, { key: 'j' })
    await waitFor(() => expect(frontCardText()).not.toBe(first))
    expect(document.activeElement?.hasAttribute('data-today-row')).toBe(false)
  })

  test('一张卡都没有、焦点在 <body>：J 到列表第一行，2 跳到第二节', async () => {
    state.decisions = listData([])
    // 第二节「助手正在做」要有内容，空的节不能被选中。
    state.running = [dispatch({ id: 32, state: 'running' })]
    await renderLoaded()
    await waitFor(() => expect(document.querySelector('[data-deck-empty]')).toBeTruthy())
    await waitFor(() => expect(screen.getAllByTestId('today-section-item').length).toBe(2))
    fireEvent.keyDown(document.body, { key: 'j' })
    expect(document.activeElement).toBe(rowButton('dispatch:32'))
    ;(document.activeElement as HTMLElement).blur()
    fireEvent.keyDown(document.body, { key: '2' })
    expect(useTodaySection.getState().section).toBe('out')
  })

  test('把最后一张卡放一边后、焦点在 <body>：J 列表往下走，Z 那张卡回到牌堆', async () => {
    state.decisions = listData([reminderDto])
    await renderLoaded()
    await waitFor(() => expect(frontCardText()).toContain('下季度预算编制'))
    await waitFor(() => expect(screen.getAllByTestId('today-section-item').length).toBe(3))
    deckRoot().focus()
    fireEvent.keyDown(deckRoot(), { key: 's' })
    await waitFor(() => expect(document.querySelector('[data-deck-empty]')).toBeTruthy())
    ;(document.activeElement as HTMLElement | null)?.blur()
    fireEvent.keyDown(document.body, { key: 'j' })
    expect(document.activeElement).toBe(rowButton('mail:1'))
    ;(document.activeElement as HTMLElement).blur()
    fireEvent.keyDown(document.body, { key: 'z' })
    await waitFor(() => expect(frontCardText()).toContain('下季度预算编制'))
  })

  test('焦点在牌堆里、有卡时按 5（超出选项个数）：不跳节', async () => {
    await ready()
    useTodaySection.setState({ section: 'reply', nonce: 0 })
    deckRoot().focus()
    fireEvent.keyDown(deckRoot(), { key: '5' })
    expect(useTodaySection.getState().section).toBe('reply')
  })
})

// ───────────── L4 P4c · 五节 + 硬时间点 ─────────────
//
// 钉四件事：
//   ① 二级栏计数与主区行数**同源** —— 两处各数一遍必然漂开（一处算了过滤、一处没算）。
//      「需要我」没有行，计数是牌堆的卡数。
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
  test('🔴 二级栏计数 = 主区那一节的行数（同源，不是各数一遍）；「需要我」= 牌堆的卡数', async () => {
    state.today = {
      reply: [reply(), reply({ id: 'mail:5002', link: { kind: 'mail', internalId: 5002 } })],
      nextHardPoint: null
    }
    state.agenda = [agendaEntry(), agendaEntry({ id: 'mail:uid-2::x', title: '周会' })]
    state.runs = [run({ jobId: 3, state: 'failed', finishedAt: Date.now() / 1000 - 30 })]
    state.decisions = listData([
      reviewDto,
      reminderDto,
      answerDto,
      approveRunDto,
      approveExpiredDto
    ])
    await renderLoaded()
    await waitFor(() => expect(screen.getAllByTestId('today-section').length).toBe(5))

    for (const id of ['out', 'meet', 'reply', 'due'] as const) {
      const section = document.querySelector(`[data-section="${id}"]`)
      expect(section, `缺 ${id} 节`).toBeTruthy()
      const rows =
        (section?.querySelectorAll('[data-testid="today-item"]').length ?? 0) +
        (section?.querySelectorAll('[data-testid="today-section-item"]').length ?? 0)
      expect(navCount(id), `${id}：二级栏计数与主区行数不一致`).toBe(rows)
    }
    // 四张等待中的卡；已失效那张不算。
    expect(navCount('decide')).toBe(4)
    // 页首「在那之前有几件要拍板」读的也是牌堆的卡数。
    cleanup()
    state.today = { reply: [], nextHardPoint: agendaEntry({ title: '下一场会' }) }
    await renderLoaded()
    await waitFor(() => expect(screen.getByTestId('today-next-hard-point')).toBeTruthy())
    await waitFor(() =>
      expect(screen.getByTestId('today-next-hard-point').textContent).toContain(
        i18n.t('today.next.pendingBefore', { count: 4 })
      )
    )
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

  test('中文副标题：一条都没有时不说「0 条」', async () => {
    await renderLoaded()
    await waitFor(() => expect(screen.getByText('没有等你看的')).toBeTruthy())
    expect(screen.queryByText(/^0 条/)).toBeNull()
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
// 待回邮件行上 e 标为无需回复。焦点不在任何元素上时键归牌堆（见上面「键盘分流」），
// 所以这里的用例都从一行开始。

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
    state.today = { reply: [reply()], nextHardPoint: null }
    await renderLoaded()
    await waitFor(() => expect(screen.getAllByTestId('today-section-item').length).toBe(1))
    const row = rowButton('mail:5001')
    row.focus()
    key(row, { key: '3' })
    expect(useTodaySection.getState().section).toBe('meet')
    key(document.activeElement ?? row, { key: '2' })
    expect(useTodaySection.getState().section).toBe('out')
    key(document.activeElement ?? row, { key: '5' })
    expect(useTodaySection.getState().section).toBe('due')
  })

  test('j / k 在行之间移动焦点，到头不越界', async () => {
    state.today = {
      reply: [
        reply({ id: 'mail:1', title: '第一封', link: { kind: 'mail', internalId: 1 } }),
        reply({ id: 'mail:2', title: '第二封', link: { kind: 'mail', internalId: 2 } })
      ],
      nextHardPoint: null
    }
    await renderLoaded()
    await waitFor(() => expect(screen.getAllByTestId('today-section-item').length).toBe(2))
    rowButton('mail:1').focus()
    key(document.activeElement as Element, { key: 'j' })
    expect(document.activeElement).toBe(rowButton('mail:2'))
    key(document.activeElement as Element, { key: 'j' })
    expect(document.activeElement).toBe(rowButton('mail:2'))
    key(document.activeElement as Element, { key: 'k' })
    expect(document.activeElement).toBe(rowButton('mail:1'))
  })

  test('按数字跳节后，j 从那一节往下走，不回到页首', async () => {
    state.running = [dispatch({ id: 32, state: 'running' })]
    state.today = {
      reply: [
        reply({ id: 'mail:1', link: { kind: 'mail', internalId: 1 } }),
        reply({ id: 'mail:2', link: { kind: 'mail', internalId: 2 } })
      ],
      nextHardPoint: null
    }
    await renderLoaded()
    await waitFor(() => expect(screen.getAllByTestId('today-section-item').length).toBe(2))
    rowButton('dispatch:32').focus()
    key(rowButton('dispatch:32'), { key: '4' })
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
    await renderLoaded()
    await waitFor(() => expect(screen.getAllByTestId('today-section-item').length).toBe(3))
    const action = screen.getAllByText(i18n.t('today.action.openMail'))[1]
    action.focus()
    key(action, { key: 'j' })
    expect(document.activeElement).toBe(rowButton('mail:3'))
  })

  test('焦点在待回邮件行：e 标为无需回复（整条线程），焦点接到下一行；按住不放只处理一条', async () => {
    state.today = {
      reply: [
        reply({ id: 'mail:1', link: { kind: 'mail', internalId: 1 } }),
        reply({ id: 'mail:2', link: { kind: 'mail', internalId: 2 } })
      ],
      nextHardPoint: null
    }
    await renderLoaded()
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
    await renderLoaded()
    await waitFor(() => expect(screen.getAllByTestId('today-section-item').length).toBe(1))
    fireEvent.click(screen.getByRole('button', { name: '待回邮件操作' }))
    const item = await screen.findByRole('menuitem', { name: /无需回复/ })
    expect(item.querySelector('kbd')?.textContent).toBe('E')
  })

  test('🔴 「今天」不再有 Z、D；e 在别的行型上什么都不做', async () => {
    state.running = [dispatch({ id: 32, state: 'running' })]
    state.today = { reply: [reply()], nextHardPoint: null }
    await renderLoaded()
    await waitFor(() => expect(screen.getAllByTestId('today-item').length).toBe(1))
    const dispatchRow = rowButton('dispatch:32')
    dispatchRow.focus()
    expect(fireEvent.keyDown(dispatchRow, { key: 'e' })).toBe(true)
    const mailRow = rowButton('mail:5001')
    mailRow.focus()
    expect(fireEvent.keyDown(mailRow, { key: 'z' })).toBe(true)
    expect(fireEvent.keyDown(mailRow, { key: 'd' })).toBe(true)
    expect(replyDismiss).not.toHaveBeenCalled()
  })
})

// ───────────── 读失败（today_contacts-v1 / 08） ─────────────
//
// 🔴 读失败时绝不能说「今天没有需要你的事」——用户会据此不回邮件、错过会议。
// 横幅只点名真正失败的那几节，不再一律说成「事项数据加载失败」。

describe('读失败', () => {
  test('🔴 全空 + 有一路失败 → 失败态，重试只重拉失败的那一路', async () => {
    state.dispatchesError = true
    await renderSurface()
    await waitFor(() => expect(screen.getByText(i18n.t('today.loadFailed.title'))).toBeTruthy())
    expect(screen.getByText(i18n.t('today.subtitlePartial'))).toBeTruthy()
    expect(screen.queryByText(i18n.t('today.subtitle', { count: 0 }))).toBeNull()

    fireEvent.click(screen.getByText(i18n.t('common.reload')))
    expect(refetchDispatches).toHaveBeenCalledTimes(1)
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

  test('🔴 运行记录失败 → 点名「助手正在做」，重试成功后补上', async () => {
    state.runsError = true
    state.agenda = [agendaEntry()]
    await renderSurface()
    const sections = i18n.t('today.nav.out')
    await waitFor(() => expect(screen.getByText(i18n.t('today.error', { sections }))).toBeTruthy())
    state.runsError = false
    fireEvent.click(screen.getByText(i18n.t('common.reload')))
    await waitFor(() => expect(screen.queryByText(i18n.t('today.error', { sections }))).toBeNull())
  })

  test('决策读模型失败 → 点名「需要我」和「临期事项」', async () => {
    state.decisionsError = true
    state.agenda = [agendaEntry()]
    await renderSurface()
    const sections = new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format([
      i18n.t('today.nav.decide'),
      i18n.t('today.nav.due')
    ])
    await waitFor(() => expect(screen.getByText(i18n.t('today.error', { sections }))).toBeTruthy())
  })

  test('报告失败 → 只点名「助手正在做」那一节', async () => {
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

  test('🔴 没有提醒的处理、改期、忽略命令', async () => {
    state.decisions = listData([reminderDto])
    state.today = { reply: [reply()], nextHardPoint: null }
    await renderLoaded()
    await waitFor(() => expect(byId('nextSection')).toBeDefined())
    act(() => {
      document.querySelector<HTMLElement>('[data-today-row="mail:5001"]')!.focus()
    })
    await waitFor(() => expect(byId('replyTo')).toBeDefined())
    const ids = todayCommands().map((command) => command.id)
    for (const id of ids) {
      expect(['nextSection', 'replyDone', 'replyTo', 'retrySources']).toContain(id)
    }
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
      document.querySelector<HTMLElement>('[data-today-row="mail:5001"]')!.focus()
    })
    await waitFor(() => expect(byId('replyTo')).toBeDefined())
    expect(byId('replyTo')!.label).toContain('关于 6.5 版本兼容表')
    expect(byId('replyDone')!.shortcut).toBe('todayResolve')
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
    await renderSurface()
    await waitFor(() => expect(byId('retrySources')).toBeDefined())
  })

  test('跳到下一节：切到下一个有内容的节', async () => {
    state.running = [dispatch({ id: 32, state: 'running' })]
    state.today = { reply: [reply()], nextHardPoint: null }
    await renderLoaded()
    await waitFor(() => expect(screen.getAllByTestId('today-section').length).toBeGreaterThan(1))
    const before = useTodaySection.getState().section
    act(() => void byId('nextSection')!.run())
    expect(useTodaySection.getState().section).not.toBe(before)
  })
})
