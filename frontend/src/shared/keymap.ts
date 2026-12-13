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
// keymap.test.ts checks that `wired` matches the registration sites and that no
// two entries of one scope claim the same key.

import { isWebBuild } from '@shared/lib/buildTarget'

export type ShortcutScope =
  /** Always active (navigation, command palette, help). */
  | 'global'
  /** Active when the inbox is mounted (J/K row navigation, R reply, etc). */
  | 'inbox'
  /** Active when an AI conversation is on screen (composer + workspace pane). */
  | 'chat'
  /** Batch selection of email rows (X toggle select). */
  | 'row'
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
  /** Active when the matters page is mounted. */
  | 'matters'
  /** Active when the library page is mounted. */
  | 'library'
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
  /** 远程 web 版改用的键位。浏览器先拦 ⌘W / ⌘T / ⌘N，网页收不到，只能换键。 */
  web?: { readonly spec: string; readonly display: string }
}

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
    wired: true
  },
  {
    id: 'settings',
    spec: 'cmd+,',
    display: '⌘,',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.settings',
    wired: true
  },
  {
    id: 'shortcutHelp',
    spec: '?',
    display: '?',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.shortcutHelp',
    wired: true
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
    wired: true
  },
  {
    // ⌘O — 进 AI Chat 域（/sessions）**并开一个新会话标签**（09-02 对话域拆分：`chats`
    // 升对象域后，一个会话就是一个对象标签，连按三次 = 三个「新对话」标签；08-27 那版
    // 「不开对象标签、只在页内新建会话」的语义随之作废）。目标 entry 在 registry
    // （`shortcutId` 引用本条），开标签由 GlobalShortcuts 直接调 openTab。
    id: 'generalAgent',
    spec: 'cmd+o',
    display: '⌘O',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.generalAgent',
    wired: true
  },
  {
    // ⌘G — 去群聊域（/groups）。只导航不建群（建群是一次有成员选择的动作，不该被快捷键
    // 直接触发）。⌘⇧O / ⌥⌘O / ⌘⇧A 已被邮件列表三个筛选占用，故用 ⌘G。
    id: 'groups',
    spec: 'cmd+g',
    display: '⌘G',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.groups',
    wired: true
  },
  // ── 标签工作区（08-27 P2）— 注册在 GlobalShortcuts ──────────────────
  {
    // ⌘T — 打开「新标签页」（kind='search' 搜索单例，/search 路由）。已开着则只激活
    // （store 去重语义）。标签条行尾的「+」钮是同一个动作的鼠标入口。
    id: 'tabNew',
    spec: 'cmd+t',
    display: '⌘T',
    web: { spec: 'alt+t', display: '⌥T' },
    scope: 'global',
    labelKey: 'shortcutHelp.binding.tabNew',
    wired: true
  },
  {
    // 🔴 主标签激活时 ⌘W **消费掉但不做事**：macOS windowMenu 的 close role 也绑
    // ⌘W，不消费就变成「按一下关掉整个窗口」。同一条 preventDefault 覆盖菜单
    // 加速键的先例见 useCalendarShortcuts 的 ⌘R（viewMenu reload role）。
    id: 'tabClose',
    spec: 'cmd+w',
    display: '⌘W',
    web: { spec: 'alt+w', display: '⌥W' },
    scope: 'global',
    labelKey: 'shortcutHelp.binding.tabClose',
    wired: true
  },
  {
    id: 'tabReopen',
    spec: 'shift+cmd+t',
    display: '⇧⌘T',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.tabReopen',
    wired: true
  },
  {
    // 一行两个 spec：⌃⇥ 往后 / ⌃⇧⇥ 往前。循环序 = 主标签 → 对象标签数组序 → 回主标签。
    id: 'tabCycle',
    spec: 'ctrl+tab ctrl+shift+tab',
    display: '⌃⇥ / ⌃⇧⇥',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.tabCycle',
    wired: true
  },
  {
    // 位置直达：⌘1 = 主标签，⌘2-9 = 对象标签按标签条顺序的第 1-8 个。
    id: 'tabJump',
    spec: 'cmd+1 cmd+2 cmd+3 cmd+4 cmd+5 cmd+6 cmd+7 cmd+8 cmd+9',
    display: '⌘1-9',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.tabJump',
    wired: true
  },
  {
    // 撤销最新一条还在屏幕上的撤销提示。注册在 ToastContainer（每个窗口都挂），只在有撤销
    // 提示时才注册；焦点在输入框里时让给输入框自己的文字撤销。
    id: 'undoLast',
    spec: 'cmd+z',
    display: '⌘Z',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.undoLast',
    wired: true
  },
  binding({
    id: 'notifications',
    scope: 'global',
    spec: 'shift+cmd+n',
    display: '⇧⌘N',
    wired: true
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
    wired: true
  },
  {
    id: 'prevEmail',
    spec: 'k',
    display: 'K',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.prevEmail',
    wired: true
  },
  {
    id: 'reply',
    spec: 'r',
    display: 'R',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.reply',
    wired: true
  },
  binding({ id: 'replyAll', scope: 'inbox', spec: 'shift+r', display: '⇧R', wired: true }),
  {
    id: 'forward',
    spec: 'f',
    display: 'F',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.forward',
    wired: true
  },
  {
    id: 'toggleRead',
    spec: 'u',
    display: 'U',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.toggleRead',
    wired: true
  },
  {
    id: 'toggleFlag',
    spec: 's',
    display: 'S',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.toggleFlag',
    wired: true
  },
  {
    // Sets the processing status to done; the mail stays in its mailbox.
    id: 'markDone',
    spec: 'e',
    display: 'E',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.markDone',
    wired: true
  },
  binding({ id: 'archiveEmail', scope: 'inbox', spec: 'shift+e', display: '⇧E', wired: true }),
  {
    id: 'delete',
    spec: 'cmd+backspace',
    display: '⌘⌫',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.delete',
    wired: false
  },
  {
    id: 'translate',
    spec: 'alt+t',
    display: '⌥T',
    // web 版 ⌥T 让给新标签。
    web: { spec: 'alt+shift+t', display: '⇧⌥T' },
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.translate',
    wired: true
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
    wired: true
  },
  {
    id: 'filterFlagged',
    spec: 'alt+cmd+o',
    display: '⌥⌘O',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.filterFlagged',
    wired: true
  },
  {
    id: 'filterHasAttach',
    spec: 'shift+cmd+a',
    display: '⇧⌘A',
    scope: 'inbox',
    labelKey: 'shortcutHelp.binding.filterHasAttach',
    wired: true
  },
  // ── Row ───────────────────────────────────────────────────────────────
  {
    id: 'toggleBatchSelect',
    spec: 'x',
    display: 'X',
    scope: 'row',
    labelKey: 'shortcutHelp.binding.toggleBatchSelect',
    wired: true
  },
  binding({ id: 'batchExtendDown', scope: 'row', spec: 'shift+j', display: '⇧J', wired: true }),
  binding({ id: 'batchExtendUp', scope: 'row', spec: 'shift+k', display: '⇧K', wired: true }),
  binding({ id: 'batchExit', scope: 'row', spec: 'esc', display: 'Esc', wired: true }),
  // 批量模式里有勾选时，S / U / E / ⇧E 作用于勾选的邮件（BatchActionBar 注册）。
  binding({ id: 'batchToggleRead', scope: 'row', spec: 'u', display: 'U', wired: true }),
  binding({ id: 'batchToggleFlag', scope: 'row', spec: 's', display: 'S', wired: true }),
  binding({ id: 'batchMarkDone', scope: 'row', spec: 'e', display: 'E', wired: true }),
  binding({ id: 'batchArchive', scope: 'row', spec: 'shift+e', display: '⇧E', wired: true }),
  // ── Compose ───────────────────────────────────────────────────────────
  binding({ id: 'composeSend', scope: 'compose', spec: 'cmd+enter', display: '⌘↩', wired: true }),
  binding({ id: 'composeSaveDraft', scope: 'compose', spec: 'cmd+s', display: '⌘S', wired: true }),
  binding({ id: 'composeClose', scope: 'compose', spec: 'esc', display: 'Esc', wired: true }),
  binding({
    id: 'composeAttach',
    scope: 'compose',
    spec: 'shift+cmd+a',
    display: '⇧⌘A',
    wired: true
  }),
  binding({
    id: 'composeShowCc',
    scope: 'compose',
    spec: 'shift+cmd+c',
    display: '⇧⌘C',
    wired: true
  }),
  // ⇧⌘B 是编辑器的引用块。
  binding({
    id: 'composeShowBcc',
    scope: 'compose',
    spec: 'alt+cmd+b',
    display: '⌥⌘B',
    wired: true
  }),
  // 下面这些由编辑器（TipTap）自己处理，这里只登记，好在提示和 ? 帮助里显示。
  binding({ id: 'composeBold', scope: 'compose', spec: 'cmd+b', display: '⌘B', wired: true }),
  binding({ id: 'composeItalic', scope: 'compose', spec: 'cmd+i', display: '⌘I', wired: true }),
  binding({ id: 'composeUnderline', scope: 'compose', spec: 'cmd+u', display: '⌘U', wired: true }),
  binding({
    id: 'composeStrike',
    scope: 'compose',
    spec: 'shift+cmd+s',
    display: '⇧⌘S',
    wired: true
  }),
  binding({
    id: 'composeBulletList',
    scope: 'compose',
    spec: 'shift+cmd+8',
    display: '⇧⌘8',
    wired: true
  }),
  binding({
    id: 'composeOrderedList',
    scope: 'compose',
    spec: 'shift+cmd+7',
    display: '⇧⌘7',
    wired: true
  }),
  binding({
    id: 'composeBlockquote',
    scope: 'compose',
    spec: 'shift+cmd+b',
    display: '⇧⌘B',
    wired: true
  }),
  binding({
    id: 'composeCodeBlock',
    scope: 'compose',
    spec: 'alt+cmd+c',
    display: '⌥⌘C',
    wired: true
  }),
  binding({ id: 'composeInlineCode', scope: 'compose', spec: 'cmd+e', display: '⌘E', wired: true }),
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
    wired: true
  },
  {
    // 按键由 Lexical 输入框自己处理，AgentComposer 只登记；⌘↩ 同样发送。换行和停止也是如此。
    id: 'sendChat',
    spec: 'enter',
    display: '↩',
    scope: 'chat',
    labelKey: 'shortcutHelp.binding.sendChat',
    wired: true
  },
  binding({ id: 'chatNewline', scope: 'chat', spec: 'shift+enter', display: '⇧↩', wired: true }),
  binding({ id: 'chatStop', scope: 'chat', spec: 'esc', display: 'Esc', wired: true }),
  binding({ id: 'inspectorToggle', scope: 'chat', spec: 'cmd+.', display: '⌘.', wired: true }),
  // Dock and popout chat only; ⌘N (new email) and ⌘T (new tab) are taken globally, and the dock
  // floats over the inbox, whose ⇧⌘O is the unread filter.
  binding({
    id: 'chatNew',
    scope: 'chat',
    spec: 'alt+cmd+n',
    display: '⌥⌘N',
    // Web: ⌥N is already new email there; keep clear of browser ⌘ chords.
    web: { spec: 'alt+shift+n', display: '⇧⌥N' },
    wired: true
  }),
  // Email conversations only, and only where a second window exists (desktop app).
  binding({
    id: 'chatPopout',
    scope: 'chat',
    spec: 'alt+shift+w',
    display: '⇧⌥W',
    wired: true
  }),
  // /sessions 的对话顶栏：焦点在这个对话里（不在输入框）时，作用于当前打开的对话；键位与列表一致。
  binding({ id: 'chatRename', scope: 'chat', spec: 'f2', display: 'F2', wired: true }),
  binding({
    id: 'chatDelete',
    scope: 'chat',
    spec: 'backspace delete',
    display: '⌫',
    wired: true
  }),
  binding({ id: 'chatArchive', scope: 'chat', spec: 'e', display: 'E', wired: true }),
  binding({ id: 'chatPin', scope: 'chat', spec: 'p', display: 'P', wired: true }),
  // ── Approval card ─────────────────────────────────────────────────────
  // Own scope because ↩ means "approve" on a focused card and "send" in the composer.
  binding({ id: 'approvalApprove', scope: 'approval', spec: 'enter', display: '↩', wired: true }),
  binding({
    id: 'approvalReject',
    scope: 'approval',
    spec: 'cmd+backspace',
    display: '⌘⌫',
    wired: true
  }),
  binding({ id: 'approvalPrev', scope: 'approval', spec: 'left', display: '←', wired: true }),
  binding({ id: 'approvalNext', scope: 'approval', spec: 'right', display: '→', wired: true }),
  // ── AI conversation list / group chat list ────────────────────────────
  binding({
    id: 'sessionsNavDown',
    scope: 'sessions',
    spec: 'j down',
    display: 'J / ↓',
    wired: true
  }),
  binding({ id: 'sessionsNavUp', scope: 'sessions', spec: 'k up', display: 'K / ↑', wired: true }),
  binding({ id: 'sessionsRename', scope: 'sessions', spec: 'f2', display: 'F2', wired: true }),
  binding({
    id: 'sessionsDelete',
    scope: 'sessions',
    spec: 'backspace delete',
    display: '⌫',
    wired: true
  }),
  binding({ id: 'sessionsArchive', scope: 'sessions', spec: 'e', display: 'E', wired: true }),
  binding({ id: 'sessionsPin', scope: 'sessions', spec: 'p', display: 'P', wired: true }),
  binding({ id: 'sessionsSearch', scope: 'sessions', spec: '/', display: '/', wired: true }),
  binding({ id: 'groupsNavDown', scope: 'groups', spec: 'j down', display: 'J / ↓', wired: true }),
  binding({ id: 'groupsNavUp', scope: 'groups', spec: 'k up', display: 'K / ↑', wired: true }),
  binding({ id: 'groupsRename', scope: 'groups', spec: 'f2', display: 'F2', wired: true }),
  binding({
    id: 'groupsDelete',
    scope: 'groups',
    spec: 'backspace delete',
    display: '⌫',
    wired: true
  }),
  binding({ id: 'groupsSearch', scope: 'groups', spec: '/', display: '/', wired: true }),
  // 群聊里成员在回复时停止本轮；@ 弹层开着时 Esc 归弹层。
  binding({ id: 'groupStop', scope: 'groups', spec: 'esc', display: 'Esc', wired: true }),
  // ── Sprint 11 V1.4 — locale toggle ─────────────────────────────────
  // （同批的 `toggleNav`(⌥B) 已在 08-27 二级栏定宽时退役；09-01 侧栏批折叠回来后
  //   换了绑定，见上面的 navToggle `[` / navExpandFocus `]`，⌥B 不再复活。）
  {
    id: 'toggleLocale',
    spec: 'alt+g',
    display: '⌥G',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.toggleLocale',
    wired: true
  },
  // ── 导航壳（09-01 侧栏批）——注册在 GlobalShortcuts ─────────────────────
  {
    // 折叠 / 展开当前域的二级栏；抽屉态（远程 web <768）`[` `]` 都作用于抽屉开合。
    id: 'navToggle',
    spec: '[',
    display: '[',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.navToggle',
    wired: true
  },
  {
    // 展开并把焦点移到二级栏首个可聚焦项（三条恢复入口之一）。
    id: 'navExpandFocus',
    spec: ']',
    display: ']',
    scope: 'global',
    labelKey: 'shortcutHelp.binding.navExpandFocus',
    wired: true
  },
  // ── Calendar (阶段2·2.7, ux-benchmark §五-5 统一登记) ─────────────────
  // Sequence specs use `>` notation ("g>d"): `useCalendarShortcuts` matches
  // them itself, the shared bus only knows single keys.
  {
    id: 'calViewDay',
    spec: 'g>d',
    display: 'G D',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calViewDay',
    wired: true
  },
  {
    id: 'calViewWeek',
    spec: 'g>w',
    display: 'G W',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calViewWeek',
    wired: true
  },
  {
    id: 'calViewMonth',
    spec: 'g>m',
    display: 'G M',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calViewMonth',
    wired: true
  },
  {
    id: 'calViewAgenda',
    spec: 'g>a',
    display: 'G A',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calViewAgenda',
    wired: true
  },
  {
    id: 'calViewRecurring',
    spec: 'g>r',
    display: 'G R',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calViewRecurring',
    wired: true
  },
  {
    id: 'calPrevNext',
    spec: 'left right',
    display: '← →',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calPrevNext',
    wired: true
  },
  {
    id: 'calToday',
    spec: 't',
    display: 'T',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calToday',
    wired: true
  },
  {
    id: 'calSync',
    spec: 'cmd+r',
    display: '⌘R',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calSync',
    wired: true
  },
  {
    id: 'calNewEvent',
    spec: 'n',
    display: 'N',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calNewEvent',
    wired: true
  },
  {
    id: 'calNextEvent',
    spec: 'j',
    display: 'J',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calNextEvent',
    wired: true
  },
  {
    id: 'calPrevEvent',
    spec: 'k',
    display: 'K',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calPrevEvent',
    wired: true
  },
  {
    id: 'calOpenSelected',
    spec: 'enter',
    display: '↩',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calOpenSelected',
    wired: true
  },
  {
    id: 'calClose',
    spec: 'esc',
    display: 'Esc',
    scope: 'calendar',
    labelKey: 'shortcutHelp.binding.calClose',
    wired: true
  },
  // 编辑是 ⌘E；详情开着时 ↩（calOpenSelected）也是编辑。单按 E 在全应用表示「处理完」。
  binding({ id: 'calEditEvent', scope: 'calendar', spec: 'cmd+e', display: '⌘E', wired: true }),
  binding({
    id: 'calDeleteEvent',
    scope: 'calendar',
    spec: 'backspace delete',
    display: '⌫',
    wired: true
  }),
  binding({
    id: 'calSubmitEvent',
    scope: 'calendar',
    spec: 'cmd+enter',
    display: '⌘↩',
    wired: true
  }),
  // 选中的日程挪 15 分钟 / 挪一天，与拖动改期同一条可撤销的路。
  binding({
    id: 'calNudgeTime',
    scope: 'calendar',
    spec: 'alt+up alt+down',
    display: '⌥↑ ⌥↓',
    wired: true
  }),
  binding({
    id: 'calNudgeDay',
    scope: 'calendar',
    spec: 'alt+left alt+right',
    display: '⌥← ⌥→',
    wired: true
  }),
  // RSVP keys avoid T and the letters after G (D W M A R): a slow "G A" must not
  // turn into "accept".
  binding({ id: 'calAccept', scope: 'calendar', spec: 'y', display: 'Y', wired: true }),
  binding({ id: 'calTentative', scope: 'calendar', spec: 'u', display: 'U', wired: true }),
  binding({ id: 'calDecline', scope: 'calendar', spec: 'x', display: 'X', wired: true }),

  // ── Contacts（通讯录 WP2）— registration lives in useContactKeyboardNav ──
  {
    id: 'contactsNavDown',
    spec: 'j down',
    display: 'J / ↓',
    scope: 'contacts',
    labelKey: 'shortcutHelp.binding.contactsNavDown',
    wired: true
  },
  {
    id: 'contactsNavUp',
    spec: 'k up',
    display: 'K / ↑',
    scope: 'contacts',
    labelKey: 'shortcutHelp.binding.contactsNavUp',
    wired: true
  },
  binding({ id: 'contactsSearch', scope: 'contacts', spec: '/', display: '/', wired: true }),
  binding({ id: 'contactsCompose', scope: 'contacts', spec: 'c', display: 'C', wired: true }),
  binding({ id: 'contactsHide', scope: 'contacts', spec: 'h', display: 'H', wired: true }),
  binding({ id: 'contactsMerge', scope: 'contacts', spec: 'm', display: 'M', wired: true }),
  binding({
    id: 'contactsBack',
    scope: 'contacts',
    spec: 'cmd+[ alt+left',
    display: '⌘[',
    wired: true
  }),
  // ── Today ─────────────────────────────────────────────────────────────
  binding({ id: 'todaySection', scope: 'today', spec: '1 2 3 4 5', display: '1-5', wired: true }),
  binding({ id: 'todayNavDown', scope: 'today', spec: 'j down', display: 'J / ↓', wired: true }),
  binding({ id: 'todayNavUp', scope: 'today', spec: 'k up', display: 'K / ↑', wired: true }),
  binding({ id: 'todayOpen', scope: 'today', spec: 'enter', display: '↩', wired: true }),
  binding({ id: 'todayResolve', scope: 'today', spec: 'e', display: 'E', wired: true }),
  binding({ id: 'todaySnooze', scope: 'today', spec: 'z', display: 'Z', wired: true }),
  binding({ id: 'todayDismiss', scope: 'today', spec: 'd', display: 'D', wired: true }),
  binding({ id: 'todaySubmit', scope: 'today', spec: 'cmd+enter', display: '⌘↩', wired: true }),
  // ── Matters ───────────────────────────────────────────────────────────
  // N = "new" as on the calendar, so logging progress takes P.
  binding({ id: 'mattersNavDown', scope: 'matters', spec: 'j', display: 'J', wired: true }),
  binding({ id: 'mattersNavUp', scope: 'matters', spec: 'k', display: 'K', wired: true }),
  binding({ id: 'mattersNew', scope: 'matters', spec: 'n', display: 'N', wired: true }),
  binding({ id: 'mattersSearch', scope: 'matters', spec: '/', display: '/', wired: true }),
  binding({ id: 'mattersStatus', scope: 'matters', spec: 's', display: 'S', wired: true }),
  binding({ id: 'mattersProgress', scope: 'matters', spec: 'p', display: 'P', wired: true }),
  binding({ id: 'mattersAddItem', scope: 'matters', spec: 'a', display: 'A', wired: true }),
  binding({ id: 'mattersReview', scope: 'matters', spec: 'r', display: 'R', wired: true }),
  binding({ id: 'mattersArchive', scope: 'matters', spec: 'shift+e', display: '⇧E', wired: true }),
  binding({
    id: 'mattersTrash',
    scope: 'matters',
    spec: 'cmd+backspace',
    display: '⌘⌫',
    wired: true
  }),
  // 看板上的信号行，与今日页同一组键。
  binding({ id: 'mattersSignalResolve', scope: 'matters', spec: 'e', display: 'E', wired: true }),
  binding({ id: 'mattersSignalSnooze', scope: 'matters', spec: 'z', display: 'Z', wired: true }),
  binding({ id: 'mattersSignalDismiss', scope: 'matters', spec: 'd', display: 'D', wired: true }),
  binding({
    id: 'mattersSubmit',
    scope: 'matters',
    spec: 'cmd+enter',
    display: '⌘↩',
    wired: true
  }),
  // ── Library ───────────────────────────────────────────────────────────
  binding({ id: 'librarySearch', scope: 'library', spec: '/', display: '/', wired: true }),
  binding({ id: 'libraryEdit', scope: 'library', spec: 'enter', display: '↩', wired: true }),
  binding({ id: 'librarySave', scope: 'library', spec: 'cmd+s', display: '⌘S', wired: true }),
  binding({ id: 'libraryBack', scope: 'library', spec: 'esc', display: 'Esc', wired: true }),
  binding({ id: 'libraryNew', scope: 'library', spec: 'n', display: 'N', wired: true }),
  binding({ id: 'libraryRename', scope: 'library', spec: 'f2', display: 'F2', wired: true }),
  binding({
    id: 'libraryTrash',
    scope: 'library',
    spec: 'cmd+backspace',
    display: '⌘⌫',
    wired: true
  }),
  binding({ id: 'libraryHistory', scope: 'library', spec: 'h', display: 'H', wired: true }),
  // ── Reports ───────────────────────────────────────────────────────────
  binding({
    id: 'reportsNavDown',
    scope: 'reports',
    spec: 'j down',
    display: 'J / ↓',
    wired: true
  }),
  binding({ id: 'reportsNavUp', scope: 'reports', spec: 'k up', display: 'K / ↑', wired: true }),
  binding({
    id: 'reportsDelete',
    scope: 'reports',
    spec: 'backspace delete',
    display: '⌫',
    wired: true
  }),
  binding({ id: 'reportsRegenerate', scope: 'reports', spec: 'r', display: 'R', wired: true }),
  // ── Team ──────────────────────────────────────────────────────────────
  binding({ id: 'agentsNavDown', scope: 'agents', spec: 'j down', display: 'J / ↓', wired: true }),
  binding({ id: 'agentsNavUp', scope: 'agents', spec: 'k up', display: 'K / ↑', wired: true }),
  binding({
    id: 'agentsRecordDown',
    scope: 'agents',
    spec: 'shift+j',
    display: '⇧J',
    wired: true
  }),
  binding({ id: 'agentsRecordUp', scope: 'agents', spec: 'shift+k', display: '⇧K', wired: true }),
  binding({ id: 'agentsSave', scope: 'agents', spec: 'cmd+s', display: '⌘S', wired: true }),
  // ── Settings ──────────────────────────────────────────────────────────
  binding({ id: 'settingsSearch', scope: 'settings', spec: 'cmd+f', display: '⌘F', wired: true }),
  binding({ id: 'settingsSave', scope: 'settings', spec: 'cmd+s', display: '⌘S', wired: true }),
  // ── Notification popover ──────────────────────────────────────────────
  binding({
    id: 'notificationsDown',
    scope: 'notifications',
    spec: 'down',
    display: '↓',
    wired: true
  }),
  binding({ id: 'notificationsUp', scope: 'notifications', spec: 'up', display: '↑', wired: true })
] as const satisfies ReadonlyArray<ShortcutDef>

/** 某个构建实际生效的键位表：web 版有 `web` 的条目换成它。 */
export function shortcutsFor(web: boolean): ReadonlyArray<ShortcutDef> {
  if (!web) return CATALOG
  return CATALOG.map((def: ShortcutDef) =>
    def.web ? { ...def, spec: def.web.spec, display: def.web.display } : def
  )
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
    inbox: [],
    row: [],
    chat: [],
    calendar: [],
    contacts: [],
    compose: [],
    approval: [],
    sessions: [],
    groups: [],
    today: [],
    matters: [],
    library: [],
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
  'inbox',
  'row',
  'compose',
  'today',
  'matters',
  'calendar',
  'contacts',
  'chat',
  'approval',
  'sessions',
  'groups',
  'library',
  'reports',
  'agents',
  'settings',
  'notifications'
]
