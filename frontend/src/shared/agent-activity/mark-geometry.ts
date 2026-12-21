// 助手标记的几何：每个尺寸一组数。标记框（frame）恒等于 size，所有指示都画在框外的绝对定位层里。
// 加一档尺寸只需给 AssistantMarkSize 联合加一个值、给下面的表加一行（契约 4.5.4）。

import type { AssistantMarkSize } from './types'

/**
 * 几何表里有的尺寸：AssistantMark 的四档，加上聊天回合头像行的 28。
 * 28 只给 MarkIndicator 用（那里的头像由聊天侧自己画，只叠指示层），AssistantMark 本身仍是四档。
 */
export type MarkGeometrySize = AssistantMarkSize | 28

export interface MarkGeometry {
  size: number
  /** 环的线宽 */
  stroke: number
  /** 环的内沿到头像边缘的空隙 */
  gap: number
  /** 环的半径（线宽中线） */
  ringR: number
  /** 覆盖层四周比标记框多出的边 */
  pad: number
  /** 角标中心相对标记中心的偏移（向右、向上各这么多） */
  so: number
  /** 圆点直径 */
  dotD: number
  /** 勾徽标直径 */
  checkD: number
  /** 警示三角宽度 */
  warnW: number
  /** 角标外圈的挖空宽度 */
  halo: number
  /** 带计数时胶囊的高度、字号 */
  capH: number
  capFont: number
}

/** 球体半径占标记边长的比例（BotAvatar sphere 实测 0.815 / 2） */
const BODY_R = 0.4075

const TABLE: Record<MarkGeometrySize, Omit<MarkGeometry, 'size' | 'ringR' | 'pad' | 'so'>> = {
  16: { stroke: 1.5, gap: 1.25, dotD: 6, checkD: 8, warnW: 9.5, halo: 1.25, capH: 0, capFont: 0 },
  22: { stroke: 1.6, gap: 1.5, dotD: 7, checkD: 9, warnW: 10.5, halo: 1.5, capH: 12, capFont: 9 },
  // 22 和 32 两档之间按比例取的值
  28: { stroke: 1.8, gap: 1.8, dotD: 9, checkD: 11.5, warnW: 13, halo: 1.7, capH: 14, capFont: 10 },
  32: { stroke: 1.9, gap: 2, dotD: 10, checkD: 13, warnW: 15, halo: 1.75, capH: 15, capFont: 10 },
  48: { stroke: 2.4, gap: 2.75, dotD: 14, checkD: 19, warnW: 22, halo: 2.25, capH: 20, capFont: 13 }
}

export function markGeometry(size: MarkGeometrySize): MarkGeometry {
  const t = TABLE[size]
  // BotAvatar 的球体只占 viewBox 的 81.5%（实测），环以球体边缘为准，而不是标记框
  const ringR = size * BODY_R + t.gap + t.stroke / 2
  const so = size * 0.36
  // 覆盖层要容得下环和右上角的角标（角标会探出标记框）
  const pad = Math.ceil(
    Math.max(ringR + t.stroke / 2 - size / 2 + 1, so + t.warnW / 2 - size / 2 + t.halo + 1)
  )
  return { size, ...t, ringR, pad, so }
}
