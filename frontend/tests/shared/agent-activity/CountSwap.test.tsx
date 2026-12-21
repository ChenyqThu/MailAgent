// @vitest-environment happy-dom
//
// CountSwap：数字变大时新数字从下面进、旧数字向上出，变小时反过来，弹簧取 swap 令牌；
// 减少动效时直接换数字，没有滚动层。motion 在这里换成只记录属性的桩，直接断言传给它的属性。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'

import { CountSwap } from '@shared/agent-activity/CountSwap'
import {
  SharedMotionContext,
  defaultMotionEnv,
  resolveSharedMotion
} from '@shared/agent-activity/motion-env'

interface Layer {
  custom: number
  variants: Record<'enter' | 'exit', (dir: number) => Record<string, unknown>>
  transition: unknown
}

const seen = vi.hoisted(() => ({ layers: [] as Layer[] }))

vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  motion: {
    span: ({ custom, variants, transition, children }: Layer & { children?: React.ReactNode }) => {
      seen.layers.push({ custom, variants, transition })
      return <span data-roll-layer="">{children}</span>
    }
  }
}))

afterEach(() => {
  cleanup()
  seen.layers.length = 0
})

function Count({ value, reduced }: { value: number; reduced: boolean }): React.JSX.Element {
  return (
    <SharedMotionContext.Provider value={defaultMotionEnv(reduced)}>
      <CountSwap value={value} />
    </SharedMotionContext.Provider>
  )
}

const last = (): Layer => seen.layers.at(-1)!

describe('CountSwap', () => {
  test('变大：新数字从下面进，旧数字向上出；变小反过来', () => {
    const { rerender } = render(<Count value={1} reduced={false} />)
    rerender(<Count value={2} reduced={false} />)
    expect(last().variants.enter(last().custom)).toEqual({ y: '100%' })
    expect(last().variants.exit(last().custom)).toEqual({ y: '-100%' })
    // 落位和进出同单位：百分比到数字 0 会让 motion 量布局再换算
    expect((last().variants as unknown as { center: unknown }).center).toEqual({ y: '0%' })

    rerender(<Count value={1} reduced={false} />)
    expect(last().variants.enter(last().custom)).toEqual({ y: '-100%' })
    expect(last().variants.exit(last().custom)).toEqual({ y: '100%' })

    // 值没变的重渲不改方向。
    rerender(<Count value={1} reduced={false} />)
    expect(last().variants.exit(last().custom)).toEqual({ y: '100%' })
  })

  test('弹簧取 swap 令牌', () => {
    render(<Count value={1} reduced={false} />)
    expect(last().transition).toEqual(resolveSharedMotion(defaultMotionEnv(false)).spring('swap'))
  })

  test('减少动效：直接换数字，没有滚动层', () => {
    const { container, rerender } = render(<Count value={3} reduced />)
    rerender(<Count value={2} reduced />)
    expect(container.textContent).toBe('2')
    expect(container.querySelector('[data-roll-layer]')).toBeNull()
    expect(seen.layers).toHaveLength(0)
  })
})
