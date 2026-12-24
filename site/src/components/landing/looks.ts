/**
 * 助手能换的样子：画法、形状、颜色。词表和身体色照抄产品的 agent 头像
 * （frontend/src/shared/bot-avatar/），每种颜色再配一套整页的底色。
 */
export type Style = 'plush' | 'flat'

/** 各形状在 316 见方的素材画布里占多大、重心偏多少，用来换算到同一个视觉直径 */
export const SHAPES = {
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
  octopus: { diameter: 168, x: 0, y: -9 },
} as const
export type Shape = keyof typeof SHAPES

/**
 * ink 是身体色，其余是一天里各个时段的底色。白字压在 deep 和 night 上，黑字压在另外五种上，
 * 对比度都在 5:1 以上。
 */
export const COLORS = {
  orange: { ink: '#e36f3d', dawn: '#f6c4a4', morning: '#ffebd6', noon: '#cfe8f7', afternoon: '#fbcc7b', deep: '#b03c04', dusk: '#f49eb1', night: '#291834' },
  red: { ink: '#d4574e', dawn: '#fdc0b1', morning: '#feeade', noon: '#c0ecf8', afternoon: '#fec895', deep: '#9e1524', dusk: '#e9a1c9', night: '#291834' },
  pink: { ink: '#d876a8', dawn: '#f7bfd1', morning: '#fee9e9', noon: '#c5ede4', afternoon: '#fec4bc', deep: '#a43e7e', dusk: '#d3a7e7', night: '#281932' },
  purple: { ink: '#8a6cc8', dawn: '#dbc6f6', morning: '#fbe7fd', noon: '#dbe9c9', afternoon: '#febbef', deep: '#58389d', dusk: '#a2b9f5', night: '#191e39' },
  blue: { ink: '#5583d0', dawn: '#bfd0fc', morning: '#ededfe', noon: '#eee2c4', afternoon: '#dacaff', deep: '#0d52a2', dusk: '#d8a6df', night: '#1a1e37' },
  teal: { ink: '#4a9d97', dawn: '#b2dada', morning: '#def3f8', noon: '#f6dcdb', afternoon: '#a7def6', deep: '#036c63', dusk: '#9dbbf2', night: '#1c1f30' },
  green: { ink: '#6da05b', dawn: '#badbbb', morning: '#ddf5e9', noon: '#f1dbf0', afternoon: '#95e7d2', deep: '#3f6e16', dusk: '#89c3e8', night: '#1a1e35' },
  yellow: { ink: '#e5b63c', dawn: '#dfd19c', morning: '#eef2d5', noon: '#dbe1fe', afternoon: '#c4e191', deep: '#8c6601', dusk: '#f4a19e', night: '#281833' },
  brown: { ink: '#9a6a4f', dawn: '#e5cbb9', morning: '#f7eddf', noon: '#d4e6f3', afternoon: '#e4d3a8', deep: '#6d381d', dusk: '#e0aab2', night: '#251c2b' },
  gray: { ink: '#98958c', dawn: '#c7d2e2', morning: '#ebeef9', noon: '#eae2d5', afternoon: '#d2d1ed', deep: '#4b6882', dusk: '#bbb5d9', night: '#1d202b' },
  white: { ink: '#d6cfbc', dawn: '#d2b99d', morning: '#f6eedc', noon: '#d4e5f8', afternoon: '#dfd69e', deep: '#9a5c26', dusk: '#dfaab9', night: '#261b2e' },
} as const
export type Color = keyof typeof COLORS

export interface Look {
  style: Style
  shape: Shape
  color: Color
}
export const DEFAULT_LOOK: Look = { style: 'plush', shape: 'circle', color: 'orange' }

/** 点一下助手就轮到下一个。除了第一个，都是产品里「现成的形象」 */
export const PRESETS = [
  { id: 'orangeCircle', shape: 'circle', color: 'orange' },
  { id: 'purpleGhost', shape: 'ghost', color: 'purple' },
  { id: 'tealCloud', shape: 'cloud', color: 'teal' },
  { id: 'yellowHexagon', shape: 'hexagon', color: 'yellow' },
  { id: 'pinkOctopus', shape: 'octopus', color: 'pink' },
  { id: 'greenSquare', shape: 'squircle', color: 'green' },
  { id: 'redTriangle', shape: 'triangle', color: 'red' },
  { id: 'blueCircle', shape: 'circle', color: 'blue' },
  { id: 'orangePebble', shape: 'pebble', color: 'orange' },
] as const satisfies readonly { id: string; shape: Shape; color: Color }[]

export function nextPreset(look: Look) {
  const at = PRESETS.findIndex((p) => p.shape === look.shape && p.color === look.color)
  return PRESETS[(at + 1) % PRESETS.length]
}

export const LOOK_KEY = 'mailagent-look'

/** 访客上次给它换的样子，首页和使用指南共用 */
export function savedLook(): Look {
  try {
    const look = JSON.parse(localStorage.getItem(LOOK_KEY)!)
    if (look && look.shape in SHAPES && look.color in COLORS) return { ...look, style: look.style === 'flat' ? 'flat' : 'plush' }
  } catch {}
  return DEFAULT_LOOK
}

export function saveLook(look: Look) {
  try {
    localStorage.setItem(LOOK_KEY, JSON.stringify(look))
  } catch {}
}

export function paletteCss(): string {
  return Object.entries(COLORS)
    .map(([name, { ink, ...grounds }]) => {
      const vars = Object.entries({ worn: ink, ...grounds }).map(([key, value]) => `--${key}:${value}`)
      return `${name === DEFAULT_LOOK.color ? ':root,' : ''}[data-color=${name}]{${vars.join(';')}}`
    })
    .join('')
}
