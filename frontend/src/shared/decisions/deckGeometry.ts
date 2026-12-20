// 牌堆的版面缺省值和几何换算（契约 4.1：版面参数不是动效参数，缺省值放在 decisions/ 里）。
// 原型的值来自 scenes/deck/tokens.ts；原型的调参面板经 DecisionDeckProps.tuning 传进来。

import { EASE_OUT } from '@shared/lib/motion-tokens'

import type { DeckDensity, DeckDirection, DeckTuning } from './types'

export const DECK_TUNING_DEFAULTS: DeckTuning = {
  cardWidth: 600,
  cardHeight: 392,
  compactHeight: 216,
  peekOffset: 10,
  peekScale: 0.04,
  dragThreshold: 120,
  dragTilt: 4,
  throwTravel: 1.05
}

/** 紧凑密度的牌宽：368 宽的弹窗去掉内边距 */
const COMPACT_WIDTH = 344
/** 紧凑密度的露出偏移、拖动阈值相对完整密度的比例 */
const COMPACT_PEEK_RATIO = 0.8
const COMPACT_THRESHOLD_RATIO = 0.75

export interface DeckGeometry {
  width: number
  height: number
  peekOffset: number
  peekScale: number
  threshold: number
  tilt: number
  travel: number
}

export function resolveGeometry(
  density: DeckDensity,
  tuning: Partial<DeckTuning> | undefined,
  width: number | undefined,
  height: number | undefined
): DeckGeometry {
  const k: DeckTuning = { ...DECK_TUNING_DEFAULTS, ...tuning }
  const compact = density === 'compact'
  return {
    width: width ?? (compact ? COMPACT_WIDTH : k.cardWidth),
    height: height ?? (compact ? k.compactHeight : k.cardHeight),
    peekOffset: compact ? Math.round(k.peekOffset * COMPACT_PEEK_RATIO) : k.peekOffset,
    peekScale: k.peekScale,
    threshold: compact ? Math.round(k.dragThreshold * COMPACT_THRESHOLD_RATIO) : k.dragThreshold,
    tilt: k.dragTilt,
    travel: k.throwTravel
  }
}

export interface DeckPose {
  y: number
  scale: number
  veil: number
  opacity: number
}

/** 同时可见的牌数（前牌加后面露出的两张） */
export const VISIBLE_CARDS = 3

/** 第 slot 张的姿态：每张下移 peekOffset、缩小 peekScale；第 4 张起不可见 */
export function poseOf(slot: number, g: Pick<DeckGeometry, 'peekOffset' | 'peekScale'>): DeckPose {
  const s = Math.min(slot, VISIBLE_CARDS)
  return {
    y: s * g.peekOffset,
    scale: 1 - s * g.peekScale,
    veil: slot === 0 ? 0 : slot === 1 ? 0.28 : 0.42,
    opacity: slot < VISIBLE_CARDS ? 1 : 0
  }
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

/** 倾斜跟着横向位移走：阈值内线性，过了阈值变缓，最多两倍 */
export function tiltOf(x: number, g: DeckGeometry): number {
  if (g.threshold <= 0 || g.tilt === 0) return 0
  const r = Math.abs(x) / g.threshold
  const k = r <= 1 ? r : Math.min(2, 1 + (r - 1) * 0.35)
  return Math.sign(x) * k * g.tilt
}

/** 抛出的方向符号：向右为 1 */
export function signOf(direction: DeckDirection): 1 | -1 {
  return direction === 'right' ? 1 : -1
}

/** EASE_OUT 起始斜率：位移 d 用时 T 时，起始速度等于 slope·d/T */
const EASE_OUT_START_SLOPE = EASE_OUT[1] / EASE_OUT[0]

/**
 * 抛出时长，毫秒（未按慢放换算）。给了拖动速度就按速度反推并夹在 [min, max]，否则用键盘时长。
 * 算法同原型 createLabMotion 的 throwMs。
 */
export function throwMs(
  throwToken: { min: number; max: number; key: number },
  distance: number,
  velocity?: number
): number {
  const lo = Math.min(throwToken.min, throwToken.max)
  const hi = Math.max(throwToken.min, throwToken.max)
  if (velocity === undefined || Math.abs(velocity) < 1) return throwToken.key
  const seconds = (EASE_OUT_START_SLOPE * Math.abs(distance)) / Math.abs(velocity)
  return Math.min(hi, Math.max(lo, seconds * 1000))
}
