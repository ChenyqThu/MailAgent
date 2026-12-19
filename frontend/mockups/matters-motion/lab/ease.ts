// 三条曲线在三种技术里的写法。spec §8.8 只保留两条曲线（standard、EASE_OUT）+ 线性。
//
// - standard：GSAP 侧 @shared/lib/gsap 已注册为 CustomEase 'standard'。motion 侧直接用
//   gsap.parseEase('standard') 得到的函数，不再抄一遍贝塞尔数字。
// - out：@shared/lib/motion-tokens 的 EASE_OUT。GSAP 侧在这里注册成 CustomEase 'labOut'。

import { CustomEase } from 'gsap/CustomEase'

import { gsap } from '@shared/lib/gsap'
import { EASE_OUT, EASE_OUT_CSS } from '@shared/lib/motion-tokens'

import type { LabEaseName } from './tokens'

CustomEase.create('labOut', EASE_OUT.join(','))

/** GSAP 的 ease 名（写进 gsap.to({ ease }) 里） */
export const GSAP_EASE: Record<LabEaseName, string> = {
  standard: 'standard',
  out: 'labOut',
  linear: 'none'
}

const standardFn = gsap.parseEase('standard')

/** motion/react 的 ease 值（写进 transition.ease 里） */
export const MOTION_EASE = {
  standard: (p: number): number => standardFn(p),
  out: [...EASE_OUT] as [number, number, number, number],
  linear: 'linear' as const
}

/** CSS 的 timing-function（舞台根节点上同步为 --lab-ease-*） */
export const CSS_EASE: Record<LabEaseName, string> = {
  standard: 'cubic-bezier(0.4, 0, 0.2, 1)', // 与 tailwind.config.ts 的 ease-standard 同源
  out: EASE_OUT_CSS,
  linear: 'linear'
}

/** EASE_OUT 在 t=0 处的斜率 = y1 / x1。抛出时长按它反推，使起始速度等于拖动速度。 */
export const EASE_OUT_START_SLOPE = EASE_OUT[1] / EASE_OUT[0]
