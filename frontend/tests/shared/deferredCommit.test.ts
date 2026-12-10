// 撤销原语的两种模式：
//   · deferCommit（延迟提交）：界面先生效，撤销窗口结束才真正写入；撤销 = 请求从未发出。
//   · offerUndo（可逆写回）：写入已经发生，撤销 = 调反向接口。
// i18next 在这里没有初始化，文案退回 key 原文（common.undo / undo.done / undo.failed）。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  UNDO_WINDOW_MS,
  __resetDeferredCommits,
  commitDeferredFor,
  deferCommit,
  flushDeferredCommits,
  isDeferredHidden,
  offerUndo
} from '../../src/shared/lib/deferredCommit'
import {
  MAX_VISIBLE,
  __resetToastStore,
  toastInfo,
  undoLatestToast,
  useToastStore
} from '../../src/shared/state/toast'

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

describe('deferCommit — 延迟提交', () => {
  test('默认 8 秒窗口：窗口内不提交，到期提交一次', () => {
    const commit = vi.fn()
    deferCommit({ title: '已删除对话', commit })
    expect(UNDO_WINDOW_MS).toBe(8000)
    expect(items()[0].action?.kind).toBe('undo')
    vi.advanceTimersByTime(7999)
    expect(commit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2)
    expect(commit).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(60_000)
    expect(commit).toHaveBeenCalledTimes(1)
  })

  test('窗口时长可配（撤销发送 10 秒）', () => {
    const commit = vi.fn()
    deferCommit({ title: '已发送', windowMs: 10_000, commit })
    vi.advanceTimersByTime(9999)
    expect(commit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2)
    expect(commit).toHaveBeenCalledTimes(1)
  })

  test('撤销（⌘Z 同一路径）→ 永不提交，调用 undo，并提示「已撤销」', () => {
    const commit = vi.fn()
    const undo = vi.fn()
    deferCommit({ title: '已删除对话', commit, undo })
    expect(undoLatestToast()).toBe(true)
    vi.advanceTimersByTime(60_000)
    expect(commit).not.toHaveBeenCalled()
    expect(undo).toHaveBeenCalledTimes(1)
  })

  test('撤销后的提示文案可改、可关', () => {
    deferCommit({ title: 'a', commit: () => {}, undoneTitle: '已撤销删除' })
    undoLatestToast()
    expect(items().map((t) => t.title)).toEqual(['已撤销删除'])
    useToastStore.getState().clear()

    deferCommit({ title: 'b', commit: () => {} })
    undoLatestToast()
    expect(items().map((t) => t.title)).toEqual(['undo.done'])
    useToastStore.getState().clear()

    deferCommit({ title: 'c', commit: () => {}, undoneTitle: false })
    undoLatestToast()
    expect(items()).toHaveLength(0)
  })

  test('点 × 关掉提示 = 接受，立即提交', () => {
    const commit = vi.fn()
    deferCommit({ title: '已删除对话', commit })
    useToastStore.getState().dismiss(items()[0].id)
    expect(commit).toHaveBeenCalledTimes(1)
  })

  test('被后来的提示挤掉 = 接受，立即提交（撤销能力不会静默丢失）', () => {
    const commits: string[] = []
    for (let i = 0; i < MAX_VISIBLE; i++) {
      deferCommit({ title: `d${i}`, commit: () => void commits.push(`d${i}`) })
    }
    expect(commits).toEqual([])
    toastInfo('别的提示')
    expect(commits).toEqual(['d0'])
    vi.advanceTimersByTime(UNDO_WINDOW_MS)
    expect(commits).toEqual(['d0', 'd1', 'd2', 'd3'])
  })

  test('悬停暂停期间不提交', () => {
    const commit = vi.fn()
    deferCommit({ title: '已删除对话', commit })
    useToastStore.getState().setPaused(true)
    vi.advanceTimersByTime(60_000)
    expect(commit).not.toHaveBeenCalled()
    useToastStore.getState().setPaused(false)
    vi.advanceTimersByTime(UNDO_WINDOW_MS)
    expect(commit).toHaveBeenCalledTimes(1)
  })

  test('flushDeferredCommits（关窗 / 刷新）按先后顺序立即提交全部，之后不会重复提交', () => {
    const commits: string[] = []
    deferCommit({ title: 'a', commit: () => void commits.push('a') })
    deferCommit({ title: 'b', commit: () => void commits.push('b') })
    flushDeferredCommits()
    expect(commits).toEqual(['a', 'b'])
    expect(items()).toHaveLength(0)
    flushDeferredCommits()
    vi.advanceTimersByTime(60_000)
    expect(commits).toEqual(['a', 'b'])
  })

  test('handle.commitNow / handle.undo 只有先到的那个生效', () => {
    const commit = vi.fn()
    const undo = vi.fn()
    const first = deferCommit({ title: 'a', commit, undo, undoneTitle: false })
    first.commitNow()
    first.undo()
    expect(commit).toHaveBeenCalledTimes(1)
    expect(undo).not.toHaveBeenCalled()

    const second = deferCommit({ title: 'b', commit, undo, undoneTitle: false })
    second.undo()
    second.commitNow()
    vi.advanceTimersByTime(60_000)
    expect(commit).toHaveBeenCalledTimes(1)
    expect(undo).toHaveBeenCalledTimes(1)
    expect(items()).toHaveLength(0)
  })
})

describe('deferCommit — 乐观隐藏', () => {
  const hide = { scope: 'chat-session', ids: [7] }

  test('窗口内隐藏；撤销后立刻放回', () => {
    deferCommit({ title: 'a', commit: () => {}, hide })
    expect(isDeferredHidden('chat-session', 7)).toBe(true)
    expect(isDeferredHidden('chat-session', 8)).toBe(false)
    expect(isDeferredHidden('other', 7)).toBe(false)
    undoLatestToast()
    expect(isDeferredHidden('chat-session', 7)).toBe(false)
  })

  test('提交成功：等 commit 返回的 Promise 结束才放开（期间重拉到旧数据也不会闪回）', async () => {
    let finish!: () => void
    const commit = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    deferCommit({ title: 'a', commit, hide })
    vi.advanceTimersByTime(UNDO_WINDOW_MS)
    expect(commit).toHaveBeenCalledTimes(1)
    expect(isDeferredHidden('chat-session', 7)).toBe(true)
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(isDeferredHidden('chat-session', 7)).toBe(false)
  })

  test('提交失败：放回列表并调用 onError', async () => {
    const onError = vi.fn()
    const boom = new Error('boom')
    deferCommit({ title: 'a', commit: () => Promise.reject(boom), hide, onError })
    vi.advanceTimersByTime(UNDO_WINDOW_MS)
    await vi.advanceTimersByTimeAsync(0)
    expect(isDeferredHidden('chat-session', 7)).toBe(false)
    expect(onError).toHaveBeenCalledWith(boom)
  })

  test('提交同步抛错、且没传 onError：放回列表并弹统一的失败提示', async () => {
    deferCommit({
      title: 'a',
      commit: () => {
        throw new Error('boom')
      },
      hide
    })
    vi.advanceTimersByTime(UNDO_WINDOW_MS)
    await vi.advanceTimersByTimeAsync(0)
    expect(isDeferredHidden('chat-session', 7)).toBe(false)
    expect(items().map((t) => [t.variant, t.title])).toEqual([['error', 'errors.generic']])
  })
})

describe('commitDeferredFor — 窗口内要重新使用同一个名字', () => {
  const tag = (name: string): { scope: string; ids: string[] } => ({ scope: 'tag', ids: [name] })

  test('只提交对应的那一条，并等它结束', async () => {
    let finish!: () => void
    const commit = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    const other = vi.fn()
    deferCommit({ title: 'a', commit, hide: tag('客户') })
    deferCommit({ title: 'b', commit: other, hide: tag('草稿') })
    const done = vi.fn()
    void commitDeferredFor('tag', '客户').then(done)
    expect(commit).toHaveBeenCalledTimes(1)
    expect(items().map((t) => t.title)).toEqual(['b'])
    await vi.advanceTimersByTimeAsync(0)
    expect(done).not.toHaveBeenCalled()
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toHaveBeenCalledTimes(1)
    expect(other).not.toHaveBeenCalled()
  })

  test('已经到期、请求还没返回：等同一个请求，不重复提交', async () => {
    let finish!: () => void
    const commit = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    deferCommit({ title: 'a', commit, hide: tag('客户') })
    vi.advanceTimersByTime(UNDO_WINDOW_MS)
    const done = vi.fn()
    void commitDeferredFor('tag', '客户').then(done)
    await vi.advanceTimersByTimeAsync(0)
    expect(done).not.toHaveBeenCalled()
    finish()
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toHaveBeenCalledTimes(1)
    expect(commit).toHaveBeenCalledTimes(1)
  })

  test('没有对应的待提交项（从没删过、已撤销）：立即返回，不提交', async () => {
    const commit = vi.fn()
    deferCommit({ title: 'a', commit, hide: tag('客户') })
    undoLatestToast()
    await commitDeferredFor('tag', '客户')
    await commitDeferredFor('tag', '没删过的')
    expect(commit).not.toHaveBeenCalled()
  })
})

describe('offerUndo — 可逆写回', () => {
  test('不点撤销：到期后什么都不调用', () => {
    const undo = vi.fn()
    offerUndo({ title: '已标记完成', undo })
    expect(items()[0].action?.kind).toBe('undo')
    vi.advanceTimersByTime(UNDO_WINDOW_MS)
    expect(items()).toHaveLength(0)
    expect(undo).not.toHaveBeenCalled()
  })

  test('撤销 = 调反向接口，成功后调 onUndone 并提示「已撤销」', async () => {
    const undo = vi.fn(async () => {})
    const onUndone = vi.fn()
    offerUndo({ title: '已标记完成', undo, onUndone })
    undoLatestToast()
    expect(undo).toHaveBeenCalledTimes(1)
    expect(onUndone).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(0)
    expect(onUndone).toHaveBeenCalledTimes(1)
    expect(items().map((t) => t.title)).toEqual(['undo.done'])
  })

  test('反向接口失败：默认弹失败提示；传了 onUndoError 就交给调用方', async () => {
    offerUndo({ title: 'a', undo: () => Promise.reject(new Error('boom')) })
    undoLatestToast()
    await vi.advanceTimersByTimeAsync(0)
    expect(items().map((t) => [t.variant, t.title, t.detail])).toEqual([
      ['error', 'undo.failed', 'errors.generic']
    ])
    useToastStore.getState().clear()

    const onUndoError = vi.fn()
    const onUndone = vi.fn()
    const boom = new Error('boom')
    offerUndo({ title: 'b', undo: () => Promise.reject(boom), onUndone, onUndoError })
    undoLatestToast()
    await vi.advanceTimersByTimeAsync(0)
    expect(onUndoError).toHaveBeenCalledWith(boom)
    expect(onUndone).not.toHaveBeenCalled()
    expect(items()).toHaveLength(0)
  })

  test('被挤掉只是失去按钮，不会调用反向接口', () => {
    const undo = vi.fn()
    for (let i = 0; i < MAX_VISIBLE; i++) offerUndo({ title: `r${i}`, undo })
    toastInfo('别的提示')
    expect(undo).not.toHaveBeenCalled()
  })
})
