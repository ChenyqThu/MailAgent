// bot 头像 —— 身体的尺寸校正和轮廓。素材画在 316 见方的画布里，身体只占其中一部分，
// 各形状占的大小和重心都不同；这里把它们换算到同一个视觉直径。

import { BODY_RADIUS, SHAPES } from '@meowsora/bloub-core'

import type { BotShape } from './shapes'

/** 素材画布的边长（素材单位） */
export const CANVAS = 316

interface BodyMetrics {
  /** 视觉直径（素材单位） */
  diameter: number
  /** 视觉中心相对画布中心的偏移（素材单位） */
  x: number
  y: number
}

/** 按贴图的不透明区域量出 */
const METRICS: Record<BotShape, BodyMetrics> = {
  circle: { diameter: 195, x: -1, y: 0 },
  pebble: { diameter: 187, x: -1, y: 2 },
  squircle: { diameter: 199, x: -1, y: 0 },
  capsule: { diameter: 181, x: 0, y: 0 },
  triangle: { diameter: 180, x: 0, y: -15 },
  hexagon: { diameter: 194, x: -2, y: -1 },
  cloud: { diameter: 177, x: -3, y: 6 },
  droplet: { diameter: 160, x: -1, y: 3 },
  square: { diameter: 192, x: -1, y: 0 },
  diamond: { diameter: 202, x: 0, y: 0 },
  pentagon: { diameter: 195, x: -1, y: -5 },
  ghost: { diameter: 174, x: 0, y: -1 },
  jellyfish: { diameter: 186, x: -1, y: -9 },
  octopus: { diameter: 168, x: 0, y: -9 }
}

/** 轮廓点（素材单位，画布中心为原点），radius 是单位半径对应的长度 */
function outline(shape: BotShape, radius: number): [number, number][] {
  const radii = (SHAPES.find((s) => s.id === shape) ?? SHAPES[0]).radii
  return radii.map((r, i) => {
    const angle = (i / radii.length) * 2 * Math.PI
    return [Math.cos(angle) * r * radius, Math.sin(angle) * r * radius]
  })
}

/** 毛绒贴图画出来之前占位用的纯色轮廓 */
export function silhouettePath(shape: BotShape): string {
  // 贴图的绒毛边缘比轮廓略小
  const points = outline(shape, BODY_RADIUS * 0.97).map(
    ([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`
  )
  return `M${points.join('L')}Z`
}

/** 画布放进边长 size 的方框时的位置和大小（px）。身体的视觉直径等于 size，视觉中心在方框中心 */
export function bodyPlacement(
  shape: BotShape,
  size: number
): { canvas: number; left: number; top: number } {
  const { diameter, x, y } = METRICS[shape]
  const unit = size / diameter
  const canvas = Math.round(CANVAS * unit * 10) / 10
  return {
    canvas,
    left: size / 2 - canvas / 2 - x * unit,
    top: size / 2 - canvas / 2 - y * unit
  }
}

/**
 * 光环要乘的比例。素材的光环大小固定，身体小的形状放大到同一个视觉直径时光环跟着变大，
 * 会压到旁边的字；这里让各形状的光环都和圆形的一样大，每边伸出方框不到边长的四分之一。
 */
export function orbitScale(shape: BotShape): number {
  return Math.min(1, METRICS[shape].diameter / METRICS.circle.diameter)
}
