// @vitest-environment happy-dom
//
// 重新生成之后的撤销与持久化：替换时把原来那一支标成已替换（重新加载就不再显示），撤销时翻回来，
// 并把新的那一支标掉。aui 用最小的假对象：这里测的是记什么、什么时候记，不是 runtime 本身。

import { afterEach, describe, expect, test, vi } from 'vitest'

import i18n from '@shared/i18n'
import type { MailApi } from '@shared/api/types'
import { regenerateLastReply, type BranchStore } from '@shared/assistant/components/branchUndo'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

afterEach(() => {
  __resetToastStore()
})

function fakeThread(initialIds: string[]) {
  let ids = initialIds
  const switchToBranch = vi.fn(({ branchId }: { branchId: string }) => {
    ids = [...ids.slice(0, -1), branchId]
  })
  const reload = vi.fn(() => {
    ids = [...ids.slice(0, -1), 'a-new']
  })
  const aui = {
    thread: {
      getState: () => ({
        isRunning: false,
        messages: ids.map((id, i) => ({ id, role: i % 2 === 0 ? 'user' : 'assistant' }))
      }),
      cancelRun: vi.fn(),
      message: () => ({ reload, switchToBranch })
    }
  }
  return {
    aui: aui as unknown as Parameters<typeof regenerateLastReply>[0],
    reload,
    switchToBranch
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
