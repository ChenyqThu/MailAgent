// 枚举值 → 界面文字。替代 t(`prefix.${value}`, { defaultValue: value }) 这类「认不出就把原值显示出来」的写法。

import type { TFunction } from 'i18next'

export interface EnumLabel {
  text: string
  /** 认不出、显示通用说法时的原值。放进 HoverTip；只有落在不可交互的元素上时才允许用原生 title。 */
  title?: string
  known: boolean
}

const MISSING = '\u0000enumLabel:missing'

/**
 * `onUnknown` 必填，调用方要表态这是哪种词表：
 * - `generic`：系统封闭词表（状态、类型、生命周期……）。认不出时显示通用说法（默认 common.unknownValue），原值进 title。
 * - `raw`：用户可编辑的开放词表（自定义类别、Notion 处理方式……）。认不出时原样显示。
 *
 * 空值返回空串，由调用方决定不显示。
 */
export function enumLabel(
  t: TFunction,
  prefix: string,
  value: string | null | undefined,
  opts: { onUnknown: 'generic' | 'raw'; genericKey?: string }
): EnumLabel {
  if (value === null || value === undefined || value.trim() === '')
    return { text: '', known: false }
  // 带「.」的值会被当成嵌套键，命中的不是这个枚举自己的文案。
  if (!value.includes('.')) {
    const key = `${prefix}.${value}`
    const found: unknown = t(key, { defaultValue: MISSING, returnObjects: true })
    if (typeof found === 'string' && found !== MISSING) return { text: found, known: true }
  }
  if (opts.onUnknown === 'raw') return { text: value, known: false }
  return { text: t(opts.genericKey ?? 'common.unknownValue'), title: value, known: false }
}
