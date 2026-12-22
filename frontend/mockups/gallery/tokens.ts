/// <reference types="vite/client" />
// 读产品变量的实际取值，算出最后看到的颜色和对比度。

export function readVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim()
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
