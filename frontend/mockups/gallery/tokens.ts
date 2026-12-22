/// <reference types="vite/client" />
// 读两套变量的实际取值，让「现在」和「新版」能在同一页并排。

import overlaysCss from '../../src/electron/renderer/styles/overlays.css?raw'
import tokensCss from '../../src/electron/renderer/styles/tokens.css?raw'
import nextCss from './next.css?raw'
import type { LookName } from './look'

const NAMES = [
  ...new Set(
    [...`${tokensCss}\n${overlaysCss}\n${nextCss}`.matchAll(/^\s*(--[\w-]+)\s*:/gm)].map(
      (m) => m[1]!
    )
  )
].filter((name) => !name.startsWith('--app-'))

export type Vars = Record<string, string>

export function readVars(look: LookName): Vars {
  const root = document.documentElement
  const before = root.dataset.look
  if (look === 'next') root.dataset.look = 'next'
  else delete root.dataset.look
  const style = getComputedStyle(root)
  // 没定义的写成 initial：否则「现在」那一栏会继承外面整页的新值，组件用不到自己的后备值。
  const vars = Object.fromEntries(
    NAMES.map((name) => [name, style.getPropertyValue(name).trim() || 'initial'])
  ) as Vars
  if (before) root.dataset.look = before
  else delete root.dataset.look
  return vars
}

export type Rgb = [number, number, number]

const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!

/** 从下往上依次叠色，得到最后看到的颜色。 */
export function paint(...layers: string[]): Rgb {
  context.clearRect(0, 0, 1, 1)
  for (const layer of layers) {
    context.fillStyle = layer
    context.fillRect(0, 0, 1, 1)
  }
  const [r, g, b] = context.getImageData(0, 0, 1, 1).data
  return [r!, g!, b!]
}

export const hex = (c: Rgb): string =>
  `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`.toUpperCase()

function luminance(c: Rgb): number {
  const [r, g, b] = c.map((v) => {
    const s = v / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }) as Rgb
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

export function contrast(a: Rgb, b: Rgb): string {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return ((hi + 0.05) / (lo + 0.05)).toFixed(1)
}
