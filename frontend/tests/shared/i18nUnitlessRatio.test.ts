import { describe, expect, test } from 'vitest'

import { loadLocaleDict, type SupportedLocale } from '../helpers/loadLocale'

/**
 * 「{n} / {total}」这样只有两个数字和一条斜杠的文案，读的人不知道单位，也不知道两个数各指什么。
 * 写成「{n} 封 · 共 {total} 封已索引」这类带单位的说法。日期格式（{m}/{d}）不算。
 *
 * KNOWN_UNITLESS 只许删不许加：改好一条就删掉它，表里有、实际已经没有的也会报错。
 */
const KNOWN_UNITLESS: readonly string[] = [
  'en-US/chat.tools.summary',
  'en-US/groupChat.details.capUsed',
  'en-US/palette.email.countLabel',
  'zh-CN/chat.tools.summary',
  'zh-CN/groupChat.details.capUsed',
  'zh-CN/palette.email.countLabel'
]

const LOCALES: readonly SupportedLocale[] = ['zh-CN', 'en-US']
const DATE_PARTS = new Set(['m', 'd', 'y', 'month', 'day', 'year'])

/** 去掉所有（可能嵌套的）{…} 占位符，返回剩下的文字和各占位符的名字。 */
function stripPlaceholders(text: string): { rest: string; names: string[] } {
  let rest = ''
  let depth = 0
  let current = ''
  const names: string[] = []
  for (const ch of text) {
    if (ch === '{') {
      if (depth === 0) current = ''
      depth += 1
    } else if (ch === '}' && depth > 0) {
      depth -= 1
      if (depth === 0) names.push(current.split(',')[0]!.trim())
    } else if (depth === 0) rest += ch
    else if (depth === 1) current += ch
  }
  return { rest, names }
}

function isUnitlessRatio(text: string): boolean {
  const { rest, names } = stripPlaceholders(text)
  if (names.length < 2 || rest.replace(/\s+/g, '') !== '/') return false
  return !names.every((name) => DATE_PARTS.has(name))
}

function flatten(
  node: unknown,
  path: string,
  out: Array<[string, string]>
): Array<[string, string]> {
  if (typeof node === 'string') out.push([path, node])
  else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node))
      flatten(value, path ? `${path}.${key}` : key, out)
  }
  return out
}

function collect(): string[] {
  const found: string[] = []
  for (const locale of LOCALES) {
    const entries = flatten(loadLocaleDict(locale), '', [])
    expect(entries.length).toBeGreaterThan(3000)
    for (const [key, text] of entries) if (isUnitlessRatio(text)) found.push(`${locale}/${key}`)
  }
  return found.sort()
}

describe('i18n unitless ratio', () => {
  test('判定：两个数字夹一条斜杠才算，日期格式和带单位的不算', () => {
    expect(isUnitlessRatio('{n} / {total}')).toBe(true)
    expect(isUnitlessRatio('{enabled}/{total}')).toBe(true)
    expect(isUnitlessRatio('{n, plural, other {#}} / {total}')).toBe(true)
    expect(isUnitlessRatio('{m}/{d}')).toBe(false)
    expect(isUnitlessRatio('{month}/{year}')).toBe(false)
    expect(isUnitlessRatio('{n} 封 / 共 {total} 封')).toBe(false)
    expect(isUnitlessRatio('{n} / 7')).toBe(false)
    expect(isUnitlessRatio('完成标志 {done}/{total}')).toBe(false)
  })

  test('没有新的无单位比值', () => {
    const known = new Set(KNOWN_UNITLESS)
    expect(
      collect().filter((key) => !known.has(key)),
      '给这些文案的数字加上单位'
    ).toEqual([])
  })

  test('已知表里没有已经改好的条目', () => {
    const actual = new Set(collect())
    expect(
      KNOWN_UNITLESS.filter((key) => !actual.has(key)),
      '从 KNOWN_UNITLESS 里删掉'
    ).toEqual([])
  })
})
