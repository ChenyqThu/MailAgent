// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import i18n from '@shared/i18n'
import { TodayReplyThreadRow } from '@shared/components/today/TodayReplyThreadRow'
import { buildReplyItems, type TodaySectionItem } from '@shared/components/today/todaySections'
import { replyThreadIds, useReplyDismiss } from '@shared/components/today/useReplyDismiss'
import { useReplyDone } from '@shared/components/today/useReplyDone'
import { qk } from '@shared/lib/queryKeys'
import { __resetToastStore, undoLatestToast, useToastStore } from '@shared/state/toast'
import type { TodayData, TodayReplyItem } from '@shared/api/types'

const { dismiss, undo, get, flag, listByThread } = vi.hoisted(() => ({
  dismiss: vi.fn(),
  undo: vi.fn(),
  get: vi.fn(),
  flag: vi.fn(),
  listByThread: vi.fn()
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ today: { dismiss, undo, get }, email: { flag, listByThread } })
}))

/** 和今日页一样接上两条写入的行。 */
function LiveRow({
  item,
  onOpen = () => {}
}: {
  item: TodaySectionItem
  onOpen?(item: TodaySectionItem): void
}): React.ReactElement {
  const dismissReply = useReplyDismiss()
  const markDone = useReplyDone()
  return (
    <TodayReplyThreadRow
      item={item}
      onOpen={onOpen}
      onReply={() => {}}
      onDone={(target) => markDone.mutate(target)}
      onDismiss={(target) => dismissReply.mutate(replyThreadIds(target))}
    />
  )
}
await i18n.changeLanguage('zh-CN')
beforeEach(() => {
  dismiss.mockReset().mockResolvedValue({ operationId: 'op-1' })
  undo.mockReset().mockResolvedValue({ operationId: 'op-1' })
  get.mockReset()
  flag.mockReset().mockResolvedValue({ updated_ids: [2] })
  listByThread.mockReset().mockResolvedValue([])
})
afterEach(() => {
  cleanup()
  __resetToastStore()
})

test('默认折叠；展开打开具体邮件；整组只提交当前 IDs，toast 可撤销', async () => {
  const message: TodayReplyItem = {
    id: 'mail:1',
    source: 'mail',
    title: '确认报价',
    meta: 'Alice',
    action: '需要回复',
    why: '需要回复',
    atIso: '2026-09-09T00:00:00Z',
    waitedMs: 3600000,
    actionable: true,
    link: { kind: 'mail', internalId: 1 }
  }
  const second: TodayReplyItem = {
    ...message,
    id: 'mail:2',
    meta: 'Bob',
    link: { kind: 'mail', internalId: 2 }
  }
  const item = buildReplyItems(
    [
      { ...second, id: 'thread:t', threadId: 't', internalIds: [1, 2], messages: [second, message] }
    ],
    i18n.t
  )[0]
  const onOpen = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <LiveRow item={item} onOpen={onOpen} />
    </QueryClientProvider>
  )
  expect(screen.queryByText('Alice · 确认报价')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '2 封待回邮件' }))
  fireEvent.click(screen.getByText('Alice · 确认报价'))
  expect(onOpen).toHaveBeenCalledWith(
    expect.objectContaining({ link: { kind: 'mail', internalId: 1 } })
  )
  // 第一个是整条线程的，后面是展开的每一封。
  fireEvent.click(screen.getAllByRole('button', { name: '无需回复' })[0])
  await waitFor(() => expect(dismiss).toHaveBeenCalledWith([1, 2]))
  await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
  useToastStore.getState().items[0].action?.onClick()
  await waitFor(() => expect(undo).toHaveBeenCalledWith('op-1'))
  client.clear()
})

// today_contacts-15 ——「无需回复」是乐观更新：点下去行就消失，不等服务端，也不把整组按钮禁用。
describe('处理完的行乐观消失', () => {
  // 真实缓存键带时区和日界（qk.today.aggregate），不是 ['today'] 这个精确键。
  const KEY = qk.today.aggregate('Asia/Shanghai', 1_765_000_000_000)

  function mail(internalId: number, meta: string, waitedMs: number): TodayReplyItem {
    return {
      id: `mail:${internalId}`,
      source: 'mail',
      title: `主题 ${internalId}`,
      meta,
      action: '需要回复',
      why: `需要回复 · ${meta}`,
      atIso: new Date(1_765_000_000_000 - waitedMs).toISOString(),
      waitedMs,
      actionable: true,
      link: { kind: 'mail', internalId }
    }
  }

  // 与服务端聚合口径一致：行取最新一封，等龄和理由取最早一封，messages 新的在前。
  function thread(id: string, oldestFirst: TodayReplyItem[]): TodayReplyItem {
    const oldest = oldestFirst[0]
    const latest = oldestFirst[oldestFirst.length - 1]
    return {
      ...latest,
      id: `thread:${id}`,
      threadId: id,
      waitedMs: oldest.waitedMs,
      oldestAtIso: oldest.atIso,
      action: oldest.action,
      why: oldest.why,
      pendingCount: oldestFirst.length,
      internalIds: oldestFirst.map((m) => m.link.internalId),
      messages: [...oldestFirst].reverse()
    }
  }

  let server: TodayData
  let client: QueryClient

  function Rows(): React.ReactElement {
    const q = useQuery({ queryKey: KEY, queryFn: () => get() as Promise<TodayData> })
    return (
      <>
        {buildReplyItems(q.data?.reply ?? [], i18n.t).map((item) => (
          <LiveRow key={item.id} item={item} />
        ))}
      </>
    )
  }

  function renderRows(): void {
    client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } }
    })
    client.setQueryData(KEY, server)
    render(
      <QueryClientProvider client={client}>
        <Rows />
      </QueryClientProvider>
    )
  }

  const threadCount = (): number => screen.queryAllByTestId('today-reply-thread').length

  function clickOnThread(index: number, name: string): void {
    const row = screen.getAllByTestId('today-reply-thread')[index]
    fireEvent.click(within(row).getAllByRole('button', { name })[0])
  }
  const dismissWholeThread = (index: number): void => clickOnThread(index, '无需回复')

  beforeEach(() => {
    server = {
      nextHardPoint: null,
      reply: [
        thread('a', [mail(1, 'Alice', 7_200_000), mail(2, 'Bob', 3_600_000)]),
        thread('b', [mail(3, 'Carol', 1_800_000)])
      ]
    }
    get.mockImplementation(async () => server)
  })

  test('请求还没返回，行就已经消失；其余行的按钮不被禁用', async () => {
    let finish!: (value: { operationId: string }) => void
    dismiss.mockImplementation(() => new Promise((resolve) => (finish = resolve)))
    renderRows()
    expect(threadCount()).toBe(2)

    dismissWholeThread(0)
    await waitFor(() => expect(threadCount()).toBe(1))
    expect(dismiss).toHaveBeenCalledWith([1, 2])
    expect(useToastStore.getState().items).toHaveLength(0)
    expect(screen.getByRole('button', { name: '无需回复' }).hasAttribute('disabled')).toBe(false)

    server = { ...server, reply: server.reply.slice(1) }
    await act(async () => finish({ operationId: 'op-1' }))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(threadCount()).toBe(1)
  })

  test('只标线程里的一封：线程行留下，换成剩下的那封', async () => {
    // 请求一直不返回，断言的就是乐观改写后的缓存，不是重拉回来的数据。
    dismiss.mockImplementation(() => new Promise(() => {}))
    renderRows()
    fireEvent.click(screen.getByRole('button', { name: '2 封待回邮件' }))
    // messages 新的在前：第一条「无需回复」对应 Bob（id 2），也就是行上显示的那封。
    fireEvent.click(screen.getAllByRole('button', { name: '无需回复' })[1])
    await waitFor(() => expect(dismiss).toHaveBeenCalledWith([2]))
    const [row] = client.getQueryData<TodayData>(KEY)!.reply
    expect(threadCount()).toBe(2)
    expect(row.id).toBe('thread:a')
    expect(row.internalIds).toEqual([1])
    expect(row.pendingCount).toBe(1)
    expect(row.meta).toBe('Alice')
    expect(row.link.internalId).toBe(1)
    expect(row.messages?.map((m) => m.link.internalId)).toEqual([1])
  })

  test('失败：行回到原位，标题说是哪个动作没成功，「重试」再发一次', async () => {
    dismiss.mockRejectedValueOnce(Object.assign(new Error('fetch failed'), { code: 'E_NETWORK' }))
    renderRows()
    dismissWholeThread(0)
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(threadCount()).toBe(2)
    const [toast] = useToastStore.getState().items
    expect([toast.variant, toast.title]).toEqual(['error', '没能标为无需回复'])
    expect(toast.detail).toContain('连不上 MailAgent 后台服务')
    expect(toast.action?.label).toBe('重试')
    toast.action!.onClick()
    await waitFor(() => expect(dismiss).toHaveBeenCalledTimes(2))
  })

  test('撤销（⌘Z 同一路径）：行立刻回来，再调反向接口', async () => {
    renderRows()
    dismissWholeThread(0)
    server = { ...server, reply: server.reply.slice(1) }
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    expect(useToastStore.getState().items[0].action?.kind).toBe('undo')
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(threadCount()).toBe(1)

    let finishUndo!: (value: { operationId: string }) => void
    undo.mockImplementation(() => new Promise((resolve) => (finishUndo = resolve)))
    act(() => {
      expect(undoLatestToast()).toBe(true)
    })
    expect(undo).toHaveBeenCalledWith('op-1')
    // 反向接口还没返回，行已经回来了。
    await waitFor(() => expect(threadCount()).toBe(2))

    server = {
      ...server,
      reply: [
        thread('a', [mail(1, 'Alice', 7_200_000), mail(2, 'Bob', 3_600_000)]),
        ...server.reply
      ]
    }
    await act(async () => finishUndo({ operationId: 'op-1' }))
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(threadCount()).toBe(2)
  })

  describe('「已完成」', () => {
    const DONE = { isFlagged: false, processingStatus: '已完成', cascadeThread: true }

    beforeEach(() => {
      const all = server
      dismiss.mockImplementation(async () => {
        server = { ...all, reply: all.reply.slice(1) }
        return { operationId: 'op-1' }
      })
      undo.mockImplementation(async () => {
        server = all
        return { operationId: 'op-1' }
      })
    })

    test('整条线程标记完成，同时从待回复里去掉，只弹一条提示', async () => {
      renderRows()
      clickOnThread(0, '已完成')
      await waitFor(() => expect(threadCount()).toBe(1))
      await waitFor(() => expect(flag).toHaveBeenCalledWith(2, DONE))
      expect(dismiss).toHaveBeenCalledWith([1, 2])
      await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
      expect(useToastStore.getState().items[0].title).toBe('已标记完成')
    })

    test('撤销一次：行回来，最新一封的状态、被一并摘掉的旗都还原', async () => {
      listByThread.mockResolvedValue([
        { internal_id: 1, is_flagged: true },
        { internal_id: 2, is_flagged: true },
        { internal_id: 9, is_flagged: false }
      ])
      flag.mockResolvedValueOnce({
        updated_ids: [2],
        previous: [{ internal_id: 2, is_read: false, is_flagged: true, processing_status: null }]
      })
      renderRows()
      clickOnThread(0, '已完成')
      await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
      flag.mockClear()
      act(() => {
        expect(undoLatestToast()).toBe(true)
      })
      await waitFor(() => expect(undo).toHaveBeenCalledWith('op-1'))
      expect(flag.mock.calls).toEqual([
        [2, { isFlagged: true, processingStatus: '已同步' }],
        [1, { isFlagged: true }]
      ])
      await waitFor(() => expect(threadCount()).toBe(2))
    })

    test('标记完成没写成：待回复那一半撤回，行回到原位', async () => {
      flag.mockRejectedValueOnce(Object.assign(new Error('fetch failed'), { code: 'E_NETWORK' }))
      renderRows()
      clickOnThread(0, '已完成')
      await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
      expect(undo).toHaveBeenCalledWith('op-1')
      expect(threadCount()).toBe(2)
      expect(useToastStore.getState().items[0].title).toBe('没能标记完成')
    })
  })
})
