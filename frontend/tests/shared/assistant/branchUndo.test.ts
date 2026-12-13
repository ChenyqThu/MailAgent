// @vitest-environment happy-dom
//
// 重新生成之后的撤销与持久化：替换时把原来那一支标成已替换（重新加载就不再显示），撤销时翻回来，
// 并把新的那一支标掉。aui 用最小的假对象：这里测的是记什么、什么时候记，不是 runtime 本身。

import { afterEach, describe, expect, test, vi } from 'vitest'

import i18n from '@shared/i18n'
import type { MailApi } from '@shared/api/types'
import {
  __resetBranchMarks,
  BRANCH_MARK_RETRY_MS,
  regenerateLastReply,
  type BranchStore
} from '@shared/assistant/components/branchUndo'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

afterEach(() => {
  __resetToastStore()
  __resetBranchMarks()
})

function fakeThread(initialIds: string[]) {
  let ids = initialIds
  let isRunning = false
  let lastStatus: { type: string; reason?: string } = { type: 'complete' }
  const listeners = new Set<() => void>()
  const emit = (): void => {
    for (const l of [...listeners]) l()
  }
  const switchToBranch = vi.fn(({ branchId }: { branchId: string }) => {
    ids = [...ids.slice(0, -1), branchId]
    emit()
  })
  const reload = vi.fn(() => {
    ids = [...ids.slice(0, -1), 'a-new']
  })
  const aui = {
    subscribe: (l: () => void) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    thread: {
      getState: () => ({
        isRunning,
        messages: ids.map((id, i) => ({
          id,
          role: i % 2 === 0 ? 'user' : 'assistant',
          status: i === ids.length - 1 ? lastStatus : { type: 'complete' }
        }))
      }),
      cancelRun: vi.fn(),
      message: () => ({ reload, switchToBranch })
    }
  }
  /** 模拟新回复开始生成、再以某种状态结束。 */
  const run = (end: { type: string; reason?: string }): void => {
    isRunning = true
    lastStatus = { type: 'running' }
    emit()
    isRunning = false
    lastStatus = end
    emit()
  }
  return {
    aui: aui as unknown as Parameters<typeof regenerateLastReply>[0],
    reload,
    switchToBranch,
    run,
    listenerCount: () => listeners.size
  }
}

function store(setMessagesSuperseded = vi.fn(async () => {})): BranchStore {
  return { api: { chat: { setMessagesSuperseded } } as unknown as MailApi, sessionId: 7 }
}

describe('regenerateLastReply', () => {
  test('替换前把原来的回复标成已替换；撤销时切回原来那一支，翻回来并标掉新回复', async () => {
    const setMessagesSuperseded = vi.fn(async () => {})
    const { aui, reload, switchToBranch } = fakeThread(['u-1', 'a-old'])
    regenerateLastReply(aui, i18n.t, store(setMessagesSuperseded))

    expect(setMessagesSuperseded).toHaveBeenCalledWith(7, ['a-old'], true)
    expect(reload).toHaveBeenCalledTimes(1)

    const [toast] = useToastStore.getState().items
    expect(toast?.action?.kind).toBe('undo')
    useToastStore.getState().runAction(toast!.id)
    await vi.waitFor(() => expect(setMessagesSuperseded).toHaveBeenCalledTimes(3))
    expect(switchToBranch).toHaveBeenCalledWith({ branchId: 'a-old' })
    expect(setMessagesSuperseded).toHaveBeenCalledWith(7, ['a-new'], true)
    expect(setMessagesSuperseded).toHaveBeenCalledWith(7, ['a-old'], false)
  })

  test('写库失败不影响替换和撤销本身', async () => {
    const setMessagesSuperseded = vi.fn(async () => {
      throw new Error('offline')
    })
    const { aui, reload, switchToBranch } = fakeThread(['u-1', 'a-old'])
    regenerateLastReply(aui, i18n.t, store(setMessagesSuperseded))
    expect(reload).toHaveBeenCalledTimes(1)
    const [toast] = useToastStore.getState().items
    useToastStore.getState().runAction(toast!.id)
    await vi.waitFor(() =>
      expect(useToastStore.getState().items.map((t) => t.title)).toContain(
        i18n.t('chat.branchUndo.restored')
      )
    )
    expect(switchToBranch).toHaveBeenCalledWith({ branchId: 'a-old' })
  })

  test('还没有会话 id 时不写库', () => {
    const setMessagesSuperseded = vi.fn(async () => {})
    const { aui } = fakeThread(['u-1', 'a-old'])
    regenerateLastReply(aui, i18n.t, { ...store(setMessagesSuperseded), sessionId: null })
    expect(setMessagesSuperseded).not.toHaveBeenCalled()
  })
})

// 标记时回复的行可能还没落库（后台还在写），那次更新就落空了：等这个会话下一次落库后按最后一次的意图补标。
describe('标记早于落库', () => {
  function persistedStore() {
    const setMessagesSuperseded = vi.fn(async () => {})
    let handler: ((p: { sessionId: number; status: 'finished'; runId: null }) => void) | null =
      null
    const dispose = vi.fn()
    const onTurnPersisted = vi.fn((h: typeof handler) => {
      handler = h
      return dispose
    })
    const s: BranchStore = {
      api: { chat: { setMessagesSuperseded, onTurnPersisted } } as unknown as MailApi,
      sessionId: 7
    }
    const persisted = (sessionId: number): void =>
      handler?.({ sessionId, status: 'finished', runId: null })
    return { s, setMessagesSuperseded, persisted, dispose }
  }

  test('落库后补标一次；别的会话落库不补', () => {
    const { s, setMessagesSuperseded, persisted } = persistedStore()
    const { aui } = fakeThread(['u-1', 'a-old'])
    regenerateLastReply(aui, i18n.t, s)
    expect(setMessagesSuperseded).toHaveBeenCalledTimes(1)
    persisted(8)
    expect(setMessagesSuperseded).toHaveBeenCalledTimes(1)
    persisted(7)
    expect(setMessagesSuperseded).toHaveBeenCalledTimes(2)
    expect(setMessagesSuperseded).toHaveBeenLastCalledWith(7, ['a-old'], true)
  })

  test('撤销之后落库：按撤销后的意图补标（新回复标掉，原来的翻回来）', async () => {
    const { s, setMessagesSuperseded, persisted } = persistedStore()
    const { aui } = fakeThread(['u-1', 'a-old'])
    regenerateLastReply(aui, i18n.t, s)
    const [toast] = useToastStore.getState().items
    useToastStore.getState().runAction(toast!.id)
    await vi.waitFor(() => expect(setMessagesSuperseded).toHaveBeenCalledTimes(3))
    setMessagesSuperseded.mockClear()
    persisted(7)
    expect(setMessagesSuperseded).toHaveBeenCalledWith(7, ['a-new'], true)
    expect(setMessagesSuperseded).toHaveBeenCalledWith(7, ['a-old'], false)
    expect(setMessagesSuperseded).toHaveBeenCalledTimes(2)
  })

  test('过了补标期限就不再补，并退订', () => {
    vi.useFakeTimers()
    try {
      const { s, setMessagesSuperseded, persisted, dispose } = persistedStore()
      const { aui } = fakeThread(['u-1', 'a-old'])
      regenerateLastReply(aui, i18n.t, s)
      vi.advanceTimersByTime(BRANCH_MARK_RETRY_MS + 1)
      expect(dispose).toHaveBeenCalledTimes(1)
      persisted(7)
      expect(setMessagesSuperseded).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})

// 新回复中途停止或出错时这一轮不落库：原来的回复要翻回来，重新打开对话时还在。
describe('新回复没有生成完', () => {
  test('停止：原来的回复翻回来，提示还在，并能切回原来那一支', () => {
    const setMessagesSuperseded = vi.fn(async () => {})
    const { aui, run, switchToBranch, listenerCount } = fakeThread(['u-1', 'a-old'])
    regenerateLastReply(aui, i18n.t, store(setMessagesSuperseded))
    run({ type: 'incomplete', reason: 'cancelled' })

    expect(setMessagesSuperseded).toHaveBeenLastCalledWith(7, ['a-old'], false)
    const titles = useToastStore.getState().items.map((t) => t.title)
    expect(titles).toContain(i18n.t('chat.branchUndo.stoppedKept'))
    // 撤销提示已经没有意义（这一轮不会落库），换成这条。
    expect(titles).not.toContain(i18n.t('chat.branchUndo.regenerated'))
    expect(listenerCount()).toBe(0)

    const kept = useToastStore
      .getState()
      .items.find((t) => t.title === i18n.t('chat.branchUndo.stoppedKept'))
    kept!.action!.onClick()
    expect(switchToBranch).toHaveBeenCalledWith({ branchId: 'a-old' })
  })

  test('出错：同样翻回来，提示写出错', () => {
    const setMessagesSuperseded = vi.fn(async () => {})
    const { aui, run } = fakeThread(['u-1', 'a-old'])
    regenerateLastReply(aui, i18n.t, store(setMessagesSuperseded))
    run({ type: 'incomplete', reason: 'error' })
    expect(setMessagesSuperseded).toHaveBeenLastCalledWith(7, ['a-old'], false)
    expect(useToastStore.getState().items.map((t) => t.title)).toContain(
      i18n.t('chat.branchUndo.failedKept')
    )
  })

  test('正常生成完：保留「已替换」，不再提示', () => {
    const setMessagesSuperseded = vi.fn(async () => {})
    const { aui, run, listenerCount } = fakeThread(['u-1', 'a-old'])
    regenerateLastReply(aui, i18n.t, store(setMessagesSuperseded))
    run({ type: 'complete' })
    expect(setMessagesSuperseded).toHaveBeenCalledTimes(1)
    expect(setMessagesSuperseded).toHaveBeenCalledWith(7, ['a-old'], true)
    expect(useToastStore.getState().items.map((t) => t.title)).not.toContain(
      i18n.t('chat.branchUndo.stoppedKept')
    )
    expect(listenerCount()).toBe(0)
  })
})
