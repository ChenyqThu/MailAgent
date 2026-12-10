// @vitest-environment happy-dom
//
// 事项的「结果提示 + 撤销」走全应用统一的可逆写回（offerUndo）：按钮是撤销类型（⌘Z 能触发），
// 撤销 = 调反向接口，成功后刷新事项并通知调用方。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { applyUndo, refreshMatter } = vi.hoisted(() => ({
  applyUndo: vi.fn(),
  refreshMatter: vi.fn(async () => {})
}))

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))
vi.mock('@shared/components/matters/hooks', () => ({
  useMatterChatApi: () => ({ applyUndo })
}))
vi.mock('@shared/components/matters/matterMutation', () => ({ refreshMatter }))

import { useMatterUndoToast } from '@shared/components/matters/useMatterUndoToast'
import { __resetToastStore, undoLatestToast, useToastStore } from '@shared/state/toast'

const REVERSIBLE = {
  undo: {
    tool: 'matter_update',
    label: '恢复',
    input: { public_id: 'm-1', operation: 'reopen', expected_version: 3, reverses_event_id: 9 }
  }
}

function renderPusher(): ReturnType<typeof useMatterUndoToast> {
  const client = new QueryClient()
  return renderHook(() => useMatterUndoToast(), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  }).result.current
}

const toasts = (): ReturnType<typeof useToastStore.getState>['items'] =>
  useToastStore.getState().items

beforeEach(() => {
  __resetToastStore()
  applyUndo.mockReset().mockResolvedValue({})
  refreshMatter.mockClear()
})

afterEach(() => {
  cleanup()
})

describe('useMatterUndoToast', () => {
  test('服务端没给反向操作：只报结果，不出撤销按钮', () => {
    renderPusher()('已接受提案', { undo: null }, 'm-1')
    expect(toasts()).toHaveLength(1)
    expect(toasts()[0].action).toBeUndefined()
    expect(undoLatestToast()).toBe(false)
  })

  test('有反向操作：出 8 秒的撤销提示；⌘Z 调反向接口，成功后刷新事项并通知调用方', async () => {
    const onUndone = vi.fn()
    renderPusher()('已归档', REVERSIBLE, 'm-1', onUndone)
    expect(toasts()[0].action?.kind).toBe('undo')
    expect(toasts()[0].ttlMs).toBe(8000)

    expect(undoLatestToast()).toBe(true)
    expect(applyUndo).toHaveBeenCalledTimes(1)
    expect(applyUndo).toHaveBeenCalledWith(REVERSIBLE.undo, { reason: '撤销' })
    await waitFor(() => expect(onUndone).toHaveBeenCalledTimes(1))
    expect(refreshMatter).toHaveBeenCalledWith(expect.anything(), 'm-1')
    expect(toasts().map((item) => [item.variant, item.title])).toEqual([['success', 'undo.done']])
  })

  test('一个动作写了几次：从最后一次往回撤；中途失败也刷新，界面回到真实状态', async () => {
    const step = (resourceId: number): { undo: object } => ({
      undo: {
        tool: 'matter_resource_mutate',
        label: '恢复',
        input: { public_id: 'm-1', operation: 'restore', resource_id: resourceId }
      }
    })
    renderPusher()('已取消关联', [step(1), step(2)], 'm-1')
    undoLatestToast()
    await waitFor(() => expect(applyUndo).toHaveBeenCalledTimes(2))
    expect(applyUndo.mock.calls.map(([undo]) => undo.input.resource_id)).toEqual([2, 1])
    await waitFor(() => expect(refreshMatter).toHaveBeenCalledTimes(1))

    applyUndo.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('boom'))
    renderPusher()('已取消关联', [step(1), step(2)], 'm-1')
    undoLatestToast()
    await waitFor(() => expect(refreshMatter).toHaveBeenCalledTimes(2))
  })

  test('几次写入里有一次不可逆：不出撤销按钮', () => {
    renderPusher()('已取消关联', [REVERSIBLE, { undo: null }], 'm-1')
    expect(toasts()[0].action).toBeUndefined()
  })

  test('撤销时事项已被别处改过：如实说冲突，不刷新也不通知', async () => {
    applyUndo.mockRejectedValue(
      Object.assign(new Error('conflict'), { code: 'E_VERSION_CONFLICT' })
    )
    const onUndone = vi.fn()
    renderPusher()('已归档', REVERSIBLE, 'm-1', onUndone)
    undoLatestToast()
    await waitFor(() =>
      expect(toasts().map((item) => [item.variant, item.title])).toEqual([
        ['error', 'matters.chat.undo.conflict']
      ])
    )
    expect(onUndone).not.toHaveBeenCalled()
    expect(refreshMatter).not.toHaveBeenCalled()
  })

  test('其他失败：提示撤销失败并带原因', async () => {
    applyUndo.mockRejectedValue(new Error('boom'))
    renderPusher()('已归档', REVERSIBLE, 'm-1')
    undoLatestToast()
    await waitFor(() =>
      expect(toasts().map((item) => [item.title, item.detail])).toEqual([
        ['matters.chat.undo.failed', 'errors.generic']
      ])
    )
  })
})
