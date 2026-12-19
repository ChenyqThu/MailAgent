// 「复制为 TypeScript」：把当前值写成可以直接贴回 shared/lib/motion-tokens.ts 的代码。
// 弹簧沿用现有的对象形状（SPRING_PRESS 等，替换同名常量）；其余令牌是新增的毫秒/像素常量。

import type { KnobGroup } from './knobs'
import { knobKey } from './knobs'
import { type CoreTokenName, TOKEN_DEFS, tokenParamKey } from './tokens'

const SPRING_CONST: Partial<Record<CoreTokenName, string>> = {
  press: 'SPRING_PRESS',
  swap: 'SPRING_SWAP',
  panel: 'SPRING_PANEL',
  layout: 'SPRING_LAYOUT'
}

/** 非弹簧参数 → 导出常量名 */
const CONST_NAMES: Record<string, string> = {
  'press.scale': 'PRESS_SCALE',
  'deal.stagger': 'DEAL_STAGGER_MS',
  'deal.maxStagger': 'DEAL_MAX_STAGGER',
  'throw.min': 'THROW_MIN_MS',
  'throw.max': 'THROW_MAX_MS',
  'throw.key': 'THROW_KEY_MS',
  'arm.duration': 'ARM_MS',
  'morph.duration': 'MORPH_MS',
  'reveal.segment': 'REVEAL_SEGMENT_MS',
  'reveal.gap': 'REVEAL_GAP_MS',
  'reveal.rise': 'REVEAL_RISE_PX',
  'shimmer.period': 'SHIMMER_PERIOD_MS',
  'undo.duration': 'UNDO_WINDOW_MS',
  'wash.duration': 'WASH_FADE_MS'
}

const EASE_NOTE: Record<string, string> = {
  standard: '曲线 standard',
  out: '曲线 EASE_OUT',
  linear: '线性'
}

export function fmtNum(n: number): string {
  return String(Number(n.toFixed(3)))
}

export interface ExportChange {
  key: string
  label: string
  from: number
  to: number
}

export interface ExportResult {
  code: string
  changes: ExportChange[]
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function buildExport(
  values: Readonly<Record<string, number>>,
  knobGroups: readonly KnobGroup[],
  sceneTitle: (id: string) => string,
  now: Date = new Date()
): ExportResult {
  const changes: ExportChange[] = []
  const lines: string[] = []

  const current = (key: string, def: number): number => {
    const v = values[key]
    return typeof v === 'number' && Number.isFinite(v) ? v : def
  }
  const mark = (key: string, label: string, def: number): { v: string; note: string } => {
    const v = current(key, def)
    if (v !== def) {
      changes.push({ key, label, from: def, to: v })
      return { v: fmtNum(v), note: ` // 改：默认 ${fmtNum(def)}` }
    }
    return { v: fmtNum(v), note: '' }
  }

  for (const def of TOKEN_DEFS) {
    const springName = SPRING_CONST[def.name]
    const ease = def.ease ? ` · ${EASE_NOTE[def.ease]}` : ''
    lines.push(`/** ${def.name} · ${def.use}${ease}（现有对应：${def.source}） */`)
    if (springName) {
      const s = ['stiffness', 'damping', 'mass'].map((k) => {
        const p = def.params.find((x) => x.key === k)!
        return { k, ...mark(tokenParamKey(def.name, k), `${def.name}.${k}`, p.default) }
      })
      lines.push(`export const ${springName} = {`)
      lines.push(`  type: 'spring',`)
      s.forEach((row, i) => {
        const comma = i < s.length - 1 ? ',' : ''
        lines.push(`  ${row.k}: ${row.v}${comma}${row.note}`)
      })
      lines.push(`} as const`)
    }
    for (const p of def.params) {
      if (springName && ['stiffness', 'damping', 'mass'].includes(p.key)) continue
      const key = tokenParamKey(def.name, p.key)
      const name = CONST_NAMES[key] ?? `${def.name.toUpperCase()}_${p.key.toUpperCase()}`
      const row = mark(key, `${def.name}.${p.key}`, p.default)
      lines.push(`export const ${name} = ${row.v}${row.note}`)
    }
    if (def.name === 'deal') lines.push(`// deal 的弹簧沿用 SPRING_LAYOUT`)
    lines.push('')
  }

  const knobLines: string[] = []
  for (const group of knobGroups) {
    knobLines.push(`//   ${group.scene} · ${group.title ?? sceneTitle(group.scene)}`)
    for (const [k, d] of Object.entries(group.defs)) {
      const key = knobKey(group.scene, k)
      const row = mark(key, `${group.scene}:${k}`, d.default)
      const unit = d.unit ? ` ${d.unit}` : ''
      knobLines.push(
        `//     ${k} = ${row.v}${unit}  ${d.label}${row.note ? `（改：默认 ${fmtNum(d.default)}）` : ''}`
      )
    }
  }

  const stamp = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} ${pad2(now.getHours())}:${pad2(now.getMinutes())}`
  const header = [
    `// 由「事项动效实验台」导出 · ${stamp}`,
    changes.length
      ? `// 与默认不同：${changes.length} 处，已在行尾标「改」。`
      : `// 全部是默认值，没有改动。`,
    `// 弹簧常量替换 shared/lib/motion-tokens.ts 里的同名常量；其余为新增常量（毫秒 / 像素）。`,
    ''
  ]
  const footer = knobLines.length
    ? ['// ── 场景旋钮（不属于 motion-tokens.ts，实现对应组件时参考） ──', ...knobLines, '']
    : []

  return { code: [...header, ...lines, ...footer].join('\n'), changes }
}
