// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, test } from 'vitest'

import { useDeckKeyboardClaim } from '../../../src/shared/decisions/keyboardClaim'

afterEach(cleanup)

describe('useDeckKeyboardClaim', () => {
  test('同屏两副牌只有最晚认领的拿到键盘；释放后回到前一个', () => {
    const first = renderHook(({ wanted }) => useDeckKeyboardClaim(wanted), {
      initialProps: { wanted: true }
    })
    expect(first.result.current).toBe(true)

    const second = renderHook(({ wanted }) => useDeckKeyboardClaim(wanted), {
      initialProps: { wanted: true }
    })
    expect(second.result.current).toBe(true)
    expect(first.result.current).toBe(false)

    act(() => second.unmount())
    expect(first.result.current).toBe(true)
  })

  test('不想要键盘的不参与认领；改成想要时成为最晚的认领者', () => {
    const a = renderHook(({ wanted }) => useDeckKeyboardClaim(wanted), {
      initialProps: { wanted: true }
    })
    const b = renderHook(({ wanted }) => useDeckKeyboardClaim(wanted), {
      initialProps: { wanted: false }
    })
    expect(a.result.current).toBe(true)
    expect(b.result.current).toBe(false)

    b.rerender({ wanted: true })
    expect(b.result.current).toBe(true)
    expect(a.result.current).toBe(false)

    b.rerender({ wanted: false })
    expect(a.result.current).toBe(true)
    expect(b.result.current).toBe(false)
  })
})
