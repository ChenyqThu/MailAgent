// @vitest-environment happy-dom
//
// 乐观更新的统一流程：先改缓存（列表 + 详情，按前缀匹配），失败回滚并说人话，
// 结束后只重拉受影响的键；成功后的「撤销」先恢复界面再调反向接口。几次写入重叠时，
// 一次结束或回滚不能把别的写入已经改好的行带回来。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import {
  notifyManager,
  QueryClient,
  QueryClientProvider,
  useQuery
} from '@tanstack/react-query'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

interface Row {
  id: number
  done: boolean
}

function setup(mutationFn: (id: number) => Promise<string>, retryable = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData<Row[]>(
    ['rows', 'list', 'a'],
    [
      { id: 1, done: false },
      { id: 2, done: false }
    ]
  )
  client.setQueryData<Row[]>(['rows', 'list', 'b'], [{ id: 1, done: false }])
  client.setQueryData<Row>(['rows', 'detail', 1], { id: 1, done: false })
  const onSuccess = vi.fn()
  const onError = vi.fn()
  const hook = renderHook(
    () =>
      useOptimisticMutation<string, number>({
        mutationFn,
        optimistic: (id) => [
          patchCache<Row[]>(['rows', 'list'], (rows) => rows.filter((r) => r.id !== id)),
          patchCache<Row>(['rows', 'detail', id], (row) => ({ ...row, done: true })),
          patchCache<Row>(['rows', 'detail', 999], (row) => ({ ...row, done: true }))
        ],
        errorTitle: '没能标记完成',
        retryable,
        onSuccess,
        onError
      }),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      )
    }
  )
  return { client, hook, onSuccess, onError }
}

beforeEach(() => {
  __resetToastStore()
})

afterEach(() => {
  cleanup()
})

describe('useOptimisticMutation', () => {
  test('请求返回之前缓存就已改好：前缀下每条列表缓存和详情都改，没加载过的缓存不会被造出来', async () => {
    let finish!: (v: string) => void
    const { client, hook } = setup(() => new Promise<string>((resolve) => (finish = resolve)))
    act(() => hook.result.current.mutate(1))
    await waitFor(() =>
      expect(client.getQueryData<Row[]>(['rows', 'list', 'a'])).toEqual([{ id: 2, done: false }])
    )
    expect(client.getQueryData<Row[]>(['rows', 'list', 'b'])).toEqual([])
    expect(client.getQueryData<Row>(['rows', 'detail', 1])).toEqual({ id: 1, done: true })
    expect(client.getQueryData(['rows', 'detail', 999])).toBeUndefined()
    await act(async () => finish('ok'))
  })

  test('失败：缓存回到改之前，提示写清哪个动作没成功和原因', async () => {
    const { client, hook, onError } = setup(() => Promise.reject(new Error('boom')))
    act(() => hook.result.current.mutate(1))
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1))
    expect(client.getQueryData<Row[]>(['rows', 'list', 'a'])).toHaveLength(2)
    expect(client.getQueryData<Row[]>(['rows', 'list', 'b'])).toHaveLength(1)
    expect(client.getQueryData<Row>(['rows', 'detail', 1])).toEqual({ id: 1, done: false })
    const [toast] = useToastStore.getState().items
    expect([toast.variant, toast.title, toast.detail]).toEqual([
      'error',
      '没能标记完成',
      'errors.generic'
    ])
    expect(toast.action?.label).toBe('common.copyDetails')
  })

  test('retryable：失败提示带「重试」，点了会用同样的参数再试一次', async () => {
    const mutationFn = vi
      .fn<(id: number) => Promise<string>>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce('ok')
    const { hook, onSuccess } = setup(mutationFn, true)
    act(() => hook.result.current.mutate(1))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    const [toast] = useToastStore.getState().items
    expect(toast.action?.label).toBe('common.retry')
    expect(toast.secondaryAction?.label).toBe('common.copyDetails')
    act(() => useToastStore.getState().runAction(toast.id))
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1))
    expect(mutationFn).toHaveBeenNthCalledWith(2, 1, expect.anything())
  })

  test('errorTitle 传函数：按各自的参数写标题，重叠的几次失败各提示一次', async () => {
    const client = new QueryClient()
    const { result } = renderHook(
      () =>
        useOptimisticMutation<string, number>({
          mutationFn: () => Promise.reject(new Error('boom')),
          optimistic: () => [],
          errorTitle: (id) => `第 ${id} 条没成功`
        }),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        )
      }
    )
    act(() => {
      result.current.mutate(1)
      result.current.mutate(2)
    })
    await waitFor(() =>
      expect(useToastStore.getState().items.map((toast) => toast.title)).toEqual([
        '第 1 条没成功',
        '第 2 条没成功'
      ])
    )
  })

  test('成功：只让改过的键失效', async () => {
    const { client, hook, onSuccess } = setup(() => Promise.resolve('ok'))
    client.setQueryData(['other'], 'untouched')
    act(() => hook.result.current.mutate(1))
    await waitFor(() =>
      expect(client.getQueryState(['rows', 'list', 'a'])?.isInvalidated).toBe(true)
    )
    expect(client.getQueryState(['rows', 'detail', 1])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['other'])?.isInvalidated).toBe(false)
    expect(onSuccess.mock.calls[0].slice(0, 2)).toEqual(['ok', 1])
  })

  test('exact：只改、只取消、只重拉这一个键，它下面挂着的数据不受影响', async () => {
    const { client } = setup(() => Promise.resolve('ok'))
    client.setQueryData(['mail', 1], { read: false })
    client.setQueryData(['mail', 1, 'body'], { read: false })
    let finishBody!: (v: string) => void
    const attachments = client.fetchQuery({
      queryKey: ['mail', 1, 'attachments'],
      queryFn: () => new Promise<string>((resolve) => (finishBody = resolve))
    })
    const { result } = renderHook(
      () =>
        useOptimisticMutation<string>({
          mutationFn: () => Promise.resolve('ok'),
          optimistic: () => [patchCache(['mail', 1], () => ({ read: true }), { exact: true })],
          errorTitle: 'x'
        }),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        )
      }
    )
    act(() => result.current.mutate())
    await waitFor(() => expect(client.getQueryState(['mail', 1])?.isInvalidated).toBe(true))
    expect(client.getQueryData(['mail', 1])).toEqual({ read: true })
    expect(client.getQueryData(['mail', 1, 'body'])).toEqual({ read: false })
    expect(client.getQueryState(['mail', 1, 'body'])?.isInvalidated).toBe(false)
    finishBody('a.pdf')
    await expect(attachments).resolves.toBe('a.pdf')
  })

  test('optimistic 的 update 抛错：按失败提示，之后的写入照常重拉', async () => {
    const { client, hook } = setup(() => Promise.resolve('ok'))
    client.setQueryData(['rows', 'list', 'broken'], { not: 'a list' })
    act(() => hook.result.current.mutate(1))
    await waitFor(() => expect(useToastStore.getState().items[0]?.title).toBe('没能标记完成'))
    client.removeQueries({ queryKey: ['rows', 'list', 'broken'] })
    act(() => hook.result.current.mutate(1))
    await waitFor(() =>
      expect(client.getQueryState(['rows', 'list', 'a'])?.isInvalidated).toBe(true)
    )
  })
})

describe('useOptimisticMutation —— 几次写入重叠', () => {
  interface Write {
    ids: number[]
    finish(): Promise<void>
    fail(): Promise<void>
  }

  // react-query 默认攒到下一个宏任务才通知组件，中间的闪回会被合并掉。改成每次变化都通知，
  // 这里要看的就是每一步渲染出来的样子。
  beforeEach(() => notifyManager.setScheduler(queueMicrotask))
  afterEach(() => notifyManager.setScheduler((callback) => setTimeout(callback, 0)))

  const step = (run: () => void): Promise<void> => act(async () => run())

  /** 列表有人订阅（失效会真的重拉），服务端的写入由测试决定什么时候完成。 */
  function setupList() {
    let server = [1, 2, 3]
    const writes: Write[] = []
    const undoWrites: Array<() => Promise<void>> = []
    /** 列表每次变化后的样子。 */
    const seen: number[][] = []
    const fetchList = vi.fn(async () => [...server])
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const contexts = new Map<number, { undo(write: () => Promise<unknown>): Promise<unknown> }>()

    renderHook(
      () => {
        const { data } = useQuery({ queryKey: ['rows', 'list'], queryFn: fetchList })
        if (data && seen.at(-1)?.join() !== data.join()) seen.push(data)
      },
      { wrapper }
    )
    const hook = renderHook(
      () =>
        useOptimisticMutation<void, number>({
          mutationFn: (id) =>
            new Promise<void>((resolve, reject) => {
              writes.push({
                ids: [id],
                finish: () =>
                  step(() => {
                    server = server.filter((row) => row !== id)
                    resolve()
                  }),
                fail: () => step(() => reject(new Error('boom')))
              })
            }),
          optimistic: (id) => [
            patchCache<number[]>(['rows', 'list'], (rows) => rows.filter((row) => row !== id))
          ],
          errorTitle: '没能标记完成',
          onSuccess: (_data, id, context) => void contexts.set(id, context)
        }),
      { wrapper }
    )
    function wrapper({ children }: { children: React.ReactNode }): React.ReactElement {
      return <QueryClientProvider client={client}>{children}</QueryClientProvider>
    }

    return {
      client,
      seen,
      fetchList,
      start: (id: number): Promise<void> => step(() => hook.result.current.mutate(id)),
      write: (id: number): Write => writes.find((w) => w.ids.includes(id))!,
      /** 撤销 id：反向接口要等 `finishUndo` 才完成。 */
      undo: (id: number): Promise<void> =>
        step(() => {
          void contexts.get(id)!.undo(
            () =>
              new Promise<void>((resolve) => {
                undoWrites.push(() =>
                  step(() => {
                    server = [...server, id].sort()
                    resolve()
                  })
                )
              })
          )
        }),
      finishUndo: (): Promise<void> => undoWrites.shift()!(),
      settled: (): Promise<void> =>
        waitFor(() => {
          expect(client.isFetching()).toBe(0)
          expect(client.isMutating()).toBe(0)
        })
    }
  }

  test('A 结束时 B 还在途：B 的行不会闪回来；全部结束后只重拉一次', async () => {
    const list = setupList()
    await waitFor(() => expect(list.seen).toEqual([[1, 2, 3]]))
    await list.start(1)
    await list.start(2)
    expect(list.seen.at(-1)).toEqual([3])
    await list.write(1).finish()
    expect(list.fetchList).toHaveBeenCalledTimes(1)
    await list.write(2).finish()
    await list.settled()
    expect(list.seen).toEqual([[1, 2, 3], [2, 3], [3]])
    expect(list.fetchList).toHaveBeenCalledTimes(2)
  })

  test('A 失败回滚时 B 还在途：只有 A 的行回来', async () => {
    const list = setupList()
    await waitFor(() => expect(list.seen).toHaveLength(1))
    await list.start(1)
    await list.start(2)
    await list.write(1).fail()
    expect(list.seen.at(-1)).toEqual([1, 3])
    await list.write(2).finish()
    await list.settled()
    expect(list.seen).toEqual([[1, 2, 3], [2, 3], [3], [1, 3]])
  })

  test('A、B 先后失败：两行都回来', async () => {
    const list = setupList()
    await waitFor(() => expect(list.seen).toHaveLength(1))
    await list.start(1)
    await list.start(2)
    await list.write(1).fail()
    await list.write(2).fail()
    await list.settled()
    expect(list.seen).toEqual([[1, 2, 3], [2, 3], [3], [1, 3], [1, 2, 3]])
  })

  test('撤销较早的 A：B 保持已改的状态，反向接口返回之前 A 的行也不会又消失', async () => {
    const list = setupList()
    await waitFor(() => expect(list.seen).toHaveLength(1))
    await list.start(1)
    await list.write(1).finish()
    await list.settled()
    await list.start(2)
    await list.undo(1)
    expect(list.seen.at(-1)).toEqual([1, 3])
    // 这时重拉只会拿到「A 还没撤销」的旧数据。
    await list.write(2).finish()
    expect(list.seen.at(-1)).toEqual([1, 3])
    await list.finishUndo()
    await list.settled()
    expect(list.seen).toEqual([[1, 2, 3], [2, 3], [3], [1, 3]])
  })

  test('别的键上有写入在途：不耽误这一组键重拉', async () => {
    const list = setupList()
    await waitFor(() => expect(list.seen).toHaveLength(1))
    const other = renderHook(
      () =>
        useOptimisticMutation<void>({
          mutationFn: () => new Promise(() => {}),
          optimistic: () => [patchCache(['calendar'], (d) => d)],
          errorTitle: 'x'
        }),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={list.client}>{children}</QueryClientProvider>
        )
      }
    )
    await step(() => other.result.current.mutate())
    await list.start(1)
    await list.write(1).finish()
    await waitFor(() => expect(list.fetchList).toHaveBeenCalledTimes(2))
  })
})
