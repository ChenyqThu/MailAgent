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
//   - `root` 把一条快捷键限定在一个区域里：焦点在这个区域内才响应，区域看不见时不响应。
//     焦点落在 <body> 上时归最近拿过焦点的那个区域。

import { useEffect, type RefObject } from 'react'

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
  // 「+」键本身：'+'、'shift++'。
  const plusKey = spec.endsWith('+')
  if (plusKey) out.key = '+'
  for (const raw of (plusKey ? spec.slice(0, -1) : spec).toLowerCase().split('+')) {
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

/** 这次按键是不是 `spec`（可以写几个备选，空格分开）里的某一个。只比键，不管焦点在哪。 */
export function matchesSpec(evt: KeyboardEvent, spec: string): boolean {
  return spec
    .split(' ')
    .filter(Boolean)
    .some((part) => matches(evt, parse(part)))
}

// ── 区域（root）────────────────────────────────────────────────────────────

/** 这块界面现在看不看得见：已卸载、在 [hidden] / [inert] / [aria-hidden=true] 里、或没有占位
 *  （display:none）都算看不见。看不见的面板不响应按键，也不进 ⌘K。 */
export function isSurfaceVisible(el: HTMLElement | null): boolean {
  if (el === null || !el.isConnected) return false
  if (el.closest('[hidden], [inert], [aria-hidden="true"]') !== null) return false
  return el.getClientRects().length > 0
}

/** 最近一次拿到焦点（或被点到）的元素和它当时的全部祖先。记祖先而不是元素本身：被操作的行
 *  常常随后就被移除，焦点掉到 <body>，这时仍要知道它原先在哪个区域里。点击也记：点在区域里
 *  不能聚焦的空白处，焦点同样落到 <body>，这个区域就是用户正在用的那个。 */
let lastFocusPath: ReadonlySet<EventTarget> = new Set()

function onFocusMove(evt: Event): void {
  lastFocusPath = new Set(evt.composedPath())
}

function focusIsNowhere(target: EventTarget | null): boolean {
  return !(target instanceof Element) || target === document.body || !target.isConnected
}

/**
 * 按键目标归不归 `root` 这个区域：
 * - 目标在 root 里：归它；
 * - 焦点不在任何元素上（<body>）：归最近拿过焦点的区域；`peers`（默认是总线上挂了 root 的全部
 *   区域）里没有哪个区域拿过焦点时（页面刚打开，或上一个区域已经卸载），每个看得见的区域都可以响应；
 * - 目标在 root 外的别处：不归它。
 * root 看不见时恒为 false。
 */
export function rootOwnsTarget(
  root: HTMLElement | null,
  target: EventTarget | null,
  peers: Iterable<HTMLElement | null> = registeredRoots()
): boolean {
  if (root === null || !isSurfaceVisible(root)) return false
  if (target instanceof Node && root.contains(target)) return true
  if (!focusIsNowhere(target)) return false
  if (lastFocusPath.has(root)) return true
  for (const peer of peers) {
    if (peer !== null && lastFocusPath.has(peer) && isSurfaceVisible(peer)) return false
  }
  return true
}

// ── module-level bus ─────────────────────────────────────────────────────

export type ShortcutHandler = (evt: KeyboardEvent) => boolean | void

interface Registration {
  parsed: ParsedSpec
  handler: ShortcutHandler
  allowInEditable: boolean
  root?: RefObject<HTMLElement | null>
}

const subs: Registration[] = []
let installed = false

function* registeredRoots(): Generator<HTMLElement | null> {
  for (const sub of subs) if (sub.root !== undefined) yield sub.root.current
}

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
    if (sub.root !== undefined && !rootOwnsTarget(sub.root.current, evt.target, registeredRoots()))
      continue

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

// 焦点记录常驻：区域晚于焦点挂载（先点了行、再打开面板）时也要认得出焦点原先在哪。
if (typeof document !== 'undefined') {
  document.addEventListener('focusin', onFocusMove, true)
  document.addEventListener('pointerdown', onFocusMove, true)
}

// ── public hook ──────────────────────────────────────────────────────────

export interface ShortcutOptions {
  /** Default `true`. Toggle off to temporarily suspend a binding. */
  enabled?: boolean
  /** Default `false`. Plain / alt-only shortcuts skip editable targets; set
   * `true` for composer ⌘↩ kind of in-input bindings. */
  allowInEditable?: boolean
  /** 只在这个区域里生效：焦点在区域内（或焦点落在 <body> 且最近在这个区域里）才响应；区域
   *  看不见时不响应。同一个键在两个面板里各挂一份时用它分流，不再靠挂载先后。 */
  root?: RefObject<HTMLElement | null>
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
  const { enabled = true, allowInEditable = false, root } = opts
  useEffect(() => {
    if (!enabled) return
    ensureInstalled()
    const regs: Registration[] = spec
      .split(' ')
      .filter(Boolean)
      .map((part) => ({ parsed: parse(part), handler, allowInEditable, root }))
    subs.push(...regs)
    return () => {
      for (const reg of regs) {
        const idx = subs.indexOf(reg)
        if (idx >= 0) subs.splice(idx, 1)
      }
      uninstallIfEmpty()
    }
  }, [spec, handler, allowInEditable, enabled, root])
}

// ── test-only escape hatch ───────────────────────────────────────────────

/**
 * Wipe the singleton bus + uninstall the document listener. Test setup
 * code should call this in `beforeEach` to avoid spec carry-over between
 * tests. Do NOT call from production code.
 */
export function __resetShortcutBus(): void {
  subs.length = 0
  lastFocusPath = new Set()
  if (installed) {
    document.removeEventListener('keydown', onKeyDown)
    installed = false
  }
}
