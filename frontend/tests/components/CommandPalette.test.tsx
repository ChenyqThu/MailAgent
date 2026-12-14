// @vitest-environment happy-dom
//
// Search-module 1:1 mockup-search.html — CommandPalette integration TDD.
//
// The palette is the sole search entry point (mockup-search.html §design
// intent) so the test surface has to cover:
//   1. Rendering — 3 group headers (Jump / Email / AI Actions) appear in
//      the right shape; empty / loading variants land on the right
//      empty-tile copy.
//   2. Query path — raw query passed to backend verbatim (CJK transform unified server-side, T3);
//      FTS5 operators bypass wildcard injection.
//   3. Keyboard nav — ↑↓ flat-index, Tab/Shift-Tab group hop, Enter run,
//      Esc dismiss.
//   4. Wired AI actions — markAllRead fires `mailApi.email.flag` batch;
//      reRunAi fires `mailApi.llm.run` for each hit.
//   5. Open behaviour — reopening brings back the last search, selected.
//
// Everything is mocked; the real palette mounts inside a QueryClient host
// + a RouterProvider stub (useNavigate is the only router API we touch).

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { useCommandPalette } from '@shared/state/command-palette'
import { closeNewEvent, useNewEventStore } from '../../src/shared/state/new-event'

const {
  mockSearch,
  mockListMailboxes,
  mockFlag,
  mockLlmRun,
  mockNlToDsl,
  mockRunSearchAgent,
  mockListChats,
  mockSetActive,
  mockSetMailbox,
  mockNavigate
} = vi.hoisted(() => ({
  mockSearch: vi.fn(),
  mockListMailboxes: vi.fn(),
  mockFlag: vi.fn(),
  mockLlmRun: vi.fn(),
  mockNlToDsl: vi.fn(),
  mockRunSearchAgent: vi.fn(),
  mockListChats: vi.fn(),
  mockSetActive: vi.fn(),
  mockSetMailbox: vi.fn(),
  mockNavigate: vi.fn()
}))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    email: {
      search: mockSearch,
      listMailboxes: mockListMailboxes,
      flag: mockFlag,
      nlToDsl: mockNlToDsl,
      list: vi.fn(),
      listEnriched: vi.fn(),
      listByThread: vi.fn(),
      get: vi.fn(),
      body: vi.fn(),
      aiFields: vi.fn(),
      resync: vi.fn(),
      createDraft: vi.fn(),
      pin: vi.fn(),
      listPinnedIds: vi.fn()
    },
    llm: { run: mockLlmRun, stats: vi.fn(), selftest: vi.fn() },
    attachment: { list: vi.fn(), localPath: vi.fn(), readDataUrl: vi.fn() },
    ai: { translate: vi.fn(), abortTranslate: vi.fn() },
    chat: { listAllSessions: mockListChats }
  })
}))

// S3 W1 — the palette now calls the gateway search client (runGatewaySearchAgent), not
// mailApi.chat.runSearchAgent. The adapter drops the leading `reads` arg so every
// existing single-arg assertion (calledWith({query,…}) / calls[0][0].signal) still holds.
vi.mock('@shared/components/library/hooks', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // 资料库第五 lane（P2-L7）跟着任何一次渲染发查询；本文件不测它，给个空结果，
  // 免得真去 fetch loopback serve-api。
  useLibraryApi: () => ({
    search: async () => ({ query: '', mode: 'empty', hits: [], warnings: [] })
  })
}))

vi.mock('@shared/assistant/searchAgentClient', () => ({
  runGatewaySearchAgent: (_reads: unknown, input: unknown) => mockRunSearchAgent(input)
}))

vi.mock('@shared/state/active-email', async () => {
  type AnyState = { activeInternalId: number | null; setActive: (id: number | null) => void }
  const state: AnyState = { activeInternalId: null, setActive: mockSetActive }
  function useActiveEmail<T = AnyState>(selector?: (s: AnyState) => T): T {
    if (selector) return selector(state)
    return state as unknown as T
  }
  useActiveEmail.getState = (): AnyState => state
  return { useActiveEmail }
})

vi.mock('@shared/state/mailbox', async () => {
  type AnyState = { active: string; setActive: (next: string) => void }
  const state: AnyState = { active: '收件箱', setActive: mockSetMailbox }
  function useMailbox<T = AnyState>(selector?: (s: AnyState) => T): T {
    if (selector) return selector(state)
    return state as unknown as T
  }
  useMailbox.getState = (): AnyState => state
  return { useMailbox }
})

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
  // 资料库深链走 router.history.push（deeplink.ts）—— 组件无条件取 router。
  useRouter: () => ({ history: { push: vi.fn() } })
}))

// F3 — mock toast so the fallbackDsl path's friendly toast is assertable
// without rendering the toast host. Other toast call sites are unaffected.
const { mockToastSuccess, mockToastError } = vi.hoisted(() => ({
  mockToastSuccess: vi.fn(),
  mockToastError: vi.fn()
}))
vi.mock('@shared/state/toast', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toastSuccess: mockToastSuccess,
  toastError: mockToastError
}))

const { mockUsesCommandKey } = vi.hoisted(() => ({ mockUsesCommandKey: vi.fn(() => true) }))
vi.mock('@shared/lib/formatShortcut', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  usesCommandKey: mockUsesCommandKey
}))

import i18n from '@shared/i18n'
import { CommandPalette } from '@shared/components/command/CommandPalette'
import {
  resetMatterWorkspace,
  useMatterWorkspace
} from '@shared/components/matters/matterWorkspaceStore'
import { APP_CONFIG_QUERY_KEY } from '@shared/hooks/useAppConfig'
import { qk } from '@shared/lib/queryKeys'
import { useCommandContext } from '@shared/state/command-context'
import { useRestartStore } from '@shared/state/restart'
import { useSearchHistory } from '@shared/state/search-history'
import { useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

function renderPalette(
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
): ReturnType<typeof render> {
  return render(
    <QueryClientProvider client={qc}>
      <CommandPalette />
    </QueryClientProvider>
  )
}

function openPalette(): void {
  useCommandPalette.getState().setOpen(true)
}

const SAMPLE_HITS = [
  {
    internal_id: 101,
    subject: 'redis timeout debug session',
    sender: 'Alice <alice@example.com>',
    date_received: '2026-05-15T09:00:00+08:00',
    mailbox: '收件箱',
    rank: -1.8,
    snippet: 'Hey, the <mark>redis</mark> client keeps timing out after 5s.',
    notion_page_id: null,
    notion_url: null,
    ai_priority: 'critical' as const,
    lang: 'en' as const
  },
  {
    internal_id: 102,
    subject: '本周产品评审',
    sender: 'Lucien <ge@chenge.ink>',
    date_received: '2026-05-13T10:00:00+08:00',
    mailbox: '收件箱',
    rank: -1.2,
    snippet: '本周 <mark>产品</mark> 评审排期…',
    notion_page_id: null,
    notion_url: null,
    ai_priority: 'important' as const,
    lang: 'zh' as const
  }
]

beforeEach(() => {
  vi.clearAllMocks()
  vi.useRealTimers()
  mockUsesCommandKey.mockReturnValue(true)
  useSearchHistory.setState({ history: [], saved: [] })
  useToastStore.setState({ items: [] })
  try {
    localStorage.clear()
  } catch {
    /* noop */
  }
  useCommandPalette.getState().setOpen(false)
  mockListMailboxes.mockResolvedValue([
    { mailbox: '收件箱', total: 100, unread: 5, flagged: 2, failed: 0 },
    { mailbox: '发件箱', total: 50, unread: 0, flagged: 0, failed: 0 }
  ])
  // Default — empty results so blank-state tests see no hits / no actions.
  mockSearch.mockResolvedValue({ items: [], total_indexed: 1247 })
  mockListChats.mockResolvedValue([])
  // F3 — agentic search default success (tests override per-case).
  mockRunSearchAgent.mockResolvedValue({ ok: true, hits: [], summary: null })
})

afterEach(() => {
  cleanup()
  useCommandPalette.getState().setOpen(false)
})

describe('CommandPalette — rendering', () => {
  test('open=false renders nothing', () => {
    const { container } = renderPalette()
    expect(container.querySelector('[role="dialog"]')).toBeNull()
  })

  test('open=true renders dialog with input + Jump group', async () => {
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('dialog'))
    expect(screen.getByRole('combobox')).toBeTruthy()
    // Jump group header (ASCII per DESIGN.md §14 — mono CJK ban).
    await waitFor(() => screen.getByText('跳转'))
    // Mailbox row appears (mailboxes resolved by mocked listMailboxes).
    await waitFor(() => screen.getByText('收件箱'))
  })

  test('blank query renders Jump only (no Email / AI Actions groups)', async () => {
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByText('跳转'))
    expect(screen.queryByText('邮件', { selector: 'h2 > span' })).toBeNull()
    expect(screen.queryByText('批量操作')).toBeNull()
  })

  test('空输入的 jump 只列内建邮箱与常用入口', async () => {
    mockListMailboxes.mockResolvedValue([
      { mailbox: '收件箱', total: 100, unread: 5, flagged: 2, failed: 0 },
      { mailbox: 'DMS 固件发布', total: 9, unread: 0, flagged: 0, failed: 0 }
    ])
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByText('收件箱'))
    expect(screen.getByText('AI 对话')).toBeTruthy()
    // 运维看板在导航、⌘K、页面标题里是同一个名字。
    expect(screen.getByText('同步状态')).toBeTruthy()
    for (const hidden of ['DMS 固件发布', '群聊', '团队', 'AI 用量', 'AI 会话']) {
      expect(screen.queryByText(hidden)).toBeNull()
    }
  })

  test('有输入时 jump 只留标题命中的入口，searchOnly 入口能被搜到', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '群聊' } })
    await vi.advanceTimersByTimeAsync(300)
    await waitFor(() => screen.getByText('群聊'))
    expect(screen.queryByText('AI 对话')).toBeNull()
    expect(screen.queryByText('收件箱')).toBeNull()
    vi.useRealTimers()
  })
})

describe('CommandPalette — 一句话新建日程', () => {
  test('输入「新建日程 明天 15:00 评审」：给出一条新建命令，回车只打开填好的表单', async () => {
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: '新建日程 明天 15:00 评审' }
    })
    const tomorrow = new Date()
    tomorrow.setDate(tomorrow.getDate() + 1)
    const row = await screen.findByText(
      `新建日程「评审」 · ${tomorrow.getMonth() + 1}/${tomorrow.getDate()} 15:00`
    )
    fireEvent.click(row)
    const request = useNewEventStore.getState().request!
    expect(request.summary).toBe('评审')
    expect(request.start).toEqual(
      new Date(tomorrow.getFullYear(), tomorrow.getMonth(), tomorrow.getDate(), 15)
    )
    expect(useCommandPalette.getState().open).toBe(false)
    act(() => closeNewEvent())
  })
})

describe('CommandPalette — query normalisation', () => {
  test('English query passes through verbatim', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'redis' } })
    await vi.advanceTimersByTimeAsync(300)
    await waitFor(() =>
      expect(mockSearch).toHaveBeenCalledWith(expect.objectContaining({ query: 'redis' }))
    )
  })

  test('CJK query is passed through verbatim (backend unifies transform, T3)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '产品' } })
    await vi.advanceTimersByTimeAsync(300)
    await waitFor(() =>
      expect(mockSearch).toHaveBeenCalledWith(expect.objectContaining({ query: '产品' }))
    )
  })

  test('FTS5 operators bypass the wildcard injection', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'redis AND 产品' } })
    await vi.advanceTimersByTimeAsync(300)
    await waitFor(() =>
      expect(mockSearch).toHaveBeenCalledWith(expect.objectContaining({ query: 'redis AND 产品' }))
    )
  })
})

describe('CommandPalette — email hits + AI Actions', () => {
  test('hits render priority chip + lang-pip + Email group header', async () => {
    // `shouldAdvanceTime: true` is the right pattern — it advances both
    // mocked timeouts AND background ticks so React-query microtasks
    // resolve. Pure real-timers stalls on the debounce; pure fake-timers
    // stalls on the promise queue.
    mockSearch.mockResolvedValue({ items: SAMPLE_HITS, total_indexed: 1247 })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'redis' } })
    await vi.advanceTimersByTimeAsync(300)
    await waitFor(() => screen.getByText('邮件', { selector: 'h2 > span' }))
    // Subject "redis timeout debug session" is wrapped by highlightTerms
    // into `<mark>redis</mark> timeout debug session` — text nodes split
    // by <mark>. Match the suffix that lands in a single text node.
    await waitFor(() => screen.getByText(/timeout debug session/))
    expect(screen.getByText('紧急')).toBeTruthy()
    expect(screen.getByText('重要')).toBeTruthy()
    // lang-pip — only the English hit shows it (per EmailRow / mockup convention).
    expect(screen.getAllByText('EN').length).toBeGreaterThan(0)
    // Snippet <mark> survives the DOMPurify pass.
    expect(document.querySelector('mark')).toBeTruthy()
  })

  test('邮件计数带单位：组头和底栏用同一个去重后的数，底栏写明后面是已索引总数', async () => {
    mockSearch.mockResolvedValue({ items: SAMPLE_HITS, total_indexed: 1247 })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'redis' } })
    await vi.advanceTimersByTimeAsync(300)
    const header = await waitFor(() => screen.getByText('邮件', { selector: 'h2 > span' }))
    const n = SAMPLE_HITS.length
    expect(header.closest('h2')!.textContent).toContain(String(n))
    expect(screen.getByText(`${n} 封匹配 · 共 1247 封已索引`)).toBeTruthy()
    expect(screen.queryByText(`${n} / 1247`)).toBeNull()
  })

  test('输入框旁不再挂「中 / EN」语言标签', async () => {
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    expect(screen.queryByLabelText('检测到的输入语言')).toBeNull()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '合同' } })
    expect(screen.queryByText('中')).toBeNull()
  })

  test('attachment-source hit renders paperclip badge + filename (P1b)', async () => {
    const attachmentHit = {
      internal_id: 201,
      subject: 'Contract bundle',
      sender: 'Bob <bob@example.com>',
      date_received: '2026-05-14T09:00:00+08:00',
      mailbox: '收件箱',
      rank: -0.5,
      snippet: 'the <mark>contract</mark> clause lives in the appendix',
      notion_page_id: null,
      notion_url: null,
      ai_priority: null,
      lang: null,
      source: 'attachment' as const,
      filename: 'evidence.txt'
    }
    mockSearch.mockResolvedValue({ items: [attachmentHit], total_indexed: 1247 })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'contract' } })
    await vi.advanceTimersByTimeAsync(300)
    await waitFor(() => screen.getByText('邮件', { selector: 'h2 > span' }))
    // 附件徽标显示文件名 — source='attachment' 时才渲染。
    expect(screen.getByText('evidence.txt')).toBeTruthy()
    // 徽标容器本身渲染 (aria-label = i18n palette.email.fromAttachment, zh-CN):
    // 证明的是「附件来源徽标」而非任意文本碰巧含文件名。回形针 <svg> 在内。
    const badge = screen.getByLabelText('命中附件 evidence.txt')
    expect(badge).toBeTruthy()
    expect(badge.querySelector('svg')).toBeTruthy()
  })

  test('body-source hit does NOT render an attachment filename badge (P1b)', async () => {
    mockSearch.mockResolvedValue({ items: SAMPLE_HITS, total_indexed: 1247 })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'redis' } })
    await vi.advanceTimersByTimeAsync(300)
    await waitFor(() => screen.getByText(/timeout debug session/))
    // SAMPLE_HITS 都是 body 命中 (无 source 字段) → 无附件名徽标。
    expect(screen.queryByText('evidence.txt')).toBeNull()
  })

  test('renders many hits (>8) inside a scrollable listbox (P1b: more results + scroll)', async () => {
    // P1b 把 MAX_EMAIL_HITS 8→50。验证: 30 条命中全部进 DOM (旧上限 8 会截断),
    // 且结果容器是 overflow-y-auto (多结果在列表内滚动而非撑爆 pane)。
    const many = Array.from({ length: 30 }, (_, i) => ({
      internal_id: 1000 + i,
      subject: `bulk match row ${i}`,
      sender: `User${i} <user${i}@example.com>`,
      date_received: '2026-05-15T09:00:00+08:00',
      mailbox: '收件箱',
      rank: -1 - i * 0.01,
      snippet: `row ${i} <mark>bulk</mark> body`,
      notion_page_id: null,
      notion_url: null,
      ai_priority: null,
      lang: null
    }))
    mockSearch.mockResolvedValue({ items: many, total_indexed: 1247 })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'bulk' } })
    await vi.advanceTimersByTimeAsync(300)
    await waitFor(() => screen.getByText('邮件', { selector: 'h2 > span' }))
    // subject 经 highlightTerms 把 query 词 `bulk` 包成 <mark>, 文本节点被拆分;
    // 匹配后缀 `match row N` (落在单个文本节点) 而非整串。第 1 与第 30 条都在
    // DOM → 没有被旧的 8 条上限截断。
    await waitFor(() => screen.getByText(/match row 0$/))
    expect(screen.getByText(/match row 29$/)).toBeTruthy()
    // 结果列表是可滚动容器。
    const listbox = document.getElementById('palette-listbox')
    expect(listbox?.className).toContain('overflow-y-auto')
    // 邮件命中行数 = 30 (data-flat-idx 行里属于 email 组的)。
    const emailRows = Array.from(
      document.querySelectorAll('[role="option"][data-flat-idx]')
    ).filter((r) => /match row \d/.test(r.textContent ?? ''))
    expect(emailRows.length).toBe(30)
  })

  test('0 hits → empty tile + AI Actions hidden', async () => {
    mockSearch.mockResolvedValue({ items: [], total_indexed: 1247 })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'nothingmatches' }
    })
    await vi.advanceTimersByTimeAsync(300)
    await waitFor(() => screen.getByText('未找到匹配的邮件'))
    expect(screen.queryByText('批量操作')).toBeNull()
  })

  test('AI Actions render only when hits.length > 0', async () => {
    mockSearch.mockResolvedValue({ items: SAMPLE_HITS, total_indexed: 1247 })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'redis' } })
    await vi.advanceTimersByTimeAsync(300)
    await waitFor(() => screen.getByText('批量操作'))
    expect(screen.getByText('全部标为已读')).toBeTruthy()
    expect(screen.getByText('重新分析')).toBeTruthy()
  })
})

describe('CommandPalette — interactions', () => {
  test('Enter on email hit → setActive + navigate("/") + closes', async () => {
    mockSearch.mockResolvedValue({ items: SAMPLE_HITS, total_indexed: 1247 })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'redis' } })
    await vi.advanceTimersByTimeAsync(300)
    // Hit row text is split by `<mark>` — query the snippet suffix instead.
    await waitFor(() => screen.getByText(/timeout debug session/))
    // Click the option element (the whole row) rather than the subject
    // text node so the click handler on the <li role=option> fires.
    const rows = document.querySelectorAll('[role="option"][data-flat-idx]')
    const emailRow = Array.from(rows).find((r) =>
      r.textContent?.includes('timeout debug session')
    ) as HTMLElement | undefined
    expect(emailRow).toBeTruthy()
    fireEvent.click(emailRow!)
    // navTarget:true — 搜索跳转标记导航目标, EmailList active-reset 据此豁免,
    // 让目标即使不在当前列表也能打开(Bug#2 修复)。
    expect(mockSetActive).toHaveBeenCalledWith(101, { navTarget: true })
    // navigate now carries the inferred view so EmailList lands on the
    // mailbox that contains the hit (mockup row 101 is in '收件箱' → 'inbox').
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/', search: { view: 'inbox' } })
    expect(useCommandPalette.getState().open).toBe(false)
  })

  test('Click mailbox jump → setMailbox + navigate("/") + closes', async () => {
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByText('收件箱'))
    fireEvent.click(screen.getByText('收件箱'))
    expect(mockSetMailbox).toHaveBeenCalledWith('收件箱')
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/' })
    expect(useCommandPalette.getState().open).toBe(false)
  })

  const ROWS_KEY = [...qk.emails.all(), 'list']
  const cachedRows = [
    { internal_id: 101, is_read: false },
    { internal_id: 102, is_read: true },
    { internal_id: 999, is_read: false }
  ]

  async function clickAction(label: string, qc: QueryClient): Promise<void> {
    mockSearch.mockResolvedValue({ items: SAMPLE_HITS, total_indexed: 1247 })
    openPalette()
    renderPalette(qc)
    fireEvent.change(await waitFor(() => screen.getByRole('combobox')), {
      target: { value: 'redis' }
    })
    fireEvent.click(await waitFor(() => screen.getByText(label)))
  }

  function clientWithRows(): QueryClient {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    qc.setQueryData(ROWS_KEY, cachedRows)
    return qc
  }

  test('全部标为已读：立即关面板并改列表，撤销只还原原本未读的那些', async () => {
    mockFlag.mockResolvedValue({})
    const qc = clientWithRows()
    await clickAction('全部标为已读', qc)
    expect(useCommandPalette.getState().open).toBe(false)
    await waitFor(() =>
      expect(mockFlag).toHaveBeenCalledWith(null, {
        ids: [101, 102],
        isRead: true,
        allowConcurrent: true
      })
    )
    expect(qc.getQueryData(ROWS_KEY)).toEqual([
      { internal_id: 101, is_read: true },
      { internal_id: 102, is_read: true },
      { internal_id: 999, is_read: false }
    ])
    const toast = await waitFor(() => {
      const item = useToastStore.getState().items.find((i) => i.title === '已将 2 封标为已读')
      expect(item?.action).toBeTruthy()
      return item!
    })
    act(() => useToastStore.getState().runAction(toast.id))
    await waitFor(() =>
      expect(mockFlag).toHaveBeenLastCalledWith(null, {
        ids: [101],
        isRead: false,
        allowConcurrent: true
      })
    )
    expect(qc.getQueryData(ROWS_KEY)).toEqual(cachedRows)
  })

  test('全部标为已读部分失败：只报成功的封数，并说明几封没成功', async () => {
    mockFlag.mockResolvedValue({ updated_ids: [101], not_found: [102] })
    await clickAction('全部标为已读', clientWithRows())
    await waitFor(() =>
      expect(useToastStore.getState().items).toEqual([
        expect.objectContaining({ title: '已将 1 封标为已读', detail: '有 1 封没处理成功' })
      ])
    )
  })

  test('全部标为已读失败：列表恢复原状并提示', async () => {
    mockFlag.mockRejectedValue(new Error('boom'))
    const qc = clientWithRows()
    await clickAction('全部标为已读', qc)
    await waitFor(() =>
      expect(useToastStore.getState().items.some((i) => i.title === '操作没成功，已恢复原状')).toBe(
        true
      )
    )
    expect(qc.getQueryData(ROWS_KEY)).toEqual(cachedRows)
  })

  test('重新分析：逐封 force=true，全部成功后报封数', async () => {
    mockLlmRun.mockResolvedValue({})
    await clickAction('重新分析', clientWithRows())
    expect(useCommandPalette.getState().open).toBe(false)
    expect(mockLlmRun.mock.calls).toEqual([
      [101, { force: true }],
      [102, { force: true }]
    ])
    await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledWith('已重新分析 2 封'))
  })

  test('重新分析部分失败：只说几封没成功，「重试这 1 封」只重跑失败的那封', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockLlmRun.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('E_UPSTREAM 502'))
    await clickAction('重新分析', clientWithRows())
    const toast = await waitFor(() => {
      const item = useToastStore.getState().items.find((i) => i.title === '有 1 封没处理成功')
      expect(item?.action?.label).toBe('重试这 1 封')
      return item!
    })
    expect(JSON.stringify(toast)).not.toContain('E_UPSTREAM')
    expect(toast.secondaryAction?.label).toBe('复制详情')
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    act(() => toast.secondaryAction!.onClick())
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('E_UPSTREAM'))
    )
    mockLlmRun.mockClear().mockResolvedValue({})
    act(() => useToastStore.getState().runAction(toast.id))
    await waitFor(() => expect(mockToastSuccess).toHaveBeenCalledWith('已重新分析 1 封'))
    expect(mockLlmRun.mock.calls).toEqual([[102, { force: true }]])
    consoleError.mockRestore()
  })

  test('重新分析最多同时跑 4 封；点「停止」后没开始的不再发出', async () => {
    const pending: Array<() => void> = []
    mockLlmRun.mockImplementation(
      () => new Promise<void>((resolve) => pending.push(() => resolve()))
    )
    mockSearch.mockResolvedValue({
      items: Array.from({ length: 6 }, (_, i) => ({
        ...SAMPLE_HITS[0],
        internal_id: 201 + i,
        subject: `redis ${i}`
      })),
      total_indexed: 1247
    })
    openPalette()
    renderPalette(clientWithRows())
    fireEvent.change(await waitFor(() => screen.getByRole('combobox')), {
      target: { value: 'redis' }
    })
    fireEvent.click(await waitFor(() => screen.getByText('重新分析')))
    await waitFor(() => expect(mockLlmRun).toHaveBeenCalledTimes(4))
    const progress = useToastStore.getState().items.find((i) => i.progress !== undefined)!
    expect(progress.action?.label).toBe('停止')
    act(() => useToastStore.getState().runAction(progress.id))
    await act(async () => {
      for (const resolve of pending) resolve()
    })
    await waitFor(() =>
      expect(mockToastSuccess).toHaveBeenCalledWith('已停止，重新分析了 4 封，还有 2 封没开始')
    )
    expect(mockLlmRun).toHaveBeenCalledTimes(4)
  })

  test('Veil click closes the palette', async () => {
    openPalette()
    const { container } = renderPalette()
    await waitFor(() => screen.getByRole('dialog'))
    const veil = container.parentElement?.querySelector('.palette-veil')
    expect(veil).toBeTruthy()
    fireEvent.click(veil as Element)
    expect(useCommandPalette.getState().open).toBe(false)
  })

  test('Escape closes the palette', async () => {
    openPalette()
    renderPalette()
    const dialog = await waitFor(() => screen.getByRole('dialog'))
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(useCommandPalette.getState().open).toBe(false)
  })
})

describe('CommandPalette — open behaviour', () => {
  test('再次打开时带出上一次的搜索并全选', async () => {
    mockSearch.mockResolvedValue({ items: SAMPLE_HITS, total_indexed: 1247 })
    openPalette()
    renderPalette()
    const input = (await waitFor(() => screen.getByRole('combobox'))) as HTMLInputElement
    fireEvent.change(input, { target: { value: 'redis' } })
    const dialog = screen.getByRole('dialog')
    await waitFor(() => screen.getByText(/timeout debug session/))
    fireEvent.keyDown(dialog, { key: 'Enter' })
    await waitFor(() => expect(mockSetActive).toHaveBeenCalledWith(101, { navTarget: true }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    act(openPalette)
    const reopened = (await waitFor(() => screen.getByRole('combobox'))) as HTMLInputElement
    expect(reopened.value).toBe('redis')
    await waitFor(() => {
      expect(document.activeElement).toBe(reopened)
      expect([reopened.selectionStart, reopened.selectionEnd]).toEqual([0, 5])
    })
  })

  test('执行过命令或跳转后，再打开是空的', async () => {
    openPalette()
    renderPalette()
    fireEvent.change(await waitFor(() => screen.getByRole('combobox')), {
      target: { value: '群聊' }
    })
    fireEvent.click(await waitFor(() => screen.getByText('群聊')))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    act(openPalette)
    const reopened = (await waitFor(() => screen.getByRole('combobox'))) as HTMLInputElement
    expect(reopened.value).toBe('')
  })
})

describe('CommandPalette — 默认高亮与回车', () => {
  const selectedText = (): string =>
    document.querySelector('[role="option"][aria-selected="true"]')?.textContent ?? ''

  test('结果到了以后默认停在第一封邮件上，不停在 AI 行', async () => {
    mockSearch.mockResolvedValue({ items: SAMPLE_HITS, total_indexed: 1247 })
    openPalette()
    renderPalette()
    fireEvent.change(await waitFor(() => screen.getByRole('combobox')), {
      target: { value: 'redis' }
    })
    await waitFor(() => screen.getByText(/timeout debug session/))
    expect(selectedText()).toContain('timeout debug session')
  })

  test('标题里也有这个词的对话不抢默认高亮：回车打开邮件，没有邮件时才打开对话', async () => {
    mockListChats.mockImplementation(async ({ origin }: { origin: string }) =>
      origin === 'interactive' ? [{ id: 7, title: 'redis 排查' }] : []
    )
    mockSearch.mockResolvedValue({ items: SAMPLE_HITS, total_indexed: 1247 })
    openPalette()
    renderPalette()
    const input = await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(input, { target: { value: 'redis' } })
    await waitFor(() => screen.getByText(/timeout debug session/))
    await waitFor(() => screen.getByText(/redis 排查/))
    expect(selectedText()).toContain('timeout debug session')

    mockSearch.mockResolvedValue({ items: [], total_indexed: 1247 })
    fireEvent.change(input, { target: { value: 'redis 排查' } })
    await waitFor(() => expect(selectedText()).toContain('redis 排查'))
  })

  test('用方向键选过以后，后到的结果不抢走高亮', async () => {
    let resolveSearch!: (value: unknown) => void
    mockSearch.mockReturnValue(new Promise((resolve) => (resolveSearch = resolve)))
    openPalette()
    renderPalette()
    const dialog = await waitFor(() => screen.getByRole('dialog'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '日历' } })
    await waitFor(() => expect(mockSearch).toHaveBeenCalled())
    fireEvent.keyDown(dialog, { key: 'ArrowUp' })
    const picked = selectedText()
    expect(picked).not.toBe('')
    await act(async () => resolveSearch({ items: SAMPLE_HITS, total_indexed: 1247 }))
    await waitFor(() => screen.getByText(/timeout debug session/))
    expect(selectedText()).toBe(picked)
  })

  test('结果还没到就按回车：等结果到了打开第一封，不启动 AI 搜索', async () => {
    let resolveSearch!: (value: unknown) => void
    mockSearch.mockReturnValue(new Promise((resolve) => (resolveSearch = resolve)))
    openPalette()
    renderPalette()
    const dialog = await waitFor(() => screen.getByRole('dialog'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'redis' } })
    fireEvent.keyDown(dialog, { key: 'Enter' })
    expect(mockSetActive).not.toHaveBeenCalled()
    await waitFor(() => expect(mockSearch).toHaveBeenCalled())
    await act(async () => resolveSearch({ items: SAMPLE_HITS, total_indexed: 1247 }))
    await waitFor(() => expect(mockSetActive).toHaveBeenCalledWith(101, { navTarget: true }))
    expect(mockRunSearchAgent).not.toHaveBeenCalled()
  })

  test('先按了回车又改了输入，前一次回车作废', async () => {
    mockSearch.mockResolvedValue({ items: SAMPLE_HITS, total_indexed: 1247 })
    openPalette()
    renderPalette()
    const dialog = await waitFor(() => screen.getByRole('dialog'))
    const input = screen.getByRole('combobox')
    fireEvent.change(input, { target: { value: 'red' } })
    fireEvent.keyDown(dialog, { key: 'Enter' })
    fireEvent.change(input, { target: { value: 'redis' } })
    await waitFor(() => screen.getByText(/timeout debug session/))
    expect(mockSetActive).not.toHaveBeenCalled()
    expect(useCommandPalette.getState().open).toBe(true)
  })

  test('输入法选词时的回车不执行任何行', async () => {
    openPalette()
    renderPalette()
    const dialog = await waitFor(() => screen.getByRole('dialog'))
    await waitFor(() => screen.getByText('收件箱'))
    fireEvent.keyDown(dialog, { key: 'Enter', isComposing: true })
    expect(mockSetMailbox).not.toHaveBeenCalled()
    expect(useCommandPalette.getState().open).toBe(true)
  })

  test('结果刷新把行移到静止的鼠标下面，不算用户在选', async () => {
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByText('收件箱'))
    const before = selectedText()
    const other = screen.getByText('发件箱').closest('[data-flat-idx]') as HTMLElement
    fireEvent.mouseEnter(other)
    fireEvent.mouseMove(other, { clientX: 10, clientY: 10 })
    fireEvent.mouseMove(other, { clientX: 10, clientY: 10 })
    expect(selectedText()).toBe(before)
    fireEvent.mouseMove(other, { clientX: 12, clientY: 10 })
    expect(selectedText()).toContain('发件箱')
  })
})

describe('CommandPalette — 搜索失败', () => {
  test('邮件搜索失败显示「搜索出错了」，可以重新搜索', async () => {
    mockSearch.mockRejectedValue(new Error('E_BACKEND_DOWN'))
    openPalette()
    renderPalette()
    fireEvent.change(await waitFor(() => screen.getByRole('combobox')), {
      target: { value: 'redis' }
    })
    await waitFor(() => screen.getByText('搜索出错了'))
    expect(screen.queryByText('未找到匹配的邮件')).toBeNull()
    mockSearch.mockResolvedValue({ items: SAMPLE_HITS, total_indexed: 1247 })
    fireEvent.click(screen.getByText('重新搜索'))
    await waitFor(() => screen.getByText(/timeout debug session/))
    expect(screen.queryByText('搜索出错了')).toBeNull()
  })
})

describe('CommandPalette — 最近搜索', () => {
  test('方向键能到最近搜索，⌘⌫ 删掉高亮那条，回车重新搜索', async () => {
    useSearchHistory.setState({ history: ['合同', '发票'], saved: [] })
    openPalette()
    renderPalette()
    const dialog = await waitFor(() => screen.getByRole('dialog'))
    await waitFor(() => screen.getByText('合同'))
    const selected = (): string =>
      document.querySelector('[role="option"][aria-selected="true"]')?.textContent ?? ''
    for (let i = 0; i < 40 && selected() !== '合同'; i++) {
      fireEvent.keyDown(dialog, { key: 'ArrowDown' })
    }
    expect(selected()).toBe('合同')
    fireEvent.keyDown(dialog, { key: 'Backspace', metaKey: true })
    expect(useSearchHistory.getState().history).toEqual(['发票'])
    expect(selected()).toBe('发票')
    fireEvent.keyDown(dialog, { key: 'Enter' })
    expect((screen.getByRole('combobox') as HTMLInputElement).value).toBe('发票')
    expect(useCommandPalette.getState().open).toBe(true)
  })
})

describe('CommandPalette — 命令与设置', () => {
  afterEach(() => useCommandContext.setState({ registrations: [] }))

  test('空输入时先列当前对象的命令，回车执行', async () => {
    const run = vi.fn()
    useCommandContext.getState().register({
      key: 'email:1',
      level: 'object',
      title: '这封邮件 · 合同',
      commands: [{ id: 'reply', label: '回复', run }]
    })
    openPalette()
    renderPalette()
    const dialog = await waitFor(() => screen.getByRole('dialog'))
    await waitFor(() => screen.getByText('这封邮件 · 合同'))
    expect(screen.getByRole('option', { selected: true }).textContent).toContain('回复')
    fireEvent.keyDown(dialog, { key: 'Enter' })
    expect(run).toHaveBeenCalledTimes(1)
    expect(useCommandPalette.getState().open).toBe(false)
  })

  test('底栏回车说明跟着高亮行走：命令写「运行」，跳转写「打开」；不显示耗时毫秒数', async () => {
    useCommandContext.getState().register({
      key: 'email:1',
      level: 'object',
      title: '这封邮件 · 合同',
      commands: [{ id: 'reply', label: '回复', run: vi.fn() }]
    })
    openPalette()
    const { container } = renderPalette()
    const dialog = await waitFor(() => screen.getByRole('dialog'))
    await waitFor(() => screen.getByText('这封邮件 · 合同'))
    await waitFor(() => screen.getByText('收件箱'))
    const footer = (): string => container.ownerDocument.querySelector('footer')?.textContent ?? ''
    expect(footer()).toContain('↩运行')
    fireEvent.keyDown(dialog, { key: 'ArrowDown' })
    expect(footer()).toContain('↩打开')
    expect(footer()).not.toMatch(/\d+ms/)
  })

  test('当前对象的命令排在当前页面的命令前面，与登记先后无关', async () => {
    const { register } = useCommandContext.getState()
    const commands = [{ id: 'a', label: '命令', run: vi.fn() }]
    register({ key: 'email:1', level: 'object', title: '这封邮件', commands })
    register({ key: 'inbox:1', level: 'page', title: '收件箱页面', commands })
    openPalette()
    renderPalette()
    const object = await waitFor(() => screen.getByText('这封邮件'))
    const page = screen.getByText('收件箱页面')
    expect(object.compareDocumentPosition(page) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test('输入命令名能找到全局命令；空输入不列', async () => {
    openPalette()
    renderPalette()
    const input = await waitFor(() => screen.getByRole('combobox'))
    expect(screen.queryByText('写邮件')).toBeNull()
    fireEvent.change(input, { target: { value: '切换语言' } })
    await waitFor(() => screen.getByText('切换语言'))
  })

  test('「新建事项」打开一张不带筛选条件的新建表单；事项没开时不列', async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const typeCommand = async (): Promise<void> => {
      const input = await waitFor(() => screen.getByRole('combobox'))
      fireEvent.change(input, { target: { value: '新建事项' } })
    }
    openPalette()
    const { unmount } = renderPalette(qc)
    await typeCommand()
    expect(screen.queryByText('新建事项')).toBeNull()
    unmount()

    qc.setQueryData(APP_CONFIG_QUERY_KEY, { mattersEnabled: true, matterAgentEnabled: false })
    useMatterWorkspace.getState().setSearch('别的搜索词')
    renderPalette(qc)
    await typeCommand()
    fireEvent.click(await screen.findByText('新建事项'))
    expect(useMatterWorkspace.getState().dialog).toBe('create')
    expect(useMatterWorkspace.getState().createDefaults).toBeNull()
    expect(mockNavigate).toHaveBeenCalledWith(expect.objectContaining({ to: '/matters' }))
    resetMatterWorkspace()
  })

  test('有改动等着重启时，不输入也列出重启命令并写明项数', async () => {
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByText('收件箱'))
    expect(screen.queryByText(/重启后台服务/)).toBeNull()
    act(() => useRestartStore.getState().markRestartRequired(['A', 'B']))
    expect(screen.getByText('重启后台服务（2 项待生效）')).toBeTruthy()
    act(() => useRestartStore.getState().clearRestart())
    expect(screen.queryByText(/重启后台服务/)).toBeNull()
  })

  test('搜设置的关键词列出设置项，选中后深链到设置页', async () => {
    openPalette()
    renderPalette()
    fireEvent.change(await waitFor(() => screen.getByRole('combobox')), {
      target: { value: 'compact' }
    })
    fireEvent.click(await waitFor(() => screen.getByText('提示词缓存、自动标题与上下文压缩')))
    expect(useCommandPalette.getState().open).toBe(false)
    expect(mockNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: '/settings',
        search: expect.objectContaining({ tab: 'ai', anchor: expect.any(String) })
      })
    )
  })
})

describe('CommandPalette — agentic search (F3)', () => {
  const AI_HITS = [
    {
      internal_id: 301,
      subject: '新人培训安排',
      sender: 'Echo <echo@example.com>',
      date_received: '2026-06-15T09:00:00+08:00',
      mailbox: '收件箱',
      rank: -2.1,
      snippet: '本周的<mark>新人培训</mark>定在周三',
      notion_page_id: null,
      notion_url: null,
      ai_priority: 'important' as const,
      lang: 'zh' as const
    }
  ]

  test('no AI row when query is empty; appears once user types', async () => {
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    expect(screen.queryByText(/AI 理解/)).toBeNull()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'redis' } })
    await waitFor(() => screen.getByText(/AI 理解「redis」/))
  })

  test('clicking AI row calls runSearchAgent with live query + active mailbox', async () => {
    mockRunSearchAgent.mockResolvedValueOnce({ ok: true, hits: AI_HITS, summary: '找到 1 封' })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), {
      target: { value: 'echo 这几天发我的关于新人培训的邮件' }
    })
    const row = await waitFor(() => screen.getByText(/AI 理解/))
    fireEvent.click(row)
    await waitFor(() =>
      expect(mockRunSearchAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          query: 'echo 这几天发我的关于新人培训的邮件',
          mailbox: '收件箱'
        })
      )
    )
    // An AbortSignal is threaded through for cancellation.
    expect(mockRunSearchAgent.mock.calls[0][0].signal).toBeInstanceOf(AbortSignal)
  })

  test('in-flight run renders the AI Search group + progress phrase row', async () => {
    let resolveRun!: (v: unknown) => void
    mockRunSearchAgent.mockReturnValueOnce(
      new Promise((res) => {
        resolveRun = res
      })
    )
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '新人培训' } })
    const row = await waitFor(() => screen.getByText(/AI 理解/))
    fireEvent.click(row)
    // AI Search group header + a non-empty phrase (PaletteThinkingPhrases) appear.
    await waitFor(() => screen.getByText('AI 搜索', { selector: 'h2 > span' }))
    // First cycle phrase from palette.ai.searchingPhrases (zh) renders.
    await waitFor(() => screen.getByText('正在理解你的问题…'))
    resolveRun({ ok: true, hits: AI_HITS, summary: '找到 1 封' })
    await waitFor(() => expect(screen.queryByText('正在理解你的问题…')).toBeNull())
  })

  test('ok:true renders AI summary row + EmailHitRow hits', async () => {
    mockRunSearchAgent.mockResolvedValueOnce({
      ok: true,
      hits: AI_HITS,
      summary: '找到 1 封关于新人培训的邮件'
    })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '新人培训' } })
    const row = await waitFor(() => screen.getByText(/AI 理解/))
    fireEvent.click(row)
    // AI summary row (palette.ai.summary → "AI：{text}").
    await waitFor(() => screen.getByText(/AI：找到 1 封关于新人培训的邮件/))
    // The agentic hit renders as a regular EmailHitRow (sender shows, snippet <mark>).
    await waitFor(() => screen.getByText(/周三/))
    expect(document.querySelector('mark')).toBeTruthy()
  })

  test('keyboard Enter on a selected AI hit opens it (joins flat index)', async () => {
    mockRunSearchAgent.mockResolvedValueOnce({ ok: true, hits: AI_HITS, summary: '找到 1 封' })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '新人培训' } })
    const row = await waitFor(() => screen.getByText(/AI 理解/))
    fireEvent.click(row)
    await waitFor(() => screen.getByText(/周三/))
    // Locate the AI hit option row and click it (it's wired into the flat
    // index with the same activate closure as EMAIL hits).
    const rows = document.querySelectorAll('[role="option"][data-flat-idx]')
    const aiRow = Array.from(rows).find((r) => r.textContent?.includes('周三')) as
      | HTMLElement
      | undefined
    expect(aiRow).toBeTruthy()
    fireEvent.click(aiRow!)
    expect(mockSetActive).toHaveBeenCalledWith(301, { navTarget: true })
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/', search: { view: 'inbox' } })
    expect(useCommandPalette.getState().open).toBe(false)
  })

  test('fallbackDsl fills the box + shows a fellBack toast (no error banner)', async () => {
    mockRunSearchAgent.mockResolvedValueOnce({
      ok: false,
      hits: [],
      summary: null,
      error: { code: 'E_NO_OUTPUT', message: 'no present_results' },
      fallbackDsl: 'from:echo newer_than:7d 新人培训'
    })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '新人培训' } })
    const row = await waitFor(() => screen.getByText(/AI 理解/))
    fireEvent.click(row)
    await waitFor(() => {
      const input = screen.getByRole('combobox') as HTMLInputElement
      expect(input.value).toBe('from:echo newer_than:7d 新人培训')
    })
    expect(mockToastSuccess).toHaveBeenCalledWith('AI 暂不可用，已转为普通搜索')
    // No error banner in the fallback path.
    expect(screen.queryByText(/AI 检索失败/)).toBeNull()
  })

  test('error code (no key) surfaces a friendly banner with 「去设置」, box unchanged', async () => {
    mockRunSearchAgent.mockResolvedValueOnce({
      ok: false,
      hits: [],
      summary: null,
      error: { code: 'E_NO_LLM_KEY', message: 'no key' }
    })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '上周的合同' } })
    const row = await waitFor(() => screen.getByText(/AI 理解/))
    fireEvent.click(row)
    await waitFor(() => screen.getByText('还没设置 AI 模型，设置好就能用 AI 检索'))
    const input = screen.getByRole('combobox') as HTMLInputElement
    expect(input.value).toBe('上周的合同')
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '去设置' }))
    expect(mockNavigate).toHaveBeenCalledWith({
      to: '/settings',
      search: { tab: 'ai', anchor: 'settings-ai-model-services' }
    })
  })

  test('temporary failure offers 「重试」, which runs the AI search again', async () => {
    mockRunSearchAgent.mockResolvedValueOnce({
      ok: false,
      hits: [],
      summary: null,
      error: { code: 'E_TIMEOUT', message: 'timeout' }
    })
    mockRunSearchAgent.mockResolvedValueOnce({ ok: true, hits: [], summary: null })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'x' } })
    fireEvent.click(await waitFor(() => screen.getByText(/AI 理解/)))
    fireEvent.click(await waitFor(() => screen.getByRole('button', { name: '重试' })))
    await waitFor(() => expect(mockRunSearchAgent).toHaveBeenCalledTimes(2))
  })

  test.each([
    ['E_TIMEOUT', /AI 检索超时/],
    ['E_QUOTA', /AI 额度已用完/],
    ['E_AGENT', /AI 检索出错/]
  ])('error code %s maps to its friendly banner', async (code, re) => {
    mockRunSearchAgent.mockResolvedValueOnce({
      ok: false,
      hits: [],
      summary: null,
      error: { code, message: code }
    })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'x' } })
    const row = await waitFor(() => screen.getByText(/AI 理解/))
    fireEvent.click(row)
    await waitFor(() => screen.getByText(re))
  })

  test('E_ABORTED is silent — no banner, no toast', async () => {
    mockRunSearchAgent.mockResolvedValueOnce({
      ok: false,
      hits: [],
      summary: null,
      error: { code: 'E_ABORTED', message: 'aborted' }
    })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'x' } })
    const row = await waitFor(() => screen.getByText(/AI 理解/))
    fireEvent.click(row)
    // Give the resolved promise a tick to flush.
    await waitFor(() => expect(mockRunSearchAgent).toHaveBeenCalled())
    expect(screen.queryByText(/AI 检索/)).toBeNull()
    expect(mockToastSuccess).not.toHaveBeenCalled()
  })

  test('editing the query after AI hits clears the AI Search group', async () => {
    mockRunSearchAgent.mockResolvedValueOnce({ ok: true, hits: AI_HITS, summary: '找到 1 封' })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '新人培训' } })
    const row = await waitFor(() => screen.getByText(/AI 理解/))
    fireEvent.click(row)
    await waitFor(() => screen.getByText('AI 搜索', { selector: 'h2 > span' }))
    // User edits the box → AI Search group is torn down (plain FTS takes over).
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '新人培训 x' } })
    await waitFor(() => expect(screen.queryByText('AI 搜索', { selector: 'h2 > span' })).toBeNull())
  })

  // ── G-A7 ② — AI empty state (ok:true, 0 hits) ────────────────────────
  test('ok:true with 0 hits renders an explicit AI empty tile (not silently gone)', async () => {
    mockRunSearchAgent.mockResolvedValueOnce({ ok: true, hits: [], summary: null })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '不存在的主题' } })
    const row = await waitFor(() => screen.getByText(/AI 理解/))
    fireEvent.click(row)
    // AI Search group stays mounted + shows the honest "found nothing" tile.
    await waitFor(() => screen.getByText('AI 搜索', { selector: 'h2 > span' }))
    await waitFor(() => screen.getByText('AI 没找到相关邮件'))
    // No error banner — agent honestly returned ok with 0 hits.
    expect(screen.queryByText(/AI 检索失败/)).toBeNull()
  })

  test('ok:true with 0 hits but a summary shows the summary alongside the empty tile', async () => {
    mockRunSearchAgent.mockResolvedValueOnce({
      ok: true,
      hits: [],
      summary: '没有找到符合条件的邮件，建议放宽时间范围'
    })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '上季度的发票' } })
    const row = await waitFor(() => screen.getByText(/AI 理解/))
    fireEvent.click(row)
    await waitFor(() => screen.getByText(/AI：没有找到符合条件的邮件/))
    expect(screen.getByText('AI 没找到相关邮件')).toBeTruthy()
  })

  // ── G-A7 ③ — onPhase drives the progress phrase group ────────────────
  test('runSearchAgent is called with an onPhase callback; phase flips the phrase group', async () => {
    let resolveRun!: (v: unknown) => void
    let phaseCb: ((p: 'searching' | 'summarizing') => void) | undefined
    mockRunSearchAgent.mockImplementationOnce((input: { onPhase?: typeof phaseCb }) => {
      phaseCb = input.onPhase
      return new Promise((res) => {
        resolveRun = res
      })
    })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '新人培训' } })
    const row = await waitFor(() => screen.getByText(/AI 理解/))
    fireEvent.click(row)
    // onPhase was threaded through.
    expect(typeof phaseCb).toBe('function')
    // Default phase 'searching' → first searchingPhrases entry (zh).
    await waitFor(() => screen.getByText('正在理解你的问题…'))
    // Agent reports it moved to summarizing → phrase group switches.
    await act(async () => {
      phaseCb!('summarizing')
    })
    await waitFor(() => screen.getByText('筛选最相关的…'))
    resolveRun({ ok: true, hits: AI_HITS, summary: '找到 1 封' })
    await waitFor(() => expect(screen.queryByText('筛选最相关的…')).toBeNull())
  })

  // ── G-A7 ④ — ⌘Enter triggers AI; plain Enter runs the highlighted row ──
  test('⌘Enter triggers AI search for a non-empty query', async () => {
    mockRunSearchAgent.mockResolvedValueOnce({ ok: true, hits: AI_HITS, summary: '找到 1 封' })
    openPalette()
    renderPalette()
    const dialog = await waitFor(() => screen.getByRole('dialog'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '新人培训' } })
    await waitFor(() => screen.getByText(/AI 理解/))
    fireEvent.keyDown(dialog, { key: 'Enter', metaKey: true })
    await waitFor(() =>
      expect(mockRunSearchAgent).toHaveBeenCalledWith(
        expect.objectContaining({ query: '新人培训' })
      )
    )
  })

  test('plain Enter opens the first FTS hit and does not start AI', async () => {
    mockSearch.mockResolvedValue({ items: SAMPLE_HITS, total_indexed: 1247 })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    openPalette()
    renderPalette()
    const dialog = await waitFor(() => screen.getByRole('dialog'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'redis' } })
    await vi.advanceTimersByTimeAsync(300)
    await waitFor(() => screen.getByText(/AI 理解/))
    await waitFor(() => screen.getByText(/timeout debug session/))
    fireEvent.keyDown(dialog, { key: 'Enter' })
    await waitFor(() => expect(mockSetActive).toHaveBeenCalledWith(101, { navTarget: true }))
    expect(mockRunSearchAgent).not.toHaveBeenCalled()
    expect(useCommandPalette.getState().open).toBe(false)
  })

  test('什么都没搜到时只剩 AI 行可选，回车启动 AI 搜索', async () => {
    openPalette()
    renderPalette()
    const dialog = await waitFor(() => screen.getByRole('dialog'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'zzznothing' } })
    await waitFor(() => screen.getByText('未找到匹配的邮件'))
    fireEvent.keyDown(dialog, { key: 'Enter' })
    expect(mockRunSearchAgent).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'zzznothing' })
    )
    expect(useCommandPalette.getState().open).toBe(true)
  })

  test('Windows 上用 Ctrl+回车启动 AI 搜索', async () => {
    mockUsesCommandKey.mockReturnValue(false)
    openPalette()
    renderPalette()
    const dialog = await waitFor(() => screen.getByRole('dialog'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '新人培训' } })
    fireEvent.keyDown(dialog, { key: 'Enter', ctrlKey: true })
    expect(mockRunSearchAgent).toHaveBeenCalledTimes(1)
  })

  // ── G-A7 ⑤ — AI/FTS de-dup ───────────────────────────────────────────
  test('AI hits are not duplicated in the FTS Email group (same internal_id filtered)', async () => {
    // FTS returns 301 (overlaps the AI hit) + 999 (unique). After AI hits land,
    // the Email group must show only 999 — 301 lives in the AI group.
    const overlap = {
      internal_id: 301,
      subject: '新人培训安排 fts copy',
      sender: 'Echo <echo@example.com>',
      date_received: '2026-06-15T09:00:00+08:00',
      mailbox: '收件箱',
      rank: -2.1,
      snippet: 'fts <mark>新人培训</mark> body',
      notion_page_id: null,
      notion_url: null,
      ai_priority: null,
      lang: null
    }
    const unique = {
      internal_id: 999,
      subject: 'unique fts only row',
      sender: 'Zed <zed@example.com>',
      date_received: '2026-06-15T09:00:00+08:00',
      mailbox: '收件箱',
      rank: -1.0,
      snippet: 'only <mark>新人培训</mark> here',
      notion_page_id: null,
      notion_url: null,
      ai_priority: null,
      lang: null
    }
    mockSearch.mockResolvedValue({ items: [overlap, unique], total_indexed: 1247 })
    mockRunSearchAgent.mockResolvedValueOnce({ ok: true, hits: AI_HITS, summary: '找到 1 封' })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '新人培训' } })
    await vi.advanceTimersByTimeAsync(300)
    const row = await waitFor(() => screen.getByText(/AI 理解/))
    fireEvent.click(row)
    await waitFor(() => screen.getByText('AI 搜索', { selector: 'h2 > span' }))
    // The unique FTS-only row stays.
    await waitFor(() => screen.getByText(/unique fts only row/))
    // The overlapping 301 subject (fts copy) appears exactly once (AI group only),
    // never as the duplicate "fts copy" Email-group row.
    expect(screen.queryByText(/新人培训安排 fts copy/)).toBeNull()
  })

  // ── G-A7 ⑥ — convert AI result back to plain search ──────────────────
  test('"view in plain search" tears down the AI group and lets FTS take over', async () => {
    mockSearch.mockResolvedValue({ items: SAMPLE_HITS, total_indexed: 1247 })
    mockRunSearchAgent.mockResolvedValueOnce({ ok: true, hits: AI_HITS, summary: '找到 1 封' })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    openPalette()
    renderPalette()
    await waitFor(() => screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '新人培训' } })
    await vi.advanceTimersByTimeAsync(300)
    const row = await waitFor(() => screen.getByText(/AI 理解/))
    fireEvent.click(row)
    await waitFor(() => screen.getByText('AI 搜索', { selector: 'h2 > span' }))
    // Click the "view in plain search" exit.
    const exit = await waitFor(() => screen.getByText('在普通搜索中查看'))
    fireEvent.click(exit)
    // AI group gone; query stays in the box (FTS continues with it).
    await waitFor(() => expect(screen.queryByText('AI 搜索', { selector: 'h2 > span' })).toBeNull())
    const input = screen.getByRole('combobox') as HTMLInputElement
    expect(input.value).toBe('新人培训')
  })
})
