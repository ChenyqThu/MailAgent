// Sprint 10 user-acceptance follow-up — AI Chat panel visibility state.
//
// Before: AIChatPanel rendered unconditionally as the inbox's fourth column,
// forcing the user into a 4-column layout at 1280px (240 + 340 + flex + 360
// → detail pane squeezed under 320px after gutters).
//
// After: panel is closed by default. Users open it via ⌘J or the FAB. Same
// pattern as keyboard-help.ts / command-palette.ts — zustand store with
// module-level helpers for non-React callers.

import { create } from 'zustand'

import type { LibraryMentionRef } from '@shared/lib/mention-context'

export interface MatterChatTarget {
  id: number
  publicId: string
  title: string
}

export interface TeamsTargetMessageRef {
  messageId: number
  threadRootId?: number | null
  senderName?: string | null
  sentAtMs?: number
  excerpt?: string
}

export interface TeamsChatTarget {
  conversationId: string
  title: string
  chatType?: string
  targetMessage?: TeamsTargetMessageRef
}

/** assistant-modal (新大版本) — dock mode of the floating AI chat modal. `fullscreen` is an ACTION
 *  (navigate to the agent view), NOT a persisted dock mode, so only these two are cached. */
export type AssistantMode = 'floating' | 'sidebar'

interface AIChatPanelStore {
  visible: boolean
  setVisible(next: boolean): void
  toggle(): void

  // assistant-modal (新大版本) — three-mode AI chat modal, ORTHOGONAL to `visible` (visible = expanded
  // vs minimised-to-FAB). `mode` is the cached dock mode (floating/sidebar, persisted in localStorage);
  // fullscreen is an action that navigates to the agent view (parks `pendingAgentSessionId` for
  // AgentViewLayout to consume).
  mode: AssistantMode
  setMode(next: AssistantMode): void
  openChatModal(): void
  hideChatModal(): void
  pendingAgentSessionId: number | null
  requestOpenAgentSession(sessionId: number): void
  consumeOpenAgentSession(): void
  /** dock 的历史菜单「查看已归档」→ 对话页展开已归档分组（一次性）。 */
  pendingArchivedSessions: boolean
  requestArchivedSessions(): void
  consumeArchivedSessions(): void

  // Matters MVP P6-A lane A5 / 0812 收口 — 事项**不再有第二套 chat UI**：`matterTarget` 现在只是
  // 「这次唤出 dock 时默认带上哪件事」的**种子**（与 activeEmailId 同性质），由 AgentConversation
  // 渲染成一枚可移除的 context chip。`matterConversationEpoch` 每次显式「事项对话」自增 —— dock 已
  // 经开着时也要能重新定位到这件事（epoch 变 = 重新按这个 matter 找它最近一次会话）。
  matterTarget: MatterChatTarget | null
  matterConversationEpoch: number
  openMatterChat(target: MatterChatTarget): void
  clearMatterChat(): void

  teamsTarget: TeamsChatTarget | null
  teamsConversationEpoch: number
  openTeamsChat(target: TeamsChatTarget): void
  clearTeamsChat(): void

  // 0812 —— 外部入口（邮件工具栏「创建事项」）把一条**指令**递给 dock 里的主 agent。
  // 走既有注入面：指令本身是一条普通用户消息，邮件引用仍由 AgentConversation 的 email context chip
  // （→ injectedContext）承载 —— 不新造注入路径。
  // `nonce` 让同一条指令能被连点两次（内容相同也算两次请求）；`emailId` 是「等这封邮件的 chip 就位
  // 再发」的门（没有它就会发出一条指着空气的指令）。
  // 09-03（资料库 P2-L14）—— `library` 是「这条指令还随身带一枚库文件提及」：资料库页的
  // 「对话」按钮预置的那一枚。挂在**同一条** pendingPrompt 上而不是另起一条 pending 通道 ——
  // 两条通道就有两个生命周期，落单的那条会在之后某次重挂时突然把引用注入进一场无关的对话。
  pendingPrompt: {
    text: string
    emailId: number | null
    nonce: number
    library?: LibraryMentionRef
    /** 只填进输入框、不直接发：句子还没写完，要用户自己补上问题。 */
    prefillOnly?: boolean
  } | null
  requestChatPrompt(
    text: string,
    emailId: number | null,
    library?: LibraryMentionRef,
    prefillOnly?: boolean
  ): void
  consumeChatPrompt(nonce: number): void

  // 09-02 —— 对象标签 ↔ dock 会话绑定。FAB 打开 dock 时按激活标签的绑定递一条请求：
  // `sessionId` 非空 = 回到该标签绑定的会话；null = 这个标签还没绑 → 开新会话。
  // 一次性，由 AssistantChatModal 消费（它才持有 useGeneralChat）。`nonce` 让同一标签连点两次各算一次。
  pendingTabSession: { sessionId: number | null; nonce: number } | null
  requestTabSession(sessionId: number | null): void
  consumeTabSession(nonce: number): void
}

// assistant-modal (新大版本) — cached dock mode so re-opening the modal restores the last floating /
// sidebar choice. Default floating; only 'sidebar' is stored explicitly (anything else → floating).
const DOCK_MODE_STORAGE_KEY = 'mailagent.chat.dockMode'

function readDockModePref(): AssistantMode {
  try {
    if (typeof localStorage === 'undefined') return 'floating'
    return localStorage.getItem(DOCK_MODE_STORAGE_KEY) === 'sidebar' ? 'sidebar' : 'floating'
  } catch {
    return 'floating'
  }
}

function writeDockModePref(mode: AssistantMode): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(DOCK_MODE_STORAGE_KEY, mode)
  } catch {
    // localStorage unavailable — in-memory state still works for the session.
  }
}

export const useAIChatPanel = create<AIChatPanelStore>((set, get) => ({
  visible: false,
  setVisible(next) {
    set({ visible: next })
  },
  toggle() {
    set({ visible: !get().visible })
  },
  // assistant-modal (新大版本) — three-mode modal state.
  mode: readDockModePref(),
  setMode(next) {
    set({ mode: next })
    writeDockModePref(next)
  },
  openChatModal() {
    // mode already holds the cached dock mode; just reveal (expand) the modal.
    set({ visible: true })
  },
  hideChatModal() {
    set({ visible: false })
  },
  pendingAgentSessionId: null,
  requestOpenAgentSession(sessionId) {
    set({ pendingAgentSessionId: sessionId })
  },
  consumeOpenAgentSession() {
    set({ pendingAgentSessionId: null })
  },
  pendingArchivedSessions: false,
  requestArchivedSessions() {
    set({ pendingArchivedSessions: true })
  },
  consumeArchivedSessions() {
    set({ pendingArchivedSessions: false })
  },
  matterTarget: null,
  matterConversationEpoch: 0,
  openMatterChat(target) {
    set((state) => ({
      visible: true,
      matterTarget: target,
      teamsTarget: null,
      matterConversationEpoch: state.matterConversationEpoch + 1
    }))
  },
  clearMatterChat() {
    set({ matterTarget: null })
  },
  teamsTarget: null,
  teamsConversationEpoch: 0,
  openTeamsChat(target) {
    set((state) => ({
      visible: true,
      teamsTarget: target,
      matterTarget: null,
      teamsConversationEpoch: state.teamsConversationEpoch + 1
    }))
  },
  clearTeamsChat() {
    set({ teamsTarget: null })
  },
  pendingPrompt: null,
  requestChatPrompt(text, emailId, library, prefillOnly) {
    set((state) => ({
      pendingPrompt: {
        text,
        emailId,
        library,
        prefillOnly,
        nonce: (state.pendingPrompt?.nonce ?? 0) + 1
      }
    }))
  },
  consumeChatPrompt(nonce) {
    // 只清「自己那一条」：消费与新请求可能交错（用户在派发落地前又点了一次），
    // 无条件置 null 会把后来的那条一起吞掉。
    set((state) => (state.pendingPrompt?.nonce === nonce ? { pendingPrompt: null } : {}))
  },
  pendingTabSession: null,
  requestTabSession(sessionId) {
    set((state) => ({
      pendingTabSession: { sessionId, nonce: (state.pendingTabSession?.nonce ?? 0) + 1 }
    }))
  },
  consumeTabSession(nonce) {
    // 同 consumeChatPrompt：只清自己那一条。
    set((state) => (state.pendingTabSession?.nonce === nonce ? { pendingTabSession: null } : {}))
  }
}))

// ── assistant-modal (新大版本) — non-React entry points for the FAB / shortcuts / fullscreen jump ──
/** Open (expand) the AI chat modal in its cached dock mode. Called by the FAB
 *  (⌘J goes through toggleChatModal below). */
export function openChatModal(): void {
  const state = useAIChatPanel.getState()
  state.clearMatterChat()
  state.clearTeamsChat()
  state.openChatModal()
}
/** Minimise the modal back to the FAB (keeps the cached mode; next open restores it). */
export function hideChatModal(): void {
  useAIChatPanel.getState().hideChatModal()
}
/** ⌘J — 开关 dock：展开中则收回 FAB，否则按缓存的 dock mode 展开。
 *
 *  语义完全复用上面两个入口（开的那支照旧走 clearMatterChat —— ⌘J 是「通用」唤出，
 *  不继承上一次的事项身份）；关的那支只翻 visible，缓存的 dock mode 与会话内容都不动。 */
export function toggleChatModal(): void {
  if (useAIChatPanel.getState().visible) {
    hideChatModal()
  } else {
    openChatModal()
  }
}
/** fullscreen jump — park the session id for AgentViewLayout to select on mount; the caller does the
 *  router navigate + hideChatModal(). */
export function requestOpenAgentSession(sessionId: number): void {
  useAIChatPanel.getState().requestOpenAgentSession(sessionId)
}

export function requestArchivedSessions(): void {
  useAIChatPanel.getState().requestArchivedSessions()
}

/** Open the main-window assistant dock carrying THIS matter as its default context chip. */
export function openMatterChat(target: MatterChatTarget): void {
  useAIChatPanel.getState().openMatterChat(target)
}

export function openTeamsChat(target: TeamsChatTarget): void {
  useAIChatPanel.getState().openTeamsChat(target)
}

/** 0812 —— 从别的界面把一条指令递给 dock 里的**主** agent（邮件工具栏「创建事项」）。
 *
 *  展开 dock（不换事项身份：这是一次通用请求，故先 clearMatterChat）+ 排队指令。真正「立即发出还是
 *  预填 composer」由 AgentConversation / ChatPromptDispatcher 判定 —— 只有它们看得见 run 是否在途、
 *  composer 是否被审批闸锁着、以及 `emailId` 那枚引用 chip 就位了没有。 */
export function startChatWithPrompt(text: string, emailId: number | null): void {
  const state = useAIChatPanel.getState()
  state.clearMatterChat()
  state.clearTeamsChat()
  state.openChatModal()
  state.requestChatPrompt(text, emailId)
}

/** 09-03（资料库 P2-L14）—— 资料库预览面的「对话」按钮：唤出 dock 并递一条**带着这份资料**的
 *  指令。与 `startChatWithPrompt` 的差别只有一处：指令随身带一枚库文件提及（`library`），由
 *  AgentConversation 用既有的 `onAddLibraryMention` 把它记进会随发送注入的那份列表。
 *
 *  🔴 指令文本里必须已经含有这枚提及的 **directive 文本**（`buildLibraryChatPrompt` 负责），
 *  因为 AgentComposer 那条「chip 被删就摘掉 mention」的对账只认 composer 正文里的 chip ——
 *  正文里没有 chip 的提及会被当场摘掉。这也正是隐私地板：用户删了 chip 模型就不该再收到。 */
export function startLibraryChatWithPrompt(file: LibraryMentionRef, text: string): void {
  const state = useAIChatPanel.getState()
  state.clearMatterChat()
  state.clearTeamsChat()
  state.openChatModal()
  state.requestChatPrompt(text, null, file)
}

/** 资料库里邮件附件的「问 AI」：附件没有库文件 id，做不成提及，句子里直接写明是哪一份附件
 *  （Agent 按附件编号用 `library_read` 读正文）。句子以「我想问：」收尾，只预填、不直接发。 */
export function prefillChatPrompt(text: string): void {
  const state = useAIChatPanel.getState()
  state.clearMatterChat()
  state.clearTeamsChat()
  state.openChatModal()
  state.requestChatPrompt(text, null, undefined, true)
}

/** Open the main-window assistant dock anchored to a specific Teams conversation and enqueue a prompt. */
export function startTeamsChatWithPrompt(
  target: TeamsChatTarget,
  text: string,
  prefillOnly?: boolean,
  options?: { preferSidebar?: boolean }
): void {
  const state = useAIChatPanel.getState()
  if (options?.preferSidebar) {
    state.setMode('sidebar')
  }
  state.openTeamsChat(target)
  state.requestChatPrompt(text, null, undefined, prefillOnly)
}

/** 0813 dogfood #17b —— 事项详情的「在对话中跟进」：唤出 dock **带着这件事的身份**，再把一条跟进
 *  指令递给主 agent。与 `startChatWithPrompt` 的差别只有一处、也正是要点：**不** clearMatterChat
 *  —— 事项 chip 就是这轮对话的上下文。指令本身走既有 `pendingPrompt` 面（一条普通用户消息），
 *  `emailId=null` ⇒ AgentConversation 不必等任何邮件 chip 就位。 */
export function startMatterChatWithPrompt(target: MatterChatTarget, text: string): void {
  const state = useAIChatPanel.getState()
  state.openMatterChat(target)
  state.requestChatPrompt(text, null)
}
