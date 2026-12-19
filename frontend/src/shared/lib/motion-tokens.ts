// 动效时长、曲线、弹簧的唯一来源。组件、GSAP 初始化层（gsap.ts）、原型都从这里取，
// 不在别处再写一遍数字；tailwind.config.ts 因为构建时不便 import 源码，另存一份
// standard 曲线与三档时长，由 tests/shared/lib/motionTokens.test.ts 对账。
//
// 单位约定：DUR 与 EASE_* 沿用 GSAP / motion 的习惯，DUR 以秒计；
// MOTION_TOKENS 里的时长一律以毫秒计，与设计方案第 8.8 节的令牌表一致。
// 业务组件的时长、弹簧、曲线都从这里取，不内联数字。

export const EASE_OUT = [0.16, 1, 0.3, 1] as const
export const EASE_IN_OUT = [0.77, 0, 0.175, 1] as const
export const EASE_DRAWER = [0.32, 0.72, 0, 1] as const
export const EASE_CDS_OUT = [0.165, 0.84, 0.44, 1] as const
export const EASE_CDS_SNAP = [0.32, 0.72, 0, 1] as const
export const EASE_CDS_OVERSHOOT = [0.34, 1.3, 0.64, 1] as const

/** EASE_OUT 的 CSS 字符串形式，供内联 transition 使用。 */
export const EASE_OUT_CSS = 'cubic-bezier(0.16, 1, 0.3, 1)'

/** 按钮与其他可点击表面的按压反馈。 */
export const SPRING_PRESS = {
  type: 'spring',
  stiffness: 500,
  damping: 30,
  mass: 0.6
} as const

/** 控件内部标签或图标槽位的内容切换。 */
export const SPRING_SWAP = {
  type: 'spring',
  stiffness: 460,
  damping: 30,
  mass: 0.55
} as const

/** 由指针或显式操作召出的模态与抽屉面板。 */
export const SPRING_PANEL = {
  type: 'spring',
  stiffness: 420,
  damping: 40,
  mass: 0.5
} as const

/** pill、indicator 与面板之间的 shared-layout 位移。 */
export const SPRING_LAYOUT = {
  type: 'spring',
  stiffness: 360,
  damping: 32,
  mass: 0.6
} as const

/** magnetic、tilt、dock 等装饰性鼠标跟随。 */
export const SPRING_MOUSE = {
  stiffness: 200,
  damping: 15,
  mass: 0.3
} as const

/** 全项目唯一的状态变化曲线（Material standard）。GSAP 侧注册为 CustomEase 'standard'。 */
export const EASE_STANDARD = [0.4, 0, 0.2, 1] as const

/** EASE_STANDARD 的 CSS 字符串形式，与 tailwind.config.ts 的 ease-standard 同值。 */
export const EASE_STANDARD_CSS = `cubic-bezier(${EASE_STANDARD.join(', ')})`

/** 三档时长，单位秒。fast 为悬停等微反馈，base 为面板与视图切换，slow 为少见的 toast 与批量变化。 */
export const DUR = { fast: 0.12, base: 0.22, slow: 0.38 } as const

/** 令牌可用的三条曲线：状态变化 standard、进出场 out、流光与倒计时 linear。 */
export type MotionCurveName = 'standard' | 'out' | 'linear'

export const MOTION_CURVES = {
  standard: { bezier: EASE_STANDARD, css: EASE_STANDARD_CSS },
  out: { bezier: EASE_OUT, css: EASE_OUT_CSS },
  linear: { bezier: null, css: 'linear' }
} as const

/** 12 个核心动效令牌（设计方案第 8.8 节）。键名与参数名固定，原型按「令牌名.参数名」取默认值。 */
export const MOTION_TOKENS = {
  press: {
    stiffness: SPRING_PRESS.stiffness,
    damping: SPRING_PRESS.damping,
    mass: SPRING_PRESS.mass,
    scale: 0.97
  },
  swap: {
    stiffness: SPRING_SWAP.stiffness,
    damping: SPRING_SWAP.damping,
    mass: SPRING_SWAP.mass
  },
  panel: {
    stiffness: SPRING_PANEL.stiffness,
    damping: SPRING_PANEL.damping,
    mass: SPRING_PANEL.mass
  },
  layout: {
    stiffness: SPRING_LAYOUT.stiffness,
    damping: SPRING_LAYOUT.damping,
    mass: SPRING_LAYOUT.mass
  },
  /** 弹簧沿用 layout，只加错开。 */
  deal: { stagger: 40, maxStagger: 5 },
  throw: { min: 180, max: 420, key: 260 },
  arm: { duration: Math.round(DUR.fast * 1000) },
  morph: { duration: Math.round(DUR.base * 1000) },
  reveal: { segment: 320, gap: 60, rise: 4 },
  shimmer: { period: 1600 },
  undo: { duration: 5000 },
  wash: { duration: 2400 }
} as const

export type MotionTokenName = keyof typeof MOTION_TOKENS

/** 带时长的令牌各自配的曲线；弹簧令牌与 deal 没有曲线，不在表里。 */
export const MOTION_TOKEN_CURVE = {
  throw: 'out',
  arm: 'standard',
  morph: 'standard',
  reveal: 'out',
  shimmer: 'linear',
  undo: 'linear',
  wash: 'standard'
} as const satisfies Partial<Record<MotionTokenName, MotionCurveName>>

/** 助手标记的非核心参数（毫秒或倍数）。缺省值取自原型的标记旋钮，由动效环境按需改写。 */
export const ASSISTANT_MARK_MOTION = {
  spinPeriod: 1200,
  breathePeriod: 3600,
  writePeriod: 1700,
  writeAmp: 3.5,
  popScale: 1.28,
  handoff: 90,
  doneHold: 1800
} as const

/** 步骤图标的非核心参数（毫秒）。 */
export const STEP_ICON_MOTION = {
  spinPeriod: 1100
} as const

/** 步骤流的非核心参数（毫秒）。 */
export const ACTIVITY_RUN_MOTION = {
  focusDwell: 900,
  toolMin: 400,
  doneHold: 2400,
  outputLead: 80
} as const

/** 决策牌堆的时长缺省值（毫秒）：待确认超时、进入待确认后多久才接受确认、发完后撤销条停留。 */
export const DECK_TIMING_DEFAULTS = {
  armMs: 4000,
  armSettleMs: 400,
  lingerMs: 2200
} as const
