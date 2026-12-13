// @vitest-environment happy-dom

import { act, cleanup, render, renderHook } from '@testing-library/react'
import { useDynamicRowHeight } from 'react-window'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { LeavingRow } from '@shared/components/ui/LeavingRow'
import { useExitingRows } from '@shared/hooks/useExitingRows'
import { LANDING_FLASH_MS, useLandingFlash } from '@shared/hooks/useLandingFlash'

let reduce = false

beforeEach(() => {
  reduce = false
  vi.useFakeTimers()
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: query.includes('reduce') ? reduce : false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
        onchange: null
      }) as unknown as MediaQueryList
  )
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const keyOf = (s: string): string => s

function shape(rows: { key: string | number; leaving: boolean }[]): string[] {
  return rows.map((r) => (r.leaving ? `-${r.key}` : String(r.key)))
}

describe('useExitingRows', () => {
  test('离开的行留在原来的位置收起，过后消失', () => {
    const { result, rerender } = renderHook(({ rows }) => useExitingRows(rows, keyOf), {
      initialProps: { rows: ['a', 'b', 'c', 'd'] }
    })
    rerender({ rows: ['a', 'c'] })
    expect(shape(result.current)).toEqual(['a', '-b', 'c', '-d'])
    act(() => vi.advanceTimersByTime(250))
    expect(shape(result.current)).toEqual(['a', 'c'])
  })

  test('开了减少动态效果时直接消失', () => {
    reduce = true
    const { result, rerender } = renderHook(({ rows }) => useExitingRows(rows, keyOf), {
      initialProps: { rows: ['a', 'b'] }
    })
    rerender({ rows: ['a'] })
    expect(result.current.some((r) => r.leaving)).toBe(false)
    expect(shape(result.current)).toEqual(['a'])
  })

  test('animate 为 false（切换筛选）时整批替换', () => {
    const { result, rerender } = renderHook(
      ({ rows, animate }) => useExitingRows(rows, keyOf, animate),
      { initialProps: { rows: ['a', 'b'], animate: true } }
    )
    rerender({ rows: ['x', 'y'], animate: false })
    expect(shape(result.current)).toEqual(['x', 'y'])
  })

  test('配 react-window 的 useDynamicRowHeight：收起期间行号不变，结束后行数和高度重新收敛', () => {
    const { result, rerender } = renderHook(
      ({ rows }) => {
        const shown = useExitingRows(rows, keyOf)
        const height = useDynamicRowHeight({
          defaultRowHeight: 40,
          key: shown.map((r) => r.key).join('|')
        })
        return { shown, height }
      },
      { initialProps: { rows: ['a', 'b', 'c'] } }
    )
    act(() => {
      result.current.height.setRowHeight(0, 36)
      result.current.height.setRowHeight(1, 52)
      result.current.height.setRowHeight(2, 36)
    })
    rerender({ rows: ['a', 'c'] })
    // 离开的行插回原位，index → 高度的对应关系没变，量过的高度不作废
    expect(result.current.shown).toHaveLength(3)
    expect(result.current.height.getRowHeight(2)).toBe(36)
    act(() => result.current.height.setRowHeight(1, 0))

    act(() => vi.advanceTimersByTime(250))
    expect(result.current.shown).toHaveLength(2)
    // 行集变了，旧的 index → 高度作废，按估值重新量
    expect(result.current.height.getRowHeight(1)).toBe(40)
    act(() => {
      result.current.height.setRowHeight(0, 36)
      result.current.height.setRowHeight(1, 36)
    })
    expect(result.current.height.getAverageRowHeight()).toBe(36)
  })
})

describe('LeavingRow', () => {
  test('离开的行对读屏和键盘不可见', () => {
    const { container } = render(
      <LeavingRow>
        <button type="button">行</button>
      </LeavingRow>
    )
    const wrapper = container.firstElementChild as HTMLElement
    expect(wrapper.getAttribute('aria-hidden')).toBe('true')
    expect(wrapper.hasAttribute('inert')).toBe(true)
  })
})

describe('useLandingFlash', () => {
  test('key 换成新值时亮一会儿再熄灭，挂载时已有的 key 不亮', () => {
    const { result, rerender } = renderHook(({ k }) => useLandingFlash(k), {
      initialProps: { k: 'm1' as string | null }
    })
    expect(result.current).toBe(false)
    rerender({ k: 'm2' })
    expect(result.current).toBe(true)
    act(() => vi.advanceTimersByTime(LANDING_FLASH_MS - 50))
    expect(result.current).toBe(true)
    act(() => vi.advanceTimersByTime(100))
    expect(result.current).toBe(false)
    rerender({ k: null })
    expect(result.current).toBe(false)
  })

  test('连续换 key 时以最后一次为准重新计时', () => {
    const { result, rerender } = renderHook(({ k }) => useLandingFlash(k), {
      initialProps: { k: null as string | null }
    })
    rerender({ k: 'a:1' })
    act(() => vi.advanceTimersByTime(400))
    rerender({ k: 'a:2' })
    act(() => vi.advanceTimersByTime(400))
    expect(result.current).toBe(true)
    act(() => vi.advanceTimersByTime(300))
    expect(result.current).toBe(false)
  })

  test('开了减少动态效果时不亮', () => {
    reduce = true
    const { result, rerender } = renderHook(({ k }) => useLandingFlash(k), {
      initialProps: { k: null as string | null }
    })
    rerender({ k: 'm1' })
    expect(result.current).toBe(false)
  })
})
