// bot 头像 —— 换头像界面里的现成形象和色块顺序，桌面和 iPhone 版共用。

import type { BotColor, BotLook } from './types'

export const PRESETS: readonly { id: string; look: Required<Omit<BotLook, 'style'>> }[] = [
  { id: 'blueCircle', look: { shape: 'circle', color: 'blue', expression: 'neutral' } },
  { id: 'greenSquare', look: { shape: 'squircle', color: 'green', expression: 'neutral' } },
  { id: 'purpleGhost', look: { shape: 'ghost', color: 'purple', expression: 'neutral' } },
  { id: 'tealCloud', look: { shape: 'cloud', color: 'teal', expression: 'neutral' } },
  { id: 'yellowHexagon', look: { shape: 'hexagon', color: 'yellow', expression: 'neutral' } },
  { id: 'redTriangle', look: { shape: 'triangle', color: 'red', expression: 'neutral' } },
  { id: 'pinkOctopus', look: { shape: 'octopus', color: 'pink', expression: 'surprised' } },
  { id: 'orangePebble', look: { shape: 'pebble', color: 'orange', expression: 'happy' } }
]

/** 色块的展示顺序。词表自己的顺序参与默认外观的派生，不能为了好看去改 */
export const SWATCHES: readonly BotColor[] = [
  'blue',
  'purple',
  'pink',
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'brown',
  'gray',
  'white'
]
