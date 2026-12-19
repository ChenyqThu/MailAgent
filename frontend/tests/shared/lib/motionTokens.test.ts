// 动效令牌单一来源的行为闸：12 个核心令牌齐全、弹簧与 SPRING_* 同值、时长与 DUR 同值，
// gsap.ts 与 tailwind.config.ts 这两份下游拷贝跟 motion-tokens.ts 对得上。
import { describe, expect, test } from 'vitest'

import tailwindConfig from '../../../tailwind.config'
import { DUR as gsapDur, gsap } from '../../../src/shared/lib/gsap'
import {
  DUR,
  EASE_OUT,
  EASE_OUT_CSS,
  EASE_STANDARD,
  EASE_STANDARD_CSS,
  MOTION_CURVES,
  MOTION_TOKENS,
  MOTION_TOKEN_CURVE,
  SPRING_LAYOUT,
  SPRING_PANEL,
  SPRING_PRESS,
  SPRING_SWAP
} from '../../../src/shared/lib/motion-tokens'

const CORE_TOKEN_NAMES = [
  'press',
  'swap',
  'panel',
  'layout',
  'deal',
  'throw',
  'arm',
  'morph',
  'reveal',
  'shimmer',
  'undo',
  'wash'
]

describe('MOTION_TOKENS', () => {
  test('12 个核心令牌齐全，没有多余的', () => {
    expect(Object.keys(MOTION_TOKENS)).toEqual(CORE_TOKEN_NAMES)
  })

  test('取值与设计方案第 8.8 节一致', () => {
    expect(MOTION_TOKENS.press.scale).toBe(0.97)
    expect(MOTION_TOKENS.deal).toEqual({ stagger: 40, maxStagger: 5 })
    expect(MOTION_TOKENS.throw).toEqual({ min: 180, max: 420, key: 260 })
    expect(MOTION_TOKENS.reveal).toEqual({ segment: 320, gap: 60, rise: 4 })
    expect(MOTION_TOKENS.shimmer).toEqual({ period: 1600 })
    expect(MOTION_TOKENS.undo).toEqual({ duration: 5000 })
    expect(MOTION_TOKENS.wash).toEqual({ duration: 2400 })
  })

  test('弹簧令牌的刚度、阻尼、质量与对应的 SPRING_* 一致', () => {
    const pick = (s: { stiffness: number; damping: number; mass: number }): object => ({
      stiffness: s.stiffness,
      damping: s.damping,
      mass: s.mass
    })
    expect(pick(MOTION_TOKENS.press)).toEqual(pick(SPRING_PRESS))
    expect(pick(MOTION_TOKENS.swap)).toEqual(pick(SPRING_SWAP))
    expect(pick(MOTION_TOKENS.panel)).toEqual(pick(SPRING_PANEL))
    expect(pick(MOTION_TOKENS.layout)).toEqual(pick(SPRING_LAYOUT))
  })

  test('arm、morph 的毫秒时长等于 DUR 的秒数乘 1000', () => {
    expect(MOTION_TOKENS.arm.duration).toBe(DUR.fast * 1000)
    expect(MOTION_TOKENS.morph.duration).toBe(DUR.base * 1000)
  })

  test('每个带时长的令牌都配了曲线，且曲线名有定义', () => {
    expect(MOTION_TOKEN_CURVE).toEqual({
      throw: 'out',
      arm: 'standard',
      morph: 'standard',
      reveal: 'out',
      shimmer: 'linear',
      undo: 'linear',
      wash: 'standard'
    })
    for (const curve of Object.values(MOTION_TOKEN_CURVE)) {
      expect(MOTION_CURVES).toHaveProperty(curve)
    }
  })
})

describe('曲线', () => {
  test('standard 的数组形式与 CSS 字符串形式一致', () => {
    expect([...EASE_STANDARD]).toEqual([0.4, 0, 0.2, 1])
    expect(EASE_STANDARD_CSS).toBe('cubic-bezier(0.4, 0, 0.2, 1)')
    const nums = /cubic-bezier\(([^)]*)\)/.exec(EASE_STANDARD_CSS)?.[1].split(',').map(Number)
    expect(nums).toEqual([...EASE_STANDARD])
  })

  test('out 的 CSS 字符串与数组形式一致', () => {
    const nums = /cubic-bezier\(([^)]*)\)/.exec(EASE_OUT_CSS)?.[1].split(',').map(Number)
    expect(nums).toEqual([...EASE_OUT])
  })

  test('MOTION_CURVES 指向同一份数值', () => {
    expect(MOTION_CURVES.standard.bezier).toBe(EASE_STANDARD)
    expect(MOTION_CURVES.standard.css).toBe(EASE_STANDARD_CSS)
    expect(MOTION_CURVES.out.bezier).toBe(EASE_OUT)
    expect(MOTION_CURVES.out.css).toBe(EASE_OUT_CSS)
    expect(MOTION_CURVES.linear.css).toBe('linear')
  })
})

describe('gsap.ts', () => {
  test('导出的 DUR 与 motion-tokens.ts 是同一组数值', () => {
    expect(gsapDur).toEqual({ fast: 0.12, base: 0.22, slow: 0.38 })
    expect(gsapDur).toBe(DUR)
  })

  test('standard 曲线按 motion-tokens.ts 的数值注册，gsap.defaults 沿用 base 时长', () => {
    const standard = gsap.parseEase('standard')
    // cubic-bezier(0.4, 0, 0.2, 1) 在 t = 0.5 处的 y 值，用二分法在 x(t) = 0.5 处求得。
    const [x1, y1, x2, y2] = EASE_STANDARD
    const bez = (a: number, b: number, t: number): number =>
      3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3
    let lo = 0
    let hi = 1
    for (let i = 0; i < 60; i += 1) {
      const mid = (lo + hi) / 2
      if (bez(x1, x2, mid) < 0.5) lo = mid
      else hi = mid
    }
    expect(standard(0.5)).toBeCloseTo(bez(y1, y2, lo), 2)
    expect(standard(0)).toBe(0)
    expect(standard(1)).toBe(1)
    expect(gsap.defaults().duration).toBe(DUR.base)
    expect(gsap.defaults().ease).toBe(standard)
  })
})

describe('tailwind.config.ts', () => {
  // tailwind.config.ts 构建时不便 import 源码，另存一份，这里对账。
  const extend = tailwindConfig.theme.extend

  test('ease-standard 与 motion-tokens.ts 的 standard 曲线一致', () => {
    expect(extend.transitionTimingFunction.standard).toBe(EASE_STANDARD_CSS)
  })

  test('duration-fast、base、slow 与 DUR 一致', () => {
    expect(extend.transitionDuration).toEqual({
      fast: `${DUR.fast * 1000}ms`,
      base: `${DUR.base * 1000}ms`,
      slow: `${DUR.slow * 1000}ms`
    })
  })
})
