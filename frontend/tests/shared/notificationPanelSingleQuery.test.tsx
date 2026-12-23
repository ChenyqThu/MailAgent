// @vitest-environment happy-dom

// 通知面板加载体验的两条**请求级**行为（其余交互在 NotificationPanel.test.tsx，那边把
// `./hooks` 整块 mock 掉了，看不见请求）：
//   ① 切 tab 全程只发一次列表请求 —— tab 过滤在前端做，5 个 tab 共用一份缓存。
//      回退形状（category 进 queryKey）在这里表现为「点一次 tab 多一次请求」。
//   ② 启动预热放好的缓存能被面板首挂直接命中 —— 首帧就是内容，不闪骨架、不发请求。
//      key 漂了（预热写 A、面板读 B）在这里表现为「首帧还是骨架」。
//
// 数据层用真 hooks + 真 QueryClient，只 mock 到 REST client 那一层（`api/notifications`）。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import i18n from '../../src/shared/i18n'
import { __resetDeferredCommits, flushDeferredCommits } from '../../src/shared/lib/deferredCommit'
import { qk } from '../../src/shared/lib/queryKeys'
import { __resetToastStore, undoLatestToast, useToastStore } from '../../src/shared/state/toast'
import { refreshNotifications } from '../../src/shared/components/notifications/notificationMutation'
import type { NotificationItem } from '../../src/shared/api/types/notifications'

const NOW = new Date(2026, 7, 21, 14, 30).getTime()

const hoisted = vi.hoisted(() => ({
  list: vi.fn(),
  unreadCount: vi.fn(),
  navigate: vi.fn(),
  // `library` 型落地借道 `router.history.push`（见 NotificationPanel.tsx 里的
  // `useRouter` 调用）——这个文件不测那条分支，只需要一个不炸的桩。
  historyPush: vi.fn(),
  markRead: vi.fn(),
  readAll: vi.fn(),
  snooze: vi.fn(),
  resolve: vi.fn()
}))

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => hoisted.navigate,
  useRouter: () => ({ history: { push: hoisted.historyPush } })
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ updater: { quitAndInstall: vi.fn() } })
}))
vi.mock('@shared/api/notifications', () => ({
  createNotificationsApi: () => ({
    list: hoisted.list,
    unreadCount: hoisted.unreadCount,
    readAll: hoisted.readAll,
    markRead: hoisted.markRead,
    snooze: hoisted.snooze,
    resolve: hoisted.resolve
  })
}))

const { NotificationPanel } =
  await import('../../src/shared/components/notifications/NotificationPanel')

await i18n.changeLanguage('zh-CN')

const item = (over: Partial<NotificationItem>): NotificationItem => ({
  id: 1,
  category: 'results',
  source: 'report',
  severity: 'info',
  state: 'open',
  title: '日报已生成',
  body: '',
  payload: null,
  recurrenceNo: 1,
  firstCreatedAt: NOW - 60_000,
  lastEventAt: NOW - 60_000,
  readAt: null,
  snoozedUntil: null,
  resolvedAt: null,
  dismissedAt: null,
  ...over
})

const listResult = (
  items: NotificationItem[]
): { items: NotificationItem[]; total: number; unread: number; limit: number; offset: number } => ({
  items,
  total: items.length,
  unread: items.length,
  limit: 50,
  offset: 0
})

const ITEMS = [
  item({ id: 1, category: 'results', title: '日报已生成' }),
  item({ id: 2, category: 'action_required', title: '有一条审批待处理' })
]

function makeClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

function renderPanel(client: QueryClient): void {
  render(
    <QueryClientProvider client={client}>
      <NotificationPanel onClose={vi.fn()} />
    </QueryClientProvider>
  )
}

/** 标题行「更多」里的一项。 */
function panelMenu(name: string | RegExp): HTMLElement {
  const trigger = screen.getByRole('button', { name: '更多' })
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger)
  return screen.getByRole('menuitem', { name })
}

beforeEach(() => {
  vi.clearAllMocks()
  hoisted.list.mockResolvedValue(listResult(ITEMS))
  hoisted.unreadCount.mockResolvedValue({
    total: 2,
    byCategory: { action_required: 1, reviews: 0, results: 1, system: 0 },
    bySeverity: { info: 2, warn: 0, critical: 0 },
    openByCategory: { action_required: 1, reviews: 0, results: 1, system: 0 }
  })
})

afterEach(() => {
  cleanup()
  __resetDeferredCommits()
  __resetToastStore()
})

describe('通知面板的列表请求', () => {
  test('切 tab 不发第二次请求（一份数据喂五个 tab）', async () => {
    renderPanel(makeClient())
    expect(await screen.findByText('日报已生成')).toBeTruthy()
    expect(hoisted.list).toHaveBeenCalledTimes(1)
    expect(hoisted.list).toHaveBeenCalledWith({ state: 'open', limit: 50 })

    fireEvent.click(screen.getByRole('tab', { name: '待办' }))
    expect(screen.getByText('有一条审批待处理')).toBeTruthy()
    fireEvent.click(screen.getByRole('tab', { name: '系统' }))
    fireEvent.click(screen.getByRole('tab', { name: '全部' }))

    expect(hoisted.list).toHaveBeenCalledTimes(1)
  })

  test('预热过的缓存 → 首帧就是内容（不闪骨架、不发请求）', () => {
    const client = makeClient()
    // 启动预热 (startupPrefetch T2) 写进去的那一份，逐字同 key。
    client.setQueryData(qk.notifications.list('open'), listResult(ITEMS))

    renderPanel(client)

    expect(screen.queryByTestId('notification-list-skeleton')).toBeNull()
    expect(screen.getByText('日报已生成')).toBeTruthy()
    expect(hoisted.list).not.toHaveBeenCalled()
  })

  test('没有预热 → 首帧是骨架', () => {
    renderPanel(makeClient())
    expect(screen.getByTestId('notification-list-skeleton')).toBeTruthy()
  })

  // 历史（已处理）视图：独立 key + enabled 只在历史态。回退形状（与活跃列表共用一条
  // 查询 / 共用一个 key）在这里表现为「进历史把 open 那份缓存冲掉」——切回来会再取一次。
  test('进历史才拉 resolved，且不冲掉 open 那份缓存', async () => {
    const client = makeClient()
    renderPanel(client)
    expect(await screen.findByText('日报已生成')).toBeTruthy()
    expect(hoisted.list).toHaveBeenCalledTimes(1)
    expect(hoisted.list).toHaveBeenCalledWith({ state: 'open', limit: 50 })

    const showResolved = panelMenu('看已处理的')
    await act(async () => {
      fireEvent.click(showResolved)
    })
    expect(hoisted.list).toHaveBeenCalledTimes(2)
    expect(hoisted.list).toHaveBeenLastCalledWith({ state: 'resolved', limit: 50 })
    expect(client.getQueryData(qk.notifications.list('open'))).toBeTruthy()

    // 切回活跃：那份缓存还在（staleTime 4s 内）⇒ 不再发第三次请求。
    const back = panelMenu('返回通知')
    await act(async () => {
      fireEvent.click(back)
    })
    expect(screen.getByText('日报已生成')).toBeTruthy()
    expect(hoisted.list).toHaveBeenCalledTimes(2)
  })

  // key 形状改过（category 出 key）之后，失效前缀是否还罩得住这条查询 —— 罩不住的表现是
  // 「SSE 来了 / 标了已读，面板纹丝不动」，而不会有任何类型错误。
  test('refreshNotifications 的前缀失效仍然覆盖列表查询', async () => {
    const client = makeClient()
    renderPanel(client)
    expect(await screen.findByText('日报已生成')).toBeTruthy()
    expect(hoisted.list).toHaveBeenCalledTimes(1)

    await act(async () => {
      await refreshNotifications(client)
    })
    expect(hoisted.list).toHaveBeenCalledTimes(2)
  })
})

// 一个最小的服务端：处理 / 推迟 / 已读会改它手里的列表，计数从列表现算。
describe('通知操作：立即生效、可撤销、失败有提示', () => {
  let rows: NotificationItem[]
  const toasts = () => useToastStore.getState().items
  const settle = (): Promise<void> =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
  const menu = (title: string): void => {
    const row = screen.getByText(title).closest<HTMLElement>('[data-notification-row]')
    fireEvent.click(row!.querySelector('[aria-label="更多操作"]')!)
  }
  const resolveRow = (title: string): void => {
    menu(title)
    fireEvent.click(screen.getByRole('menuitem', { name: /标为已处理/ }))
  }

  beforeEach(() => {
    rows = ITEMS
    const perCategory = (items: NotificationItem[]) => ({
      action_required: items.filter((i) => i.category === 'action_required').length,
      reviews: 0,
      results: items.filter((i) => i.category === 'results').length,
      system: 0
    })
    hoisted.list.mockImplementation(async () => listResult(rows))
    hoisted.unreadCount.mockImplementation(async () => {
      const unread = rows.filter((i) => i.readAt === null)
      return {
        total: unread.length,
        byCategory: perCategory(unread),
        bySeverity: { info: unread.length, warn: 0, critical: 0 },
        openByCategory: perCategory(rows)
      }
    })
    const remove = async (id: number): Promise<void> => {
      rows = rows.filter((i) => i.id !== id)
    }
    hoisted.resolve.mockImplementation(remove)
    hoisted.snooze.mockImplementation(remove)
    hoisted.markRead.mockImplementation(async (id: number) => {
      rows = rows.map((i) => (i.id === id ? { ...i, readAt: NOW } : i))
    })
    hoisted.readAll.mockImplementation(async () => {
      rows = rows.map((i) => ({ ...i, readAt: NOW }))
      return { updated: 2 }
    })
  })

  test('标为已处理：行和未读数立刻变，8 秒内不发请求；到期提交后不闪回', async () => {
    renderPanel(makeClient())
    expect(await screen.findByText('未读 2')).toBeTruthy()
    resolveRow('日报已生成')
    expect(screen.queryByText('日报已生成')).toBeNull()
    expect(await screen.findByText('未读 1')).toBeTruthy()
    expect(toasts()[0]).toMatchObject({ title: '已处理「日报已生成」', ttlMs: 8000 })
    expect(hoisted.resolve).not.toHaveBeenCalled()

    act(() => flushDeferredCommits())
    expect(hoisted.resolve).toHaveBeenCalledWith(1)
    await settle()
    expect(screen.queryByText('日报已生成')).toBeNull()
    expect(screen.getByText('未读 1')).toBeTruthy()
  })

  test('撤销：通知和未读数回来，请求从未发出', async () => {
    renderPanel(makeClient())
    expect(await screen.findByText('未读 2')).toBeTruthy()
    resolveRow('日报已生成')
    act(() => void undoLatestToast())
    expect(screen.getByText('日报已生成')).toBeTruthy()
    expect(await screen.findByText('未读 2')).toBeTruthy()
    act(() => flushDeferredCommits())
    await settle()
    expect(hoisted.resolve).not.toHaveBeenCalled()
  })

  test('稍后提醒：提示写明是哪条、推迟到什么时候', async () => {
    renderPanel(makeClient())
    await screen.findByText('日报已生成')
    menu('日报已生成')
    fireEvent.click(screen.getByRole('menuitem', { name: /稍后提醒/ }))
    fireEvent.click(screen.getByRole('menuitem', { name: '明天早上' }))
    expect(toasts()[0]?.title).toMatch(/^已推迟到 \d+\/\d+ 08:00$/)
    expect(toasts()[0]?.detail).toBe('日报已生成')
    act(() => flushDeferredCommits())
    expect(hoisted.snooze).toHaveBeenCalledWith(1, expect.any(Number))
    await settle()
  })

  test('🔴 面板已经关掉才提交：再打开不会先闪出那一条', async () => {
    const client = makeClient()
    renderPanel(client)
    await screen.findByText('日报已生成')
    resolveRow('日报已生成')
    cleanup()
    act(() => flushDeferredCommits())
    await settle()
    renderPanel(client)
    expect(screen.queryByText('日报已生成')).toBeNull()
    expect(screen.getByText('有一条审批待处理')).toBeTruthy()
    await settle()
  })

  test('🔴 窗口内同一件事又发生了：不关掉，带着新的次数和未读放回来', async () => {
    const client = makeClient()
    renderPanel(client)
    await screen.findByText('日报已生成')
    resolveRow('日报已生成')
    rows = rows.map((i) => (i.id === 1 ? { ...i, recurrenceNo: 2, lastEventAt: NOW } : i))
    await act(() => refreshNotifications(client))
    expect(screen.queryByText('日报已生成')).toBeNull()

    act(() => flushDeferredCommits())
    await settle()
    expect(hoisted.resolve).not.toHaveBeenCalled()
    expect(screen.getByText('日报已生成')).toBeTruthy()
    expect(screen.getByText('×2')).toBeTruthy()
    expect(screen.getByText('未读 2')).toBeTruthy()
  })

  test('提交失败：通知放回来，提示原因；别处已经处理掉的不算失败', async () => {
    renderPanel(makeClient())
    await screen.findByText('日报已生成')
    hoisted.resolve.mockRejectedValueOnce(new TypeError('fetch failed'))
    resolveRow('日报已生成')
    act(() => flushDeferredCommits())
    await waitFor(() =>
      expect(toasts()[0]).toMatchObject({
        variant: 'error',
        title: '没能标为已处理 · 通知已放回列表'
      })
    )
    expect(screen.getByText('日报已生成')).toBeTruthy()

    __resetToastStore()
    hoisted.resolve.mockImplementationOnce(async () => {
      rows = rows.filter((i) => i.id !== 1)
      throw Object.assign(new Error('closed'), { code: 'E_INVALID_STATE' })
    })
    resolveRow('日报已生成')
    act(() => flushDeferredCommits())
    await settle()
    expect(toasts()).toEqual([])
    expect(screen.queryByText('日报已生成')).toBeNull()
  })

  test('标已读：未读点立刻消失；失败时恢复并提示', async () => {
    renderPanel(makeClient())
    expect(await screen.findByText('未读 2')).toBeTruthy()
    let fail: (error: Error) => void = () => {}
    hoisted.markRead.mockImplementationOnce(
      () => new Promise((_resolve, reject) => void (fail = reject))
    )
    fireEvent.click(screen.getByText('日报已生成'))
    expect(await screen.findByText('未读 1')).toBeTruthy()
    expect(screen.getAllByText('未读')).toHaveLength(1)

    await act(async () => fail(new TypeError('fetch failed')))
    expect(await screen.findByText('未读 2')).toBeTruthy()
    expect(toasts()[0]).toMatchObject({
      variant: 'error',
      title: '没能标为已读 · 已恢复未读状态'
    })
  })

  test('全部标为已读：立刻清零，不等请求回来', async () => {
    renderPanel(makeClient())
    expect(await screen.findByText('未读 2')).toBeTruthy()
    hoisted.readAll.mockImplementationOnce(() => new Promise(() => {}))
    fireEvent.click(panelMenu(/全部标为已读/))
    await waitFor(() => expect(screen.queryAllByText('未读')).toHaveLength(0))
    expect(screen.queryByText(/^未读 \d/)).toBeNull()
  })

  test('首次加载失败：说明原因，可以重新加载；不显示「没有新通知」', async () => {
    hoisted.list.mockRejectedValueOnce(new TypeError('fetch failed'))
    renderPanel(makeClient())
    expect(await screen.findByText('通知没加载出来')).toBeTruthy()
    expect(screen.queryByText('没有新通知')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.reload') }))
    expect(await screen.findByText('日报已生成')).toBeTruthy()
  })

  test('刷新失败：已有的通知留着，提示内容可能不是最新', async () => {
    const client = makeClient()
    renderPanel(client)
    await screen.findByText('日报已生成')
    hoisted.list.mockRejectedValueOnce(new TypeError('fetch failed'))
    await act(async () => {
      await refreshNotifications(client)
    })
    expect(await screen.findByRole('status')).toBeTruthy()
    expect(screen.getByText('日报已生成')).toBeTruthy()
    expect(screen.queryByText('通知没加载出来')).toBeNull()
  })
})
