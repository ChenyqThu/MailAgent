// @vitest-environment happy-dom
//
// 统一搜索的结果部分：行序、月份跳转、四种状态、条件标签、键盘。命令见 searchCommands.test。

import { afterEach, beforeEach, describe, expect, test, vi, type Mock } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { SearchParams } from '../../../src/shared/api/search'
import type { SearchItem, SearchSimilarResponse } from '../../../src/shared/api/types/search'
import { mail, manyMails, respond, teams, type FakeData } from '../../helpers/searchFixtures'

const h = vi.hoisted(() => ({
  search: vi.fn(),
  similar: vi.fn(),
  navigate: vi.fn(),
  setActive: vi.fn(),
  runAi: vi.fn(),
  emailBody: vi.fn(),
  openTeams: vi.fn()
}))

vi.mock('@shared/api/search', () => ({
  getSearchApi: () => ({ search: h.search, similar: h.similar })
}))
vi.mock('@shared/hooks/useMailApi', () => {
  const api = {
    email: {
      listMailboxes: async () => [],
      get: async () => null,
      body: h.emailBody
    },
    attachment: { list: async () => [] },
    chat: { listAllSessions: async () => [] },
    settings: { get: async () => ({}) }
  }
  return { useMailApi: () => api }
})
vi.mock('@shared/assistant/searchAgentClient', () => ({
  runGatewaySearchAgent: (_api: unknown, input: unknown) => h.runAi(input)
}))
vi.mock('@shared/components/teams/hooks', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTeamsEnabled: () => true
}))
vi.mock('@tanstack/react-router', async (importOriginal) => {
  const router = { history: { push: vi.fn() } }
  return {
    ...(await importOriginal<object>()),
    useNavigate: () => h.navigate,
    useRouter: () => router
  }
})

import i18n from '../../../src/shared/i18n'
import { SearchSurface } from '../../../src/shared/components/search/SearchSurface'
import { SearchTabPage } from '../../../src/shared/components/search/SearchTabPage'
import { PAGE_SIZE } from '../../../src/shared/components/search/useUnifiedSearch'
import { useActiveEmail } from '../../../src/shared/state/active-email'
import { useSearchHistory } from '../../../src/shared/state/search-history'
import { useTabSearch } from '../../../src/shared/state/search-session'

await i18n.changeLanguage('zh-CN')

let data: FakeData
let close: Mock<() => void>

const input = (): HTMLInputElement => screen.getByRole('combobox')
const type = (value: string): void => {
  fireEvent.change(input(), { target: { value } })
}
/** 输入法选词：每一步输入框里是还没确认的文字。 */
const compose = (...steps: string[]): void => {
  fireEvent.compositionStart(input())
  for (const value of steps) {
    fireEvent.input(input(), { target: { value }, isComposing: true })
  }
}
const pause = (ms: number): Promise<void> =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)))
const searched = (): string[] => h.search.mock.calls.map(([params]) => params.q)
const press = (key: string, init: object = {}): void => {
  fireEvent.keyDown(input(), { key, ...init })
}
const mainList = (): HTMLElement => document.getElementById(input().getAttribute('aria-controls')!)!
const rows = (): HTMLElement[] =>
  within(mainList())
    .queryAllByRole('option')
    .filter((row) => row.getAttribute('aria-busy') !== 'true')
const titles = (): string[] =>
  rows().map((row) => row.querySelector('.t, .text-aux')?.textContent ?? '')
const active = (): HTMLElement | null =>
  document.getElementById(input().getAttribute('aria-activedescendant') ?? '-')

function mount(
  node = <SearchSurface session={useTabSearch} onRun={vi.fn()} onClose={close} />
): void {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>)
}

/** 手动控制返回时机的请求。 */
function deferred<T>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

beforeEach(() => {
  vi.clearAllMocks()
  close = vi.fn<() => void>()
  data = {
    items: [
      mail(1, '预算表 第三版', '2026-12-18T10:00:00Z'),
      teams(2, '预算表发你了', '2026-12-10T10:00:00Z'),
      mail(3, '预算表 初稿', '2026-11-02T10:00:00Z')
    ]
  }
  h.search.mockImplementation(
    async (params: SearchParams, page: { offset: number; limit: number }) =>
      respond(data, params, page)
  )
  h.similar.mockResolvedValue({ available: true, items: [] })
  h.emailBody.mockResolvedValue({ content: '正文', format: 'markdown' })
  h.runAi.mockResolvedValue({ ok: true, hits: [], summary: '结论' })
  useTabSearch.setState({ query: '', lastSearch: '', view: 'all', ai: { status: 'idle' } })
  useSearchHistory.setState({ history: [], saved: [] })
  useActiveEmail.setState({ activeInternalId: null })
})
afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

describe('行序（U1）', () => {
  test('晚到的「意思相近」不改主列表，回车打开看到的第一行', async () => {
    const late = deferred<SearchSimilarResponse>()
    h.similar.mockReturnValue(late.promise)
    mount()
    type('预算表')
    await waitFor(() => expect(rows()).toHaveLength(3))
    const before = titles()
    const first = active()?.textContent

    await act(async () => {
      late.resolve({ available: true, items: [mail(9, '费用明细', '2026-10-01T10:00:00Z')] })
    })
    await screen.findByText('费用明细')
    expect(titles()).toEqual(before)
    expect(active()?.textContent).toBe(first)

    press('Enter')
    await waitFor(() => expect(useActiveEmail.getState().activeInternalId).toBe(1))
  })

  test('新的一页到了，已有的行原样不动', async () => {
    data = { items: manyMails(3, 60) }
    mount()
    type('周报')
    await waitFor(() => expect(rows().length).toBeGreaterThan(20))
    const before = titles().slice(0, 20)
    const month = screen.getByRole('button', { name: /跳到10月/ })
    fireEvent.click(month)
    await waitFor(() => expect(h.search.mock.calls.some(([, p]) => p.offset > 0)).toBe(true))
    act(() => {
      const list = mainList().parentElement!
      list.scrollTop = 0
      fireEvent.scroll(list)
    })
    expect(titles().slice(0, 20)).toEqual(before)
  })
})

describe('上万条（U3、U4）', () => {
  test('点最早一个月：不经过中间页，只加载那一页和前后相邻的页，右侧选中那个月的第一行', async () => {
    data = { items: manyMails(30, 400) } // 12000 条
    mount()
    type('周报')
    await waitFor(() => expect(rows().length).toBeGreaterThan(10))
    // 页面里只有看得见的行。
    expect(within(mainList()).getAllByRole('option').length).toBeLessThan(80)

    const start = performance.now()
    fireEvent.click(screen.getByRole('button', { name: /跳到2024年7月/ }))
    // 跳转当场完成：目标月份的行先占位，不等请求。
    expect(
      within(mainList())
        .getAllByRole('option')
        .some((o) => o.id === active()?.id)
    ).toBe(true)
    expect(performance.now() - start).toBeLessThan(200)

    await waitFor(() => expect(active()?.textContent).toContain('周报 11601'))
    const offsets = h.search.mock.calls.map(([, p]) => p.offset)
    expect(offsets.filter((o) => o > 0 && o < 11_600 - 2 * PAGE_SIZE)).toEqual([])
    expect(h.search.mock.calls.at(-1)?.[1].snapshot).toBe('s1')
  })

  test('超过 36 个月时刻度按季度', async () => {
    data = { items: manyMails(40, 3) }
    mount()
    type('周报')
    await screen.findByRole('navigation', { name: '按季度跳转' })
    expect(screen.getByRole('button', { name: /跳到2026年第 4 季度，9 条/ })).toBeTruthy()
  })

  test('快照变了：新的一页顶替主结果，旧快照的行不再显示', async () => {
    data = { items: manyMails(10, 100) }
    mount()
    type('周报')
    await waitFor(() => expect(rows().length).toBeGreaterThan(10))
    data = { items: manyMails(10, 100).slice(1), snapshot: 's2' }
    fireEvent.click(screen.getByRole('button', { name: /跳到8月/ }))
    await waitFor(() => {
      const last = h.search.mock.calls.at(-1)!
      expect(titles()).toContain('周报 402')
      expect(last[1].snapshot).toBe('s2')
    })
  })

  test('一页没加载出来：说明并能重试，其他行不受影响', async () => {
    data = { items: manyMails(10, 100) }
    mount()
    type('周报')
    await waitFor(() => expect(rows().length).toBeGreaterThan(10))
    let broken = true
    h.search.mockImplementation(async (params: SearchParams, page) => {
      if (page.offset === 900 && broken) {
        broken = false
        throw new Error('boom')
      }
      return respond(data, params, page)
    })
    fireEvent.click(screen.getByRole('button', { name: /跳到3月/ }))
    const retry = (await screen.findAllByText('这几条没加载出来，点这里重试'))[0]
    fireEvent.click(retry)
    await waitFor(() => expect(active()?.textContent).toContain('周报 901'))
  })
})

describe('只重画变了的行', () => {
  /** 行每画一次就读一次 who_hit，别处不读；who 只有行和预览会读。 */
  function watched(count: number): { drawn: number[]; read: number[] } {
    const drawn: number[] = []
    const read: number[] = []
    const items = manyMails(1, count).map((item) => {
      const id = item.ref.internal_id
      const { who } = item
      return Object.defineProperties(item, {
        who_hit: { enumerable: true, get: () => (drawn.push(id), false) },
        who: { enumerable: true, get: () => (read.push(id), who) }
      })
    })
    data = { items }
    return { drawn, read }
  }

  test('方向键和点击只重画旧选中行和新选中行', async () => {
    const { drawn } = watched(20)
    mount()
    type('周报')
    await waitFor(() => expect(rows()).toHaveLength(20))
    await waitFor(() => expect(h.emailBody).toHaveBeenCalled())
    drawn.length = 0
    press('ArrowDown')
    expect(active()?.textContent).toContain('周报 2')
    expect([...drawn].sort()).toEqual([1, 2])

    await pause(200)
    drawn.length = 0
    fireEvent.click(rows()[4])
    expect([...drawn].sort()).toEqual([2, 5])
  })

  test('滚动时只画新露出来的行，已有的行和预览不动', async () => {
    const { drawn, read } = watched(50)
    mount()
    type('周报')
    await waitFor(() => expect(rows().length).toBeGreaterThan(20))
    await waitFor(() => expect(h.emailBody).toHaveBeenCalled())
    await pause(50)
    const shown = rows().length
    drawn.length = 0
    read.length = 0
    const list = mainList().parentElement!
    list.scrollTop = 200
    fireEvent.scroll(list)
    expect(rows().length).toBeGreaterThan(shown)
    expect(Math.min(...drawn)).toBe(shown + 1)
    expect(Math.min(...read)).toBe(shown + 1)
  })
})

describe('四种状态（U7）', () => {
  test('仍在搜索、没有结果、失败、部分失败，文案各不相同', async () => {
    const pending = deferred<ReturnType<typeof respond>>()
    h.search.mockReturnValueOnce(pending.promise)
    mount()
    type('甲')
    expect(await screen.findByText('正在搜索')).toBeTruthy()
    const [params, page] = await waitFor(() => {
      expect(h.search).toHaveBeenCalled()
      return h.search.mock.calls[0]
    })
    await act(async () => pending.resolve(respond({ items: [] }, params, page)))
    expect(await screen.findByText('没有找到，换个说法试试')).toBeTruthy()

    h.search.mockRejectedValueOnce(new Error('boom'))
    type('乙')
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('搜索没有完成，这不代表没有结果')
    expect(screen.queryByText('没有找到，换个说法试试')).toBeNull()
    fireEvent.click(within(alert).getByRole('button', { name: '重新加载' }))
    await waitFor(() => expect(rows()).toHaveLength(3))

    data = { ...data, over: { failed: ['teams'] } }
    type('丙')
    expect((await screen.findByRole('alert')).textContent).toContain('Teams没搜成功')
    expect(rows()).toHaveLength(3)
  })

  test('没有命中，意思相近的又没查成：不说成没有找到', async () => {
    data = { items: [] }
    h.similar.mockRejectedValue(new Error('boom'))
    mount()
    type('花了多少钱')
    expect((await screen.findByRole('alert')).textContent).toContain('意思相近的也没查成')
    expect(screen.queryByText('没有找到，换个说法试试')).toBeNull()
  })

  test('没有包含搜索词的内容时，列出意思相近的，并给出问 AI', async () => {
    data = { items: [] }
    h.similar.mockResolvedValue({
      available: true,
      items: [mail(9, '费用明细', '2026-10-01T10:00:00Z')]
    })
    mount()
    type('花了多少钱')
    await waitFor(() => expect(titles()).toEqual(['费用明细']))
    expect(screen.getByText('没有包含这些词的内容，以下意思相近')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /让 AI 读邮件回答这个问题/ }))
    expect(await screen.findByText('结论')).toBeTruthy()
  })
})

describe('输入', () => {
  test('防抖后只发一次；换了输入取消旧请求；清空立刻回到初始页', async () => {
    mount()
    type('预')
    type('预算')
    type('预算表')
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(h.search).toHaveBeenCalledTimes(1)
    expect(h.search.mock.calls[0][0]).toMatchObject({
      q: '预算表',
      kind: 'all',
      includeWeak: false
    })

    const slow = deferred<never>()
    h.search.mockReturnValueOnce(slow.promise)
    type('旧的')
    await waitFor(() => expect(h.search).toHaveBeenCalledTimes(2))
    const signal = h.search.mock.calls[1][2] as AbortSignal
    // 新结果到之前，旧结果留在原地。
    expect(rows()).toHaveLength(3)
    type('新的')
    await waitFor(() => expect(signal.aborted).toBe(true))

    type('')
    expect(screen.getByRole('region', { name: '命令' })).toBeTruthy()
    expect(rows()).toHaveLength(0)
  })

  test('条件标签写成实际日期，移除后从输入里删掉那一处', async () => {
    data = {
      ...data,
      over: {
        query: {
          terms: ['预算表'],
          conditions: [{ raw: '上周', field: 'date', since: '2026-12-14', until: '2026-12-20' }],
          sort: 'default',
          warnings: []
        }
      }
    }
    mount()
    type('预算表 上周')
    const chip = await screen.findByRole('button', { name: /移除条件：上周，12月14日至20日/ })
    fireEvent.click(chip)
    expect(input().value).toBe('预算表')
  })

  test('排除条件和「或者」按原文显示，移除后剩下的仍是合法查询', async () => {
    data = {
      ...data,
      over: {
        query: {
          terms: ['预算表'],
          conditions: [
            { raw: '-from:甲', field: '-from', value: '甲' },
            { raw: 'from:乙 OR from:丙', field: 'or' }
          ],
          sort: 'default',
          warnings: []
        }
      }
    }
    mount()
    type('预算表 -from:甲 from:乙 OR from:丙')
    fireEvent.click(await screen.findByRole('button', { name: '移除条件：from:乙 OR from:丙' }))
    expect(input().value).toBe('预算表 -from:甲')
    fireEvent.click(screen.getByRole('button', { name: '移除条件：-from:甲' }))
    expect(input().value).toBe('预算表')
  })

  test('输入法选词时的回车和方向键不处理', async () => {
    mount()
    type('预算表')
    await waitFor(() => expect(rows()).toHaveLength(3))
    const before = active()?.id
    press('ArrowDown', { isComposing: true })
    press('Enter', { isComposing: true })
    expect(active()?.id).toBe(before)
    expect(useActiveEmail.getState().activeInternalId).toBeNull()
  })

  test('结果没到就回车：到了再打开第一条；期间改了输入就作废', async () => {
    mount()
    type('预算表')
    press('Enter')
    expect(useActiveEmail.getState().activeInternalId).toBeNull()
    await waitFor(() => expect(useActiveEmail.getState().activeInternalId).toBe(1))

    useActiveEmail.setState({ activeInternalId: null })
    type('预算')
    press('Enter')
    type('预算表')
    await waitFor(() => expect(rows()).toHaveLength(3))
    await new Promise((r) => setTimeout(r, 300))
    expect(useActiveEmail.getState().activeInternalId).toBeNull()
  })
})

describe('输入法选词', () => {
  test('选词期间不搜索，列表、选中和滚动位置不变；选完后只搜最终内容一次', async () => {
    mount()
    type('预算表')
    await waitFor(() => expect(rows()).toHaveLength(3))
    press('ArrowDown')
    const before = { titles: titles(), active: active()?.id }
    const list = mainList().parentElement!
    list.scrollTop = 30

    compose('预算表b', '预算表bao', "预算表bao'jia")
    expect(input().value).toBe("预算表bao'jia")
    await pause(400)
    expect(searched()).toEqual(['预算表'])
    expect({ titles: titles(), active: active()?.id }).toEqual(before)
    expect(list.scrollTop).toBe(30)

    fireEvent.input(input(), { target: { value: '预算表报价' }, isComposing: true })
    fireEvent.compositionEnd(input())
    await waitFor(() => expect(searched()).toEqual(['预算表', '预算表报价']))
    await pause(400)
    expect(searched()).toEqual(['预算表', '预算表报价'])
    expect(input().value).toBe('预算表报价')
  })

  test('从空输入开始选词：仍是刚打开的页面，不说没有找到', async () => {
    data = { items: [] }
    mount()
    compose('b', 'bao')
    await pause(400)
    expect(screen.getByRole('region', { name: '命令' })).toBeTruthy()
    expect(screen.queryByText('没有找到，换个说法试试')).toBeNull()
    expect(h.search).not.toHaveBeenCalled()
  })

  test('命令模式：选词期间命令列表不变，选完才筛选', () => {
    mount()
    type('/')
    const all = rows().length
    compose('/x', '/xie')
    expect(rows()).toHaveLength(all)
    fireEvent.input(input(), { target: { value: '/写' }, isComposing: true })
    fireEvent.compositionEnd(input())
    expect(rows().length).toBeLessThan(all)
  })

  test('取消选词：回到选词前的内容，AI 回答不受影响，接着能正常输入', async () => {
    mount()
    type('预算表')
    await waitFor(() => expect(rows()).toHaveLength(3))
    press('Enter', { metaKey: true })
    expect(await screen.findByText('结论')).toBeTruthy()

    compose('预算表b')
    fireEvent.input(input(), { target: { value: '预算表' }, isComposing: true })
    fireEvent.compositionEnd(input())
    expect(screen.getByText('结论')).toBeTruthy()

    type('预算')
    await waitFor(() => expect(searched()).toEqual(['预算表', '预算']))
  })

  test('选词时失焦、又没有收到选词结束：按输入框里的内容继续', async () => {
    mount()
    compose('b', 'bao')
    fireEvent.blur(input())
    await waitFor(() => expect(searched()).toEqual(['bao']))
    type('报价')
    expect(input().value).toBe('报价')
    await waitFor(() => expect(searched()).toEqual(['bao', '报价']))
  })
})

test('标签页加载出来时弹窗已经开着：不抢弹窗里的焦点', () => {
  mount(
    <>
      <div role="dialog" aria-modal="true">
        <input aria-label="弹窗" ref={(el) => el?.focus()} />
      </div>
      <SearchSurface session={useTabSearch} onRun={vi.fn()} />
    </>
  )
  expect(document.activeElement).toBe(screen.getByLabelText('弹窗'))
})

describe('最近搜索', () => {
  const history = (): string[] => useSearchHistory.getState().history

  test('打字途中停顿的查询不记，打开一条结果才记；命令不记', async () => {
    mount()
    for (const text of ['预', '预算', '预算表']) {
      type(text)
      await waitFor(() => expect(searched().at(-1)).toBe(text))
      await waitFor(() => expect(rows()).toHaveLength(3))
    }
    type('/')
    type('预算表')
    expect(history()).toEqual([])
    await waitFor(() => expect(rows()).toHaveLength(3))
    press('Enter')
    await waitFor(() => expect(history()).toEqual(['预算表']))
  })

  test('预览里的按钮、会话里的单封、右栏的意思相近，打开都算', async () => {
    const thread = [1, 2].map((id) => ({
      internal_id: id,
      who: '王小明',
      date: '2026-12-18T10:00:00Z',
      snippet: [{ t: `第 ${id} 封` }]
    }))
    data = {
      items: [mail(1, '预算表 第三版', '2026-12-18T10:00:00Z', { thread, thread_count: 2 })]
    }
    h.similar.mockResolvedValue({
      available: true,
      items: [mail(9, '费用明细', '2026-10-01T10:00:00Z')]
    })
    mount()
    const ways: Array<[string, () => void]> = [
      ['甲', () => fireEvent.click(screen.getByRole('button', { name: '打开' }))],
      [
        '乙',
        () => {
          fireEvent.click(screen.getByRole('button', { name: '展开会话，共 2 封' }))
          fireEvent.click(screen.getByText('第 2 封'))
        }
      ],
      [
        '丙',
        () => {
          fireEvent.click(screen.getByText('费用明细'))
          fireEvent.click(screen.getByText('费用明细', { selector: '[aria-selected=true] *' }))
        }
      ]
    ]
    for (const [text, use] of ways) {
      type(text)
      await waitFor(() => expect(searched().at(-1)).toBe(text))
      await screen.findByText('费用明细')
      await pause(50)
      expect(history()).not.toContain(text)
      use()
      expect(history()[0]).toBe(text)
    }
  })

  test('问 AI 算用过', async () => {
    mount()
    type('预算表')
    press('Enter', { metaKey: true })
    expect(history()).toEqual(['预算表'])
    expect(await screen.findByText('结论')).toBeTruthy()
  })
})

describe('键盘（U6）', () => {
  test('方向键选择、Tab 切换类型、⌘回车问 AI、Esc 先清空再关闭', async () => {
    mount()
    type('预算表')
    await waitFor(() => expect(rows()).toHaveLength(3))
    press('ArrowDown')
    expect(active()?.textContent).toContain('预算表发你了')
    expect(active()?.getAttribute('aria-selected')).toBe('true')
    press('ArrowDown')
    press('ArrowDown')
    expect(active()?.textContent).toContain('初稿') // 到底不绕回
    press('ArrowUp')

    press('Tab')
    expect(screen.getByRole('tab', { selected: true }).textContent).toContain('邮件')
    await waitFor(() => expect(rows()).toHaveLength(2))
    press('Tab')
    await waitFor(() => expect(rows()).toHaveLength(1))
    press('Tab', { shiftKey: true })
    press('Tab', { shiftKey: true })
    expect(screen.getByRole('tab', { selected: true }).textContent).toContain('全部')

    press('Enter', { metaKey: true })
    expect(screen.getByRole('tab', { selected: true }).textContent).toBe('AI 回答')
    expect(await screen.findByText('结论')).toBeTruthy()

    press('Escape')
    expect(input().value).toBe('')
    expect(close).not.toHaveBeenCalled()
    press('Escape')
    expect(close).toHaveBeenCalledTimes(1)
  })

  test('单击选中，再单击打开', async () => {
    mount()
    type('预算表')
    await waitFor(() => expect(rows()).toHaveLength(3))
    fireEvent.click(rows()[2])
    expect(active()?.id).toBe(rows()[2].id)
    expect(useActiveEmail.getState().activeInternalId).toBeNull()
    fireEvent.click(rows()[2])
    expect(useActiveEmail.getState().activeInternalId).toBe(3)
  })
})

describe('会话和弱命中', () => {
  const thread = [1, 2, 3].map((id) => ({
    internal_id: id,
    who: '王小明',
    date: '2026-12-18T10:00:00Z',
    snippet: [{ t: `第 ${id} 封` }]
  }))

  test('展开会话后，下面月份的跳转位置把多出来的高度算进去', async () => {
    const items = manyMails(4, 60)
    items[0] = { ...items[0], thread, thread_count: 3 }
    data = { items }
    mount()
    type('周报')
    await waitFor(() => expect(rows().length).toBeGreaterThan(10))
    const list = mainList().parentElement!
    const jumpTo = (name: RegExp): number => {
      fireEvent.click(screen.getByRole('button', { name }))
      return list.scrollTop
    }
    const before = jumpTo(/跳到11月/)
    jumpTo(/跳到12月/)
    fireEvent.click(await screen.findByRole('button', { name: '展开会话，共 3 封' }))
    expect(jumpTo(/跳到11月/)).toBe(before + 3 * 32)
  })

  test('只在附件里提到的邮件默认收起，点开后重新按时间线显示', async () => {
    data = { ...data, weak: 2 }
    mount()
    type('预算表')
    fireEvent.click(await screen.findByRole('button', { name: /另有 2 封/ }))
    await waitFor(() => expect(h.search.mock.calls.at(-1)?.[0].includeWeak).toBe(true))
    expect(await screen.findByRole('button', { name: /隐藏只在附件内容里/ })).toBeTruthy()
  })
})

describe('最佳匹配', () => {
  test('时间线里保留同一条但变淡，不重复占用快捷展示的片段', async () => {
    const [first] = data.items as SearchItem[]
    data = { ...data, best: [first] }
    mount()
    type('预算表')
    await waitFor(() => expect(rows()).toHaveLength(4))
    expect(screen.getByText('最佳匹配')).toBeTruthy()
    expect(rows()[0].querySelector('.t')?.textContent).toBe('预算表 第三版')
    expect(rows()[1].querySelector('.t')).toBeNull()
  })
})

describe('预览', () => {
  test('按住方向键经过的行不发正文请求，停下的那一条才发', async () => {
    data = { items: manyMails(1, 20) }
    mount()
    type('周报')
    await waitFor(() => expect(rows()).toHaveLength(20))
    await waitFor(() => expect(h.emailBody).toHaveBeenCalledTimes(1))
    for (let i = 0; i < 8; i++) press('ArrowDown')
    await waitFor(() => expect(h.emailBody).toHaveBeenCalledTimes(2))
    expect(h.emailBody.mock.calls[1][0]).toBe(9)
  })
})

describe('AI 回答', () => {
  test('进行中显示阶段并能停止；改输入后收起', async () => {
    const run = deferred<unknown>()
    h.runAi.mockReturnValue(run.promise)
    mount()
    type('预算表')
    await waitFor(() => expect(rows()).toHaveLength(3))
    press('Enter', { metaKey: true })
    expect(await screen.findByText('正在找相关邮件')).toBeTruthy()
    act(() => h.runAi.mock.calls[0][0].onPhase('summarizing', null))
    expect(screen.getByText('正在读找到的邮件')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '停止回答' }))
    expect(h.runAi.mock.calls[0][0].signal.aborted).toBe(true)
    expect(screen.queryByRole('tab', { name: 'AI 回答' })).toBeNull()
  })

  test('依据用同样的行显示，方向键和回车可用', async () => {
    h.runAi.mockResolvedValue({
      ok: true,
      summary: '第三版是最新的。\n初稿已作废。',
      hits: [
        {
          internal_id: 77,
          subject: '预算确认',
          sender: '赵六 <zhao@example.com>',
          date_received: '2026-12-01T10:00:00Z',
          mailbox: '收件箱',
          snippet: '最终 <mark>预算</mark>'
        }
      ]
    })
    mount()
    type('预算表')
    await waitFor(() => expect(rows()).toHaveLength(3))
    press('Enter', { metaKey: true })
    expect(await screen.findByText('第三版是最新的。')).toBeTruthy()
    expect(titles()).toEqual(['预算确认'])
    press('Enter')
    expect(useActiveEmail.getState().activeInternalId).toBe(77)
  })

  test('没配模型：给「去设置」；服务没接通：给「重试」；AI 只给出查询语法时改成普通搜索', async () => {
    h.runAi.mockResolvedValueOnce({ ok: false, error: { code: 'E_NO_LLM_KEY' } })
    mount()
    type('预算表')
    await waitFor(() => expect(rows()).toHaveLength(3))
    press('Enter', { metaKey: true })
    fireEvent.click(await screen.findByRole('button', { name: '去设置' }))
    expect(h.navigate).toHaveBeenCalledWith(expect.objectContaining({ to: '/settings' }))

    h.runAi.mockRejectedValueOnce(new Error('down'))
    press('Enter', { metaKey: true })
    fireEvent.click(await screen.findByRole('button', { name: '重试' }))
    expect(await screen.findByText('结论')).toBeTruthy()

    h.runAi.mockResolvedValueOnce({ ok: false, fallbackDsl: 'subject:预算' })
    press('Enter', { metaKey: true })
    await waitFor(() => expect(input().value).toBe('subject:预算'))
  })
})

describe('网页版', () => {
  test('不搜文件，也没有问 AI', async () => {
    vi.stubEnv('VITE_BUILD_TARGET', 'web')
    mount()
    type('预算表')
    await waitFor(() => expect(rows()).toHaveLength(3))
    expect(h.search.mock.calls[0][0].kinds).not.toContain('file')
    expect(screen.queryByRole('button', { name: /问 AI/ })).toBeNull()
    press('Enter', { metaKey: true })
    expect(h.runAi).not.toHaveBeenCalled()
  })
})

test('/search 页用的是同一个搜索组件，没有「在标签页中打开」', async () => {
  mount(<SearchTabPage />)
  type('预算表')
  await waitFor(() => expect(rows()).toHaveLength(3))
  expect(screen.getByRole('main', { name: '新标签页' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: '在标签页中打开' })).toBeNull()
})
