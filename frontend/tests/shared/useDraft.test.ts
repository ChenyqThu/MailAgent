// @vitest-environment happy-dom

import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import {
  clearMatterEditDraft,
  readMatterEditDraft,
  writeMatterEditDraft
} from '@shared/components/matters/detail/matterEditDrafts'
import { clearDraft, readDraft, useDraft, writeDraft } from '@shared/hooks/useDraft'

beforeEach(() => {
  window.localStorage.clear()
})

describe('useDraft', () => {
  test('写、读、清除（内存作用域，默认）', () => {
    const first = renderHook(() => useDraft<string>('m1:title'))
    expect(first.result.current.draft).toBeUndefined()
    expect(first.result.current.restored).toBe(false)
    act(() => first.result.current.save('改了一半'))
    first.unmount()

    const second = renderHook(() => useDraft<string>('m1:title'))
    expect(second.result.current.draft).toBe('改了一半')
    expect(second.result.current.restored).toBe(true)
    act(() => second.result.current.clear())
    second.unmount()

    expect(renderHook(() => useDraft<string>('m1:title')).result.current.draft).toBeUndefined()
    expect(window.localStorage.length).toBe(0)
  })

  test('换键时重新读，draft 不随 save 变化', () => {
    writeDraft('m2:goal', { goal: 'A' })
    const { result, rerender } = renderHook(({ k }) => useDraft<{ goal: string }>(k), {
      initialProps: { k: 'm3:goal' as string | null }
    })
    expect(result.current.draft).toBeUndefined()
    act(() => result.current.save({ goal: 'B' }))
    expect(result.current.draft).toBeUndefined()
    rerender({ k: 'm2:goal' })
    expect(result.current.draft).toEqual({ goal: 'A' })
    expect(result.current.restored).toBe(true)
    rerender({ k: null })
    expect(result.current.draft).toBeUndefined()
    act(() => result.current.save({ goal: 'ignored' }))
    expect(readDraft('m3:goal')).toEqual({ goal: 'B' })
    clearDraft('m2:goal')
    clearDraft('m3:goal')
  })

  test('local 作用域写进 localStorage，内存丢了也能从里面恢复', async () => {
    const { result, unmount } = renderHook(() => useDraft<string>('lib:9', { scope: 'local' }))
    act(() => result.current.save('# 标题'))
    unmount()
    expect(window.localStorage.getItem('mailagent.draft.v1.lib:9')).toBe('"# 标题"')

    // 模拟重启：重新加载模块，内存里那份没了
    vi.resetModules()
    const fresh = await import('@shared/hooks/useDraft')
    expect(fresh.readDraft('lib:9', 'local')).toBe('# 标题')
    expect(fresh.readDraft('lib:9')).toBeUndefined()

    const restored = renderHook(() => fresh.useDraft<string>('lib:9', { scope: 'local' }))
    expect(restored.result.current.restored).toBe(true)
    act(() => restored.result.current.clear())
    expect(window.localStorage.getItem('mailagent.draft.v1.lib:9')).toBeNull()
  })

  test('localStorage 里是坏数据时当作没有草稿', () => {
    window.localStorage.setItem('mailagent.draft.v1.bad', '{not json')
    expect(readDraft('bad', 'local')).toBeUndefined()
  })

  test('与 matterEditDrafts 共用同一份内存存储，键可以互通', () => {
    writeMatterEditDraft('m4:prose', { background: 'x', goal: 'y' })
    const { result } = renderHook(() => useDraft<{ background: string }>('m4:prose'))
    expect(result.current.draft).toEqual({ background: 'x', goal: 'y' })
    act(() => result.current.save({ background: 'z' }))
    expect(readMatterEditDraft('m4:prose')).toEqual({ background: 'z' })
    clearMatterEditDraft('m4:prose')
    expect(readDraft('m4:prose')).toBeUndefined()
  })
})
