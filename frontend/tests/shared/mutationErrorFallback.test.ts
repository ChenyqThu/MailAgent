// 写操作失败的全局兜底：没人提示过的失败才由它提示，已经有人提示过的不重复。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { MutationObserver, QueryClient, type MutationObserverOptions } from '@tanstack/react-query'
import type { TFunction } from 'i18next'

import { createMutationCacheWithErrorFallback } from '../../src/shared/lib/mutationErrorFallback'
import { __resetToastStore, toastError, useToastStore } from '../../src/shared/state/toast'

const t = ((key: string) => key) as TFunction

function makeObserver(
  options: Partial<MutationObserverOptions<unknown, Error, void>> = {}
): MutationObserver<unknown, Error, void> {
  const client = new QueryClient({ mutationCache: createMutationCacheWithErrorFallback(t) })
  const observer = new MutationObserver<unknown, Error, void>(client, {
    mutationFn: () => Promise.reject(new Error('boom')),
    ...options
  })
  // 调用处的 onError 只在 observer 有订阅者时才会触发（组件里 useMutation 恒订阅）。
  observer.subscribe(() => {})
  return observer
}

const titles = (): string[] => useToastStore.getState().items.map((item) => item.title)

beforeEach(() => {
  __resetToastStore()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('写操作失败兜底', () => {
  test('没有任何人处理的失败：弹一条统一的失败提示', async () => {
    await makeObserver()
      .mutate()
      .catch(() => {})
    expect(titles()).toEqual([])
    await vi.advanceTimersByTimeAsync(0)
    expect(titles()).toEqual(['errors.generic'])
    // 原始报错不进正文，放在「复制详情」里。
    const [toast] = useToastStore.getState().items
    expect(toast.detail).toBeUndefined()
    expect(toast.action?.label).toBe('common.copyDetails')
  })

  test('useMutation 的 onError 自己提示过：不重复', async () => {
    await makeObserver({ onError: () => void toastError('保存失败') })
      .mutate()
      .catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(titles()).toEqual(['保存失败'])
  })

  test('onError 只做善后（回滚缓存、包装层刷新）、没有提示：照样兜底', async () => {
    await makeObserver({ onError: () => {} })
      .mutate()
      .catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(titles()).toEqual(['errors.generic'])
  })

  test('调用处 mutate(vars, { onError }) 已经提示过：不重复', async () => {
    await makeObserver()
      .mutate(undefined, { onError: () => void toastError('保存失败') })
      .catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(titles()).toEqual(['保存失败'])
  })

  test('mutateAsync 之后 catch 里提示过：不重复', async () => {
    try {
      await makeObserver().mutate()
    } catch {
      toastError('保存失败')
    }
    await vi.advanceTimersByTimeAsync(0)
    expect(titles()).toEqual(['保存失败'])
  })

  test('meta.skipErrorFallback：失败由调用方内联呈现，不出声', async () => {
    await makeObserver({ meta: { skipErrorFallback: true } })
      .mutate()
      .catch(() => {})
    await vi.advanceTimersByTimeAsync(0)
    expect(titles()).toEqual([])
  })

  test('成功的写操作不受影响', async () => {
    await makeObserver({ mutationFn: () => Promise.resolve('ok') }).mutate()
    await vi.advanceTimersByTimeAsync(0)
    expect(titles()).toEqual([])
  })
})
