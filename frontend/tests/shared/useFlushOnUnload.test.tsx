// @vitest-environment happy-dom
//
// 关窗 / 刷新时把还在撤销窗口里的延迟提交立即发出去（D1：正常关闭即提交）。

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, renderHook } from '@testing-library/react'

import { useFlushOnUnload } from '@shared/hooks/useFlushOnUnload'
import {
  __resetDeferredCommits,
  deferCommit,
  flushDeferredCommits
} from '@shared/lib/deferredCommit'
import { __resetToastStore } from '@shared/state/toast'

beforeEach(() => {
  __resetToastStore()
  __resetDeferredCommits()
})

afterEach(() => {
  cleanup()
})

test('pagehide 时立即提交待撤销的操作，卸载后不再监听', () => {
  const commit = vi.fn()
  const { unmount } = renderHook(() => useFlushOnUnload(flushDeferredCommits))
  deferCommit({ title: '已删除对话', commit })
  expect(commit).not.toHaveBeenCalled()
  window.dispatchEvent(new Event('pagehide'))
  expect(commit).toHaveBeenCalledTimes(1)

  unmount()
  const later = vi.fn()
  deferCommit({ title: '已删除对话', commit: later })
  window.dispatchEvent(new Event('pagehide'))
  expect(later).not.toHaveBeenCalled()
})

test('beforeunload 同样触发，且不会拦住关窗', () => {
  const flush = vi.fn()
  renderHook(() => useFlushOnUnload(flush))
  const evt = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(evt)
  expect(flush).toHaveBeenCalledTimes(1)
  expect(evt.defaultPrevented).toBe(false)
})
