// 助手标记的几何，由标记边长算出。标记框（frame）恒等于 size，身体的视觉直径也等于 size；
// 环和角标都画在框外的绝对定位层里。
// AssistantMark 和聊天的回合头像行共用这里的函数，身体缩进环里用的就是环自己的数值。

import { bodyScaleWithin } from '@shared/bot-avatar/body'
import type { BotShape } from '@shared/bot-avatar/shapes'

import { RING_STATES } from './mark-states'
import type { AssistantState } from './types'

/** 不超过这个边长时细环看不清，改用角标；计数也不画 */
const SMALL = 20

/** 角标、圆点：中心在标记框里的位置（px）和直径 */
interface MarkSpot {
  x: number
  y: number
  size: number
}

export interface MarkGeometry {
  /** 这个尺寸画不画环 */
  hasRing: boolean
  /** 环的线宽 */
  ringWidth: number
  /** 环的半径（线宽中线） */
  ringR: number
  /** 环的外沿比标记框多出的边 */
  pad: number
  /** 右下的角标 */
  badge: MarkSpot
  /** 右上「等我」的圆点 */
  dot: MarkSpot
  /** 圆点外圈的挖空宽度 */
  halo: number
  /** 带计数时胶囊的高度、字号；为 0 表示这个尺寸不画计数 */
  capH: number
  capFont: number
}

export function markGeometry(size: number): MarkGeometry {
  const small = size <= SMALL
  const pad = Math.max(4, size * 0.14)
  const ringWidth = Math.min(3, Math.max(1.5, size * 0.035))
  const capH = small ? 0 : Math.round(size * 0.3 + 5.4)
  return {
    hasRing: !small,
    ringWidth,
    ringR: size / 2 + pad - ringWidth / 2,
    pad,
    badge: {
      x: size * 0.86,
      y: size * 0.86,
      size: Math.round(small ? Math.max(9, size * 0.54) : Math.min(28, Math.max(11, size * 0.38)))
    },
    dot: {
      x: size * 0.88,
      y: size * 0.12,
      size: Math.round(Math.max(6, size * (small ? 0.36 : 0.23)))
    },
    halo: small ? 1 : 2,
    capH,
    capFont: small ? 0 : Math.max(9, Math.round(capH * 0.65))
  }
}

/** 有环时身体要缩进环里，和环的内沿至少隔一个线宽；没有环时是 1 */
export function markBodyScale(state: AssistantState, shape: BotShape, size: number): number {
  const g = markGeometry(size)
  if (!g.hasRing || !RING_STATES.has(state)) return 1
  return bodyScaleWithin(shape, size, g.ringR - g.ringWidth * 1.5)
}
