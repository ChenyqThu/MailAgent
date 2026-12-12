// @vitest-environment happy-dom
//
// 「新标签页」搜索页（08-27 P2 补批 Lane S）的烟囱面：
//   1. 空态形态 —— slogan / 大搜索框 / hint chips / 「最近打开」（数据 = 标签工作区
//      自己的 tabs + closedStack，搜索标签自身不出现在里面）；
//   2. 输入 → 复用 palette 的搜索内核（同一个 mailApi.email.search 契约）→ EmailHitRow；
//   3. 点结果 = 开对象标签（真 bridge 路径），搜索标签保留不变身。
// mock 形状对照 tests/components/CommandPalette.test.tsx（同一批内核的另一张脸）。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const memoryStore: Record<string, string> = {}
const localStorageStub = {
  getItem: (k: string) => (k in memoryStore ? memoryStore[k] : null),
  setItem: (k: string, v: string) => {
    memoryStore[k] = v
  },
  removeItem: (k: string) => {
    delete memoryStore[k]
  },
  clear: () => {
    for (const k of Object.keys(memoryStore)) delete memoryStore[k]
  }
}
vi.stubGlobal('localStorage', localStorageStub)

const { mockSearch, mockNavigate } = vi.hoisted(() => ({
  mockSearch: vi.fn(),
  mockNavigate: vi.fn()
}))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({
    email: { search: mockSearch },
    settings: { get: vi.fn() },
    report: { getConfig: vi.fn() }
  })
}))

vi.mock('@shared/components/library/hooks', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // 资料库第五 lane（P2-L7）跟着任何一次渲染发查询；本文件不测它，给个空结果，
  // 免得真去 fetch loopback serve-api。
  useLibraryApi: () => ({
    search: async () => ({ query: '', mode: 'empty', hits: [], warnings: [] })
  })
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => mockNavigate,
  // 资料库深链走 router.history.push（deeplink.ts）—— 组件无条件取 router。
  useRouter: () => ({ history: { push: vi.fn() } })
}))

// 事项 / 通讯录两路关掉（本测只钉邮件内核那条腿；两组的查询在 enabled=false 下不发）。
vi.mock('@shared/components/matters/hooks', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useMattersEnabled: () => false
}))
const contactsMock = vi.hoisted(() => ({ enabled: false, list: vi.fn() }))
vi.mock('@shared/components/contacts/hooks', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useContactsEnabled: () => ({ enabled: contactsMock.enabled }),
  useContactsApi: () => ({ list: contactsMock.list })
}))

import i18n from '@shared/i18n'
import { SearchTabPage } from '@shared/components/search/SearchTabPage'
import { _resetSearchTabForTest } from '@shared/state/search-tab'
import { useSearchHistory } from '@shared/state/search-history'
import {
  MAIN_SLOT,
  SEARCH_TAB_ID,
  SEARCH_TARGET_ID,
  useTabWorkspace
} from '@shared/state/tab-workspace'

await i18n.changeLanguage('zh-CN')

function renderPage(): ReturnType<typeof render> {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return render(
    <QueryClientProvider client={qc}>
      <SearchTabPage />
    </QueryClientProvider>
  )
}

const SAMPLE_RESULT = {
  items: [
    {
      internal_id: 101,
      subject: 'redis timeout debug session',
      sender: 'Alice <alice@example.com>',
      date_received: '2026-05-15T09:00:00+08:00',
      mailbox: '收件箱',
      rank: -1.8,
      snippet: 'the <mark>redis</mark> client keeps timing out',
      notion_page_id: null,
      notion_url: null,
      ai_priority: null,
      lang: 'en' as const
    }
  ],
  total_indexed: 1000,
  parse_warnings: []
}

beforeEach(() => {
  vi.stubGlobal('localStorage', localStorageStub)
  for (const k of Object.keys(memoryStore)) delete memoryStore[k]
  mockSearch.mockReset().mockResolvedValue(SAMPLE_RESULT)
  mockNavigate.mockReset()
  contactsMock.enabled = false
  contactsMock.list.mockReset()
  _resetSearchTabForTest()
  useSearchHistory.setState({ history: [], saved: [] })
  useTabWorkspace.setState({
    tabs: [],
    active: MAIN_SLOT,
    mainPage: 'today',
    mainBreadcrumb: null,
    maxTabs: 8,
    closedStack: []
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('SearchTabPage — 空态', () => {
  test('slogan / 输入框 / hint chips 就位；「最近打开」来自标签工作区且不含搜索标签自身', () => {
    useTabWorkspace.getState().openTab('email', 7, '周报确认')
    useTabWorkspace.getState().openTab('search', SEARCH_TARGET_ID, '新标签页')
    renderPage()
    expect(screen.getByText(/^搜索邮件、事项.*联系人/).textContent).not.toContain('日程')
    expect(
      screen.getByPlaceholderText('输入关键词，或用 from: has: mailbox: 精确检索')
    ).toBeTruthy()
    expect(screen.getByRole('button', { name: 'from:' })).toBeTruthy()
    expect(screen.getByText('has:attachment')).toBeTruthy()
    expect(screen.getByText('✦ AI 深度搜索')).toBeTruthy()
    // 最近打开：email:7 在，搜索标签自身不在
    expect(screen.getByText('最近打开')).toBeTruthy()
    expect(screen.getByText('周报确认')).toBeTruthy()
    expect(screen.queryAllByText('新标签页')).toHaveLength(0)
  })

  test('发件人示例：用最常往来的联系人；取不到时只插入「from:」，光标停在冒号后', async () => {
    renderPage()
    const input = screen.getByPlaceholderText(
      '输入关键词，或用 from: has: mailbox: 精确检索'
    ) as HTMLInputElement
    fireEvent.change(input, { target: { value: 'budget' } })
    fireEvent.click(screen.getByRole('button', { name: 'from:' }))
    await waitFor(() => expect(input.value).toBe('budget from:'))
    await waitFor(() => expect(input.selectionStart).toBe('budget from:'.length))
    expect(document.activeElement).toBe(input)
    cleanup()

    contactsMock.enabled = true
    contactsMock.list.mockResolvedValue({
      items: [
        { id: 1, is_self: true, hidden_at: null, primary_email: 'me@example.com' },
        { id: 2, is_self: false, hidden_at: null, primary_email: 'wang@example.com' }
      ],
      total: 2
    })
    _resetSearchTabForTest()
    renderPage()
    fireEvent.click(await screen.findByRole('button', { name: 'from:wang@example.com' }))
    await waitFor(() =>
      expect(
        (
          screen.getByPlaceholderText(
            '输入关键词，或用 from: has: mailbox: 精确检索'
          ) as HTMLInputElement
        ).value
      ).toBe('from:wang@example.com')
    )
  })

  test('点「最近打开」= 激活那个对象标签（搜索标签保留）', () => {
    useTabWorkspace.getState().openTab('email', 7, '周报确认')
    useTabWorkspace.getState().openTab('search', SEARCH_TARGET_ID, '新标签页')
    renderPage()
    fireEvent.click(screen.getByText('周报确认'))
    const state = useTabWorkspace.getState()
    expect(state.active).toBe('email:7')
    expect(state.tabs.some((t) => t.id === SEARCH_TAB_ID)).toBe(true)
  })
})

describe('SearchTabPage — 最近关闭与召回列', () => {
  const input = (): HTMLInputElement =>
    screen.getByPlaceholderText('输入关键词，或用 from: has: mailbox: 精确检索') as HTMLInputElement
  const rowsIn = (section: string): string[] =>
    Array.from(
      screen.queryByRole('region', { name: section })?.querySelectorAll('button') ?? []
    ).map((b) => b.textContent ?? '')

  test('开着的标签占满时，被挤掉的标签仍在最前面的「最近关闭」里，第一条带快捷键', () => {
    const ws = useTabWorkspace.getState()
    for (let i = 1; i <= 9; i++) ws.openTab('matter', i, `事项 ${i}`)
    expect(useTabWorkspace.getState().closedStack).toHaveLength(1)
    renderPage()
    const closed = rowsIn('最近关闭')
    expect(closed).toHaveLength(1)
    expect(closed[0]).toContain('事项 1')
    expect(closed[0]).toMatch(/T/)
    expect(rowsIn('最近打开')).toHaveLength(6)
    const regions = screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))
    expect(regions.indexOf('最近关闭')).toBeLessThan(regions.indexOf('最近打开'))

    // 方向键先到「最近关闭」。
    fireEvent.keyDown(input(), { key: 'ArrowDown' })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(useTabWorkspace.getState().active).toBe('matter:1')
  })

  test('关掉后又打开的不算关闭；快捷键会打开别的东西时不标在第一行', () => {
    const ws = useTabWorkspace.getState()
    ws.openTab('matter', 1, '甲')
    ws.openTab('matter', 2, '乙')
    ws.closeTab('matter:1')
    ws.closeTab('matter:2')
    ws.openTab('matter', 2, '乙')
    renderPage()
    const closed = rowsIn('最近关闭')
    expect(closed).toHaveLength(1)
    expect(closed[0]).toContain('甲')
    expect(closed[0]).not.toMatch(/T/)
  })

  test('没有历史和已保存的搜索时，左列说明这里会出现什么', () => {
    renderPage()
    expect(screen.getByText('搜过的关键词会出现在这里')).toBeTruthy()
    expect(screen.getByText(/常用的查询会留在这里/)).toBeTruthy()
    expect(screen.queryByText('—')).toBeNull()
  })

  test('「保存此搜索」存一次后显示「已保存」，重复保存不产生第二条', () => {
    renderPage()
    expect(screen.queryByRole('button', { name: '保存此搜索' })).toBeNull()
    fireEvent.change(input(), { target: { value: ' 合同 ' } })
    fireEvent.click(screen.getByRole('button', { name: '保存此搜索' }))
    expect(useSearchHistory.getState().saved.map((s) => s.query)).toEqual(['合同'])
    expect(screen.getByText('已保存')).toBeTruthy()
    useSearchHistory.getState().addSaved('合同', '合同')
    expect(useSearchHistory.getState().saved).toHaveLength(1)
  })
})

describe('SearchTabPage — 搜索与结果', () => {
  test('输入走 palette 同款内核（同 limit 契约），命中行可点开成对象标签', async () => {
    useTabWorkspace.getState().openTab('search', SEARCH_TARGET_ID, '新标签页')
    renderPage()
    const input = screen.getByPlaceholderText('输入关键词，或用 from: has: mailbox: 精确检索')
    fireEvent.change(input, { target: { value: 'redis' } })
    // debounce 250ms → useQuery 发一次
    await waitFor(() => expect(mockSearch).toHaveBeenCalled(), { timeout: 2000 })
    expect(mockSearch).toHaveBeenCalledWith({ query: 'redis', limit: 50 })
    // 主题经 highlightTerms 拆成 <mark>redis</mark> + 余下文本节点 —— 按余段匹配。
    const row = await screen.findByText('timeout debug session', { exact: false })
    fireEvent.click(row)
    // 结果打开成对象标签（真 bridge 路径），搜索标签不变身；路由去邮件域
    const state = useTabWorkspace.getState()
    expect(state.tabs.some((t) => t.id === 'email:101')).toBe(true)
    expect(state.tabs.some((t) => t.id === SEARCH_TAB_ID)).toBe(true)
    expect(state.active).toBe('email:101')
    expect(mockNavigate).toHaveBeenCalledWith({ to: '/', search: { view: 'inbox' } })
  })

  test('settled 成功搜索推进「最近搜索」历史（palette 同判据，页内搜索不再是旁观者）', async () => {
    renderPage()
    const input = screen.getByPlaceholderText('输入关键词，或用 from: has: mailbox: 精确检索')
    fireEvent.change(input, { target: { value: 'redis' } })
    await waitFor(() => expect(useSearchHistory.getState().history).toContain('redis'), {
      timeout: 2000
    })
  })

  test('续改1：query 与结果视图会话内保持 —— 卸载重挂（切走再 ⌘T 切回的等价物）不丢', async () => {
    const first = renderPage()
    const input = screen.getByPlaceholderText('输入关键词，或用 from: has: mailbox: 精确检索')
    fireEvent.change(input, { target: { value: 'redis' } })
    await screen.findByText('timeout debug session', { exact: false })
    first.unmount()

    renderPage()
    const restored = screen.getByPlaceholderText(
      '输入关键词，或用 from: has: mailbox: 精确检索'
    ) as HTMLInputElement
    // 输入框回读 store —— 不是空态
    expect(restored.value).toBe('redis')
    // 结果视图由 query 重新导出（新 QueryClient ⇒ 重拉一次也算「回放」，装机上共享缓存直接命中）
    await screen.findByText('timeout debug session', { exact: false })
  })
})

describe('SearchTabPage — 键盘与失败', () => {
  const input = (): HTMLInputElement =>
    screen.getByPlaceholderText('输入关键词，或用 from: has: mailbox: 精确检索') as HTMLInputElement

  test('空输入时方向键依次到「最近打开」和最近搜索，⌘⌫ 删除，回车重新搜索', () => {
    useTabWorkspace.getState().openTab('email', 7, '周报确认')
    useSearchHistory.setState({ history: ['合同', '发票'], saved: [] })
    renderPage()
    // 没有动过方向键时回车不打开任何东西。
    useTabWorkspace.setState({ active: MAIN_SLOT })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(useTabWorkspace.getState().active).toBe(MAIN_SLOT)

    fireEvent.keyDown(input(), { key: 'ArrowDown' })
    fireEvent.keyDown(input(), { key: 'ArrowDown' })
    fireEvent.keyDown(input(), { key: 'Backspace', metaKey: true })
    expect(useSearchHistory.getState().history).toEqual(['发票'])
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(input().value).toBe('发票')
  })

  test('输入框里有字时 ⌘⌫ 仍是删字，不删记录', () => {
    useSearchHistory.setState({ history: ['合同'], saved: [] })
    renderPage()
    fireEvent.change(input(), { target: { value: 'a' } })
    fireEvent.keyDown(input(), { key: 'ArrowDown' })
    fireEvent.keyDown(input(), { key: 'Backspace', metaKey: true })
    expect(useSearchHistory.getState().history).toEqual(['合同'])
  })

  test('最近搜索、最近打开的行是按钮', () => {
    useTabWorkspace.getState().openTab('email', 7, '周报确认')
    useSearchHistory.setState({ history: ['合同'], saved: [] })
    renderPage()
    expect(screen.getByRole('button', { name: '合同' })).toBeTruthy()
    expect(screen.getByRole('button', { name: /周报确认/ })).toBeTruthy()
  })

  const settle = (query: string): Promise<unknown> =>
    waitFor(() => expect(mockSearch).toHaveBeenCalledWith({ query, limit: 50 }), { timeout: 2000 })

  test('输入法选词时的回车不打开结果', async () => {
    renderPage()
    fireEvent.change(input(), { target: { value: 'redis' } })
    await screen.findByText('timeout debug session', { exact: false }, { timeout: 2000 })
    fireEvent.keyDown(input(), { key: 'Enter', isComposing: true })
    expect(mockNavigate).not.toHaveBeenCalled()
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(mockNavigate).toHaveBeenCalledTimes(1)
  })

  test('结果还没更新就回车：等当前查询的第一条，不打开上一次的', async () => {
    renderPage()
    fireEvent.change(input(), { target: { value: 'redis' } })
    await screen.findByText('timeout debug session', { exact: false }, { timeout: 2000 })
    const next = { ...SAMPLE_RESULT, items: [{ ...SAMPLE_RESULT.items[0], internal_id: 202 }] }
    mockSearch.mockResolvedValue(next)
    fireEvent.change(input(), { target: { value: 'kafka' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(mockNavigate).not.toHaveBeenCalled()
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledTimes(1), { timeout: 2000 })
    expect(useTabWorkspace.getState().active).toBe('email:202')
  })

  test.each([
    ['改了输入', () => fireEvent.change(input(), { target: { value: 'kafka2' } })],
    ['离开输入框', () => fireEvent.blur(input())]
  ])('等结果期间%s：那次回车作废', async (_name, interrupt) => {
    renderPage()
    fireEvent.change(input(), { target: { value: 'kafka' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    interrupt()
    await settle(input().value)
    await screen.findAllByText('timeout debug session', { exact: false }, { timeout: 2000 })
    expect(mockNavigate).not.toHaveBeenCalled()
  })

  test('清空输入后马上回车不打开上一次的结果', async () => {
    renderPage()
    fireEvent.change(input(), { target: { value: 'redis' } })
    await screen.findByText('timeout debug session', { exact: false }, { timeout: 2000 })
    fireEvent.change(input(), { target: { value: '' } })
    fireEvent.keyDown(input(), { key: 'Enter' })
    expect(mockNavigate).not.toHaveBeenCalled()
  })

  test('邮件搜索失败显示「搜索出错了」，重新搜索后恢复', async () => {
    mockSearch.mockRejectedValue(new Error('E_BACKEND_DOWN'))
    renderPage()
    fireEvent.change(input(), { target: { value: 'redis' } })
    const retry = await screen.findByText('重新搜索', {}, { timeout: 2000 })
    expect(screen.queryByText('未找到匹配的邮件')).toBeNull()
    mockSearch.mockResolvedValue(SAMPLE_RESULT)
    fireEvent.click(retry)
    await screen.findByText('timeout debug session', { exact: false })
  })
})
