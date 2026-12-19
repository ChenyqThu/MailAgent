// 核心动效令牌 —— spec §8.8 那张表，一个不少。
//
// 这里只放「定义」：每个令牌有哪些参数、默认值、范围、步长、一句用途说明。
// 当前值 = 默认值 + 调参面板里的覆写（见 store.ts），由 runtime.tsx 合成为 CoreTokens。
//
// 🔴 默认值凡是「现有对应」一栏有的，都从 @shared/lib/motion-tokens 与 @shared/lib/gsap
//    import，不在这里重抄数字。表里标「新增」的才在这里写字面量。

import { DUR } from '@shared/lib/gsap'
import { SPRING_LAYOUT, SPRING_PANEL, SPRING_PRESS, SPRING_SWAP } from '@shared/lib/motion-tokens'

export type SpringTokenName = 'press' | 'swap' | 'panel' | 'layout'
export type CoreTokenName =
  | SpringTokenName
  | 'deal'
  | 'throw'
  | 'arm'
  | 'morph'
  | 'reveal'
  | 'shimmer'
  | 'undo'
  | 'wash'

export const CORE_TOKEN_NAMES: readonly CoreTokenName[] = [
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

/** 三条曲线的名字（spec §8.8：状态变化 standard、进出场 out；流光与倒计时线性）。 */
export type LabEaseName = 'standard' | 'out' | 'linear'

export type ParamUnit = 'ms' | 'px' | '×' | ''

export interface ParamDef {
  /** 参数键（令牌内唯一），例如 stiffness */
  key: string
  label: string
  default: number
  min: number
  max: number
  step: number
  unit: ParamUnit
  /** 一句用途说明，显示在滑杆下方 */
  help: string
}

export interface TokenDef {
  name: CoreTokenName
  /** spec 表里的「用途」 */
  use: string
  /** 值的形态：弹簧 / 时长 / 组合 */
  kind: 'spring' | 'duration' | 'composite'
  /** 默认曲线（弹簧类不适用） */
  ease?: LabEaseName
  /** spec 表里的「现有对应」 */
  source: string
  params: readonly ParamDef[]
}

/** 三个弹簧参数的统一范围。motion 的弹簧时间缩放规则见 runtime.tsx。 */
function springParams(
  spring: { stiffness: number; damping: number; mass: number },
  what: string
): ParamDef[] {
  return [
    {
      key: 'stiffness',
      label: '刚度',
      default: spring.stiffness,
      min: 50,
      max: 1200,
      step: 10,
      unit: '',
      help: `越大${what}越快到位，也越容易过冲。`
    },
    {
      key: 'damping',
      label: '阻尼',
      default: spring.damping,
      min: 4,
      max: 90,
      step: 1,
      unit: '',
      help: '越大回弹越少；太小会来回晃。'
    },
    {
      key: 'mass',
      label: '质量',
      default: spring.mass,
      min: 0.1,
      max: 3,
      step: 0.05,
      unit: '',
      help: '越大越「沉」，起步和停下都更慢。'
    }
  ]
}

export const TOKEN_DEFS: readonly TokenDef[] = [
  {
    name: 'press',
    use: '按钮按下与回弹',
    kind: 'spring',
    source: 'SPRING_PRESS',
    params: [
      ...springParams(SPRING_PRESS, '回弹'),
      {
        key: 'scale',
        label: '缩放',
        // 新增：spec §8.8「缩放到 0.97」，现有令牌里没有对应常量。
        default: 0.97,
        min: 0.85,
        max: 1,
        step: 0.005,
        unit: '×',
        help: '按下时缩到的比例，1 表示不缩放。'
      }
    ]
  },
  {
    name: 'swap',
    use: '标记状态切换、文案替换、计数跳动',
    kind: 'spring',
    source: 'SPRING_SWAP',
    params: springParams(SPRING_SWAP, '新内容')
  },
  {
    name: 'panel',
    use: '卡片落定、面板开合',
    kind: 'spring',
    source: 'SPRING_PANEL',
    params: springParams(SPRING_PANEL, '面板')
  },
  {
    name: 'layout',
    use: '牌堆补位、列表重排',
    kind: 'spring',
    source: 'SPRING_LAYOUT',
    params: springParams(SPRING_LAYOUT, '补位')
  },
  {
    name: 'deal',
    use: '发牌入场（layout 弹簧 + 错开）',
    kind: 'composite',
    source: '新增，由 SPRING_LAYOUT 组合',
    params: [
      {
        key: 'stagger',
        label: '错开间隔',
        default: 40,
        min: 0,
        max: 160,
        step: 5,
        unit: 'ms',
        help: '相邻两项开始入场的时间差（spec §8.7）。'
      },
      {
        key: 'maxStagger',
        label: '最多错开项数',
        default: 5,
        min: 1,
        max: 12,
        step: 1,
        unit: '',
        help: '只有前这么多项做入场动画，其余直接到位，避免长列表拖尾。'
      }
    ]
  },
  {
    name: 'throw',
    use: '卡片抛出',
    kind: 'composite',
    ease: 'out',
    source: '新增',
    params: [
      {
        key: 'min',
        label: '最短',
        default: 180,
        min: 60,
        max: 600,
        step: 10,
        unit: 'ms',
        help: '甩得再快也不短于这个时长。'
      },
      {
        key: 'max',
        label: '最长',
        default: 420,
        min: 120,
        max: 1000,
        step: 10,
        unit: 'ms',
        help: '慢慢拖过阈值松手时，最多用这么久飞出。'
      },
      {
        key: 'key',
        label: '键盘触发',
        default: 260,
        min: 60,
        max: 800,
        step: 10,
        unit: 'ms',
        help: '按键作答（没有拖动速度）时的固定时长。'
      }
    ]
  },
  {
    name: 'arm',
    use: '进入待确认',
    kind: 'duration',
    ease: 'standard',
    source: 'DUR.fast',
    params: [
      {
        key: 'duration',
        label: '时长',
        default: DUR.fast * 1000,
        min: 0,
        max: 400,
        step: 10,
        unit: 'ms',
        help: '主按钮换成「确认发送」、收件人一行出现的时长。'
      }
    ]
  },
  {
    name: 'morph',
    use: '步骤图标变形',
    kind: 'duration',
    ease: 'standard',
    source: 'DUR.base',
    params: [
      {
        key: 'duration',
        label: '时长',
        default: DUR.base * 1000,
        min: 0,
        max: 600,
        step: 10,
        unit: 'ms',
        help: '空心圆、环、勾之间变形一次的时长。'
      }
    ]
  },
  {
    name: 'reveal',
    use: '文字按段显现',
    kind: 'composite',
    ease: 'out',
    source: '新增，参考 chat-motion.css',
    params: [
      {
        key: 'segment',
        label: '每段时长',
        default: 320,
        min: 60,
        max: 900,
        step: 10,
        unit: 'ms',
        help: '一段文字从透明到完全显示的时长。'
      },
      {
        key: 'gap',
        label: '段间隔',
        default: 60,
        min: 0,
        max: 300,
        step: 5,
        unit: 'ms',
        help: '相邻两段开始显现的时间差（不是上一段结束后再等）。'
      },
      {
        key: 'rise',
        label: '上移距离',
        default: 4,
        min: 0,
        max: 16,
        step: 1,
        unit: 'px',
        help: '每段从下方多远处升到原位。'
      }
    ]
  },
  {
    name: 'shimmer',
    use: '当前步骤流光',
    kind: 'duration',
    ease: 'linear',
    source: '新增',
    params: [
      {
        key: 'period',
        label: '一周时长',
        default: 1600,
        min: 600,
        max: 4000,
        step: 50,
        unit: 'ms',
        help: '高光从左扫到右一次的时长，线性循环。'
      }
    ]
  },
  {
    name: 'undo',
    use: '撤销倒计时条',
    kind: 'duration',
    ease: 'linear',
    source: '新增',
    params: [
      {
        key: 'duration',
        label: '窗口期',
        default: 5000,
        min: 1000,
        max: 10000,
        step: 250,
        unit: 'ms',
        help: '对外动作排队到真正发送之间可以撤销的时长。'
      }
    ]
  },
  {
    name: 'wash',
    use: '被助手改动的字段高亮',
    kind: 'duration',
    ease: 'standard',
    source: '新增',
    params: [
      {
        key: 'duration',
        label: '淡出时长',
        default: 2400,
        min: 600,
        max: 6000,
        step: 100,
        unit: 'ms',
        help: '高亮出现后淡到消失的总时长。'
      }
    ]
  }
]

export const TOKEN_DEF_BY_NAME: Record<CoreTokenName, TokenDef> = Object.fromEntries(
  TOKEN_DEFS.map((def) => [def.name, def])
) as Record<CoreTokenName, TokenDef>

// ── 合成后的当前值（运行时接口 tokens 字段的形状） ────────────────────────

export interface SpringValue {
  stiffness: number
  damping: number
  mass: number
}

export interface CoreTokens {
  press: SpringValue & { scale: number }
  swap: SpringValue
  panel: SpringValue
  layout: SpringValue
  /** 弹簧沿用 layout */
  deal: { stagger: number; maxStagger: number }
  throw: { min: number; max: number; key: number }
  arm: { duration: number }
  morph: { duration: number }
  reveal: { segment: number; gap: number; rise: number }
  shimmer: { period: number }
  undo: { duration: number }
  wash: { duration: number }
}

/** 调参值的存储键：核心令牌 `press.stiffness`，场景旋钮 `deck:peekOffset`。 */
export function tokenParamKey(token: CoreTokenName, param: string): string {
  return `${token}.${param}`
}

/** 默认值 + 覆写 → 当前值。覆写里非有限数字一律忽略。 */
export function resolveCoreTokens(overrides: Readonly<Record<string, number>>): CoreTokens {
  const out: Record<string, Record<string, number>> = {}
  for (const def of TOKEN_DEFS) {
    const group: Record<string, number> = {}
    for (const p of def.params) {
      const v = overrides[tokenParamKey(def.name, p.key)]
      group[p.key] = typeof v === 'number' && Number.isFinite(v) ? v : p.default
    }
    out[def.name] = group
  }
  return out as unknown as CoreTokens
}

/** 一行人话的当前值摘要，例如「500 / 30 / 0.6 · 0.97」。 */
export function summarizeToken(name: CoreTokenName, tokens: CoreTokens): string {
  const fmt = (n: number): string => String(Number(n.toFixed(3)))
  switch (name) {
    case 'press':
      return `弹簧 ${fmt(tokens.press.stiffness)} / ${fmt(tokens.press.damping)} / ${fmt(tokens.press.mass)} · 缩放 ${fmt(tokens.press.scale)}`
    case 'swap':
    case 'panel':
    case 'layout': {
      const s = tokens[name]
      return `弹簧 ${fmt(s.stiffness)} / ${fmt(s.damping)} / ${fmt(s.mass)}`
    }
    case 'deal':
      return `layout 弹簧 · 错开 ${fmt(tokens.deal.stagger)} ms · 最多 ${fmt(tokens.deal.maxStagger)} 项`
    case 'throw':
      return `${fmt(tokens.throw.min)} 到 ${fmt(tokens.throw.max)} ms · 键盘 ${fmt(tokens.throw.key)} ms · out`
    case 'arm':
      return `${fmt(tokens.arm.duration)} ms · standard`
    case 'morph':
      return `${fmt(tokens.morph.duration)} ms · standard`
    case 'reveal':
      return `每段 ${fmt(tokens.reveal.segment)} ms · 间隔 ${fmt(tokens.reveal.gap)} ms · 上移 ${fmt(tokens.reveal.rise)} px`
    case 'shimmer':
      return `${fmt(tokens.shimmer.period)} ms 一周 · 线性`
    case 'undo':
      return `${fmt(tokens.undo.duration)} ms · 线性`
    case 'wash':
      return `${fmt(tokens.wash.duration)} ms 淡出`
  }
}
