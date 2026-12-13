// 把几项拼成一句话里的列举，替代手写的 .join('、') / .join('，')：分隔符和「和 / and」跟随界面语言。

const HAN = /\p{Script=Han}/u
const LATIN_OR_DIGIT = /[A-Za-z0-9]/

/**
 * - `conjunction`（默认）：最后一项前加「和」，zh「甲、乙和丙」/ en「a, b, and c」。
 * - `unit`：只列举不加连接词，zh「甲、乙、丙」/ en「a, b, c」。
 *   Intl 的 type: 'unit' 在中文下会把各项直接粘在一起（「甲乙丙」），所以这里用 conjunction 的 narrow 样式。
 *
 * 中文界面里「和」两边挨着英文或数字时补一个空格（「Alice 和 Bob」），与文案约定一致。
 */
export function formatList(
  items: readonly string[],
  locale: string,
  type: 'conjunction' | 'unit' = 'conjunction'
): string {
  const format = new Intl.ListFormat(locale, {
    type: 'conjunction',
    style: type === 'unit' ? 'narrow' : 'long'
  })
  const parts = format.formatToParts(items)
  return parts
    .map((part, i) => {
      if (part.type !== 'literal' || !HAN.test(part.value)) return part.value
      const before = parts[i - 1]?.value.slice(-1) ?? ''
      const after = parts[i + 1]?.value.slice(0, 1) ?? ''
      return `${LATIN_OR_DIGIT.test(before) ? ' ' : ''}${part.value}${LATIN_OR_DIGIT.test(after) ? ' ' : ''}`
    })
    .join('')
}
