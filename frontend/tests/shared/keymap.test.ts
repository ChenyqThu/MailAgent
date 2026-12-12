// @vitest-environment happy-dom
//
// Sprint 7 D2 — SHORTCUTS SSoT shape contract. Locks the keys the help
// modal renders so a rename / removal of any binding doesn't break the
// modal silently.

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { afterEach, describe, expect, test, vi } from 'vitest'

import {
  SCOPE_ORDER,
  SHORTCUTS,
  getShortcutById,
  groupByScope,
  shortcutsFor,
  type ShortcutScope
} from '../../src/shared/keymap'
import i18n from '../../src/shared/i18n'
import {
  ariaKeyShortcuts,
  formatShortcut,
  shortcutDisplay,
  shortcutHint
} from '../../src/shared/lib/formatShortcut'

describe('SHORTCUTS catalog', () => {
  test('every binding has a unique id', () => {
    const ids = SHORTCUTS.map((s) => s.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  test('every binding has the required fields', () => {
    for (const def of SHORTCUTS) {
      expect(def.id).toBeTruthy()
      expect(def.spec).toBeTruthy()
      expect(def.display).toBeTruthy()
      expect(SCOPE_ORDER).toContain(def.scope)
      expect(def.labelKey).toBe(`shortcutHelp.binding.${def.id}`)
      expect(typeof def.wired).toBe('boolean')
    }
  })

  test('contains the DESIGN §9.5 headliners', () => {
    const ids = SHORTCUTS.map((s) => s.id)
    expect(ids).toContain('commandPalette')
    expect(ids).toContain('shortcutHelp')
    expect(ids).toContain('settings')
    expect(ids).toContain('nextEmail')
    expect(ids).toContain('prevEmail')
    expect(ids).toContain('translate')
    expect(ids).toContain('sendChat')
  })

  test('getShortcutById returns a typed match', () => {
    const cmdK = getShortcutById('commandPalette')
    expect(cmdK?.spec).toBe('cmd+k')
    expect(cmdK?.display).toBe('⌘K')
    expect(getShortcutById('missing-id')).toBeUndefined()
  })

  test('groupByScope splits by ShortcutScope without losing entries', () => {
    const grouped = groupByScope()
    const total = SCOPE_ORDER.reduce((sum, scope: ShortcutScope) => sum + grouped[scope].length, 0)
    expect(total).toBe(SHORTCUTS.length)
  })

  test('SCOPE_ORDER is exhaustive', () => {
    expect([...SCOPE_ORDER].sort()).toEqual(Object.keys(groupByScope()).sort())
  })
})

/** 把 spec 拆成可比较的键位：同一组合不论修饰键写在前后都相等。 */
function combos(spec: string): string[] {
  return spec.split(' ').map((part) => part.split('+').sort().join('+'))
}

describe('key conflicts', () => {
  test('no two bindings of one scope claim the same key', () => {
    for (const [scope, defs] of Object.entries(groupByScope())) {
      const owner = new Map<string, string>()
      for (const def of defs) {
        for (const combo of combos(def.spec)) {
          expect(owner.get(combo), `${scope}: ${def.id} 与它抢 ${combo}`).toBeUndefined()
          owner.set(combo, def.id)
        }
      }
    }
  })

  test('page scopes never shadow a global key', () => {
    const global = new Set(groupByScope().global.flatMap((def) => combos(def.spec)))
    const shadowing = SHORTCUTS.filter(
      (def) => def.scope !== 'global' && combos(def.spec).some((combo) => global.has(combo))
    ).map((def) => def.id)
    expect(shadowing).toEqual([])
  })

  test('对话窗浮在邮件列表上：对话里的组合键不和收件箱的重叠', () => {
    for (const defs of [SHORTCUTS, shortcutsFor(true)]) {
      const chord = (combo: string): boolean => /(^|\+)(cmd|alt)(\+|$)/.test(combo)
      const inbox = new Set(
        defs.filter((d) => d.scope === 'inbox').flatMap((d) => combos(d.spec).filter(chord))
      )
      expect(
        defs
          .filter((d) => d.scope === 'chat' && combos(d.spec).some((c) => inbox.has(c)))
          .map((d) => d.id)
      ).toEqual([])
    }
  })
})

describe('ariaKeyShortcuts', () => {
  test('显示文字换成 ARIA 的键名；连按两键和范围不写', () => {
    expect(ariaKeyShortcuts('⌘⌫')).toBe('Meta+Backspace')
    expect(ariaKeyShortcuts('⇧⌥T')).toBe('Shift+Alt+T')
    expect(ariaKeyShortcuts('Ctrl+Shift+W')).toBe('Control+Shift+W')
    expect(ariaKeyShortcuts('⇧←')).toBe('Shift+ArrowLeft')
    expect(ariaKeyShortcuts('Esc')).toBe('Escape')
    expect(ariaKeyShortcuts('⌘↩')).toBe('Meta+Enter')
    expect(ariaKeyShortcuts('G I')).toBeUndefined()
    expect(ariaKeyShortcuts('⌘1–9')).toBeUndefined()
  })
})

describe('远程 web 版', () => {
  // 浏览器先拦 ⌘W / ⌘T / ⌘N（关网页、开浏览器的新标签和新窗口），网页收不到。
  const web = shortcutsFor(true)
  const pick = (id: string) => web.find((def) => def.id === id)

  test('新标签、关闭标签、写邮件换成浏览器不占用的 ⌥T / ⌥W / ⌥N', () => {
    expect([pick('tabNew'), pick('tabClose'), pick('composeNew')].map((d) => d?.display)).toEqual([
      '⌥T',
      '⌥W',
      '⌥N'
    ])
    expect(pick('tabNew')?.spec).toBe('alt+t')
    expect(web.some((def) => /^cmd\+[wtn]$/.test(def.spec))).toBe(false)
    // 桌面端不变。
    expect(getShortcutById('tabClose')?.display).toBe('⌘W')
  })

  test('web 构建里的提示和帮助面板读到的就是换过的键', async () => {
    vi.stubEnv('VITE_BUILD_TARGET', 'web')
    vi.resetModules()
    try {
      const fmt = await import('../../src/shared/lib/formatShortcut')
      const keymap = await import('../../src/shared/keymap')
      expect(fmt.shortcutHint('关闭标签', 'tabClose')).toBe('关闭标签 · ⌥W')
      expect(keymap.getShortcutById('composeNew')?.spec).toBe('alt+n')
    } finally {
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })

  test('换键之后同样没有冲突，页面键不遮全局键', () => {
    const byScope = new Map<string, Map<string, string>>()
    for (const def of web) {
      const owner = byScope.get(def.scope) ?? new Map<string, string>()
      byScope.set(def.scope, owner)
      for (const combo of combos(def.spec)) {
        expect(owner.get(combo), `${def.scope}: ${def.id} 与它抢 ${combo}`).toBeUndefined()
        owner.set(combo, def.id)
      }
    }
    const global = new Set(web.filter((d) => d.scope === 'global').flatMap((d) => combos(d.spec)))
    expect(
      web
        .filter((d) => d.scope !== 'global' && combos(d.spec).some((c) => global.has(c)))
        .map((d) => d.id)
    ).toEqual([])
  })
})

describe('copy', () => {
  test.each(['zh-CN', 'en-US'])('%s has a label for every binding and scope', (locale) => {
    const t = i18n.getFixedT(locale)
    for (const key of [
      ...SHORTCUTS.map((def) => def.labelKey),
      ...SCOPE_ORDER.map((scope) => `shortcutHelp.scope.${scope}`)
    ]) {
      expect(i18n.exists(key, { lng: locale, fallbackLng: false }), `${locale} ${key}`).toBe(true)
      // 键位由 formatShortcut 按平台给出，文案里不许写死。
      expect(t(key)).not.toMatch(/[⌘⌥⇧⌃]/)
    }
  })
})

describe('wired matches the registration sites', () => {
  const sources = (function walk(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) return walk(path)
      return /\.tsx?$/.test(entry.name) && entry.name !== 'useKeymapShortcut.ts'
        ? [readFileSync(path, 'utf8')]
        : []
    })
  })(join(__dirname, '../../src/shared')).join('\n')

  const registered = new Set<string>()
  for (const [, id] of sources.matchAll(/useKeymapShortcut\(\s*'(\w+)'/g)) registered.add(id!)
  for (const [, list] of sources.matchAll(/useKeymapPresence\(\s*\[([^\]]*)\]/g)) {
    for (const [, id] of list!.matchAll(/'(\w+)'/g)) registered.add(id!)
  }

  test('every wired binding has a handler, and every handler is marked wired', () => {
    const wired = SHORTCUTS.filter((def) => def.wired).map((def) => def.id)
    expect([...registered].sort()).toEqual([...wired].sort())
  })
})

describe('formatShortcut', () => {
  const global = window as unknown as { electron?: { process: { platform: string } } }
  afterEach(() => {
    delete global.electron
  })

  test('macOS keeps the glyphs', () => {
    global.electron = { process: { platform: 'darwin' } }
    expect(formatShortcut('⇧⌘T')).toBe('⇧⌘T')
    expect(shortcutHint('关闭标签', 'tabClose')).toBe('关闭标签 · ⌘W')
  })

  test.each([
    ['⌘K', 'Ctrl+K'],
    ['⇧⌘T', 'Ctrl+Shift+T'],
    ['⌥⌘O', 'Ctrl+Alt+O'],
    ['⌃⇥ / ⌃⇧⇥', 'Ctrl+Tab / Ctrl+Shift+Tab'],
    ['⌘1-9', 'Ctrl+1-9'],
    ['⌘↩', 'Ctrl+Enter'],
    ['⌘⌫', 'Ctrl+Backspace'],
    ['J / ↓', 'J / ↓'],
    ['?', '?']
  ])('Windows shows %s as %s', (display, expected) => {
    global.electron = { process: { platform: 'win32' } }
    expect(formatShortcut(display)).toBe(expected)
  })

  test('bindings without a handler are never advertised', () => {
    expect(shortcutDisplay('delete')).toBeUndefined()
    expect(shortcutHint('删除', 'delete')).toBe('删除')
  })
})
