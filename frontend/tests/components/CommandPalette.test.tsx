// @vitest-environment happy-dom
//
// ⌘K 面板：容器（打开、关闭、搬到标签页）和命令模式。结果部分见 search/SearchSurface.test。

import { StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { SearchParams } from '../../src/shared/api/search'
import { mail, respond, type FakeData } from '../helpers/searchFixtures'

const h = vi.hoisted(() => ({
  search: vi.fn(),
  navigate: vi.fn(),
  listMailboxes: vi.fn(),
  listChats: vi.fn(),
  flag: vi.fn(),
  llmRun: vi.fn(),
  openSearchTab: vi.fn(),
  matters: true
}))

vi.mock('@shared/api/search', () => ({
  getSearchApi: () => ({
    search: h.search,
    similar: async () => ({ available: true, items: [] })
  })
}))
vi.mock('@shared/hooks/useMailApi', () => {
  const api = {
    email: {
      listMailboxes: h.listMailboxes,
      get: async () => null,
      body: async () => ({ content: '正文', format: 'markdown' }),
      flag: h.flag
    },
    attachment: { list: async () => [] },
    chat: { listAllSessions: h.listChats },
    llm: { run: h.llmRun },
    settings: { get: async () => ({}) }
  }
  return { useMailApi: () => api }
})
vi.mock('@shared/components/matters/hooks', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useMattersEnabled: () => h.matters
}))
vi.mock('@shared/state/tab-workspace-bridge', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openSearchTab: h.openSearchTab
}))
vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigate: () => h.navigate,
  useRouter: () => ({ history: { push: vi.fn() } })
}))

import i18n from '../../src/shared/i18n'
import { CommandPalette } from '../../src/shared/components/command/CommandPalette'
import { useGlobalPaletteCommands } from '../../src/shared/components/command/paletteCommands'
import {
  resetMatterWorkspace,
  useMatterWorkspace
} from '../../src/shared/components/matters/matterWorkspaceStore'
import { searchSettingsItems } from '../../src/shared/components/settings/settingsSearchIndex'
import {
  useVisibleSettingsPages,
  type VisibleSettingsPages
} from '../../src/shared/components/settings/useSettingsPages'
import { qk } from '../../src/shared/lib/queryKeys'
import { navPaletteEntries, navPaletteLabel } from '../../src/shared/navigation/registry'
import { useVisibleNavEntries } from '../../src/shared/navigation/useNavGates'
import {
  isPaletteCommandAvailable,
  useCommandContext
} from '../../src/shared/state/command-context'
import { useCommandPalette } from '../../src/shared/state/command-palette'
import { useMailbox } from '../../src/shared/state/mailbox'
import { closeNewEvent, useNewEventStore } from '../../src/shared/state/new-event'
import { useSearchHistory } from '../../src/shared/state/search-history'
import { usePaletteSearch, useTabSearch } from '../../src/shared/state/search-session'
import { useToastStore } from '../../src/shared/state/toast'

await i18n.changeLanguage('zh-CN')
const t = i18n.t.bind(i18n)

let data: FakeData
let client: QueryClient
const isOpen = (): boolean => useCommandPalette.getState().open
const open = (): void => act(() => useCommandPalette.getState().setOpen(true))
const input = (): HTMLInputElement => screen.getByRole('combobox')
const type = (value: string): void => {
  fireEvent.change(input(), { target: { value } })
}
const press = (key: string, init: object = {}): void => {
  fireEvent.keyDown(input(), { key, ...init })
}
const list = (): HTMLElement => document.getElementById(input().getAttribute('aria-controls')!)!
const labels = (): string[] =>
  within(list())
    .queryAllByRole('option')
    .map((row) => row.querySelector('.t')?.textContent ?? '')
const active = (): string | null | undefined =>
  document.getElementById(input().getAttribute('aria-activedescendant') ?? '-')?.querySelector('.t')
    ?.textContent

function mount(extra?: React.ReactNode): void {
  render(
    <QueryClientProvider client={client}>
      <CommandPalette />
      {extra}
    </QueryClientProvider>
  )
}

/** 搜一次，再进命令模式。 */
async function searchThenCommand(text: string): Promise<void> {
  mount()
  open()
  type('预算')
  await waitFor(() => expect(labels()).toHaveLength(data.items.length))
  type(`/${text}`)
}

beforeEach(() => {
  vi.clearAllMocks()
  h.matters = true
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  data = {
    items: [
      mail(1, '预算表 第三版', '2026-12-18T10:00:00Z'),
      mail(2, '预算表 初稿', '2026-12-02T10:00:00Z')
    ]
  }
  h.search.mockImplementation(
    async (params: SearchParams, page: { offset: number; limit: number }) =>
      respond(data, params, page)
  )
  h.listMailboxes.mockResolvedValue([
    { mailbox: '收件箱', total: 100, unread: 5, flagged: 2, failed: 0 },
    { mailbox: '发件箱', total: 50, unread: 0, flagged: 0, failed: 0 },
    { mailbox: '项目归档', total: 9, unread: 0, flagged: 0, failed: 0 }
  ])
  h.listChats.mockResolvedValue([])
  h.flag.mockResolvedValue(undefined)
  h.llmRun.mockResolvedValue({})
  usePaletteSearch.setState({ query: '', lastSearch: '', view: 'all', ai: { status: 'idle' } })
  useSearchHistory.setState({ history: [], saved: [] })
  useCommandContext.setState({ registrations: [] })
  useToastStore.setState({ items: [] })
  act(() => useCommandPalette.getState().setOpen(false))
})
afterEach(() => {
  cleanup()
  act(() => useCommandPalette.getState().setOpen(false))
})

describe('打开和关闭', () => {
  test('打开后立刻能打字：动画把面板设成不可见时，输入框也已经有焦点（U9）', () => {
    render(
      <StrictMode>
        <QueryClientProvider client={client}>
          <CommandPalette />
        </QueryClientProvider>
      </StrictMode>
    )
    expect(screen.queryByRole('dialog')).toBeNull()
    open()
    expect(document.activeElement).toBe(input())
    // visibility 会继承，输入框自己是 visible，入场动画期间仍可聚焦。
    expect(input().className).toMatch(/\bvisible\b/)
    type('预')
    expect(input().value).toBe('预')
  })

  test('点遮罩关闭；再打开时带出上次的搜索并全选', async () => {
    mount()
    open()
    type('预算')
    await waitFor(() => expect(labels()).toHaveLength(2))
    fireEvent.click(document.querySelector('.sx-veil')!)
    expect(isOpen()).toBe(false)
    open()
    expect(input().value).toBe('预算')
    expect([input().selectionStart, input().selectionEnd]).toEqual([0, 2])
  })

  test('执行命令后先关面板，再打开是空的', async () => {
    const run = vi.fn(() => expect(isOpen()).toBe(false))
    useCommandContext.setState({
      registrations: [
        {
          key: 'x',
          level: 'page',
          title: '当前页面',
          commands: [{ id: 'a', label: '甲命令', run }]
        }
      ]
    })
    mount()
    open()
    type('/甲命')
    press('Enter')
    expect(run).toHaveBeenCalledTimes(1)
    open()
    expect(input().value).toBe('')
  })

  test('「在标签页中打开」把输入和类型搬过去', async () => {
    mount()
    open()
    type('预算')
    await waitFor(() => expect(labels()).toHaveLength(2))
    press('Tab')
    fireEvent.click(screen.getByRole('button', { name: '在标签页中打开' }))
    expect(h.openSearchTab).toHaveBeenCalledTimes(1)
    expect(isOpen()).toBe(false)
    expect(useTabSearch.getState()).toMatchObject({ query: '预算', view: 'mail' })
    expect(useSearchHistory.getState().history).toEqual(['预算'])
  })
})

describe('刚打开时（U10）', () => {
  test('只显示命令用法和三个例子，不列导航和邮箱；点例子就进命令模式', async () => {
    mount()
    open()
    const help = screen.getByRole('region', { name: '命令' })
    expect(help.textContent).toContain('查看全部命令')
    const examples = within(help).getAllByRole('button')
    expect(examples).toHaveLength(3)
    expect(labels()).toEqual([])
    const name = examples[0].textContent!.slice(1)
    fireEvent.click(examples[0])
    expect(input().value).toBe(`/${name}`)
    expect(labels()).toContain(name)
  })

  test('例子先取当前对象的命令', () => {
    useCommandContext.setState({
      registrations: [
        {
          key: 'mail',
          level: 'object',
          title: '这封邮件',
          commands: [{ id: 'reply', label: '回复这封邮件', run: vi.fn() }]
        }
      ]
    })
    mount()
    open()
    const help = screen.getByRole('region', { name: '命令' })
    expect(within(help).getAllByRole('button')[0].textContent).toBe('/回复这封邮件')
  })

  test('最近搜索：点一下再搜，⌘⌫ 删掉', () => {
    useSearchHistory.setState({ history: ['预算', '合同'] })
    mount()
    open()
    const chip = screen.getByRole('button', { name: '合同' })
    fireEvent.keyDown(chip, { key: 'Backspace', metaKey: true })
    expect(useSearchHistory.getState().history).toEqual(['预算'])
    fireEvent.click(screen.getByRole('button', { name: '预算' }))
    expect(input().value).toBe('预算')
  })
})

describe('命令模式', () => {
  test('三种斜杠写法等价，且不拿去搜索', async () => {
    mount()
    open()
    type('/')
    const all = labels()
    expect(all.length).toBeGreaterThan(20)
    for (const slash of ['／', '、']) {
      type(slash)
      expect(labels()).toEqual(all)
    }
    type('/没有这样的命令')
    expect(screen.getByText('没有这个命令')).toBeTruthy()
    await new Promise((r) => setTimeout(r, 300))
    expect(h.search).not.toHaveBeenCalled()
  })

  test('现有命令一条不少：全局、页面和对象登记的、导航、邮箱、设置项、对话、已保存的搜索', async () => {
    h.listChats.mockResolvedValue([
      { id: 's1', title: '季度复盘讨论', last_message_at: '2026-12-01T00:00:00Z' }
    ])
    useSearchHistory.setState({
      history: ['旧搜索'],
      saved: [{ id: 'sv', name: '每周合同', query: '合同 本周', createdAt: 1 } as never]
    })
    useCommandContext.setState({
      registrations: [
        {
          key: 'o',
          level: 'object',
          title: '这封邮件',
          commands: [
            { id: 'a', label: '对象命令', run: vi.fn() },
            { id: 'off', label: '做不了的命令', enabled: false, run: vi.fn() }
          ]
        },
        {
          key: 'p',
          level: 'page',
          title: '收件箱',
          commands: [{ id: 'b', label: '页面命令', run: vi.fn() }]
        }
      ]
    })
    const seen: { global: string[]; nav: string[] } = { global: [], nav: [] }
    let settingsPages: VisibleSettingsPages = new Set()
    function Probe(): null {
      settingsPages = useVisibleSettingsPages()
      const commands = useGlobalPaletteCommands()
      const entries = useVisibleNavEntries()
      seen.global = commands.filter(isPaletteCommandAvailable).map((c) => c.label)
      seen.nav = navPaletteEntries(entries).map((entry) => navPaletteLabel(entry, t))
      return null
    }
    mount(<Probe />)
    open()
    type('/')
    await waitFor(() => expect(labels()).toContain('收件箱'))
    await waitFor(() =>
      expect(seen.global.some((label) => label.includes('季度复盘讨论'))).toBe(true)
    )
    const settings = searchSettingsItems('', settingsPages, t).map((entry) => t(entry.titleKey))
    expect(settings.length).toBeGreaterThan(5)
    expect(seen.global.length).toBeGreaterThan(5)
    expect(seen.nav.length).toBeGreaterThan(5)
    const shown = new Set(labels())
    const expected = [
      '对象命令',
      '页面命令',
      '每周合同',
      '清空最近搜索',
      ...seen.global,
      ...seen.nav,
      ...settings
    ]
    expect(expected.filter((label) => !shown.has(label))).toEqual([])
    expect(shown.has('做不了的命令')).toBe(false)
    // 对象的命令在前，页面的在后，然后才是通用的。
    expect(labels().slice(0, 2)).toEqual(['对象命令', '页面命令'])
    // 逐条输入名字也都能筛出来。
    for (const label of ['对象命令', '每周合同', seen.global[0], seen.nav[0], settings[0]]) {
      type(`/${label}`)
      expect(labels()).toContain(label)
    }
  })

  test('跳到邮箱、打开设置项', async () => {
    mount()
    open()
    type('/发件箱')
    await waitFor(() => expect(labels()).toContain('发件箱'))
    fireEvent.click(within(list()).getByText('发件箱'))
    expect(useMailbox.getState().active).toBe('发件箱')
    expect(h.navigate).toHaveBeenCalledWith({ to: '/' })
    expect(isOpen()).toBe(false)

    open()
    type('/')
    // 自建文件夹从侧栏进，不列在命令里。
    expect(labels()).not.toContain('项目归档')
  })

  test('已保存的搜索：回车重新搜索，面板不关；⌘⌫ 删除', async () => {
    useSearchHistory.setState({
      history: [],
      saved: [{ id: 'sv', name: '每周合同', query: '合同 本周', createdAt: 1 } as never]
    })
    mount()
    open()
    type('/每周合同')
    press('Enter')
    expect(isOpen()).toBe(true)
    expect(input().value).toBe('合同 本周')
    type('/每周合同')
    press('Backspace', { metaKey: true })
    expect(useSearchHistory.getState().saved).toEqual([])
  })

  test('「新建日程 明天 15:00 评审」打开填好的表单', () => {
    mount()
    open()
    type('/新建日程 明天 15:00 评审')
    const tomorrow = new Date()
    tomorrow.setDate(tomorrow.getDate() + 1)
    expect(active()).toBe(
      `新建日程「评审」 · ${tomorrow.getMonth() + 1}/${tomorrow.getDate()} 15:00`
    )
    press('Enter')
    expect(useNewEventStore.getState().request?.summary).toBe('评审')
    act(() => closeNewEvent())
  })

  test('「新建事项」打开新建表单；事项没开时不列', () => {
    resetMatterWorkspace()
    mount()
    open()
    type('/新建事项')
    expect(active()).toBe('新建事项')
    press('Enter')
    expect(useMatterWorkspace.getState().dialog).toBe('create')
    expect(h.navigate).toHaveBeenCalledWith(expect.objectContaining({ to: '/matters' }))
    cleanup()
    resetMatterWorkspace()
    h.matters = false
    mount()
    open()
    type('/新建事项')
    expect(labels()).not.toContain('新建事项')
  })
})

describe('普通搜索时的命令', () => {
  test('只带出一条名字以输入开头的打开类命令；会改动东西的命令不带出', async () => {
    useCommandContext.setState({
      registrations: [
        {
          key: 'p',
          level: 'page',
          title: '收件箱',
          commands: [{ id: 'a', label: '归档全部', run: vi.fn() }]
        }
      ]
    })
    mount()
    open()
    type('写邮')
    await waitFor(() => expect(labels()).toEqual(['写邮件', '预算表 第三版', '预算表 初稿']))
    type('邮件')
    await waitFor(() => expect(labels()).toEqual(['预算表 第三版', '预算表 初稿']))
    type('归档')
    await waitFor(() => expect(labels()).toEqual(['预算表 第三版', '预算表 初稿']))
    type('/归档')
    await waitFor(() => expect(labels()).toContain('归档全部'))
  })
})

describe('对上次搜索的结果批量操作', () => {
  const ROWS_KEY = [...qk.emails.all(), 'list']
  const cached = [
    { internal_id: 1, is_read: false },
    { internal_id: 2, is_read: true },
    { internal_id: 999, is_read: false }
  ]
  const toastTitled = (
    title: string
  ): ReturnType<typeof useToastStore.getState>['items'][number] => {
    const item = useToastStore.getState().items.find((one) => one.title === title)
    expect(item, title).toBeTruthy()
    return item!
  }

  test('全部标为已读：立即关面板并改列表，撤销只还原原本未读的', async () => {
    client.setQueryData(ROWS_KEY, cached)
    await searchThenCommand('标为已读')
    expect(screen.getByText('上次搜索：预算')).toBeTruthy()
    expect(list().textContent).toContain('2 封邮件')
    press('Enter')
    expect(isOpen()).toBe(false)
    await waitFor(() =>
      expect(h.flag).toHaveBeenCalledWith(null, {
        ids: [1, 2],
        isRead: true,
        allowConcurrent: true
      })
    )
    expect(client.getQueryData(ROWS_KEY)).toEqual([
      { internal_id: 1, is_read: true },
      { internal_id: 2, is_read: true },
      { internal_id: 999, is_read: false }
    ])
    const toast = await waitFor(() => toastTitled('已将 2 封标为已读'))
    act(() => useToastStore.getState().runAction(toast.id))
    await waitFor(() =>
      expect(h.flag).toHaveBeenLastCalledWith(null, {
        ids: [1],
        isRead: false,
        allowConcurrent: true
      })
    )
    expect(client.getQueryData(ROWS_KEY)).toEqual(cached)
  })

  test('全部标为已读部分失败只报成功的封数；整体失败时列表恢复原状', async () => {
    client.setQueryData(ROWS_KEY, cached)
    h.flag.mockResolvedValueOnce({ updated_ids: [1], not_found: [2] })
    await searchThenCommand('标为已读')
    press('Enter')
    await waitFor(() => expect(toastTitled('已将 1 封标为已读').detail).toBe('有 1 封没处理成功'))
    cleanup()

    client.setQueryData(ROWS_KEY, cached)
    h.flag.mockRejectedValueOnce(new Error('boom'))
    await searchThenCommand('标为已读')
    press('Enter')
    await waitFor(() => toastTitled('操作没成功，已恢复原状'))
    expect(client.getQueryData(ROWS_KEY)).toEqual(cached)
  })

  test('会话里的其他邮件也算在内', async () => {
    const thread = [1, 7].map((id) => ({
      internal_id: id,
      who: '王小明',
      date: '2026-12-18T10:00:00Z',
      snippet: []
    }))
    data = { items: [mail(1, '预算表', '2026-12-18T10:00:00Z', { thread, thread_count: 2 })] }
    await searchThenCommand('标为已读')
    press('Enter')
    await waitFor(() => expect(h.flag.mock.calls[0][1].ids).toEqual([1, 7]))
  })

  test('重新分析部分失败：只说几封没成功，「重试这 1 封」只重跑失败的那封', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    h.llmRun.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('E_UPSTREAM 502'))
    await searchThenCommand('重新分析')
    press('Enter')
    expect(isOpen()).toBe(false)
    const toast = await waitFor(() => toastTitled('有 1 封没处理成功'))
    expect(h.llmRun.mock.calls).toEqual([
      [1, { force: true }],
      [2, { force: true }]
    ])
    expect(toast.action?.label).toBe('重试这 1 封')
    expect(JSON.stringify(toast)).not.toContain('E_UPSTREAM')
    h.llmRun.mockClear().mockResolvedValue({})
    act(() => useToastStore.getState().runAction(toast.id))
    await waitFor(() => toastTitled('已重新分析 1 封'))
    expect(h.llmRun.mock.calls).toEqual([[2, { force: true }]])
    consoleError.mockRestore()
  })

  test('重新分析最多同时跑 4 封；点「停止」后没开始的不再发出', async () => {
    const pending: Array<() => void> = []
    h.llmRun.mockImplementation(() => new Promise<void>((resolve) => pending.push(() => resolve())))
    data = {
      items: Array.from({ length: 6 }, (_, i) => mail(201 + i, `预算 ${i}`, '2026-12-18T10:00:00Z'))
    }
    await searchThenCommand('重新分析')
    press('Enter')
    await waitFor(() => expect(h.llmRun).toHaveBeenCalledTimes(4))
    const progress = useToastStore.getState().items.find((one) => one.progress !== undefined)!
    expect(progress.action?.label).toBe('停止')
    act(() => useToastStore.getState().runAction(progress.id))
    await act(async () => {
      for (const resolve of pending) resolve()
    })
    await waitFor(() => toastTitled('已停止，重新分析了 4 封，还有 2 封没开始'))
    expect(h.llmRun).toHaveBeenCalledTimes(4)
  })

  test('保存搜索：存下上次的词，不关面板', async () => {
    await searchThenCommand('保存')
    fireEvent.click(within(list()).getByText(t('palette.saved.save')))
    expect(useSearchHistory.getState().saved.map((one) => one.query)).toEqual(['预算'])
    expect(isOpen()).toBe(true)
    expect(input().value).toBe('预算')
  })
})
