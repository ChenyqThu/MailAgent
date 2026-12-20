// 共享组件的动效环境：组件只经 useSharedMotion() 取弹簧、补间和错开，不直接读令牌常量，
// 也不直接调用 useReducedMotion。产品里不挂提供者，用缺省环境；原型的实验台提供自己的环境，
// 让慢放、外壳的减少动效开关、令牌滑杆和旋钮对共享组件同样生效（契约 4.1）。
// 换算算法与原型 lab/runtime.tsx 的 createLabMotion 一致：弹簧刚度乘速度的平方、阻尼乘速度，补间时长除以速度。

import { createContext, useContext, useMemo } from 'react'
import type { Transition } from 'motion/react'

import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import {
  ACTIVITY_RUN_MOTION,
  ASSISTANT_MARK_MOTION,
  DUR,
  EASE_OUT,
  EASE_STANDARD,
  MOTION_TOKENS,
  MOTION_TOKEN_CURVE,
  STEP_ICON_MOTION,
  type MotionCurveName
} from '@shared/lib/motion-tokens'

import type { SharedMotionEnv } from './types'

export type SpringTokenName = 'press' | 'swap' | 'panel' | 'layout'

/** 带时长的令牌，补间取令牌的时长和曲线 */
export type TweenTokenName = keyof typeof MOTION_TOKEN_CURVE

export interface SpringOpts {
  /** 延迟，毫秒（未按速度换算） */
  delay?: number
}

export interface TweenOpts {
  /** 缺省：令牌自己的曲线；传毫秒数时缺省 standard */
  ease?: MotionCurveName
  /** 延迟，毫秒（未按速度换算） */
  delay?: number
}

export interface SharedMotion {
  readonly reduced: boolean
  readonly speed: number
  readonly tokens: SharedMotionEnv['tokens']
  readonly mark: SharedMotionEnv['mark']
  readonly stepIcon: SharedMotionEnv['stepIcon']
  readonly run: SharedMotionEnv['run']
  /** 助手标记的循环方式，环境没给时按 claim */
  readonly markLoop: NonNullable<SharedMotionEnv['markLoop']>
  /** 弹簧：刚度 ×速度²、阻尼 ×速度、质量不变 */
  spring(name: SpringTokenName, opts?: SpringOpts): Transition
  /** 补间：时长 ÷速度。传令牌名用令牌的时长和曲线，传数字则是毫秒 */
  tween(nameOrMs: TweenTokenName | number, opts?: TweenOpts): Transition
  /** 依次出场：第 index 项的 layout 弹簧加错开延迟；超过最多错开项数的直接到位 */
  deal(index: number): Transition
  /** 第 index 项的错开延迟（毫秒，未按速度换算）；不做动画的项返回 null */
  dealDelay(index: number): number | null
  /** 减少动效时的替代：淡入淡出，只用在 opacity 上 */
  readonly fade: Transition
  /** 直接到终态 */
  readonly instant: Transition
  /** 原始毫秒换成按速度换算后的真实毫秒 */
  ms(rawMs: number): number
}

const TWEEN_MS: Record<TweenTokenName, (t: SharedMotionEnv['tokens']) => number> = {
  arm: (t) => t.arm.duration,
  morph: (t) => t.morph.duration,
  throw: (t) => t.throw.key,
  reveal: (t) => t.reveal.segment,
  shimmer: (t) => t.shimmer.period,
  undo: (t) => t.undo.duration,
  wash: (t) => t.wash.duration
}

const EASE = {
  standard: [...EASE_STANDARD] as [number, number, number, number],
  out: [...EASE_OUT] as [number, number, number, number],
  linear: 'linear' as const
}

function sec(ms: number): number {
  return ms / 1000
}

/** 把环境换算成可直接交给 motion 的参数。纯函数。 */
export function resolveSharedMotion(env: SharedMotionEnv): SharedMotion {
  const s = env.speed > 0 ? env.speed : 1
  const { tokens } = env

  const spring = (name: SpringTokenName, opts?: SpringOpts): Transition => {
    const v = tokens[name]
    const t: Transition = {
      type: 'spring',
      stiffness: v.stiffness * s * s,
      damping: v.damping * s,
      mass: v.mass
    }
    if (opts?.delay) t.delay = sec(opts.delay) / s
    return t
  }

  const tween = (nameOrMs: TweenTokenName | number, opts?: TweenOpts): Transition => {
    const raw = typeof nameOrMs === 'number' ? nameOrMs : TWEEN_MS[nameOrMs](tokens)
    const curve: MotionCurveName =
      opts?.ease ?? (typeof nameOrMs === 'number' ? 'standard' : MOTION_TOKEN_CURVE[nameOrMs])
    const t: Transition = { type: 'tween', duration: sec(raw) / s, ease: EASE[curve] }
    if (opts?.delay) t.delay = sec(opts.delay) / s
    return t
  }

  const dealDelay = (index: number): number | null => {
    if (index >= tokens.deal.maxStagger) return null
    return Math.max(0, index) * tokens.deal.stagger
  }

  const instant: Transition = { duration: 0 }

  return {
    reduced: env.reduced,
    speed: s,
    tokens,
    mark: env.mark,
    stepIcon: env.stepIcon,
    run: env.run,
    markLoop: env.markLoop ?? 'claim',
    spring,
    tween,
    dealDelay,
    deal: (index) => {
      const d = dealDelay(index)
      return d === null ? instant : spring('layout', { delay: d })
    },
    fade: { type: 'tween', duration: DUR.fast / s, ease: EASE.standard },
    instant,
    ms: (rawMs) => rawMs / s
  }
}

/** 没有提供者时的环境：减少动效取系统设置，速度 1，其余取 motion-tokens.ts */
export function defaultMotionEnv(reduced: boolean): SharedMotionEnv {
  return {
    reduced,
    speed: 1,
    tokens: MOTION_TOKENS,
    mark: ASSISTANT_MARK_MOTION,
    stepIcon: STEP_ICON_MOTION,
    run: ACTIVITY_RUN_MOTION
  }
}

/** 原型的实验台经它提供自己的环境；产品不用 */
export const SharedMotionContext = createContext<SharedMotionEnv | null>(null)

export function useSharedMotionEnv(): SharedMotionEnv {
  const provided = useContext(SharedMotionContext)
  const systemReduced = useReducedMotion()
  return useMemo(() => provided ?? defaultMotionEnv(systemReduced), [provided, systemReduced])
}

/** 共享组件取动效的唯一入口。令牌、速度、减少动效不变时返回值引用稳定。 */
export function useSharedMotion(): SharedMotion {
  const env = useSharedMotionEnv()
  return useMemo(() => resolveSharedMotion(env), [env])
}
