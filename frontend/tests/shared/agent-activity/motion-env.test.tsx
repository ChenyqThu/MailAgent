// @vitest-environment happy-dom
//
// 动效环境：没有提供者时用缺省值；速度改变弹簧和时长的换算；提供者可以改写令牌和旋钮。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import {
  SharedMotionContext,
  defaultMotionEnv,
  resolveSharedMotion,
  useSharedMotion
} from '@shared/agent-activity/motion-env'
import type { SharedMotionEnv } from '@shared/agent-activity/types'
import {
  ACTIVITY_RUN_MOTION,
  ASSISTANT_MARK_MOTION,
  DECK_TIMING_DEFAULTS,
  DUR,
  EASE_OUT,
  EASE_STANDARD,
  MOTION_TOKENS,
  STEP_ICON_MOTION
} from '@shared/lib/motion-tokens'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function stubNoReduceMatchMedia(): void {
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
        onchange: null
      }) as unknown as MediaQueryList
  )
}

function Probe(): React.JSX.Element {
  const m = useSharedMotion()
  return (
    <span data-testid="p" data-reduced={String(m.reduced)} data-speed={m.speed}>
      {JSON.stringify({ mark: m.mark, stepIcon: m.stepIcon, run: m.run, swap: m.tokens.swap })}
    </span>
  )
}

describe('缺省环境', () => {
  test('没有提供者：reduced 取系统设置，speed 为 1，其余取 motion-tokens.ts', () => {
    // tests/setup.ts 让 happy-dom 默认上报 prefers-reduced-motion: reduce
    render(<Probe />)
    const el = screen.getByTestId('p')
    expect(el.dataset.reduced).toBe('true')
    expect(el.dataset.speed).toBe('1')
    expect(JSON.parse(el.textContent!)).toEqual({
      mark: ASSISTANT_MARK_MOTION,
      stepIcon: STEP_ICON_MOTION,
      run: ACTIVITY_RUN_MOTION,
      swap: MOTION_TOKENS.swap
    })
  })

  test('系统不要求减少动效时 reduced 为假', () => {
    stubNoReduceMatchMedia()
    render(<Probe />)
    expect(screen.getByTestId('p').dataset.reduced).toBe('false')
  })

  test('有提供者时用提供者的环境，不看系统设置', () => {
    const env: SharedMotionEnv = {
      ...defaultMotionEnv(false),
      speed: 0.25,
      mark: { ...ASSISTANT_MARK_MOTION, spinPeriod: 3000 }
    }
    render(
      <SharedMotionContext.Provider value={env}>
        <Probe />
      </SharedMotionContext.Provider>
    )
    const el = screen.getByTestId('p')
    expect(el.dataset.reduced).toBe('false')
    expect(el.dataset.speed).toBe('0.25')
    expect(JSON.parse(el.textContent!).mark.spinPeriod).toBe(3000)
  })
})

describe('另外四个导出的缺省值', () => {
  test('数值等于原型的缺省值', () => {
    expect(ASSISTANT_MARK_MOTION).toEqual({
      spinPeriod: 1200,
      breathePeriod: 3600,
      writePeriod: 1700,
      writeAmp: 3.5,
      popScale: 1.28,
      handoff: 90,
      doneHold: 1800
    })
    expect(STEP_ICON_MOTION).toEqual({ spinPeriod: 1100 })
    expect(ACTIVITY_RUN_MOTION).toEqual({
      focusDwell: 900,
      toolMin: 400,
      doneHold: 2400,
      outputLead: 80
    })
    expect(DECK_TIMING_DEFAULTS).toEqual({ armMs: 4000, armSettleMs: 400, lingerMs: 2200 })
  })

  test('MOTION_TOKENS 仍是 12 个键', () => {
    expect(Object.keys(MOTION_TOKENS)).toHaveLength(12)
  })
})

describe('resolveSharedMotion：速度换算', () => {
  const at = (speed: number): ReturnType<typeof resolveSharedMotion> =>
    resolveSharedMotion({ ...defaultMotionEnv(false), speed })

  test('弹簧：刚度乘速度的平方，阻尼乘速度，质量不变', () => {
    const base = MOTION_TOKENS.swap
    expect(at(1).spring('swap')).toMatchObject({
      type: 'spring',
      stiffness: base.stiffness,
      damping: base.damping,
      mass: base.mass
    })
    expect(at(0.5).spring('swap')).toMatchObject({
      stiffness: base.stiffness * 0.25,
      damping: base.damping * 0.5,
      mass: base.mass
    })
  })

  test('补间：时长除以速度；令牌名带令牌的曲线，毫秒数缺省 standard', () => {
    expect(at(1).tween('morph')).toMatchObject({
      type: 'tween',
      duration: MOTION_TOKENS.morph.duration / 1000,
      ease: [...EASE_STANDARD]
    })
    expect(at(0.5).tween('morph').duration).toBeCloseTo((MOTION_TOKENS.morph.duration / 1000) * 2)
    expect(at(1).tween('reveal').ease).toEqual([...EASE_OUT])
    expect(at(1).tween('shimmer').ease).toBe('linear')
    expect(at(1).tween(300)).toMatchObject({ duration: 0.3, ease: [...EASE_STANDARD] })
    expect(at(1).tween(300, { ease: 'out' }).ease).toEqual([...EASE_OUT])
  })

  test('延迟也按速度换算', () => {
    expect(at(0.5).spring('swap', { delay: 100 }).delay).toBeCloseTo(0.2)
    expect(at(0.5).tween('morph', { delay: 100 }).delay).toBeCloseTo(0.2)
    expect(at(1).spring('swap').delay).toBeUndefined()
  })

  test('淡入淡出是 120 ms 补间，按速度换算；instant 时长为 0', () => {
    expect(at(1).fade).toMatchObject({ type: 'tween', duration: DUR.fast })
    expect(at(0.25).fade.duration).toBeCloseTo(DUR.fast * 4)
    expect(at(1).instant).toEqual({ duration: 0 })
  })

  test('错开：按序号乘 stagger，超过最多项数的直接到位', () => {
    const m = at(1)
    const { stagger, maxStagger } = MOTION_TOKENS.deal
    expect(m.dealDelay(0)).toBe(0)
    expect(m.dealDelay(2)).toBe(2 * stagger)
    expect(m.dealDelay(maxStagger)).toBeNull()
    expect(m.deal(maxStagger)).toEqual({ duration: 0 })
    expect(m.deal(1)).toMatchObject({ type: 'spring' })
  })

  test('ms：原始毫秒除以速度；速度不是正数时按 1', () => {
    expect(at(0.5).ms(100)).toBe(200)
    expect(at(0).ms(100)).toBe(100)
    expect(at(-1).speed).toBe(1)
  })

  test('令牌和旋钮可以被环境改写', () => {
    const env = defaultMotionEnv(false)
    const m = resolveSharedMotion({
      ...env,
      tokens: { ...env.tokens, shimmer: { period: 800 } },
      run: { ...env.run, focusDwell: 0 }
    })
    expect(m.tween('shimmer').duration).toBe(0.8)
    expect(m.run.focusDwell).toBe(0)
  })
})
