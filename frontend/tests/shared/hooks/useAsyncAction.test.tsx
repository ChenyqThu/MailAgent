// @vitest-environment happy-dom
//
// 不走 mutation 的写入：请求没回来之前再触发一次不会发出第二个请求；失败有提示。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'

import { useAsyncAction } from '@shared/hooks/useAsyncAction'
import { pendingValue } from '@shared/hooks/useOptimisticMutation'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en-US' } })
}))

beforeEach(() => {
  __resetToastStore()
})

afterEach(() => {
  cleanup()
})

describe('useAsyncAction', () => {
  test('进行中 pending 为 true，结束后回到 false', async () => {
    let finish!: () => void
    const fn = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    const { result } = renderHook(() => useAsyncAction(fn))
    expect(result.current.pending).toBe(false)
    await act(async () => result.current.run())
    expect(result.current.pending).toBe(true)
    await act(async () => finish())
    expect(result.current.pending).toBe(false)
  })

  test('同一帧连着触发两次只发一个请求，参数原样传给动作', async () => {
    let finish!: () => void
    const fn = vi.fn((_id: number) => new Promise<void>((resolve) => (finish = resolve)))
    const { result } = renderHook(() => useAsyncAction(fn))
    act(() => {
      result.current.run(1)
      result.current.run(2)
    })
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(1))
    expect(fn).toHaveBeenCalledWith(1)
    await act(async () => finish())
    // 结束之后可以再来一次。
    act(() => result.current.run(3))
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(2))
    await act(async () => finish())
  })

  test('失败：默认弹一条失败提示，之后可以再试', async () => {
    const fn = vi.fn().mockRejectedValue({ code: 'E_NETWORK', message: 'ECONNREFUSED' })
    const { result } = renderHook(() => useAsyncAction(fn, { errorTitle: '没能重启邮件网关' }))
    act(() => result.current.run())
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    const [toast] = useToastStore.getState().items
    expect(toast.variant).toBe('error')
    expect(toast.title).toBe('没能重启邮件网关')
    expect(toast.detail).toBe('errors.network')
    await waitFor(() => expect(result.current.pending).toBe(false))
    act(() => result.current.run())
    await waitFor(() => expect(fn).toHaveBeenCalledTimes(2))
  })

  test('没给标题：用按错误类别归出的说法当标题，不重复写一遍原因', async () => {
    const fn = vi.fn().mockRejectedValue({ code: 'E_NETWORK', message: 'ECONNREFUSED' })
    const { result } = renderHook(() => useAsyncAction(fn))
    act(() => result.current.run())
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    const [toast] = useToastStore.getState().items
    expect(toast.title).toBe('errors.network')
    expect(toast.detail).toBeUndefined()
  })

  test('给了 onError 就不弹默认提示；动作同步抛错也算失败', async () => {
    const onError = vi.fn()
    const failure = new Error('no bridge')
    const { result } = renderHook(() =>
      useAsyncAction(
        () => {
          throw failure
        },
        { onError }
      )
    )
    act(() => result.current.run())
    await waitFor(() => expect(onError).toHaveBeenCalledWith(failure))
    await waitFor(() => expect(result.current.pending).toBe(false))
    expect(useToastStore.getState().items).toHaveLength(0)
  })
})

describe('pendingValue', () => {
  test('请求进行中显示刚选的值，结束后回到服务端的值', () => {
    expect(pendingValue({ isPending: true, variables: 'all' }, 'none')).toBe('all')
    expect(pendingValue({ isPending: false, variables: 'all' }, 'none')).toBe('none')
    expect(pendingValue({ isPending: false }, 'none')).toBe('none')
  })

  test('刚选的值是 false 也照样显示', () => {
    expect(pendingValue({ isPending: true, variables: false }, true)).toBe(false)
  })
})
