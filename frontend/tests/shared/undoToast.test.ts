// 撤销提示的 store 契约：悬停暂停、动作只执行一次、离开屏幕时带原因回调、
// 超额时优先保住撤销提示、⌘Z 只找最新一条撤销提示。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import {
  MAX_VISIBLE,
  __resetToastStore,
  toastInfo,
  undoLatestToast,
  useToastStore
} from '../../src/shared/state/toast'

beforeEach(() => {
  __resetToastStore()
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

const store = (): ReturnType<typeof useToastStore.getState> => useToastStore.getState()

describe('toast store — 暂停与恢复', () => {
  test('暂停期间不计时，恢复后只走剩下的时间', () => {
    const id = store().push({ title: 'a', ttlMs: 8000 })
    vi.advanceTimersByTime(3000)
    store().setPaused(true)
    expect(store().items[0].remainingMs).toBe(5000)
    expect(store().items[0].expiresAt).toBeNull()
    vi.advanceTimersByTime(60_000)
    expect(store().items.some((t) => t.id === id)).toBe(true)

    store().setPaused(false)
    expect(store().items[0].remainingMs).toBeNull()
    vi.advanceTimersByTime(4999)
    expect(store().items).toHaveLength(1)
    vi.advanceTimersByTime(2)
    expect(store().items).toHaveLength(0)
  })

  test('暂停期间推入的提示也不计时，恢复后走完整时长', () => {
    store().setPaused(true)
    store().push({ title: 'a', ttlMs: 3000 })
    vi.advanceTimersByTime(10_000)
    expect(store().items).toHaveLength(1)
    store().setPaused(false)
    vi.advanceTimersByTime(2999)
    expect(store().items).toHaveLength(1)
    vi.advanceTimersByTime(2)
    expect(store().items).toHaveLength(0)
  })

  test('不自动消失的提示（ttl 0 / 进度提示）暂停恢复后仍然不消失', () => {
    store().push({ title: 'sticky', ttlMs: 0 })
    store().push({ title: 'progress', progress: 0.2 })
    store().setPaused(true)
    store().setPaused(false)
    vi.advanceTimersByTime(60_000)
    expect(store().items).toHaveLength(2)
  })
})

describe('toast store — onClose 原因', () => {
  test('到期、关闭、清空各自带对应的原因，且只调用一次', () => {
    const closed: string[] = []
    store().push({ title: 'a', ttlMs: 1000, onClose: (r) => closed.push(`a:${r}`) })
    const b = store().push({ title: 'b', ttlMs: 0, onClose: (r) => closed.push(`b:${r}`) })
    store().push({ title: 'c', ttlMs: 0, onClose: (r) => closed.push(`c:${r}`) })
    vi.advanceTimersByTime(1000)
    store().dismiss(b)
    store().dismiss(b)
    store().clear()
    expect(closed).toEqual(['a:timeout', 'b:dismiss', 'c:clear'])
  })

  test('runAction 先以 action 原因关闭，再执行动作，重复调用只执行一次', () => {
    const calls: string[] = []
    const id = store().push({
      title: 'a',
      ttlMs: 8000,
      action: { label: '撤销', kind: 'undo', onClick: () => calls.push('click') },
      onClose: (r) => calls.push(`close:${r}`)
    })
    store().runAction(id)
    store().runAction(id)
    expect(calls).toEqual(['close:action', 'click'])
    expect(store().items).toHaveLength(0)
    vi.advanceTimersByTime(20_000)
    expect(calls).toEqual(['close:action', 'click'])
  })
})

describe('toast store — 超额时保住撤销提示', () => {
  test('普通提示先被挤掉，撤销提示留着', () => {
    const undoId = store().push({
      title: 'undo',
      ttlMs: 8000,
      action: { label: '撤销', kind: 'undo', onClick: () => {} }
    })
    for (let i = 0; i < MAX_VISIBLE; i++) toastInfo(`n${i}`)
    const items = store().items
    expect(items).toHaveLength(MAX_VISIBLE)
    expect(items.some((t) => t.id === undoId)).toBe(true)
    expect(items.some((t) => t.title === 'n0')).toBe(false)
    // 新推入的那条一定留在屏幕上
    expect(items[items.length - 1].title).toBe(`n${MAX_VISIBLE - 1}`)
  })

  test('带动作、不会自己消失的失败提示比撤销提示留得更久（发送失败不能被连续归档挤掉）', () => {
    const failId = store().push({
      variant: 'error',
      title: '没能发出',
      ttlMs: 0,
      action: { label: '重新打开', onClick: () => {} }
    })
    for (let i = 0; i < MAX_VISIBLE; i++) {
      store().push({
        title: `u${i}`,
        ttlMs: 8000,
        action: { label: '撤销', kind: 'undo', onClick: () => {} }
      })
    }
    const items = store().items
    expect(items).toHaveLength(MAX_VISIBLE)
    expect(items.some((t) => t.id === failId)).toBe(true)
    expect(items.map((t) => t.title)).toEqual(['没能发出', 'u1', 'u2', 'u3'])
  })

  test('全是撤销提示时挤掉最旧的一条，并以 evicted 通知它', () => {
    const closed: string[] = []
    for (let i = 0; i < MAX_VISIBLE; i++) {
      store().push({
        title: `u${i}`,
        ttlMs: 8000,
        action: { label: '撤销', kind: 'undo', onClick: () => {} },
        onClose: (r) => closed.push(`u${i}:${r}`)
      })
    }
    toastInfo('new')
    expect(closed).toEqual(['u0:evicted'])
    expect(store().items.map((t) => t.title)).toEqual(['u1', 'u2', 'u3', 'new'])
  })
})

describe('undoLatestToast（⌘Z）', () => {
  test('执行最新一条撤销提示；「打开」这类普通动作不会被触发', () => {
    const undone: string[] = []
    const open = vi.fn()
    store().push({
      title: 'first',
      ttlMs: 8000,
      action: { label: '撤销', kind: 'undo', onClick: () => undone.push('first') }
    })
    store().push({
      title: 'second',
      ttlMs: 8000,
      action: { label: '撤销', kind: 'undo', onClick: () => undone.push('second') }
    })
    store().push({ title: 'linked', ttlMs: 8000, action: { label: '打开', onClick: open } })

    expect(undoLatestToast()).toBe(true)
    expect(undone).toEqual(['second'])
    expect(undoLatestToast()).toBe(true)
    expect(undone).toEqual(['second', 'first'])
    expect(undoLatestToast()).toBe(false)
    expect(open).not.toHaveBeenCalled()
    expect(store().items.map((t) => t.title)).toEqual(['linked'])
  })
})
