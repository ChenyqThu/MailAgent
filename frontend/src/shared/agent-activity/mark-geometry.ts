// 助手标记的几何，由标记边长算出。标记框（frame）恒等于 size，身体的视觉直径也等于 size；
// 「等我」的红点和「出错」的感叹号画在框外的绝对定位层里。

/** 不超过这个边长时放不下计数，只画圆点 */
const SMALL = 20

/** 中心在标记框里的位置（px）和直径 */
interface MarkSpot {
  x: number
  y: number
  size: number
}

export interface MarkGeometry {
  /** 右下「出错」的感叹号 */
  bang: MarkSpot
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
  const capH = small ? 0 : Math.round(size * 0.3 + 5.4)
  return {
    bang: {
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
