// 送达表（spec §6.6）：紧急程度 × 在场状态 → 这条消息怎么送达。

export type Urgency = 'now' | 'today' | 'later'
export type Presence = 'idle' | 'focus' | 'sharing' | 'dnd'

export const URGENCIES: ReadonlyArray<{ id: Urgency; label: string }> = [
  { id: 'now', label: '等不了' },
  { id: 'today', label: '今天内' },
  { id: 'later', label: '可以等' }
]

export const PRESENCES: ReadonlyArray<{ id: Presence; label: string }> = [
  { id: 'idle', label: '在桌前且空闲' },
  { id: 'focus', label: '专注或会议中' },
  { id: 'sharing', label: '屏幕共享中' },
  { id: 'dnd', label: '免打扰或离开' }
]

/** 送达的时间点，对应示意图下方那条时间线上的位置 */
export type When =
  | 'now' // 立即
  | 'pause' // 等到出现停顿
  | 'after-dnd' // 免打扰结束后第一时间
  | 'next-check' // 并入下一次查看
  | 'next-briefing' // 并入下一次简报（含超出预算的）
  | 'morning' // 并入晨间简报
  | 'hidden' // 不显示

export interface Outcome {
  /** 表格里的原文 */
  text: string
  /** 通知横幅：full 显示内容，masked 不显示内容预览 */
  banner: 'full' | 'masked' | null
  /** 托盘：dot 圆点（弹窗里能看到），badge 只更新角标数字 */
  tray: 'dot' | 'badge' | null
  /** 迷你窗 */
  mini: boolean
  when: When
  /** 是否算一条「主动通知」，计入每日打扰预算 */
  counts: boolean
}

export const OUTCOMES: Record<Urgency, Record<Presence, Outcome>> = {
  now: {
    idle: {
      text: '通知横幅加托盘',
      banner: 'full',
      tray: 'dot',
      mini: false,
      when: 'now',
      counts: true
    },
    focus: {
      text: '通知横幅，不显示内容预览',
      banner: 'masked',
      tray: null,
      mini: false,
      when: 'now',
      counts: true
    },
    sharing: {
      text: '只更新托盘角标',
      banner: null,
      tray: 'badge',
      mini: false,
      when: 'now',
      counts: false
    },
    dnd: {
      text: '结束后第一时间送达',
      banner: null,
      tray: null,
      mini: false,
      when: 'after-dnd',
      counts: true
    }
  },
  today: {
    idle: {
      text: '托盘和迷你窗',
      banner: null,
      tray: 'dot',
      mini: true,
      when: 'now',
      counts: true
    },
    focus: {
      text: '等到出现停顿',
      banner: null,
      tray: null,
      mini: false,
      when: 'pause',
      counts: true
    },
    sharing: {
      text: '不显示',
      banner: null,
      tray: null,
      mini: false,
      when: 'hidden',
      counts: false
    },
    dnd: {
      text: '并入下一次简报',
      banner: null,
      tray: null,
      mini: false,
      when: 'next-briefing',
      counts: false
    }
  },
  later: {
    idle: {
      text: '并入下一次查看',
      banner: null,
      tray: null,
      mini: false,
      when: 'next-check',
      counts: false
    },
    focus: {
      text: '并入下一次查看',
      banner: null,
      tray: null,
      mini: false,
      when: 'next-check',
      counts: false
    },
    sharing: {
      text: '并入下一次查看',
      banner: null,
      tray: null,
      mini: false,
      when: 'next-check',
      counts: false
    },
    dnd: {
      text: '并入晨间简报',
      banner: null,
      tray: null,
      mini: false,
      when: 'morning',
      counts: false
    }
  }
}

/** 超出每日预算后，本该打扰的消息改为并入下一次简报 */
export const OVER_BUDGET: Outcome = {
  text: '并入下一次简报',
  banner: null,
  tray: null,
  mini: false,
  when: 'next-briefing',
  counts: false
}

/** 时间线上的位置（从左到右） */
export const TIMELINE: ReadonlyArray<{ id: When | 'slot-dnd'; label: string; whens: When[] }> = [
  { id: 'now', label: '现在', whens: ['now', 'hidden'] },
  { id: 'pause', label: '出现停顿', whens: ['pause'] },
  { id: 'slot-dnd', label: '免打扰结束', whens: ['after-dnd'] },
  { id: 'next-check', label: '下一次查看', whens: ['next-check'] },
  { id: 'next-briefing', label: '下一次简报', whens: ['next-briefing', 'morning'] }
]

export function slotIndex(when: When): number {
  return TIMELINE.findIndex((s) => s.whens.includes(when))
}

export function resolveOutcome(
  u: Urgency,
  p: Presence,
  used: number,
  budget: number
): { outcome: Outcome; overBudget: boolean } {
  const base = OUTCOMES[u][p]
  if (base.counts && used >= budget) return { outcome: OVER_BUDGET, overBudget: true }
  return { outcome: base, overBudget: false }
}
