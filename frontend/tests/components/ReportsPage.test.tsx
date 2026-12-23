// @vitest-environment happy-dom
//
// 报告页（08-27 P3：`/agents?tab=reports` → 一级域 `/reports`）。三条断言：
//
//   · 清单头的条数是**全量** total（后端 meta.total），不是已加载的首页长度 ——
//     codex MEDIUM-2 的原始关切，随 tab 徽标退役搬到这里（52 条的库、首页 50 行，
//     显示的必须是 52）。
//   · 点清单行 → `navigateToReport`（`/reports/$reportId`），不是组件内 state。
//   · URL 上的 `$reportId` 决定选中哪一份。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render as baseRender, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { ReportListItem } from '@shared/api/types'

const hoisted = vi.hoisted(() => ({
  navigate: vi.fn(),
  params: {} as { reportId?: string },
  narrow: false,
  /** 按 id 单独读得到的报告（不在已加载的清单里）。 */
  byId: {} as Record<string, unknown>,
  run: null as null | { kind: string; busy: boolean; start: () => void },
  listLoading: false,
  /** 报给前进后退的那一份：点名的、回落的都从这里看。 */
  historyTitle: null as string | null | undefined
}))

vi.mock('@shared/navigation/useNavHistory', () => ({
  useHistoryPage: (_place: string, state: { title?: string | null }) => {
    hoisted.historyTitle = state.title
  }
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => hoisted.navigate,
  // `useParams({ strict:false, select })` —— mock 要把 select 也跑一遍，否则页面拿到的
  // 是整个 params 对象而不是 reportId 字符串。
  useParams: (opts?: { select?: (p: Record<string, unknown>) => unknown }) =>
    opts?.select ? opts.select(hoisted.params) : hoisted.params
}))

const ITEMS: ReportListItem[] = [
  {
    id: 'daily-2026-08-27',
    agent_id: 'daily',
    cadence: 'daily',
    report_date: '2026-08-27',
    status: 'ready',
    headline: '今天 12 封需要回',
    counts: { total: 12 }
  },
  {
    id: 'daily-2026-08-26',
    agent_id: 'daily',
    cadence: 'daily',
    report_date: '2026-08-26',
    status: 'ready',
    headline: '昨天 8 封需要回',
    counts: { total: 8 }
  },
  {
    id: 'weekly-2026-08-24',
    agent_id: 'weekly',
    cadence: 'weekly',
    report_date: '2026-08-24',
    status: 'ready',
    headline: '上周小结',
    counts: { total: 30 }
  }
] as unknown as ReportListItem[]

vi.mock('../../src/shared/components/agents/hooks', () => ({
  // items（首页 3 行）≠ total（52）—— 清单头显示的必须是后者。
  useReportList: (cadence?: string) => ({
    items: hoisted.listLoading
      ? []
      : cadence === undefined
        ? ITEMS
        : ITEMS.filter((it) => it.cadence === cadence),
    total: 52,
    isLoading: hoisted.listLoading,
    isError: false,
    staleSince: null,
    refetch: vi.fn(),
    hasMore: true,
    isFetchingMore: false,
    fetchMore: vi.fn()
  }),
  useReportConfig: () => ({ agents: [], isLoading: false }),
  useReport: (id: string | null) => ({ report: hoisted.byId[id ?? ''] ?? null, isLoading: false }),
  useNarrow: () => hoisted.narrow,
  useRunNow: () => ({ run: vi.fn(), isRunning: false })
}))

vi.mock('../../src/shared/components/agents/useReportRun', () => ({
  useReportRun: () => hoisted.run
}))

import i18n from '@shared/i18n'
import { ReportsPage } from '../../src/shared/components/agents/ReportsPage'
import ReportsPeekList from '../../src/shared/components/layout/peek/ReportsPeekList'

await i18n.changeLanguage('zh-CN')

function render(node: React.ReactElement): void {
  baseRender(<QueryClientProvider client={new QueryClient()}>{node}</QueryClientProvider>)
}

const press = (key: string, init: KeyboardEventInit = {}): void =>
  void fireEvent.keyDown(document.activeElement ?? document.body, { key, ...init })
const openedName = (): string | null | undefined => hoisted.historyTitle

beforeEach(() => {
  vi.clearAllMocks()
  hoisted.params = {}
  hoisted.narrow = false
  hoisted.byId = {}
  hoisted.run = null
  hoisted.listLoading = false
})

afterEach(() => cleanup())

describe('ReportsPage — 清单头计数', () => {
  test('显示全量 total（52），不是已加载的首页长度（3）', () => {
    render(<ReportsPage />)
    expect(screen.getByText('52')).toBeTruthy()
    expect(screen.queryByText('3')).toBeNull()
  })
})

describe('ReportsPage — 选中项由 URL 决定', () => {
  test('点清单行 → 落 /reports/$reportId（不是组件内 state）', () => {
    render(<ReportsPage />)
    fireEvent.click(screen.getByText(/8 月 26 日日报$/))
    expect(hoisted.navigate).toHaveBeenCalledWith({
      to: '/reports/$reportId',
      params: { reportId: 'daily-2026-08-26' }
    })
  })

  test('深链带 $reportId：选中那一份', () => {
    hoisted.params = { reportId: 'daily-2026-08-26' }
    render(<ReportsPage />)
    expect(openedName()).toMatch(/8 月 26 日日报$/)
  })

  test('无 $reportId / 点名的那份不在列表里：回落第一份，不弹空详情', () => {
    hoisted.params = { reportId: 'daily-1999-01-01' }
    render(<ReportsPage />)
    expect(openedName()).toMatch(/8 月 27 日日报$/)
  })
})

describe('ReportsPage — 从外面点名的报告', () => {
  const client = new QueryClient()
  const page = (): React.ReactElement => (
    <QueryClientProvider client={client}>
      <ReportsPage key="page" />
    </QueryClientProvider>
  )

  test('当前筛选里没有：切回「全部」并打开它；之后自己换筛选不被改回去', () => {
    const { rerender } = baseRender(page())
    fireEvent.click(screen.getByRole('tab', { name: '周报' }))
    expect(openedName()).toMatch(/8 月 24 日周报$/)
    hoisted.params = { reportId: 'daily-2026-08-26' }
    rerender(page())
    expect(screen.getByRole('tab', { name: '全部' }).getAttribute('aria-selected')).toBe('true')
    expect(openedName()).toMatch(/8 月 26 日日报$/)
    fireEvent.click(screen.getByRole('tab', { name: '周报' }))
    expect(screen.getByRole('tab', { name: '周报' }).getAttribute('aria-selected')).toBe('true')
  })

  test('换到看不见它的筛选：地址栏不再点名它，之后再点名同一份才打得开', () => {
    hoisted.params = { reportId: 'daily-2026-08-26' }
    render(<ReportsPage />)
    fireEvent.click(screen.getByRole('tab', { name: '日报' }))
    expect(hoisted.navigate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('tab', { name: '周报' }))
    expect(hoisted.navigate).toHaveBeenCalledWith({ to: '/reports' })
  })

  test('还没翻到那一页：按编号单独打开，不显示成第一份', () => {
    hoisted.byId = { old: { ...ITEMS[1], id: 'old', report_date: '2026-01-05', doc: null } }
    hoisted.params = { reportId: 'old' }
    baseRender(page())
    expect(openedName()).toMatch(/1 月 5 日日报$/)
  })
})

test('导航速览没有方向键：每一份都能用 Tab 走到', () => {
  render(<ReportsPeekList onNavigate={vi.fn()} />)
  const rows = [...document.querySelectorAll<HTMLElement>('[data-list-row]')]
  expect(rows.map((row) => row.tabIndex)).toEqual([0, 0, 0])
})

describe('ReportsPage — 单键快捷键', () => {
  test('J/K 只移动焦点；R 只重做正打开的最新一期', () => {
    const start = vi.fn()
    hoisted.run = { kind: 'regenerate', busy: false, start }
    render(<ReportsPage />)
    press('r')
    expect(start).toHaveBeenCalledTimes(1)
    press('r', { repeat: true })
    expect(start).toHaveBeenCalledTimes(1)
    press('j')
    expect(document.activeElement?.getAttribute('data-list-row')).toBe('daily-2026-08-26')
    expect(hoisted.navigate).not.toHaveBeenCalled()
    press('r')
    expect(start).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['旧的一期', { kind: 'latest', busy: false }],
    ['正在生成', { kind: 'regenerate', busy: true }]
  ])('R 在「%s」时不响应', (_name, run) => {
    const start = vi.fn()
    hoisted.run = { ...run, start }
    render(<ReportsPage />)
    press('r')
    expect(start).not.toHaveBeenCalled()
  })
})

// 窄屏单栏（<780，只有 web 构件够得着）：切换判据也是 URL。原来的 `mobileDetail`
// state 在深链直接落详情路由时恒 false —— 那会停在清单上，看着像深链没生效。
describe('ReportsPage — 窄屏单栏跟着 URL 走', () => {
  test('带 $reportId 直接进来 → 显示详情（不是清单）', () => {
    hoisted.narrow = true
    hoisted.params = { reportId: 'daily-2026-08-26' }
    render(<ReportsPage />)
    expect(screen.getByText('返回列表')).toBeTruthy()
    expect(screen.queryByRole('tablist')).toBeNull()
  })

  test('窄屏只显示详情时，R 也能重新生成（键挂在详情上，不靠清单）', () => {
    const start = vi.fn()
    hoisted.run = { kind: 'regenerate', busy: false, start }
    hoisted.narrow = true
    hoisted.params = { reportId: 'daily-2026-08-27' }
    render(<ReportsPage />)
    expect(document.querySelector('[data-list-row]')).toBeNull()
    press('r')
    expect(start).toHaveBeenCalledTimes(1)
  })

  test('无 $reportId → 显示清单；「返回列表」落回 /reports', () => {
    hoisted.narrow = true
    render(<ReportsPage />)
    expect(screen.queryByText('返回列表')).toBeNull()
    expect(screen.getByText(/8 月 26 日日报$/)).toBeTruthy()

    cleanup()
    hoisted.params = { reportId: 'daily-2026-08-26' }
    render(<ReportsPage />)
    fireEvent.click(screen.getByText('返回列表'))
    expect(hoisted.navigate).toHaveBeenCalledWith({ to: '/reports' })
  })
})

describe('ReportsPage — 加载与切换', () => {
  test('首次读取：清单和详情都用骨架占位，不只是一行「加载中…」', () => {
    hoisted.listLoading = true
    render(<ReportsPage />)
    expect(screen.queryByText(i18n.t('agents.reports.loading'))).toBeNull()
    expect(
      screen.getAllByRole('status', { name: i18n.t('agents.reports.loading') }).length
    ).toBeGreaterThanOrEqual(2)
  })

  test('在两份读过的报告之间切换：分节展开状态不串到下一份', () => {
    const doc = (title: string, id: number) => ({
      doc: {
        version: 1,
        blocks: [
          { type: 'section', id: 's1', title },
          {
            type: 'email_item',
            internal_id: id,
            subject: `邮件${id}`,
            sender_name: 'Alice',
            time: '2026-08-27T09:00:00',
            source: { notion_url: null, app_deeplink: '' }
          }
        ]
      }
    })
    const sectionToggle = (title: string): HTMLElement =>
      screen
        .getAllByRole('button')
        .find(
          (b) => b.hasAttribute('aria-expanded') && b.textContent?.includes(title)
        ) as HTMLElement
    hoisted.byId = {
      'daily-2026-08-27': doc('Alpha节', 1),
      'daily-2026-08-26': doc('Beta节', 2)
    }
    hoisted.params = { reportId: 'daily-2026-08-27' }
    const client = new QueryClient()
    const { rerender } = baseRender(
      <QueryClientProvider client={client}>
        <ReportsPage />
      </QueryClientProvider>
    )
    fireEvent.click(sectionToggle('Alpha节'))
    expect(sectionToggle('Alpha节').getAttribute('aria-expanded')).toBe('true')
    hoisted.params = { reportId: 'daily-2026-08-26' }
    rerender(
      <QueryClientProvider client={client}>
        <ReportsPage />
      </QueryClientProvider>
    )
    expect(sectionToggle('Beta节').getAttribute('aria-expanded')).toBe('false')
  })
})
