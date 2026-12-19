// @vitest-environment happy-dom
//
// SwapLine：减少动效时走 120 ms 淡变（契约 4.5.3，按原型现状），不是直接替换；
// 正常动效时走 swap 弹簧并带位移。motion 在这里换成只记录属性的桩，直接断言传给它的 transition。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import {
  SharedMotionContext,
  defaultMotionEnv,
  resolveSharedMotion
} from '@shared/agent-activity/motion-env'
import { SwapLine } from '@shared/agent-activity/SwapLine'

const seen = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[] }))

vi.mock('motion/react', () => ({
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  motion: {
    span: ({
      initial,
      animate,
      exit,
      transition,
      children,
      className
    }: Record<string, unknown> & { children?: React.ReactNode; className?: string }) => {
      seen.calls.push({ initial, animate, exit, transition })
      return <span className={className}>{children}</span>
    }
  }
}))

afterEach(() => {
  cleanup()
  seen.calls.length = 0
})

function renderWith(reduced: boolean): void {
  render(
    <SharedMotionContext.Provider value={defaultMotionEnv(reduced)}>
      <SwapLine text="正在读邮件" />
    </SharedMotionContext.Provider>
  )
}

describe('SwapLine', () => {
  test('减少动效：换句走淡变，不位移', () => {
    renderWith(true)
    const call = seen.calls.at(-1)!
    expect(call.transition).toEqual(resolveSharedMotion(defaultMotionEnv(true)).fade)
    expect(call.transition).toMatchObject({ type: 'tween' })
    expect((call.initial as { y: number }).y).toBe(0)
    expect(Math.abs((call.exit as { y: number }).y)).toBe(0)
    expect(screen.getByText('正在读邮件')).toBeTruthy()
  })

  test('正常动效：换句走 swap 弹簧，新句从下方进、旧句向上出', () => {
    renderWith(false)
    const call = seen.calls.at(-1)!
    expect(call.transition).toMatchObject({ type: 'spring' })
    expect((call.initial as { y: number }).y).toBe(8)
    expect((call.exit as { y: number }).y).toBe(-8)
  })
})
