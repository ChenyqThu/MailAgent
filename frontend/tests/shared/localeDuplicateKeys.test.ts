import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { describe, expect, test } from 'vitest'

import { LOCALES_DIR, loadLocaleDict, type SupportedLocale } from '../helpers/loadLocale'

/**
 * locale JSON 里同一个对象出现两次同名键时，JSON.parse 只留后一个，前一个对象里的键全部
 * 悄悄消失，界面上显示原始键名（曾经 palette.contacts 出现两次，⌘K 里三条通讯录命令都露了键名）。
 */

const LOCALES: readonly SupportedLocale[] = ['zh-CN', 'en-US']

/** 已知的重复键，只许删不许加。格式「locale/文件 路径」。 */
const KNOWN_DUPLICATES: readonly string[] = [
  'zh-CN/library.json library.preview.ocrBadge',
  'en-US/library.json library.preview.ocrBadge'
]

/** 逐个 token 扫一遍 JSON，返回在同一对象里重复出现的键路径。 */
function findDuplicateKeys(raw: string): string[] {
  const dups: string[] = []
  // 每层：这一层已出现的键、这一层在父对象里的路径、是对象还是数组。
  const stack: Array<{ keys: Set<string>; path: string; isObject: boolean }> = []
  let pendingKey: string | null = null
  let i = 0
  const readString = (): string => {
    let out = ''
    i += 1
    while (raw[i] !== '"') {
      if (raw[i] === '\\') {
        out += raw[i] + raw[i + 1]
        i += 2
      } else {
        out += raw[i]
        i += 1
      }
    }
    i += 1
    return out
  }
  const childPath = (): string => {
    const top = stack[stack.length - 1]
    if (!top) return ''
    if (!top.isObject) return top.path
    return top.path ? `${top.path}.${pendingKey}` : (pendingKey ?? '')
  }
  while (i < raw.length) {
    const ch = raw[i]
    if (ch === '{' || ch === '[') {
      stack.push({ keys: new Set(), path: childPath(), isObject: ch === '{' })
      pendingKey = null
      i += 1
    } else if (ch === '}' || ch === ']') {
      stack.pop()
      i += 1
    } else if (ch === '"') {
      const value = readString()
      const top = stack[stack.length - 1]
      let j = i
      while (/\s/.test(raw[j] ?? '')) j += 1
      if (top?.isObject && raw[j] === ':') {
        if (top.keys.has(value)) dups.push(top.path ? `${top.path}.${value}` : value)
        top.keys.add(value)
        pendingKey = value
      }
    } else {
      i += 1
    }
  }
  return dups
}

describe('locale JSON 没有重复键', () => {
  test('扫描器认得出同一对象里的重复键，不同对象里的同名键不算', () => {
    expect(findDuplicateKeys('{"a":{"x":1},"b":{"x":2},"a":{"y":"}"}}')).toEqual(['a'])
    expect(findDuplicateKeys('{"p":{"c":{"k":1},"t":[{"k":1},{"k":2}],"c":{}}}')).toEqual(['p.c'])
  })

  test('每份 locale 文件里同一对象内没有重复键（已知的只许减少）', () => {
    const found: string[] = []
    for (const locale of LOCALES) {
      const dir = resolve(LOCALES_DIR, locale)
      for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
        const raw = readFileSync(join(dir, file), 'utf-8')
        for (const path of findDuplicateKeys(raw)) found.push(`${locale}/${file} ${path}`)
      }
    }
    expect(found.sort()).toEqual([...KNOWN_DUPLICATES].sort())
  })
})

function lookup(dict: Record<string, unknown>, key: string): unknown {
  return key.split('.').reduce<unknown>((node, part) => {
    if (node && typeof node === 'object') return (node as Record<string, unknown>)[part]
    return undefined
  }, dict)
}

describe('⌘K 命令文案都有中英两份', () => {
  test("源码里字面写的 t('palette.…') 键在合并后的资源里都能找到", () => {
    const srcRoot = resolve(LOCALES_DIR, '../..')
    const keys = new Set<string>()
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (/\.tsx?$/.test(entry.name)) {
          const src = readFileSync(full, 'utf-8')
          for (const m of src.matchAll(/\bt\(\s*'(palette\.[\w.]+)'/g)) keys.add(m[1])
        }
      }
    }
    walk(srcRoot)
    expect(keys.size).toBeGreaterThan(20)
    for (const locale of LOCALES) {
      const dict = loadLocaleDict(locale)
      const missing = [...keys].filter((k) => typeof lookup(dict, k) !== 'string')
      expect(missing, locale).toEqual([])
    }
  })
})
