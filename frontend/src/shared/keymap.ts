// Sprint 7 D2 — single SSoT for every keyboard shortcut surfaced in the UI.
//
// Per DESIGN.md §9.5 "The list lives in `src/keymap.ts` as the production
// SSoT. The shortcut-help modal (`?`) reads from it." Until Sprint 7 the
// shortcuts were registered per-component via `useShortcut(...)` but never
// catalogued anywhere — the help modal had nothing to render. This module
// owns the catalog.
//
// Registration stays the responsibility of the component that owns the
// behaviour: it calls `useKeymapShortcut('<id>', handler)` and the spec comes
// from here. What this module owns:
//   - the spec string ("alt+t", "cmd+enter", "?")
//   - i18n labels for the help modal
//   - the scope (when does this fire?) for grouping in the help modal
//   - whether the binding has a live handler (`wired`). Unwired entries reserve
//     their key but never show up in the help modal or in tooltips.
//   - where the key can be discovered (`surface`): whether it has a ⌘K command
//     and whether some button or menu item shows it.
// keymap.test.ts checks that `wired` matches the registration sites, that no
// two entries of one scope claim the same key, and that every wired key is shown
// somewhere in the UI; keymap-palette-coverage.test.ts checks the ⌘K side.

import { isWebBuild } from '@shared/lib/buildTarget'
import { caps, type CapId } from '@shared/lib/caps'

export type ShortcutScope =
  /** Always active (navigation, command palette, help). */
  | 'global'
  /** Active while the command palette (⌘K) is open; its own onKeyDown handles them. */
  | 'palette'
  /** Active while focus is on a tab in the tab strip. */
  | 'tabs'
  /** Active when the inbox is mounted (J/K row navigation, R reply, etc). */
  | 'inbox'
  /** Active when an AI conversation is on screen (composer + workspace pane). */
  | 'chat'
  /** Batch selection of email rows (X toggle select). */
  | 'row'
  /** Active while the full-screen image viewer is open. */
  | 'viewer'
  /** Active when the calendar page is mounted (useCalendarShortcuts, plus the
   *  event drawer and form while they are open). */
  | 'calendar'
  /** Active when the contacts page is mounted (useContactKeyboardNav's
   *  document listener — j/k + ↑/↓ list navigation). */
  | 'contacts'
  /** Active when a compose surface is open and focused. */
  | 'compose'
  /** Active when a tool-approval card has focus. */
  | 'approval'
  /** Active when the AI conversation list is mounted. */
  | 'sessions'
  /** Active when the group chat list is mounted. */
  | 'groups'
  /** Active when the today page is mounted. */
  | 'today'
  /** Active when a decision deck is on screen and owns the keyboard. */
  | 'decisions'
  /** Active when the tasks page is mounted. */
  | 'tasks'
  /** Active when the matters page is mounted. */
  | 'matters'
  /** Active when the library page is mounted. */
  | 'library'
  /** 资料库文件夹视图里的多选（选中、全选、取消选择）。 */
  | 'librarySelection'
  /** Active when the reports page is mounted. */
  | 'reports'
  /** Active when the team page is mounted. */
  | 'agents'
  /** Active when the settings page is mounted. */
  | 'settings'
  /** Active while the notification popover is open. */
  | 'notifications'

export interface ShortcutDef {
  /** Stable id used by tests + telemetry. */
  id: string
  /** Spec string accepted by `useShortcut(spec, …)`. Macro keys ("?" / "/"
   *  / "[" / "]") must use the literal character. Alternatives are separated by
   *  a space ("j down"); key sequences use `>` ("g>d") and are handled by the
   *  owner's own listener, not by `useShortcut`. */
  spec: string
  /** macOS form (`⌘ ⌥ ⇧ ⌃ ↩ ⌫` glyphs). Never render it directly: go through
   *  `lib/formatShortcut` so other platforms get `Ctrl+K`. */
  display: string
  scope: ShortcutScope
  /** i18n key for the row's human-readable label. Lives under
   *  `shortcutHelp.binding.<id>` in both locales. */
  labelKey: string
  /** Whether a component registers a handler for it. `false` reserves the key
   *  and hides the entry from the help modal and tooltips. */
  wired: boolean
  /** 远程 web 版改用的键位。浏览器先拦 ⌘W / ⌘T / ⌘N，网页收不到，只能换键；没有合适的键可换时写
   *  'unavailable'：web 版这一条不接线，提示、菜单和帮助里都不出现，功能留在 ⌘K 和鼠标入口。 */
  web?: { readonly spec: string; readonly display: string } | 'unavailable'
  /** 依赖的平台能力；当前环境没有时这一条不接线。 */
  requires?: CapId
  /** 这个键在界面上从哪里找得到。必填：新加键位时就要想清楚它进不进 ⌘K、有没有按钮可以挂提示。 */
  surface: ShortcutSurface
}

/** 不进 ⌘K 的理由。 */
export type PaletteExemptReason =
  /** 在列表、标签、视图之间移动。 */
  | 'navigation'
  /** 编辑器和输入框自己的键（加粗、换行）。 */
  | 'editor'
  /** 提交眼前的表单或输入。 */
  | 'submit'
  /** 关闭、返回、停止眼前的东西。 */
  | 'dismiss'
  /** 把焦点放进搜索框。 */
  | 'focus-search'
  /** 按位置直达（⌘1-9、1-5）。 */
  | 'positional'
  /** ⌘K 自己的键。 */
  | 'palette'
  /** 只对屏幕上临时出现的东西有效（撤销提示）。 */
  | 'transient'

export interface ShortcutSurface {
  /**
   * ⌘K 里怎么找到它：
   * - 'auto'：注册点用 `useKeymapAction`，按键和 ⌘K 命令一起登记；
   * - 'manual'：某个页面或全局命令表里手工登记了带 `shortcut: '<id>'` 的命令（命令名带对象或数量）；
   * - `{ twin }`：和另一条是同一个动作（列表行与打开的对象），⌘K 里由那一条代表；
   * - `{ none }`：不进 ⌘K，写明理由。
   */
  palette: 'auto' | 'manual' | { readonly twin: string } | { readonly none: PaletteExemptReason }
  /** 默认 'ui'：至少一个按钮的悬停提示或菜单项显示这个键。'keyboardOnly' = 本来就没有按钮的纯键盘键。 */
  visible?: 'ui' | 'keyboardOnly'
}

const AUTO = { palette: 'auto' } as const
const MANUAL = { palette: 'manual' } as const
const twin = (id: string): ShortcutSurface => ({ palette: { twin: id } })
const exempt = (none: PaletteExemptReason): ShortcutSurface => ({ palette: { none } })
const keysOnly = (none: PaletteExemptReason): ShortcutSurface => ({
  palette: { none },
  visible: 'keyboardOnly'
})

/** Catalog row whose `labelKey` follows from its id. */
function binding<const I extends string>(
  def: Omit<ShortcutDef, 'id' | 'labelKey'> & { id: I }
): ShortcutDef & { id: I } {
  return { ...def, labelKey: `shortcutHelp.binding.${def.id}` }
}

/** Ordered by DESIGN.md §9.5 — keep in sync. Scope ordering used by the
 *  help modal to group rows under section headers. */
const CATALOG = [
  // ── Global ────────────────────────────────────────────────────────────
  {
    id: 'commandPalette',
    spec: 'cmd+k',
    display: '⌘K',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.commandPalette',
    wired: true,
    surface: exempt('palette')
  },
  {
    id: 'settings',
    spec: 'cmd+,',
    display: '⌘,',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.settings',
    wired: true,
    surface: MANUAL
  },
  {
    id: 'shortcutHelp',
    spec: '?',
    display: '?',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.shortcutHelp',
    wired: true,
    // 界面上没有按钮：键位写在 Mac 菜单和 ⌘K 里。
    surface: { palette: 'manual', visible: 'keyboardOnly' }
  },
  {
    // ⌘N 写新邮件 — global scope (任意页面可开居中模态, 与全局侧边栏「写邮件」
    // 按钮一致)。editable 上下文 (chat / 主题输入框) 由 useShortcut 默认 short-circuit,
    // 打字不误触。(原 chat scope 的 newChat 也曾占 ⌘N 但从未接线, 已移除避免重复。)
    id: 'composeNew',
    spec: 'cmd+n',
    display: '⌘N',
    web: { spec: 'alt+n', display: '⌥N' },
    scope: 'global',
    labelKey: 'shortcutHelp.binding.composeNew',
    wired: true,
    surface: MANUAL
  },
  {
    // ⌘O — 进 AI Chat 域（/sessions）**并开一个新会话标签**（连按三次 = 三个
    // 「新对话」标签）。目标 entry 在 registry
    // （`shortcutId` 引用本条），开标签由 GlobalShortcuts 直接调 openTab。
    id: 'generalAgent',
    spec: 'cmd+o',
    display: '⌘O',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.generalAgent',
    wired: true,
    surface: MANUAL
  },
  {
    // ⌘G — 群聊域已下线。
    id: 'groups',
    spec: 'cmd+g',
    display: '⌘G',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.groups',
    wired: false,
    surface: MANUAL
  },
  {
    // 系统级快捷键，由主进程登记（electron/main/global_shortcuts.ts），渲染进程没有接线；
    // 这里只提供设置页显示用的键位文字。
    id: 'systemNeedsMe',
    spec: 'ctrl+alt+cmd+m',
    display: '⌃⌥⌘M',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.systemNeedsMe',
    wired: false,
    surface: MANUAL
  },
  {
    id: 'systemQuickAdd',
    spec: 'ctrl+alt+cmd+a',
    display: '⌃⌥⌘A',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.systemQuickAdd',
    wired: false,
    surface: MANUAL
  },
  // ── 标签工作区（08-27 P2）— 注册在 GlobalShortcuts ──────────────────
  {
    // ⌘T — 打开「新标签页」（kind='search' 搜索单例，/search 路由）。已开着则只激活
    // （store 去重语义）。标签条行尾的「+」钮是同一个动作的鼠标入口。没有标签的主菜单里
    // 打开 ⌘K 搜索面板。
    id: 'tabNew',
    spec: 'cmd+t',
    display: '⌘T',
    web: { spec: 'alt+t', display: '⌥T' },
    scope: 'global',
    labelKey: 'shortcutHelp.binding.tabNew',
    wired: true,
    surface: MANUAL
  },
  {
    // 🔴 没有标签可关时 ⌘W **消费掉但不做事**：macOS windowMenu 的 close role 也绑
    // ⌘W，不消费就变成「按一下关掉整个窗口」。同一条 preventDefault 覆盖菜单
    // 加速键的先例见 useCalendarShortcuts 的 ⌘R（viewMenu reload role）。
    id: 'tabClose',
    spec: 'cmd+w',
    display: '⌘W',
    web: { spec: 'alt+w', display: '⌥W' },
    scope: 'global',
    labelKey: 'shortcutHelp.binding.tabClose',
    wired: true,
    // ⌘K 命令登记在 paletteCommands（没停在标签上时不出）。
    surface: MANUAL
  },
  {
    id: 'tabReopen',
    spec: 'shift+cmd+t',
    display: '⇧⌘T',
    web: 'unavailable',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.tabReopen',
    wired: true,
    surface: MANUAL
  },
  {
    // 一行两个 spec：⌃⇥ 往后 / ⌃⇧⇥ 往前。在当前主菜单的标签里循环。
    id: 'tabCycle',
    spec: 'ctrl+tab ctrl+shift+tab',
    display: '⌃⇥ / ⌃⇧⇥',
    web: 'unavailable',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.tabCycle',
    wired: true,
    surface: keysOnly('navigation')
  },
  {
    // 位置直达：⌘1 = 当前主菜单标签条上的第一个标签。
    id: 'tabJump',
    spec: 'cmd+1 cmd+2 cmd+3 cmd+4 cmd+5 cmd+6 cmd+7 cmd+8 cmd+9',
    display: '⌘1-9',
    web: 'unavailable',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.tabJump',
    wired: true,
    surface: keysOnly('positional')
  },
  {
    // 撤销最新一条还在屏幕上的撤销提示。注册在 ToastContainer（每个窗口都挂），只在有撤销
    // 提示时才注册；焦点在输入框里时让给输入框自己的文字撤销。
    id: 'undoLast',
    spec: 'cmd+z',
    display: '⌘Z',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.undoLast',
    wired: true,
    surface: exempt('transient')
  },
  binding({
    id: 'notifications',
    scope: 'global',
    spec: 'shift+cmd+n',
    display: '⇧⌘N',
    web: 'unavailable',
    wired: true,
    surface: MANUAL
  }),
  // ── 搜索（⌘K 面板和 /search）自己的键 ───────────────────────────────────────────────
  // SearchSurface 的 onKeyDown 处理；这里登记是为了界面里的键位提示从键位表取字。
  binding({
    id: 'paletteNavigate',
    scope: 'palette',
    spec: 'up down',
    display: '↑↓',
    wired: true,
    surface: keysOnly('palette')
  }),
  binding({
    id: 'paletteNextGroup',
    scope: 'palette',
    spec: 'tab',
    display: '⇥',
    wired: true,
    surface: exempt('palette')
  }),
  binding({
    id: 'paletteRun',
    scope: 'palette',
    spec: 'enter',
    display: '↩',
    wired: true,
    surface: exempt('palette')
  }),
  binding({
    id: 'paletteAiSearch',
    scope: 'palette',
    spec: 'cmd+enter',
    display: '⌘↩',
    requires: 'localSearchAgent',
    wired: true,
    surface: exempt('palette')
  }),
  binding({
    id: 'paletteCommands',
    scope: 'palette',
    spec: '/',
    display: '/',
    wired: true,
    surface: exempt('palette')
  }),
  binding({
    id: 'paletteRemoveRecent',
    scope: 'palette',
    spec: 'cmd+backspace',
    display: '⌘⌫',
    wired: true,
    surface: keysOnly('palette')
  }),
  binding({
    id: 'paletteDismiss',
    scope: 'palette',
    spec: 'esc',
    display: 'Esc',
    wired: true,
    surface: keysOnly('palette')
  }),
  // ── 标签条（焦点在某个标签上时）────────────────────────────────────────
  binding({
    id: 'tabMove',
    scope: 'tabs',
    spec: 'shift+left shift+right',
    display: '⇧← / ⇧→',
    wired: true,
    surface: exempt('positional')
  }),
  binding({
    id: 'tabCloseFocused',
    scope: 'tabs',
    spec: 'backspace delete',
    display: '⌫',
    wired: true,
    surface: twin('tabClose')
  }),
  // ── Inbox ─────────────────────────────────────────────────────────────
  // J / K row nav (useEmailKeyboardNav) + S / U / E on the active email
  // (useInboxActionShortcuts, mirrors EmailRow's click handlers). ⌘⌫ delete
  // stays unwired on purpose: one-key delete is a mis-delete risk.
  {
    id: 'nextEmail',
    spec: 'j',
    display: 'J',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.nextEmail',
    wired: true,
    surface: exempt('navigation')
  },
  {
    id: 'prevEmail',
    spec: 'k',
    display: 'K',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.prevEmail',
    wired: true,
    surface: exempt('navigation')
  },
  {
    id: 'reply',
    spec: 'r',
    display: 'R',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.reply',
    wired: true,
    surface: MANUAL
  },
  binding({
    id: 'replyAll',
    scope: 'inbox',
    spec: 'shift+r',
    display: '⇧R',
    wired: true,
    surface: MANUAL
  }),
  {
    id: 'forward',
    spec: 'f',
    display: 'F',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.forward',
    wired: true,
    surface: MANUAL
  },
  {
    id: 'toggleRead',
    spec: 'u',
    display: 'U',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.toggleRead',
    wired: true,
    surface: MANUAL
  },
  {
    id: 'toggleFlag',
    spec: 's',
    display: 'S',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.toggleFlag',
    wired: true,
    surface: MANUAL
  },
  {
    // Sets the processing status to done; the mail stays in its mailbox.
    id: 'markDone',
    spec: 'e',
    display: 'E',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.markDone',
    wired: true,
    surface: MANUAL
  },
  binding({
    id: 'archiveEmail',
    scope: 'inbox',
    spec: 'shift+e',
    display: '⇧E',
    wired: true,
    surface: MANUAL
  }),
  {
    id: 'delete',
    spec: 'cmd+backspace',
    display: '⌘⌫',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.delete',
    wired: false,
    surface: MANUAL
  },
  {
    id: 'translate',
    spec: 'alt+t',
    display: '⌥T',
    // web 版 ⌥T 让给新标签。
    web: { spec: 'alt+shift+t', display: '⇧⌥T' },
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.translate',
    wired: true,
    surface: MANUAL
  },
  // 2026-08 筛选菜单重做 — 三条最常用筛选轴的直达键 (EmailListHeader 注册)。
  // 菜单关着也生效; 都是 ⌘-modified 故在输入框里也不被 short-circuit 掉,
  // 与 ⌘K 同一档 macOS 惯例。裸 ⌘O 已被 generalAgent（对话页 + 新建会话）占用,
  // 这三条都带第二个修饰键, 不同 chord 不冲突。
  {
    id: 'filterUnread',
    spec: 'shift+cmd+o',
    display: '⇧⌘O',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.filterUnread',
    wired: true,
    surface: AUTO
  },
  {
    id: 'filterFlagged',
    spec: 'alt+cmd+o',
    display: '⌥⌘O',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.filterFlagged',
    wired: true,
    surface: AUTO
  },
  {
    id: 'filterHasAttach',
    spec: 'shift+cmd+a',
    display: '⇧⌘A',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.filterHasAttach',
    wired: true,
    surface: AUTO
  },
  // 线程行：→ 展开、← 收起。置顶 P 只在收件箱作用域，对话列表的 P（sessionsPin / chatPin）在各自
  // 的面板里，不会同时生效。
  binding({
    id: 'threadToggle',
    scope: 'inbox',
    spec: 'right left',
    display: '→ / ←',
    wired: true,
    surface: exempt('navigation')
  }),
  binding({
    id: 'togglePin',
    scope: 'inbox',
    spec: 'p',
    display: 'P',
    wired: true,
    surface: MANUAL
  }),
  // ── Row ───────────────────────────────────────────────────────────────
  {
    id: 'toggleBatchSelect',
    spec: 'x',
    display: 'X',
    scope: 'row',
    labelKey: 'shortcutHelp.binding.toggleBatchSelect',
    wired: true,
    surface: MANUAL
  },
  binding({
    id: 'batchExtendDown',
    scope: 'row',
    spec: 'shift+j',
    display: '⇧J',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'batchExtendUp',
    scope: 'row',
    spec: 'shift+k',
    display: '⇧K',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'batchExit',
    scope: 'row',
    spec: 'esc',
    display: 'Esc',
    wired: true,
    surface: MANUAL
  }),
  // 批量模式里有勾选时，S / U / E / ⇧E 作用于勾选的邮件（BatchActionBar 注册）。
  binding({
    id: 'batchToggleRead',
    scope: 'row',
    spec: 'u',
    display: 'U',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'batchToggleFlag',
    scope: 'row',
    spec: 's',
    display: 'S',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'batchMarkDone',
    scope: 'row',
    spec: 'e',
    display: 'E',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'batchArchive',
    scope: 'row',
    spec: 'shift+e',
    display: '⇧E',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'batchTogglePin',
    scope: 'row',
    spec: 'p',
    display: 'P',
    wired: true,
    surface: MANUAL
  }),
  // ── 图片预览（全屏看图）───────────────────────────────────────────────
  // 预览层在捕获阶段按键位表匹配按键并拦住，R 不会落到收件箱的「回复」上。
  binding({
    id: 'viewerZoomIn',
    scope: 'viewer',
    spec: '+ =',
    display: '+',
    wired: true,
    surface: exempt('navigation')
  }),
  binding({
    id: 'viewerZoomOut',
    scope: 'viewer',
    spec: '- _',
    display: '-',
    wired: true,
    surface: exempt('navigation')
  }),
  binding({
    id: 'viewerReset',
    scope: 'viewer',
    spec: '0',
    display: '0',
    wired: true,
    surface: exempt('navigation')
  }),
  binding({
    id: 'viewerRotate',
    scope: 'viewer',
    spec: 'r',
    display: 'R',
    wired: true,
    surface: exempt('navigation')
  }),
  binding({
    id: 'viewerClose',
    scope: 'viewer',
    spec: 'esc',
    display: 'Esc',
    wired: true,
    surface: exempt('dismiss')
  }),
  // ── Compose ───────────────────────────────────────────────────────────
  binding({
    id: 'composeSend',
    scope: 'compose',
    spec: 'cmd+enter',
    display: '⌘↩',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'composeSaveDraft',
    scope: 'compose',
    spec: 'cmd+s',
    display: '⌘S',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'composeClose',
    scope: 'compose',
    spec: 'esc',
    display: 'Esc',
    wired: true,
    surface: exempt('dismiss')
  }),
  binding({
    id: 'composeAttach',
    scope: 'compose',
    spec: 'shift+cmd+a',
    display: '⇧⌘A',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'composeShowCc',
    scope: 'compose',
    spec: 'shift+cmd+c',
    display: '⇧⌘C',
    wired: true,
    surface: MANUAL
  }),
  // ⇧⌘B 是编辑器的引用块。
  binding({
    id: 'composeShowBcc',
    scope: 'compose',
    spec: 'alt+cmd+b',
    display: '⌥⌘B',
    wired: true,
    surface: MANUAL
  }),
  // 下面这些由编辑器（TipTap）自己处理，这里只登记，好在提示和 ? 帮助里显示。
  binding({
    id: 'composeBold',
    scope: 'compose',
    spec: 'cmd+b',
    display: '⌘B',
    wired: true,
    surface: exempt('editor')
  }),
  binding({
    id: 'composeItalic',
    scope: 'compose',
    spec: 'cmd+i',
    display: '⌘I',
    wired: true,
    surface: exempt('editor')
  }),
  binding({
    id: 'composeUnderline',
    scope: 'compose',
    spec: 'cmd+u',
    display: '⌘U',
    wired: true,
    surface: exempt('editor')
  }),
  binding({
    id: 'composeStrike',
    scope: 'compose',
    spec: 'shift+cmd+s',
    display: '⇧⌘S',
    wired: true,
    surface: exempt('editor')
  }),
  binding({
    id: 'composeBulletList',
    scope: 'compose',
    spec: 'shift+cmd+8',
    display: '⇧⌘8',
    wired: true,
    surface: exempt('editor')
  }),
  binding({
    id: 'composeOrderedList',
    scope: 'compose',
    spec: 'shift+cmd+7',
    display: '⇧⌘7',
    wired: true,
    surface: exempt('editor')
  }),
  binding({
    id: 'composeBlockquote',
    scope: 'compose',
    spec: 'shift+cmd+b',
    display: '⇧⌘B',
    wired: true,
    surface: exempt('editor')
  }),
  binding({
    id: 'composeCodeBlock',
    scope: 'compose',
    spec: 'alt+cmd+c',
    display: '⌥⌘C',
    wired: true,
    surface: exempt('editor')
  }),
  binding({
    id: 'composeInlineCode',
    scope: 'compose',
    spec: 'cmd+e',
    display: '⌘E',
    wired: true,
    surface: exempt('editor')
  }),
  // ── Chat ──────────────────────────────────────────────────────────────
  {
    // S3 W2 — legacy 侧边面板的 ⌘L toggle 随 legacy runtime 退役；真实绑定
    // 是 ⌘J (GlobalShortcuts useShortcut('cmd+j', toggleModal) → chat dock)。
    // 0821 owner dogfood：⌘J 由「只开」改为**开关**，文案随之改成「开关侧边 AI 对话」。
    // id 保持 openAiPanel（外部引用 / 测试的稳定标识），改的是行为与 label。
    // 归 global：任意页面都能按，不以对话在屏为前提。
    id: 'openAiPanel',
    spec: 'cmd+j',
    display: '⌘J',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.openAiPanel',
    wired: true,
    surface: AUTO
  },
  {
    // 按键由 Lexical 输入框自己处理，AgentComposer 只登记；⌘↩ 同样发送。换行和停止也是如此。
    id: 'sendChat',
    spec: 'enter',
    display: '↩',
    scope: 'chat',
    labelKey: 'shortcutHelp.binding.sendChat',
    wired: true,
    surface: exempt('submit')
  },
  binding({
    id: 'chatNewline',
    scope: 'chat',
    spec: 'shift+enter',
    display: '⇧↩',
    wired: true,
    surface: keysOnly('editor')
  }),
  binding({
    id: 'chatStop',
    scope: 'chat',
    spec: 'esc',
    display: 'Esc',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'inspectorToggle',
    scope: 'chat',
    spec: 'cmd+.',
    display: '⌘.',
    wired: true,
    surface: MANUAL
  }),
  // Dock and popout chat only; ⌘N (new email) and ⌘T (new tab) are taken globally, and the dock
  // floats over the inbox, whose ⇧⌘O is the unread filter.
  binding({
    id: 'chatNew',
    scope: 'chat',
    spec: 'alt+cmd+n',
    display: '⌥⌘N',
    // Web: ⌥N is already new email there; keep clear of browser ⌘ chords.
    web: { spec: 'alt+shift+n', display: '⇧⌥N' },
    wired: true,
    surface: AUTO
  }),
  // Email conversations only, and only where a second window exists (desktop app).
  binding({
    id: 'chatPopout',
    scope: 'chat',
    spec: 'alt+shift+w',
    display: '⇧⌥W',
    requires: 'secondWindow',
    wired: true,
    surface: MANUAL
  }),
  // /sessions 的对话顶栏：焦点在这个对话里（不在输入框）时，作用于当前打开的对话；键位与列表一致。
  binding({
    id: 'chatRename',
    scope: 'chat',
    spec: 'f2',
    display: 'F2',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'chatDelete',
    scope: 'chat',
    spec: 'backspace delete',
    display: '⌫',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'chatArchive',
    scope: 'chat',
    spec: 'e',
    display: 'E',
    wired: true,
    surface: MANUAL
  }),
  binding({ id: 'chatPin', scope: 'chat', spec: 'p', display: 'P', wired: true, surface: MANUAL }),
  // ── Approval card ─────────────────────────────────────────────────────
  // Own scope because ↩ means "approve" on a focused card and "send" in the composer.
  binding({
    id: 'approvalApprove',
    scope: 'approval',
    spec: 'enter',
    display: '↩',
    wired: true,
    surface: exempt('submit')
  }),
  binding({
    id: 'approvalReject',
    scope: 'approval',
    spec: 'cmd+backspace',
    display: '⌘⌫',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'approvalPrev',
    scope: 'approval',
    spec: 'left',
    display: '←',
    wired: true,
    surface: exempt('navigation')
  }),
  binding({
    id: 'approvalNext',
    scope: 'approval',
    spec: 'right',
    display: '→',
    wired: true,
    surface: exempt('navigation')
  }),
  // ── AI conversation list / group chat list ────────────────────────────
  binding({
    id: 'sessionsNavDown',
    scope: 'sessions',
    spec: 'j down',
    display: 'J / ↓',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'sessionsNavUp',
    scope: 'sessions',
    spec: 'k up',
    display: 'K / ↑',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'sessionsRename',
    scope: 'sessions',
    spec: 'f2',
    display: 'F2',
    wired: true,
    surface: twin('chatRename')
  }),
  binding({
    id: 'sessionsDelete',
    scope: 'sessions',
    spec: 'cmd+backspace backspace delete',
    display: '⌘⌫',
    wired: true,
    surface: twin('chatDelete')
  }),
  binding({
    id: 'sessionsArchive',
    scope: 'sessions',
    spec: 'e',
    display: 'E',
    wired: true,
    surface: twin('chatArchive')
  }),
  binding({
    id: 'sessionsPin',
    scope: 'sessions',
    spec: 'p',
    display: 'P',
    wired: true,
    surface: twin('chatPin')
  }),
  binding({
    id: 'sessionsSearch',
    scope: 'sessions',
    spec: '/',
    display: '/',
    wired: true,
    surface: exempt('focus-search')
  }),
  binding({
    id: 'groupsNavDown',
    scope: 'groups',
    spec: 'j down',
    display: 'J / ↓',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'groupsNavUp',
    scope: 'groups',
    spec: 'k up',
    display: 'K / ↑',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'groupsRename',
    scope: 'groups',
    spec: 'f2',
    display: 'F2',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'groupsDelete',
    scope: 'groups',
    spec: 'cmd+backspace backspace delete',
    display: '⌘⌫',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'groupsSearch',
    scope: 'groups',
    spec: '/',
    display: '/',
    wired: true,
    surface: exempt('focus-search')
  }),
  // 群聊里成员在回复时停止本轮；@ 弹层开着时 Esc 归弹层。
  binding({
    id: 'groupStop',
    scope: 'groups',
    spec: 'esc',
    display: 'Esc',
    wired: true,
    surface: MANUAL
  }),
  // ── Sprint 11 V1.4 — locale toggle ─────────────────────────────────
  // （同批的 `toggleNav`(⌥B) 已在 08-27 二级栏定宽时退役；09-01 侧栏批折叠回来后
  //   换了绑定，见上面的 navToggle `[` / navExpandFocus `]`，⌥B 不再复活。）
  {
    id: 'toggleLocale',
    spec: 'alt+g',
    display: '⌥G',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.toggleLocale',
    wired: true,
    surface: MANUAL
  },
  // ── 导航壳（09-01 侧栏批）——注册在 GlobalShortcuts ─────────────────────
  {
    // 折叠 / 展开当前域的二级栏；抽屉态（远程 web <768）`[` `]` 都作用于抽屉开合。
    id: 'navToggle',
    spec: '[',
    display: '[',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.navToggle',
    wired: true,
    surface: MANUAL
  },
  {
    // 展开并把焦点移到二级栏首个可聚焦项（三条恢复入口之一）。
    id: 'navExpandFocus',
    spec: ']',
    display: ']',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.navExpandFocus',
    wired: true,
    surface: keysOnly('navigation')
  },
  binding({
    id: 'navBack',
    scope: 'global',
    spec: 'cmd+[',
    display: '⌘[',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'navForward',
    scope: 'global',
    spec: 'cmd+]',
    display: '⌘]',
    wired: true,
    surface: MANUAL
  }),
  // ── Calendar (阶段2·2.7, ux-benchmark §五-5 统一登记) ─────────────────
  // Sequence specs use `>` notation ("g>d"): `useCalendarShortcuts` matches
  // them itself, the shared bus only knows single keys.
  {
    id: 'calViewDay',
    spec: 'g>d',
    display: 'G D',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calViewDay',
    wired: true,
    surface: MANUAL
  },
  {
    id: 'calViewWeek',
    spec: 'g>w',
    display: 'G W',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calViewWeek',
    wired: true,
    surface: MANUAL
  },
  {
    id: 'calViewMonth',
    spec: 'g>m',
    display: 'G M',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calViewMonth',
    wired: true,
    surface: MANUAL
  },
  {
    id: 'calViewAgenda',
    spec: 'g>a',
    display: 'G A',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calViewAgenda',
    wired: true,
    surface: MANUAL
  },
  {
    id: 'calViewRecurring',
    spec: 'g>r',
    display: 'G R',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calViewRecurring',
    wired: true,
    surface: MANUAL
  },
  {
    id: 'calPrevNext',
    spec: 'left right',
    display: '← →',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calPrevNext',
    wired: true,
    surface: MANUAL
  },
  {
    id: 'calToday',
    spec: 't',
    display: 'T',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calToday',
    wired: true,
    surface: MANUAL
  },
  {
    id: 'calSync',
    spec: 'cmd+r',
    display: '⌘R',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calSync',
    wired: true,
    surface: MANUAL
  },
  {
    id: 'calNewEvent',
    spec: 'n',
    display: 'N',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calNewEvent',
    wired: true,
    surface: MANUAL
  },
  {
    id: 'calNextEvent',
    spec: 'j',
    display: 'J',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calNextEvent',
    wired: true,
    surface: keysOnly('navigation')
  },
  {
    id: 'calPrevEvent',
    spec: 'k',
    display: 'K',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calPrevEvent',
    wired: true,
    surface: keysOnly('navigation')
  },
  {
    id: 'calOpenSelected',
    spec: 'enter',
    display: '↩',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calOpenSelected',
    wired: true,
    surface: keysOnly('navigation')
  },
  {
    id: 'calClose',
    spec: 'esc',
    display: 'Esc',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calClose',
    wired: true,
    surface: exempt('dismiss')
  },
  // 编辑是 ⌘E；详情开着时 ↩（calOpenSelected）也是编辑。单按 E 在全应用表示「处理完」。
  binding({
    id: 'calEditEvent',
    scope: 'calendar',
    spec: 'cmd+e',
    display: '⌘E',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'calDeleteEvent',
    scope: 'calendar',
    spec: 'backspace delete',
    display: '⌫',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'calSubmitEvent',
    scope: 'calendar',
    spec: 'cmd+enter',
    display: '⌘↩',
    wired: true,
    surface: exempt('submit')
  }),
  // 选中的日程挪 15 分钟 / 挪一天，与拖动改期同一条可撤销的路。
  binding({
    id: 'calNudgeTime',
    scope: 'calendar',
    spec: 'alt+up alt+down',
    display: '⌥↑ ⌥↓',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'calNudgeDay',
    scope: 'calendar',
    spec: 'alt+left alt+right',
    display: '⌥← ⌥→',
    wired: true,
    surface: MANUAL
  }),
  // RSVP keys avoid T and the letters after G (D W M A R): a slow "G A" must not
  // turn into "accept".
  binding({
    id: 'calAccept',
    scope: 'calendar',
    spec: 'y',
    display: 'Y',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'calTentative',
    scope: 'calendar',
    spec: 'u',
    display: 'U',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'calDecline',
    scope: 'calendar',
    spec: 'x',
    display: 'X',
    wired: true,
    surface: MANUAL
  }),

  // ── Contacts（通讯录 WP2）— registration lives in useContactKeyboardNav ──
  {
    id: 'contactsNavDown',
    spec: 'j down',
    display: 'J / ↓',
    scope: 'contacts',
    labelKey: 'shortcutHelp.binding.contactsNavDown',
    wired: true,
    surface: keysOnly('navigation')
  },
  {
    id: 'contactsNavUp',
    spec: 'k up',
    display: 'K / ↑',
    scope: 'contacts',
    labelKey: 'shortcutHelp.binding.contactsNavUp',
    wired: true,
    surface: keysOnly('navigation')
  },
  binding({
    id: 'contactsSearch',
    scope: 'contacts',
    spec: '/',
    display: '/',
    wired: true,
    surface: exempt('focus-search')
  }),
  binding({
    id: 'contactsCompose',
    scope: 'contacts',
    spec: 'c',
    display: 'C',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'contactsHide',
    scope: 'contacts',
    spec: 'h',
    display: 'H',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'contactsMerge',
    scope: 'contacts',
    spec: 'm',
    display: 'M',
    wired: true,
    surface: MANUAL
  }),
  // ── Today ─────────────────────────────────────────────────────────────
  binding({
    id: 'todaySection',
    scope: 'today',
    spec: '1 2 3 4 5',
    display: '1-5',
    wired: true,
    surface: keysOnly('positional')
  }),
  binding({
    id: 'todayNavDown',
    scope: 'today',
    spec: 'j down',
    display: 'J / ↓',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'todayNavUp',
    scope: 'today',
    spec: 'k up',
    display: 'K / ↑',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'todayOpen',
    scope: 'today',
    spec: 'enter',
    display: '↩',
    wired: true,
    // 回车由拿着焦点的行按钮自己响应，没有哪个按钮可以标这个键。
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'todayResolve',
    scope: 'today',
    spec: 'e',
    display: 'E',
    wired: true,
    surface: MANUAL
  }),
  // ── Decisions ─────────────────────────────────────────────────────────
  // 决策牌堆：同屏只有认领了键盘的那一副响应，且焦点要在牌堆的区域里（useKeymapShortcut 的 root）。
  // 「今天」页上和 today 作用域的 1-5、J、K、Enter、E 重叠：牌堆比页面晚注册、先被问到，有卡且焦点在
  // 牌堆里（或不在任何元素上）时归牌堆；牌堆空着或焦点在页面别处时，这些键归「今天」。
  binding({
    id: 'decisionsNext',
    scope: 'decisions',
    spec: 'j',
    display: 'J',
    wired: true,
    surface: exempt('navigation')
  }),
  binding({
    id: 'decisionsPrev',
    scope: 'decisions',
    spec: 'k',
    display: 'K',
    wired: true,
    surface: exempt('navigation')
  }),
  binding({
    id: 'decisionsPick',
    scope: 'decisions',
    spec: '1 2 3 4 5 6 7 8 9',
    display: '1-9',
    wired: true,
    surface: keysOnly('positional')
  }),
  binding({
    id: 'decisionsPrimary',
    scope: 'decisions',
    spec: 'enter',
    display: '↩',
    wired: true,
    surface: exempt('transient')
  }),
  binding({
    id: 'decisionsEdit',
    scope: 'decisions',
    spec: 'e',
    display: 'E',
    wired: true,
    surface: exempt('transient')
  }),
  binding({
    id: 'decisionsAside',
    scope: 'decisions',
    spec: 's',
    display: 'S',
    wired: true,
    surface: exempt('transient')
  }),
  binding({
    id: 'decisionsUndo',
    scope: 'decisions',
    spec: 'z',
    display: 'Z',
    wired: true,
    surface: exempt('transient')
  }),
  binding({
    id: 'decisionsEscape',
    scope: 'decisions',
    spec: 'escape',
    display: 'Esc',
    wired: true,
    surface: exempt('dismiss')
  }),
  // ── Tasks ─────────────────────────────────────────────────────────────
  // 焦点在决定区里时，同键（J、K、Z）归决定区。
  binding({
    id: 'tasksNext',
    scope: 'tasks',
    spec: 'j down',
    display: 'J / ↓',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'tasksPrev',
    scope: 'tasks',
    spec: 'k up',
    display: 'K / ↑',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'tasksOpen',
    scope: 'tasks',
    spec: 'enter',
    display: '↩',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'tasksAdd',
    scope: 'tasks',
    spec: 'a',
    display: 'A',
    wired: true,
    surface: { palette: 'manual', visible: 'keyboardOnly' }
  }),
  binding({
    id: 'tasksUndo',
    scope: 'tasks',
    spec: 'z',
    display: 'Z',
    wired: true,
    surface: keysOnly('transient')
  }),
  // ── Matters ───────────────────────────────────────────────────────────
  // N = "new" as on the calendar, so logging progress takes P.
  binding({
    id: 'mattersNavDown',
    scope: 'matters',
    spec: 'j',
    display: 'J',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'mattersNavUp',
    scope: 'matters',
    spec: 'k',
    display: 'K',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'mattersNew',
    scope: 'matters',
    spec: 'n',
    display: 'N',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'mattersSearch',
    scope: 'matters',
    spec: '/',
    display: '/',
    wired: true,
    surface: exempt('focus-search')
  }),
  binding({
    id: 'mattersStatus',
    scope: 'matters',
    spec: 's',
    display: 'S',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'mattersProgress',
    scope: 'matters',
    spec: 'p',
    display: 'P',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'mattersAddItem',
    scope: 'matters',
    spec: 'a',
    display: 'A',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'mattersReview',
    scope: 'matters',
    spec: 'r',
    display: 'R',
    wired: true,
    surface: { palette: 'manual', visible: 'keyboardOnly' }
  }),
  binding({
    id: 'mattersArchive',
    scope: 'matters',
    spec: 'shift+e',
    display: '⇧E',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'mattersTrash',
    scope: 'matters',
    spec: 'cmd+backspace',
    display: '⌘⌫',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'mattersSubmit',
    scope: 'matters',
    spec: 'cmd+enter',
    display: '⌘↩',
    wired: true,
    surface: exempt('submit')
  }),
  // ── Library ───────────────────────────────────────────────────────────
  binding({
    id: 'librarySearch',
    scope: 'library',
    spec: '/',
    display: '/',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'libraryEdit',
    scope: 'library',
    spec: 'enter',
    display: '↩',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'librarySave',
    scope: 'library',
    spec: 'cmd+s',
    display: '⌘S',
    wired: true,
    surface: exempt('submit')
  }),
  binding({
    id: 'libraryBack',
    scope: 'library',
    spec: 'esc',
    display: 'Esc',
    wired: true,
    surface: exempt('dismiss')
  }),
  binding({
    id: 'libraryNew',
    scope: 'library',
    spec: 'n',
    display: 'N',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'libraryRename',
    scope: 'library',
    spec: 'f2',
    display: 'F2',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'libraryTrash',
    scope: 'library',
    // 聚焦的文件行上裸 Delete 也算（与标签条的 ⌫ 关闭一致）。
    spec: 'cmd+backspace delete',
    display: '⌘⌫',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'libraryHistory',
    scope: 'library',
    spec: 'h',
    display: 'H',
    wired: true,
    surface: MANUAL
  }),
  // ── 资料库多选（FolderView 注册；Esc 与预览面的 libraryBack 分属两个作用域，不会同时在场）──
  binding({
    id: 'librarySelectToggle',
    scope: 'librarySelection',
    spec: 'space',
    display: 'Space',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'librarySelectAll',
    scope: 'librarySelection',
    spec: 'cmd+a',
    display: '⌘A',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'librarySelectClear',
    scope: 'librarySelection',
    spec: 'esc',
    display: 'Esc',
    wired: true,
    surface: MANUAL
  }),
  // ── Reports ───────────────────────────────────────────────────────────
  binding({
    id: 'reportsNavDown',
    scope: 'reports',
    spec: 'j down',
    display: 'J / ↓',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'reportsNavUp',
    scope: 'reports',
    spec: 'k up',
    display: 'K / ↑',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'reportsDelete',
    scope: 'reports',
    spec: 'backspace delete',
    display: '⌫',
    wired: true,
    surface: MANUAL
  }),
  binding({
    id: 'reportsRegenerate',
    scope: 'reports',
    spec: 'r',
    display: 'R',
    wired: true,
    surface: MANUAL
  }),
  // ── Team ──────────────────────────────────────────────────────────────
  binding({
    id: 'agentsNavDown',
    scope: 'agents',
    spec: 'j down',
    display: 'J / ↓',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'agentsNavUp',
    scope: 'agents',
    spec: 'k up',
    display: 'K / ↑',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'agentsRecordDown',
    scope: 'agents',
    spec: 'shift+j',
    display: '⇧J',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'agentsRecordUp',
    scope: 'agents',
    spec: 'shift+k',
    display: '⇧K',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'agentsSave',
    scope: 'agents',
    spec: 'cmd+s',
    display: '⌘S',
    wired: true,
    surface: exempt('submit')
  }),
  // ── Settings ──────────────────────────────────────────────────────────
  binding({
    id: 'settingsSearch',
    scope: 'settings',
    spec: 'cmd+f',
    display: '⌘F',
    wired: true,
    surface: exempt('focus-search')
  }),
  binding({
    id: 'settingsSave',
    scope: 'settings',
    spec: 'cmd+s',
    display: '⌘S',
    wired: true,
    surface: exempt('submit')
  }),
  binding({
    id: 'fieldSubmit',
    scope: 'settings',
    spec: 'cmd+enter',
    display: '⌘↩',
    wired: true,
    surface: exempt('submit')
  }),
  // ── Notification popover ──────────────────────────────────────────────
  binding({
    id: 'notificationsDown',
    scope: 'notifications',
    spec: 'down',
    display: '↓',
    wired: true,
    surface: keysOnly('navigation')
  }),
  binding({
    id: 'notificationsUp',
    scope: 'notifications',
    spec: 'up',
    display: '↑',
    wired: true,
    surface: keysOnly('navigation')
  })
] as const satisfies ReadonlyArray<ShortcutDef>

/**
 * 某个构建实际生效的键位表：web 版有 `web` 的条目换成它，标了 'unavailable' 的不接线；依赖的平台能力
 * （`requires`）当前没有时也不接线。不接线的条目不绑键，提示、菜单、帮助和 ⌘K 的键位标注都不出现。
 */
export function shortcutsFor(
  web: boolean,
  has: (cap: CapId) => boolean = (cap) => caps[cap]
): ReadonlyArray<ShortcutDef> {
  return CATALOG.map((def: ShortcutDef) => {
    const swapped =
      web && typeof def.web === 'object'
        ? { ...def, spec: def.web.spec, display: def.web.display }
        : def
    const unavailable =
      (web && def.web === 'unavailable') || (def.requires !== undefined && !has(def.requires))
    return unavailable && swapped.wired ? { ...swapped, wired: false } : swapped
  })
}

export const SHORTCUTS: ReadonlyArray<ShortcutDef> = shortcutsFor(isWebBuild())

/** Every id in the catalog, so a typo in `useKeymapShortcut('…')` fails typecheck. */
export type ShortcutId = (typeof CATALOG)[number]['id']

/** Lookup by id — handy for tests / future "rebind" UI. */
export function getShortcutById(id: string): ShortcutDef | undefined {
  return SHORTCUTS.find((s) => s.id === id)
}

/** Group helper for the help modal — preserves catalog ordering inside
 *  each scope. */
export function groupByScope(): Record<ShortcutScope, ShortcutDef[]> {
  const out: Record<ShortcutScope, ShortcutDef[]> = {
    global: [],
    palette: [],
    tabs: [],
    inbox: [],
    row: [],
    viewer: [],
    chat: [],
    calendar: [],
    contacts: [],
    compose: [],
    approval: [],
    sessions: [],
    groups: [],
    today: [],
    decisions: [],
    tasks: [],
    matters: [],
    library: [],
    librarySelection: [],
    reports: [],
    agents: [],
    settings: [],
    notifications: []
  }
  for (const s of SHORTCUTS) out[s.scope].push(s)
  return out
}

/** Section ordering used by the help modal. */
export const SCOPE_ORDER: ReadonlyArray<ShortcutScope> = [
  'global',
  'palette',
  'tabs',
  'inbox',
  'row',
  'viewer',
  'compose',
  'today',
  'decisions',
  'tasks',
  'matters',
  'calendar',
  'contacts',
  'chat',
  'approval',
  'sessions',
  'groups',
  'library',
  'librarySelection',
  'reports',
  'agents',
  'settings',
  'notifications'
]
