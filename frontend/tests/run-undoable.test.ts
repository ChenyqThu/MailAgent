// runUndoable：撤销的唯一入口。
//   · 界面先生效，撤销提示在发请求的同一刻就在屏幕上，标题原样写明对象；
//   · defer（延迟提交）：撤销 = 请求从未发出；
//   · reverse（可逆写回）：请求立刻发出，撤销 = 等它结束后调反向接口。
// i18next 在这里没有初始化，文案退回 key 原文。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  UNDO_WINDOW_MS,
  __resetDeferredCommits,
  commitDeferredFor,
  flushDeferredCommits,
  isDeferredHidden,
  runUndoable
} from '../src/shared/lib/deferredCommit'
import { __resetToastStore, undoLatestToast, useToastStore } from '../src/shared/state/toast'

beforeEach(() => {
  __resetToastStore()
  __resetDeferredCommits()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

const items = (): ReturnType<typeof useToastStore.getState>['items'] =>
  useToastStore.getState().items
const titles = (): string[] => items().map((item) => item.title)

function deferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (err: unknown) => void
} {
  let resolve!: (value: T) => void
  let reject!: (err: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('runUndoable — 同一刻给撤销', () => {
  test('返回之前提示已经在屏幕上，标题就是 label，带「撤销」', () => {
    const { toastId } = runUndoable({
      mode: 'defer',
      label: '已删除对话「周报」',
      detail: '8 秒内可撤销',
      commit: async () => {},
      revert: () => {}
    })
    expect(items()).toHaveLength(1)
    expect(items()[0].id).toBe(toastId)
    expect(items()[0].title).toBe('已删除对话「周报」')
    expect(items()[0].detail).toBe('8 秒内可撤销')
    expect(items()[0].action?.kind).toBe('undo')
    expect(items()[0].ttlMs).toBe(UNDO_WINDOW_MS)
  })

  test('reverse：apply 先执行，请求发出时提示已经在了', () => {
    const order: string[] = []
    runUndoable({
      mode: 'reverse',
      label: '已忽略 12 条建议',
      apply: () => {
        order.push(`apply:${items().length}`)
      },
      commit: async () => {
        order.push(`commit:${titles().join()}`)
      },
      revert: () => {}
    })
    expect(order).toEqual(['apply:0', 'commit:已忽略 12 条建议'])
  })

  test('windowMs 可配', () => {
    runUndoable({
      mode: 'defer',
      label: 'a',
      windowMs: 10_000,
      commit: async () => {},
      revert: () => {}
    })
    expect(items()[0].ttlMs).toBe(10_000)
  })
})

describe('runUndoable — defer', () => {
  test('窗口内不发请求，到期才发', () => {
    const apply = vi.fn()
    const commit = vi.fn(async () => {})
    runUndoable({ mode: 'defer', label: 'a', apply, commit, revert: () => {} })
    expect(apply).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(UNDO_WINDOW_MS - 1)
    expect(commit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2)
    expect(commit).toHaveBeenCalledTimes(1)
  })

  test('撤销：永不调 commit，调 revert 恢复界面，隐藏的条目放回，提示「已撤销」', () => {
    const commit = vi.fn(async () => {})
    const revert = vi.fn()
    runUndoable({
      mode: 'defer',
      label: 'a',
      hide: { scope: 'chat-session', ids: [7] },
      commit,
      revert
    })
    expect(isDeferredHidden('chat-session', 7)).toBe(true)
    expect(undoLatestToast()).toBe(true)
    expect(revert).toHaveBeenCalledWith({ reason: 'undo' })
    expect(isDeferredHidden('chat-session', 7)).toBe(false)
    expect(titles()).toEqual(['undo.done'])
    vi.advanceTimersByTime(60_000)
    expect(commit).not.toHaveBeenCalled()
    expect(revert).toHaveBeenCalledTimes(1)
  })

  test('提交失败：这次操作等于没发生，调 revert 恢复界面，再走统一的失败提示（带「复制详情」）', async () => {
    const revert = vi.fn()
    const { settled } = runUndoable({
      mode: 'defer',
      label: 'a',
      hide: { scope: 'chat-session', ids: [7] },
      commit: () => Promise.reject(Object.assign(new Error('boom'), { code: 'E_INTERNAL' })),
      revert
    })
    vi.advanceTimersByTime(UNDO_WINDOW_MS)
    await settled
    expect(revert).toHaveBeenCalledWith({ reason: 'failed' })
    expect(isDeferredHidden('chat-session', 7)).toBe(false)
    expect(items().map((t) => [t.variant, t.title, t.action?.label])).toEqual([
      ['error', 'errors.server', 'common.copyDetails']
    ])
  })

  test('传了 onError 就交给调用方，不再弹默认提示', async () => {
    const onError = vi.fn()
    const boom = new Error('boom')
    const { settled } = runUndoable({
      mode: 'defer',
      label: 'a',
      commit: () => Promise.reject(boom),
      revert: () => {},
      onError
    })
    vi.advanceTimersByTime(UNDO_WINDOW_MS)
    await settled
    expect(onError).toHaveBeenCalledWith(boom)
    expect(items()).toHaveLength(0)
  })

  test('关窗（flushDeferredCommits）和 commitDeferredFor 都会立即提交', async () => {
    const first = vi.fn(async () => {})
    const second = vi.fn(async () => {})
    runUndoable({ mode: 'defer', label: 'a', commit: first, revert: () => {} })
    runUndoable({
      mode: 'defer',
      label: 'b',
      hide: { scope: 'tag', ids: ['客户'] },
      commit: second,
      revert: () => {}
    })
    await commitDeferredFor('tag', '客户')
    expect(second).toHaveBeenCalledTimes(1)
    expect(first).not.toHaveBeenCalled()
    flushDeferredCommits()
    expect(first).toHaveBeenCalledTimes(1)
    expect(items()).toHaveLength(0)
  })
})

describe('runUndoable — reverse', () => {
  test('请求立刻发出；不点撤销，到期后不调 revert', async () => {
    const commit = vi.fn(async () => 'op-1')
    const revert = vi.fn()
    const { settled } = runUndoable({ mode: 'reverse', label: 'a', commit, revert })
    expect(commit).toHaveBeenCalledTimes(1)
    await settled
    vi.advanceTimersByTime(UNDO_WINDOW_MS)
    expect(items()).toHaveLength(0)
    expect(revert).not.toHaveBeenCalled()
  })

  test('请求结束后点撤销：把请求的结果交给 revert（反向接口），成功后提示「已撤销」', async () => {
    const revert = vi.fn(async () => {})
    const { settled } = runUndoable({
      mode: 'reverse',
      label: 'a',
      commit: async () => ({ ignoredIds: [1, 2] }),
      revert
    })
    await settled
    undoLatestToast()
    expect(revert).toHaveBeenCalledWith({ reason: 'undo', result: { ignoredIds: [1, 2] } })
    await vi.advanceTimersByTimeAsync(0)
    expect(titles()).toEqual(['undo.done'])
  })

  test('请求还没结束就点了撤销：等它结束再调 revert，不会和写入撞在一起', async () => {
    const write = deferred<string>()
    const revert = vi.fn(async () => {})
    const { settled } = runUndoable({
      mode: 'reverse',
      label: 'a',
      commit: () => write.promise,
      revert
    })
    undoLatestToast()
    await vi.advanceTimersByTimeAsync(0)
    expect(revert).not.toHaveBeenCalled()
    expect(items()).toHaveLength(0)

    write.resolve('op-1')
    await settled
    expect(revert).toHaveBeenCalledTimes(1)
    expect(revert).toHaveBeenCalledWith({ reason: 'undo', result: 'op-1' })
    expect(titles()).toEqual(['undo.done'])
  })

  test('请求失败：收掉撤销提示，不调反向接口，走 onError', async () => {
    const revert = vi.fn()
    const onError = vi.fn()
    const boom = new Error('boom')
    const { settled } = runUndoable({
      mode: 'reverse',
      label: 'a',
      hide: { scope: 'contact-suggestion', ids: [3] },
      commit: () => Promise.reject(boom),
      revert,
      onError
    })
    expect(isDeferredHidden('contact-suggestion', 3)).toBe(true)
    await settled
    expect(onError).toHaveBeenCalledWith(boom)
    expect(revert).not.toHaveBeenCalled()
    expect(isDeferredHidden('contact-suggestion', 3)).toBe(false)
    expect(items()).toHaveLength(0)
  })

  test('点了撤销之后请求失败：没有东西可撤销，不调反向接口', async () => {
    const write = deferred<void>()
    const revert = vi.fn()
    const onError = vi.fn()
    const { settled } = runUndoable({
      mode: 'reverse',
      label: 'a',
      commit: () => write.promise,
      revert,
      onError
    })
    undoLatestToast()
    write.reject(new Error('boom'))
    await settled
    expect(revert).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledTimes(1)
  })

  test('反向接口失败：默认提示「没能撤销」加原因；传了 onRevertError 就交给调用方', async () => {
    runUndoable({
      mode: 'reverse',
      label: 'a',
      revert: () => Promise.reject(new Error('boom'))
    })
    undoLatestToast()
    await vi.advanceTimersByTimeAsync(0)
    expect(items().map((t) => [t.variant, t.title, t.detail])).toEqual([
      ['error', 'undo.failed', 'errors.generic']
    ])
    useToastStore.getState().clear()

    const onRevertError = vi.fn()
    const boom = new Error('boom')
    runUndoable({ mode: 'reverse', label: 'b', revert: () => Promise.reject(boom), onRevertError })
    undoLatestToast()
    await vi.advanceTimersByTimeAsync(0)
    expect(onRevertError).toHaveBeenCalledWith(boom)
    expect(items()).toHaveLength(0)
  })

  test('只改本地草稿、没有请求：apply 立刻生效，撤销立刻调 revert', () => {
    const triggers = ['a', 'b', 'c']
    runUndoable({
      mode: 'reverse',
      label: '已删除触发条件「b」',
      apply: () => void triggers.splice(1, 1),
      revert: () => void triggers.splice(1, 0, 'b')
    })
    expect(triggers).toEqual(['a', 'c'])
    undoLatestToast()
    expect(triggers).toEqual(['a', 'b', 'c'])
    expect(titles()).toEqual(['undo.done'])
  })

  test('提示被关掉只是失去撤销按钮，请求不受影响', async () => {
    const commit = vi.fn(async () => {})
    const revert = vi.fn()
    const { toastId, settled } = runUndoable({ mode: 'reverse', label: 'a', commit, revert })
    useToastStore.getState().dismiss(toastId)
    await settled
    expect(commit).toHaveBeenCalledTimes(1)
    expect(revert).not.toHaveBeenCalled()
  })
})
