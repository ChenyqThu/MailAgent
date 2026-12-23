// @vitest-environment happy-dom
//
// 报告页的真实数据流（真的 hooks，只替换 api.report）：重新生成、生成中自动刷新、删除可撤销、
// 读取失败。后端用一份内存里的报告表代替。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useSyncExternalStore } from 'react'

import type { ReportDetail, ReportListItem } from '@shared/api/types'

const { api, route } = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const route = {
    id: undefined as string | undefined,
    set(id: string | undefined) {
      route.id = id
      listeners.forEach((fn) => fn())
    },
    subscribe(fn: () => void) {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    }
  }
  return {
    route,
    api: {
      report: {
        list: vi.fn(),
        get: vi.fn(),
        getConfig: vi.fn(),
        runNow: vi.fn(),
        delete: vi.fn(),
        openDetached: vi.fn()
      }
    }
  }
})
vi.mock('@shared/hooks/useMailApi', () => ({ useMailApi: () => api }))
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => (to: { params?: { reportId?: string } }) => route.set(to.params?.reportId),
  useParams: ({ select }: { select: (p: object) => unknown }) => {
    const reportId = useSyncExternalStore(route.subscribe, () => route.id)
    return select({ reportId })
  }
}))

import i18n from '@shared/i18n'
import { __resetDeferredCommits } from '@shared/lib/deferredCommit'
import { __resetToastStore, undoLatestToast, useToastStore } from '@shared/state/toast'
import { useAgentsNavigation } from '../../src/shared/components/agents/navigation'
import { ReportsPage } from '../../src/shared/components/agents/ReportsPage'
import { currentIssueDate } from '../../src/shared/components/agents/reportRuns'

await i18n.changeLanguage('zh-CN')

const TODAY = currentIssueDate('daily', null, Date.now())
const OLD = '2026-01-05'

let rows: ReportDetail[] = []

function report(over: Partial<ReportDetail> & { text?: string } = {}): ReportDetail {
  const { text = '正文', ...rest } = over
  const row = {
    id: `daily:daily:${rest.report_date ?? TODAY}`,
    agent_id: 'daily',
    cadence: 'daily',
    report_date: TODAY,
    window_start: '',
    window_end: '',
    status: 'ready',
    counts: {},
    headline: '标题',
    error: null,
    created_at: Date.now() / 1000,
    generated_at: 1,
    ...rest
  } as ReportDetail
  row.doc =
    row.status === 'ready'
      ? ({
          cadence: row.cadence,
          model: '',
          generated_at: '2026-01-05T09:00:00Z',
          blocks: [{ type: 'overview', text }]
        } as unknown as ReportDetail['doc'])
      : null
  return row
}

let client: QueryClient
function open(id?: string): ReturnType<typeof render> {
  route.id = id
  return render(
    <QueryClientProvider client={client}>
      <ReportsPage />
    </QueryClientProvider>
  )
}
const button = (name: string): HTMLButtonElement => screen.getByRole('button', { name })
/** 「生成最新一期」「再运行一次」收在详情工具条的「更多」里。 */
async function pickMore(name: string): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: '更多' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: new RegExp(`^${name}`) }))
}
const toasts = (): ReturnType<typeof useToastStore.getState>['items'] =>
  useToastStore.getState().items

beforeEach(() => {
  vi.clearAllMocks()
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } })
  rows = []
  api.report.list.mockImplementation(
    async (opts: { agentId?: string; cadence?: string; limit?: number; offset?: number }) => {
      const items = rows
        .filter((r) => !opts.agentId || r.agent_id === opts.agentId)
        .filter((r) => !opts.cadence || r.cadence === opts.cadence)
        .sort((a, b) => b.report_date.localeCompare(a.report_date))
      return {
        items: items
          .slice(opts.offset ?? 0, (opts.offset ?? 0) + (opts.limit ?? 50))
          .map(({ doc: _doc, ...item }) => item as ReportListItem),
        total: items.length
      }
    }
  )
  api.report.get.mockImplementation(async (id: string) => rows.find((r) => r.id === id) ?? null)
  api.report.getConfig.mockResolvedValue([
    { id: 'daily', type: 'report', title: '邮件日报', enabled: true, schedule: {} },
    { id: 'weekly', type: 'report', title: '邮件周报', enabled: true, schedule: {} },
    {
      id: 'writer',
      type: 'custom',
      title: '写报告的',
      enabled: true,
      trigger: { v: 1, kind: 'email_filter', sender: 'a@b.c' }
    }
  ])
  api.report.delete.mockImplementation(async (id: string) => {
    rows = rows.filter((r) => r.id !== id)
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  __resetDeferredCommits()
  __resetToastStore()
})

describe('重新生成', () => {
  test('旧的一期上是「生成最新一期」，生成完跳到新的一期', async () => {
    rows = [report({ report_date: OLD, text: '旧正文' })]
    api.report.runNow.mockImplementation(async () => {
      rows = [...rows, report({ text: '新正文' })]
      return { report_id: rows[1].id, status: 'ready' }
    })
    open(rows[0].id)
    await screen.findByText('旧正文')
    expect(screen.queryByRole('button', { name: '重新生成' })).toBeNull()
    await pickMore('生成最新一期')

    expect(await screen.findByText('新正文')).toBeTruthy()
    expect(route.id).toBe(`daily:daily:${TODAY}`)
    expect(toasts()).toMatchObject([{ title: '新一期报告已生成', action: undefined }])
  })

  test('生成途中列表先换到了新的一期：完成后提示里不再放「查看报告」', async () => {
    rows = [report({ report_date: OLD, text: '旧正文' })]
    let finish = (): void => {}
    api.report.runNow.mockImplementation(() => {
      rows = [...rows, report({ status: 'generating', generated_at: null })]
      return new Promise((resolve) => {
        finish = () => {
          rows = [rows[0], report({ text: '新正文', generated_at: 2 })]
          resolve({ report_id: rows[1].id, status: 'ready' })
        }
      })
    })
    // 地址里没点名是哪一份，显示的是列表第一份；切回窗口时的刷新会让新的一期排到第一。
    open()
    await screen.findByText('旧正文')
    await pickMore('生成最新一期')
    await waitFor(() => expect(api.report.runNow).toHaveBeenCalled())
    await act(() => client.invalidateQueries({ queryKey: ['report', 'list'] }))
    expect(await screen.findByText('正在生成报告…')).toBeTruthy()

    act(() => finish())
    expect(await screen.findByText('新正文')).toBeTruthy()
    await waitFor(() => expect(toasts()).toHaveLength(1))
    expect(toasts()[0]).toMatchObject({ title: '新一期报告已生成', action: undefined })
  })

  test('当前这一期：原地显示「正在重新生成…」，完成后换成新正文', async () => {
    rows = [report({ text: '旧正文' })]
    let finish = (): void => {}
    api.report.runNow.mockReturnValue(
      new Promise((resolve) => {
        finish = () => {
          rows = [report({ text: '新正文', generated_at: 2 })]
          resolve({ report_id: rows[0].id, status: 'ready' })
        }
      })
    )
    open(rows[0].id)
    await screen.findByText('旧正文')
    fireEvent.click(button('重新生成'))
    await waitFor(() => expect(button('正在重新生成…').disabled).toBe(true))
    expect(screen.queryByText('旧正文')).toBeNull()

    act(() => finish())
    expect(await screen.findByText('新正文')).toBeTruthy()
    expect(screen.queryByText('旧正文')).toBeNull()
  })

  test('切走再回来仍显示生成中、不能再点；别的 Agent 的报告不受影响', async () => {
    rows = [
      report({ report_date: OLD }),
      report({ id: 'w', agent_id: 'weekly', cadence: 'weekly', report_date: '2026-01-01' })
    ]
    api.report.runNow.mockReturnValue(new Promise(() => {}))
    const page = open(rows[0].id)
    await screen.findByText('正文')
    await pickMore('生成最新一期')
    await waitFor(() => expect(api.report.runNow).toHaveBeenCalledTimes(1))
    page.unmount()

    open(rows[0].id)
    await waitFor(() => expect(button('正在生成报告…').disabled).toBe(true))

    act(() => route.set('w'))
    await waitFor(() => expect(screen.queryByRole('button', { name: /正在/ })).toBeNull())
    fireEvent.click(await screen.findByRole('button', { name: '更多' }))
    expect(
      (await screen.findByRole('menuitem', { name: /^生成最新一期/ })).getAttribute('aria-disabled')
    ).not.toBe('true')
  })

  test('没生成成功：提示说原因和下一步，原始报错只在「技术详情」里', async () => {
    rows = [report()]
    api.report.runNow.mockImplementation(async () => {
      rows = [report({ status: 'failed', error: 'sqlite3.OperationalError: boom' })]
      return { report_id: rows[0].id, status: 'failed', error: rows[0].error }
    })
    open(rows[0].id)
    fireEvent.click(await screen.findByRole('button', { name: '重新生成' }))

    expect(await screen.findByText('报告生成失败')).toBeTruthy()
    expect(toasts()).toMatchObject([{ variant: 'error', title: '报告没生成成功' }])
    expect(toasts()[0].detail).not.toContain('sqlite3')
    const raw = screen.getByText(/sqlite3/)
    expect(raw.closest('[inert]')).toBeTruthy()
    fireEvent.click(button('技术详情'))
    expect(raw.closest('[inert]')).toBeNull()
  })

  test('对话里写的报告不给按钮；自定义 Agent 写的是「再运行一次」', async () => {
    rows = [
      report({ id: 'chat', agent_id: 'custom_ai', cadence: 'custom', text: '对话写的' }),
      report({ id: 'own', agent_id: 'writer', cadence: 'custom', text: 'Agent 写的' })
    ]
    api.report.runNow.mockResolvedValue({ jobId: 3, skipped: false })
    open('own')
    await screen.findByText('Agent 写的', { selector: 'p' })
    await pickMore('再运行一次')
    await waitFor(() => expect(toasts()).toMatchObject([{ title: '已开始运行「写报告的」' }]))
    expect(api.report.runNow).toHaveBeenCalledWith('writer', { cadence: undefined, type: 'custom' })

    act(() => route.set('chat'))
    expect(await screen.findByText('对话写的')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /再运行一次|重新生成/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '更多' }))
    expect(screen.queryByRole('menuitem', { name: /再运行一次|生成最新一期/ })).toBeNull()
  })
})

describe('列表行的右键菜单', () => {
  const openRowMenu = async (id: string): Promise<void> => {
    fireEvent.contextMenu(
      await waitFor(() => {
        const row = document.querySelector(`[data-list-row="${id}"]`)
        if (!row) throw new Error('row not mounted')
        return row
      })
    )
  }

  test('不打开也能对那一份操作：去设置、删除', async () => {
    rows = [
      report({ id: 'chat', agent_id: 'custom_ai', cadence: 'custom', text: '对话写的' }),
      report({ id: 'own', agent_id: 'writer', cadence: 'custom', text: 'Agent 写的' })
    ]
    open('chat')
    await screen.findByText('对话写的', { selector: 'p' })

    await openRowMenu('own')
    expect(await screen.findByRole('menuitem', { name: /^再运行一次/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Agent 设置' }))
    expect(useAgentsNavigation.getState().targetAgentId).toBe('writer')

    await openRowMenu('own')
    fireEvent.click(await screen.findByRole('menuitem', { name: /^删除报告/ }))
    await waitFor(() => expect(toasts().map((it) => it.title).join()).toContain('已删除报告'))
    expect(screen.getByText('对话写的', { selector: 'p' })).toBeTruthy()
  })

  test('写它的 Agent 不在了：没有设置可去', async () => {
    rows = [report({ id: 'chat', agent_id: 'custom_ai', cadence: 'custom', text: '对话写的' })]
    open('chat')
    await openRowMenu('chat')
    expect(await screen.findByRole('menuitem', { name: /^删除报告/ })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: /设置/ })).toBeNull()
  })
})

describe('AI 没写成的报告', () => {
  test('正文上方说明原因，报错原文只在「技术详情」里', async () => {
    rows = [report({ id: 'd', text: '过去共 7 封', error: 'summarize_failed: Request timed out' })]
    open('d')
    expect(await screen.findByText(/这一份只有基础统计/)).toBeTruthy()
    expect(screen.getByText(/等太久没有回应。这一期还能重新生成/)).toBeTruthy()
    expect(screen.getByText('过去共 7 封')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '技术详情' }))
    expect(screen.getByText(/Request timed out/)).toBeTruthy()
  })

  test('旧的一期不能重做：不说还能重新生成', async () => {
    rows = [
      report({ id: 'now', text: '今天的' }),
      report({
        id: 'old',
        report_date: '2020-01-01',
        text: '旧的',
        error: 'summarize_failed: Request timed out'
      })
    ]
    open('old')
    expect(await screen.findByText(/等太久没有回应/)).toBeTruthy()
    expect(screen.queryByText(/还能重新生成/)).toBeNull()
  })

  test('周报只有一个标记、没有报错原文：不出「技术详情」', async () => {
    rows = [report({ id: 'w', cadence: 'weekly', text: '正文', error: 'aggregate_fallback' })]
    open('w')
    expect(await screen.findByText(/这一份只有基础统计/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '技术详情' })).toBeNull()
    expect(screen.queryByText(/aggregate_fallback/)).toBeNull()
  })
})

describe('状态', () => {
  test('生成中自己刷新成正文，中间不说「没有新邮件」', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    rows = [report({ status: 'generating', generated_at: null })]
    open(rows[0].id)
    expect(await screen.findByText('正在生成报告…')).toBeTruthy()

    rows = [report({ text: '写好了', generated_at: 5 })]
    await act(() => vi.advanceTimersByTimeAsync(5_000))
    await waitFor(() => {
      expect(screen.queryByText('这段时间没有新邮件')).toBeNull()
      expect(screen.getByText('写好了')).toBeTruthy()
    })
  })

  test('别处重做了这一份：列表行的生成时刻变了，正文跟着换', async () => {
    rows = [report({ text: '旧正文' })]
    open(rows[0].id)
    await screen.findByText('旧正文')
    rows = [report({ text: '新正文', generated_at: 9 })]
    await act(() => client.invalidateQueries({ queryKey: ['report', 'list'] }))
    expect(await screen.findByText('新正文')).toBeTruthy()
  })

  test('停在「生成中」太久按失败处理，可以重新生成', async () => {
    rows = [report({ status: 'generating', created_at: Date.now() / 1000 - 20 * 60 })]
    open(rows[0].id)
    expect(await screen.findByText('报告生成失败')).toBeTruthy()
    expect((await screen.findByRole('button', { name: '重新生成' })).hasAttribute('disabled')).toBe(
      false
    )
  })

  test('打开已生成的报告：读取时是骨架，不说「正在生成」', async () => {
    rows = [report()]
    api.report.get.mockReturnValue(new Promise(() => {}))
    open(rows[0].id)
    expect(await screen.findByRole('status', { name: '加载中…' })).toBeTruthy()
    expect(screen.queryByText('正在生成报告…')).toBeNull()
  })

  test('正文没读出来说读取失败，重试后显示', async () => {
    rows = [report({ text: '读到了' })]
    api.report.get.mockRejectedValueOnce(new Error('down'))
    open(rows[0].id)
    expect(await screen.findByText('报告内容没加载出来')).toBeTruthy()
    fireEvent.click(button('重新加载'))
    expect(await screen.findByText('读到了')).toBeTruthy()
  })

  test('列表没读出来不说「还没有报告」', async () => {
    api.report.list.mockRejectedValue(new Error('down'))
    open()
    expect(await screen.findByText('报告列表没加载出来')).toBeTruthy()
    expect(screen.queryByText('还没有报告')).toBeNull()
  })

  test('一份都没有：说明报告怎么来，可以当场生成；右侧不再叫人去选左边', async () => {
    api.report.getConfig.mockResolvedValue([
      { id: 'daily', title: '每日简报', type: 'report', enabled: true, cadence: 'daily' }
    ])
    api.report.runNow.mockReturnValue(new Promise(() => undefined))
    open()
    expect(await screen.findByText('还没有报告')).toBeTruthy()
    expect(screen.queryByText(/选择左侧/)).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: '立即生成报告' }))
    await waitFor(() => expect(api.report.runNow).toHaveBeenCalledTimes(1))
    expect(api.report.runNow.mock.calls[0]![0]).toBe('daily')
  })

  test('能写报告的 Agent 有好几个：先选一个再生成；停用的不出现', async () => {
    api.report.getConfig.mockResolvedValue([
      { id: 'daily', title: '每日简报', type: 'report', enabled: true, cadence: 'daily' },
      { id: 'weekly', title: '每周简报', type: 'report', enabled: true, cadence: 'weekly' },
      { id: 'monthly', title: '每月简报', type: 'report', enabled: false, cadence: 'monthly' }
    ])
    api.report.runNow.mockReturnValue(new Promise(() => undefined))
    open()
    fireEvent.click(await screen.findByRole('button', { name: '立即生成报告' }))
    expect(api.report.runNow).not.toHaveBeenCalled()
    expect(screen.queryByRole('menuitem', { name: '每月简报' })).toBeNull()
    fireEvent.click(await screen.findByRole('menuitem', { name: '每周简报' }))
    await waitFor(() => expect(api.report.runNow.mock.calls[0]?.[0]).toBe('weekly'))
  })

  test('按周期筛选后为空：说的是这一类没有，能回到全部', async () => {
    rows = [report({ text: '读到了' })]
    open()
    fireEvent.click(await screen.findByRole('tab', { name: '周报' }))
    expect(await screen.findByText('「周报」下还没有报告')).toBeTruthy()
    fireEvent.click(button('查看全部报告'))
    expect(await screen.findByText('读到了')).toBeTruthy()
  })

  test('周报为空说的是没有日报可汇总，不是没有新邮件', async () => {
    rows = [report({ id: 'w', agent_id: 'weekly', cadence: 'weekly', status: 'empty' })]
    open('w')
    expect(await screen.findByText('这段时间没有可汇总的内容')).toBeTruthy()
    expect(screen.queryByText('这段时间没有新邮件')).toBeNull()
  })
})

describe('删除', () => {
  beforeEach(() => {
    rows = [
      report({ headline: '今天的', text: '今天的正文' }),
      report({ report_date: OLD, headline: '旧的' }),
      report({ report_date: '2026-01-04', headline: '更旧的' })
    ]
  })
  // 清单行的名字按日期写；同一个名字在详情标题里也会出现，只认清单里的那一处。
  const TODAY_ROW = new RegExp(`${Number(TODAY.slice(5, 7))} 月 ${Number(TODAY.slice(8))} 日日报$`)
  const OLD_ROW = /1 月 5 日日报$/
  const listRow = (name: RegExp): HTMLElement | null =>
    screen
      .queryAllByText(name)
      .map((node) => node.closest<HTMLElement>('.group\\/row'))
      .find((node) => node !== null) ?? null
  const findRow = (name: RegExp): Promise<void> =>
    waitFor(() => expect(listRow(name)).not.toBeNull())
  const removeButton = (name: RegExp): HTMLElement =>
    listRow(name)!.querySelector('[aria-label="删除报告"]')!

  test('点一下就移走并切到相邻的一份；撤销后回到原来那份，后端没收到删除', async () => {
    const id = rows[1].id
    open(id)
    await findRow(OLD_ROW)
    fireEvent.click(removeButton(OLD_ROW))
    expect(listRow(OLD_ROW)).toBeNull()
    expect(route.id).toBe('daily:daily:2026-01-04')
    expect(toasts()[0].title).toBe('已删除报告「1 月 5 日日报」')

    act(() => void undoLatestToast())
    await findRow(OLD_ROW)
    expect(route.id).toBe(id)
    expect(api.report.delete).not.toHaveBeenCalled()
  })

  test('删除失败：放回列表并说明', async () => {
    api.report.delete.mockRejectedValue(new Error('down'))
    open()
    await findRow(OLD_ROW)
    fireEvent.click(removeButton(OLD_ROW))
    act(() => useToastStore.getState().dismiss(toasts()[0].id))
    await findRow(OLD_ROW)
    expect(toasts()).toMatchObject([
      { variant: 'error', title: '报告「1 月 5 日日报」没删掉，已放回列表' }
    ])
  })

  test('删掉今天这份又马上重新生成：先删完再生成，新的不会被到期的删除带走', async () => {
    const order: string[] = []
    api.report.delete.mockImplementation(async (id: string) => {
      order.push('delete')
      rows = rows.filter((r) => r.id !== id)
    })
    api.report.runNow.mockImplementation(async () => {
      order.push('run')
      rows = [report({ headline: '重做的', text: '重做的正文' }), ...rows]
      return { report_id: rows[0].id, status: 'ready' }
    })
    open(rows[1].id)
    await findRow(TODAY_ROW)
    fireEvent.click(removeButton(TODAY_ROW))
    await pickMore('生成最新一期')
    expect(await screen.findByText('重做的正文')).toBeTruthy()
    expect(order).toEqual(['delete', 'run'])
  })
})
