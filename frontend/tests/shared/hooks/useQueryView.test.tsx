// @vitest-environment happy-dom
//
// 读取的五种状态：读取中、失败、内容可能过期都不能落进「空」。这里守住归类规则，以及计数
// 在读取中和失败时拿不到数字。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'

import { useAsyncView } from '@shared/hooks/useAsyncView'
import { knownCount, queryView, type QueryViewSource } from '@shared/hooks/useQueryView'

afterEach(() => {
  cleanup()
})

function source<T>(over: Partial<QueryViewSource<T>>): QueryViewSource<T> {
  return {
    data: undefined,
    error: null,
    isError: false,
    isFetching: false,
    dataUpdatedAt: 0,
    refetch: () => undefined,
    ...over
  }
}

describe('queryView', () => {
  test('还没读到：pending，不是空', () => {
    expect(queryView(source<string[]>({ isFetching: true })).status).toBe('pending')
    // 还没启用的查询（enabled: false）也没读到。
    expect(queryView(source<string[]>({})).status).toBe('pending')
  })

  test('没读出来、手里没有内容：error，带重新加载和进行中状态', () => {
    const refetch = vi.fn()
    const failure = new Error('boom')
    const view = queryView(source<string[]>({ isError: true, error: failure, refetch }))
    expect(view).toMatchObject({ status: 'error', error: failure, retrying: false })
    if (view.status !== 'error') throw new Error('unreachable')
    view.retry()
    expect(refetch).toHaveBeenCalledTimes(1)
    expect(
      queryView(source<string[]>({ isError: true, error: failure, isFetching: true }))
    ).toMatchObject({ status: 'error', retrying: true })
  })

  test('刷新失败但上一次的内容还在：stale，带内容和取得时刻', () => {
    const failure = new Error('offline')
    const view = queryView(
      source({ data: ['a'], isError: true, error: failure, dataUpdatedAt: 1234 })
    )
    expect(view).toMatchObject({ status: 'stale', data: ['a'], error: failure, updatedAt: 1234 })
  })

  test('上一次读到的是空、刷新又失败：按没读出来处理，不能再说「没有」', () => {
    const view = queryView(source<string[]>({ data: [], isError: true, error: new Error('x') }))
    expect(view.status).toBe('error')
  })

  test('确认读到了：空数组是 empty，有内容是 ready', () => {
    expect(queryView(source<string[]>({ data: [] }))).toEqual({ status: 'empty', data: [] })
    expect(queryView(source({ data: ['a'] }))).toEqual({ status: 'ready', data: ['a'] })
  })

  test('不是数组的数据默认不算空；可以自己说什么算空', () => {
    expect(queryView(source({ data: { rows: [] as string[] } })).status).toBe('ready')
    expect(
      queryView(source({ data: { rows: [] as string[] } }), { isEmpty: (d) => d.rows.length === 0 })
        .status
    ).toBe('empty')
    expect(queryView(source({ data: 0 })).status).toBe('ready')
  })

  test('下一页没读出来：已读到的内容不算过期', () => {
    const view = queryView(
      source({ data: ['a'], isError: true, error: new Error('x'), isFetchNextPageError: true })
    )
    expect(view).toEqual({ status: 'ready', data: ['a'] })
  })
})

describe('knownCount', () => {
  const count = (rows: string[]): number => rows.length

  test('读取中和没读出来时没有数字', () => {
    expect(knownCount(queryView(source<string[]>({})), count)).toBeNull()
    expect(
      knownCount(queryView(source<string[]>({ isError: true, error: new Error('x') })), count)
    ).toBeNull()
  })

  test('读到了才有数字：空是 0，内容可能过期时按手里的算', () => {
    expect(knownCount(queryView(source<string[]>({ data: [] })), count)).toBe(0)
    expect(knownCount(queryView(source({ data: ['a', 'b'] })), count)).toBe(2)
    expect(
      knownCount(
        queryView(source({ data: ['a', 'b', 'c'], isError: true, error: new Error('x') })),
        count
      )
    ).toBe(3)
  })
})

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('useAsyncView', () => {
  test('读取中是 pending，读到后是 ready 或 empty', async () => {
    const first = deferred<string[]>()
    const { result } = renderHook(() => useAsyncView(() => first.promise, []))
    expect(result.current.status).toBe('pending')
    await act(async () => first.resolve(['a']))
    expect(result.current).toMatchObject({ status: 'ready', data: ['a'] })

    const { result: empty } = renderHook(() => useAsyncView(() => Promise.resolve([]), []))
    await waitFor(() => expect(empty.current.status).toBe('empty'))
  })

  test('第一次就没读出来：error，重新加载后读到', async () => {
    const load = vi
      .fn<() => Promise<string[]>>()
      .mockRejectedValueOnce(new Error('ipc down'))
      .mockResolvedValueOnce(['a'])
    const { result } = renderHook(() => useAsyncView(load, []))
    await waitFor(() => expect(result.current.status).toBe('error'))
    act(() => result.current.reload())
    await waitFor(() => expect(result.current).toMatchObject({ status: 'ready', data: ['a'] }))
    expect(load).toHaveBeenCalledTimes(2)
  })

  test('load 同步抛错也归成 error', async () => {
    const { result } = renderHook(() =>
      useAsyncView<string[]>(() => {
        throw new Error('no bridge')
      }, [])
    )
    await waitFor(() => expect(result.current.status).toBe('error'))
  })

  test('reload 失败时保留上一次的内容，标成可能过期', async () => {
    const load = vi
      .fn<() => Promise<string[]>>()
      .mockResolvedValueOnce(['a'])
      .mockRejectedValueOnce(new Error('offline'))
    const { result } = renderHook(() => useAsyncView(load, []))
    await waitFor(() => expect(result.current.status).toBe('ready'))
    act(() => result.current.reload())
    await waitFor(() => expect(result.current.status).toBe('stale'))
    expect(result.current).toMatchObject({ data: ['a'] })
  })

  test('依赖变了：丢掉旧内容回到 pending，旧请求晚到的结果不算数', async () => {
    const byKey: Record<string, Deferred<string[]>> = { a: deferred(), b: deferred() }
    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => useAsyncView(() => byKey[id].promise, [id]),
      { initialProps: { id: 'a' } }
    )
    rerender({ id: 'b' })
    await waitFor(() => expect(result.current.status).toBe('pending'))
    await act(async () => byKey.a.resolve(['from a']))
    expect(result.current.status).toBe('pending')
    await act(async () => byKey.b.resolve(['from b']))
    expect(result.current).toMatchObject({ status: 'ready', data: ['from b'] })
  })

  test('卸载后才回来的结果不再写状态', async () => {
    const pending = deferred<string[]>()
    const { result, unmount } = renderHook(() => useAsyncView(() => pending.promise, []))
    unmount()
    await act(async () => pending.resolve(['late']))
    expect(result.current.status).toBe('pending')
  })
})
