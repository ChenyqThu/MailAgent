// 键位的平台显示。键位表（keymap.ts）的 `display` 只写 macOS 形（⇧⌘T），界面上一律经这里
// 出字：macOS 原样，其他平台换成 Ctrl+Shift+T。按键匹配那一侧（useShortcut 的 cmd 映射）
// 用同一个平台判断，显示和行为不会各说各话。

import { getElectronPlatform } from '@shared/ipc/client'
import { getShortcutById, type ShortcutId } from '@shared/keymap'

/** 快捷键的主修饰键是不是 ⌘。桌面端看 preload 给的平台；远程网页版没有 preload，看浏览器
 *  报告的系统；都识别不出来时按 macOS。 */
export function usesCommandKey(): boolean {
  const platform = getElectronPlatform()
  if (platform !== undefined) return platform === 'darwin'
  if (typeof navigator === 'undefined') return true
  return !/^(win|linux)/i.test(navigator.platform)
}

const KEY_NAMES: Readonly<Record<string, string>> = {
  '↩': 'Enter',
  '⌫': 'Backspace',
  '⇥': 'Tab'
}

/** 把 macOS 形的键位换成当前平台的写法。 */
export function formatShortcut(display: string): string {
  if (usesCommandKey()) return display
  return display
    .replace(/[⌘⌃⌥⇧]+/g, (mods) =>
      [/[⌘⌃]/.test(mods) && 'Ctrl', mods.includes('⌥') && 'Alt', mods.includes('⇧') && 'Shift']
        .filter(Boolean)
        .map((name) => `${String(name)}+`)
        .join('')
    )
    .replace(/[↩⌫⇥]/g, (glyph) => KEY_NAMES[glyph] ?? glyph)
}

/** 键位表里某一条的显示文字；还没接线的返回 undefined，界面不会宣传按不动的键。 */
export function shortcutDisplay(id: ShortcutId): string | undefined {
  const def = getShortcutById(id)
  return def?.wired ? formatShortcut(def.display) : undefined
}

/** 「动作 · 键位」，给原生 title 用；能放节点的地方用 HoverTip 的 `shortcut` 或 Kbd。 */
export function shortcutHint(label: string, id: ShortcutId): string {
  const display = shortcutDisplay(id)
  return display === undefined ? label : `${label} · ${display}`
}

const ARIA_MODIFIERS: Readonly<Record<string, string>> = {
  '⌘': 'Meta',
  '⌃': 'Control',
  '⌥': 'Alt',
  '⇧': 'Shift',
  Ctrl: 'Control',
  Alt: 'Alt',
  Shift: 'Shift'
}

const MODIFIER_PREFIX = /^(?:[⌘⌃⌥⇧]|(?:Ctrl|Alt|Shift)\+)/

const ARIA_KEYS: Readonly<Record<string, string>> = {
  '↩': 'Enter',
  Enter: 'Enter',
  '⌫': 'Backspace',
  Backspace: 'Backspace',
  '⇥': 'Tab',
  Tab: 'Tab',
  Esc: 'Escape',
  '←': 'ArrowLeft',
  '→': 'ArrowRight',
  '↑': 'ArrowUp',
  '↓': 'ArrowDown'
}

/**
 * 显示文字（`shortcutDisplay` / `formatShortcut` 的结果）换成 `aria-keyshortcuts` 的写法，
 * 例如「⌘⌫」→「Meta+Backspace」。键位文字本身对读屏隐藏，由这个属性告诉读屏有快捷键。
 * 连按两键（G I）、二选一（J / ↓）、范围（⌘1-9）没有对应写法，返回 undefined。
 */
export function ariaKeyShortcuts(display: string): string | undefined {
  if (/[\s/]|.-./.test(display)) return undefined
  const modifiers: string[] = []
  let rest = display
  let m: RegExpExecArray | null
  while ((m = MODIFIER_PREFIX.exec(rest)) !== null) {
    modifiers.push(ARIA_MODIFIERS[m[0].replace('+', '')])
    rest = rest.slice(m[0].length)
  }
  const key =
    ARIA_KEYS[rest] ?? (rest.length === 1 || /^F\d{1,2}$/.test(rest) ? rest.toUpperCase() : null)
  return key === null ? undefined : [...modifiers, key].join('+')
}
