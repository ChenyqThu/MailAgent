// Sprint 4 H-1 (REVIEW-LOG carry-forward) — single-bus keyboard shortcut hub.
//
// Sprint 3 shipped `useGlobalShortcuts` that installed one document.keydown
// listener PER call site. That worked for the two shortcuts then on the
// table (⌘K + ⌥T), but Sprint 4 adds ⌘L / ⌘↩ / ⌥A / ⌥B / ⌘N for the AI
// chat panel — at that point each listener was re-walking the same event
// only to early-return, and "which one wins ⌘↩ when both composer and
// search box are alive" was an ordering coincidence rather than a contract.
//
// This module is the contract:
//   - one shared document.keydown listener, installed lazily on first
//     `useShortcut(...)` mount, torn down when the last hook unmounts.
//   - LIFO precedence — latest registered handler fires first. A focused
//     composer's ⌘↩ pre-empts a global "send AI message".
//   - explicit consume: handler returns `true` (or calls preventDefault) to
//     stop later (i.e. earlier-registered) handlers from also firing.
//   - editable-target gating defaults to safe: plain-key + alt-only
//     shortcuts skip when the target is <input>/<textarea>/contenteditable;
//     `⌘`-modified shortcuts auto-pass (macOS convention — ⌘K should still
//     open search even when typing in a filter input).
//   - a focused menu owns its plain keys, and so does any component that already
//     called preventDefault: ↓ / Esc inside a row's menu must not also drive
//     the list behind it.
//   - `cmd+k` is the platform's main modifier: strict ⌘ on macOS, strict Ctrl
//     elsewhere. `ctrl+k` is the alias that accepts either modifier anywhere.
//   - macOS dead-key alt glyphs (⌥T → "†", ⌥K → "˚", …) normalize back to
//     the base letter so `alt+t` matches both shapes — Sprint 3 already had
//     this quirk hard-coded; here it's centralized.

import { useEffect } from 'react'

import { usesCommandKey } from '@shared/lib/formatShortcut'

// ── spec parsing ─────────────────────────────────────────────────────────

type ModMode = 'cmd-only' | 'mod' | 'no-mod'

interface ParsedSpec {
  key: string // lowercased + alt-glyph-normalized
  mode: ModMode
  alt: boolean
  shift: boolean
}

const KEY_ALIASES: Readonly<Record<string, string>> = {
  esc: 'escape',
  up: 'arrowup',
  down: 'arrowdown',
  left: 'arrowleft',
  right: 'arrowright',
  space: ' '
}

function parse(spec: string): ParsedSpec {
  const out: ParsedSpec = { key: '', mode: 'no-mod', alt: false, shift: false }
  for (const raw of spec.toLowerCase().split('+')) {
    const tok = raw.trim()
    if (tok === '') continue
    if (tok === 'cmd' || tok === 'meta' || tok === '⌘') out.mode = 'cmd-only'
    else if (tok === 'ctrl' || tok === 'mod') {
      // ctrl is a cross-platform mod alias; do NOT downgrade an existing
      // explicit cmd-only declaration.
      if (out.mode === 'no-mod') out.mode = 'mod'
    } else if (tok === 'alt' || tok === 'opt' || tok === 'option' || tok === '⌥') out.alt = true
    else if (tok === 'shift' || tok === '⇧') out.shift = true
    else out.key = KEY_ALIASES[tok] ?? tok
  }
  return out
}

// macOS keyboard layouts emit a dead-key glyph for ⌥+letter. We map the
// 26-letter subset that any future shortcut in DESIGN §9.5 / §6 / §7 might
// actually use back to the base letter. Anything not here falls through to
// the raw `evt.key` (which still works for letter-less keys like Enter).
const MAC_ALT_GLYPH_TO_LETTER: Readonly<Record<string, string>> = {
  å: 'a',
  '∫': 'b',
  ç: 'c',
  '∂': 'd',
  '´': 'e',
  ƒ: 'f',
  '©': 'g',
  '˙': 'h',
  ˆ: 'i',
  '∆': 'j',
  '˚': 'k',
  '¬': 'l',
  µ: 'm',
  '˜': 'n',
  ø: 'o',
  π: 'p',
  œ: 'q',
  '®': 'r',
  ß: 's',
  '†': 't',
  '¨': 'u',
  '√': 'v',
  '∑': 'w',
  // ⇧⌥W
  '„': 'w',
  '≈': 'x',
  '¥': 'y',
  Ω: 'z'
}

function normalizeKey(evt: KeyboardEvent): string {
  if (evt.altKey) {
    const letter = MAC_ALT_GLYPH_TO_LETTER[evt.key]
    if (letter) return letter
    // ⌥N / ⌥E / ⌥U 是死键（key 为 'Dead'），⇧⌥T 出的「ˇ」等也不在上表：按键位认字母。
    // 只在 macOS 这样认：Windows 的 AltGr 就是 Ctrl+Alt，按键位认会把打出的「ó」当成 ⌃⌥O。
    const byCode = usesCommandKey() ? /^Key([A-Z])$/.exec(evt.code ?? '') : null
    if (byCode && !/^[a-z0-9]$/i.test(evt.key)) return byCode[1].toLowerCase()
  }
  return evt.key.toLowerCase()
}

/** 目标是不是能打字的地方（input / textarea / select / contenteditable）。带 ⌘ 的组合键
 *  不经过下面的输入框过滤，需要把按键让给输入框的 handler 自己用它判断。 */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  if (target.isContentEditable) return true
  return false
}

/** 目标是不是在菜单、对话框、列表框、单选组这类自己接管按键的弹层里。页面级单键
 *  快捷键（j/k 之类）自己监听 document 时用它让路。 */
export function isInsideOverlay(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest(
      '[role="menu"], [role="dialog"], [role="alertdialog"], [role="listbox"], [role="radiogroup"]'
    ) !== null
  )
}

function matches(evt: KeyboardEvent, spec: ParsedSpec): boolean {
  if (normalizeKey(evt) !== spec.key) return false

  switch (spec.mode) {
    case 'cmd-only':
      // Exactly the main modifier. On macOS that keeps "⌘K" from firing on "^K"
      // (Emacs erase-line); elsewhere the Win key combos belong to the system.
      if (usesCommandKey() ? !evt.metaKey || evt.ctrlKey : !evt.ctrlKey || evt.metaKey) return false
      break
    case 'mod':
      // Cross-platform alias — either modifier counts.
      if (!evt.metaKey && !evt.ctrlKey) return false
      break
    case 'no-mod':
      // Plain key — both modifiers must be absent (alt is checked below).
      if (evt.metaKey || evt.ctrlKey) return false
      break
  }
  if (Boolean(spec.alt) !== evt.altKey) return false
  // A plain symbol spec ('?', '[') already names the produced character, and
  // the layout decides whether producing it needs Shift ('?' is Shift+/ on US
  // keyboards), so Shift is only compared for letters, digits and named keys.
  const shiftInKey = !spec.shift && spec.key.length === 1 && !/[a-z0-9]/.test(spec.key)
  if (!shiftInKey && Boolean(spec.shift) !== evt.shiftKey) return false
  return true
}

// ── module-level bus ─────────────────────────────────────────────────────

export type ShortcutHandler = (evt: KeyboardEvent) => boolean | void

interface Registration {
  parsed: ParsedSpec
  handler: ShortcutHandler
  allowInEditable: boolean
}

const subs: Registration[] = []
let installed = false

function onKeyDown(evt: KeyboardEvent): void {
  const plainKeyTaken =
    evt.defaultPrevented ||
    (evt.target instanceof Element && evt.target.closest('[role="menu"]') !== null)
  // Walk LIFO so the most-recently-mounted handler wins. A focused composer
  // mounted after the global search hook will see ⌘↩ first.
  for (let i = subs.length - 1; i >= 0; i--) {
    const sub = subs[i]
    if (!matches(evt, sub.parsed)) continue
    if (plainKeyTaken && sub.parsed.mode === 'no-mod') continue

    // Editable-target gating. ⌘-modified shortcuts auto-pass (macOS UX) —
    // typing in a filter input shouldn't break ⌘K. Plain and alt-only
    // shortcuts skip editable targets unless the caller opts in via
    // `allowInEditable: true` (the composer pattern).
    if (!sub.allowInEditable && sub.parsed.mode === 'no-mod' && isEditableTarget(evt.target))
      continue

    const consumed = sub.handler(evt)
    if (consumed === true || evt.defaultPrevented) return
  }
}

function ensureInstalled(): void {
  if (installed) return
  document.addEventListener('keydown', onKeyDown)
  installed = true
}

function uninstallIfEmpty(): void {
  if (subs.length === 0 && installed) {
    document.removeEventListener('keydown', onKeyDown)
    installed = false
  }
}

// ── public hook ──────────────────────────────────────────────────────────

export interface ShortcutOptions {
  /** Default `true`. Toggle off to temporarily suspend a binding. */
  enabled?: boolean
  /** Default `false`. Plain / alt-only shortcuts skip editable targets; set
   * `true` for composer ⌘↩ kind of in-input bindings. */
  allowInEditable?: boolean
}

/**
 * Register a global keyboard shortcut.
 *
 * @example
 *   useShortcut('cmd+k', () => navigate({ to: '/search' }))
 *   useShortcut('alt+t', toggleTranslation)
 *   useShortcut('cmd+enter', sendMessage, { allowInEditable: true })
 *
 * Catalogued shortcuts go through `useKeymapShortcut(id, …)` instead of a
 * literal spec.
 *
 * `spec` may list alternatives separated by spaces ('j down'); they share the
 * handler, which can tell them apart by `evt.key`.
 *
 * Modifier tokens accepted in `spec`:
 *   `cmd` / `meta` / `⌘`  → ⌘ on macOS, Ctrl elsewhere
 *   `ctrl` / `mod`         → cross-platform (metaKey OR ctrlKey)
 *   `alt` / `opt` / `option` / `⌥`
 *   `shift` / `⇧`
 *
 * The key part is case-insensitive ('Enter' / 'enter', 'T' / 't').
 */
export function useShortcut(
  spec: string,
  handler: ShortcutHandler,
  opts: ShortcutOptions = {}
): void {
  const { enabled = true, allowInEditable = false } = opts
  useEffect(() => {
    if (!enabled) return
    ensureInstalled()
    const regs: Registration[] = spec
      .split(' ')
      .filter(Boolean)
      .map((part) => ({ parsed: parse(part), handler, allowInEditable }))
    subs.push(...regs)
    return () => {
      for (const reg of regs) {
        const idx = subs.indexOf(reg)
        if (idx >= 0) subs.splice(idx, 1)
      }
      uninstallIfEmpty()
    }
  }, [spec, handler, allowInEditable, enabled])
}

// ── test-only escape hatch ───────────────────────────────────────────────

/**
 * Wipe the singleton bus + uninstall the document listener. Test setup
 * code should call this in `beforeEach` to avoid spec carry-over between
 * tests. Do NOT call from production code.
 */
export function __resetShortcutBus(): void {
  subs.length = 0
  if (installed) {
    document.removeEventListener('keydown', onKeyDown)
    installed = false
  }
}
