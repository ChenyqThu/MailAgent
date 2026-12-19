// 场景旋钮 —— 场景专用的可调参数（例如牌堆的露出偏移、拖动阈值）。
//
// 场景在自己目录里放一个 tokens.ts：
//
//   import { defineKnobs } from '../../lab'
//   export const knobs = defineKnobs('deck', {
//     peekOffset: { label: '露出偏移', default: 10, min: 0, max: 24, step: 1, unit: 'px',
//                   help: '后面每张牌比前一张下移多少。' }
//   })
//
// 组件里 `const k = useKnobs(knobs)` 拿到 `{ peekOffset: number }`。调参面板用
// import.meta.glob 自动收集（见 knobRegistry.ts），按场景分组显示，不需要改任何共享文件。

import type { ParamUnit } from './tokens'

export interface KnobDef {
  label: string
  default: number
  min: number
  max: number
  step: number
  /** 'ms' | 'px' | '×' | ''，缺省 '' */
  unit?: ParamUnit
  /** 一句用途说明 */
  help: string
}

const KNOB_BRAND = 'matters-motion/knobs' as const

export interface KnobGroup<K extends string = string> {
  readonly brand: typeof KNOB_BRAND
  /** 场景 id，必须等于目录名 scenes/<id>/ */
  readonly scene: string
  readonly defs: Readonly<Record<K, KnobDef>>
  /**
   * 面板里这一组的标题和副标题。缺省是「场景标题 · 场景旋钮」。
   * 同一个场景下有两组时（例如部件自己的旋钮 + 场景的旋钮），给其中一组起个能区分的名字。
   */
  readonly title?: string
  readonly subtitle?: string
}

export function defineKnobs<const D extends Record<string, KnobDef>>(
  scene: string,
  defs: D,
  naming?: { title?: string; subtitle?: string }
): KnobGroup<Extract<keyof D, string>> {
  return { brand: KNOB_BRAND, scene, defs, title: naming?.title, subtitle: naming?.subtitle }
}

export function isKnobGroup(value: unknown): value is KnobGroup {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { brand?: unknown }).brand === KNOB_BRAND
  )
}

/** 场景旋钮在存储里的键：`deck:peekOffset`。 */
export function knobKey(scene: string, key: string): string {
  return `${scene}:${key}`
}

export function resolveKnobs<K extends string>(
  group: KnobGroup<K>,
  overrides: Readonly<Record<string, number>>
): Record<K, number> {
  const out = {} as Record<K, number>
  for (const key of Object.keys(group.defs) as K[]) {
    const v = overrides[knobKey(group.scene, key)]
    out[key] = typeof v === 'number' && Number.isFinite(v) ? v : group.defs[key].default
  }
  return out
}
