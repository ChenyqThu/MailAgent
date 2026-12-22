// /teams workspace module-level UI state (mirrors matterWorkspaceStore / active-email).
// Teams 没有标签，会话在页内切换，选中项由本 store 持有并跨重启恢复。

import { create } from 'zustand'

import type {
  TeamsChatTypeFilter,
  TeamsConversationFilter,
  TeamsOutboundAttachmentRef,
  TeamsOutboundMentionInput,
  TeamsStatusFilter
} from '@shared/api/teams'
import { useTabWorkspace } from './tab-workspace'
import { tabsInert } from './tab-workspace-bridge'

export interface TeamsComposerInjection {
  conversationId: string
  bodyMarkdown: string
  quotedMessageId?: number | null
  replyRootId?: number | null
  mentions?: TeamsOutboundMentionInput[]
  attachments?: TeamsOutboundAttachmentRef[]
  proposedOutboundId?: string | null
  nonce: number
}

export interface TeamsWorkspaceState {
  filter: TeamsStatusFilter
  /** 和 filter 同时生效，null = 不限类型。 */
  chatType: TeamsChatTypeFilter | null
  searchQuery: string
  selectedConversationId: string | null
  /** 选中会话的标题快照（历史菜单、AI 浮窗的上下文标题）。没有可用标题时为 null。 */
  selectedTitle: string | null
  /** conversationId → 在这个会话上打开的 AI 会话 id。 */
  chatSessions: Readonly<Record<string, number>>
  focusMessageId: number | null
  aiSidebarOpen: boolean
  avatarRefreshNonce: number
  composerInjection: TeamsComposerInjection | null
  /** 也收会话类型：后退记录里可能存着类型值，等于只按类型筛。 */
  setFilter(filter: TeamsConversationFilter): void
  setChatType(chatType: TeamsChatTypeFilter | null): void
  setSearchQuery(q: string): void
  setAiSidebarOpen(open: boolean): void
  toggleAiSidebar(): void
  bumpAvatarRefresh(): void
  injectComposerDraft(input: Omit<TeamsComposerInjection, 'nonce'>): void
  consumeComposerInjection(nonce: number): void
  /** 选中会话并切到 Teams 页（路由由 useTabRouteSync 跟上）；null = 取消选中。 */
  selectConversation(
    conversationId: string | null,
    opts?: { title?: string; focusMessageId?: number | null }
  ): void
  /** 会话详情到位后的标题回填；已经切走的会话不写。 */
  setConversationTitle(conversationId: string, title: string): void
  bindChatSession(conversationId: string, sessionId: number | null): void
  clearFocusMessage(): void
}

/** 上次选中的会话 + 每个会话绑定的 AI 会话（值 = chat session id）。 */
interface PersistedTeamsWorkspace {
  selectedConversationId: string | null
  selectedTitle: string | null
  chatSessions: Readonly<Record<string, number>>
}

const STATUS_FILTERS: readonly string[] = ['all', 'attention', 'mentions', 'unread']

function isStatusFilter(filter: TeamsConversationFilter): filter is TeamsStatusFilter {
  return STATUS_FILTERS.includes(filter)
}

const STORAGE_KEY = 'mailagent.teams.workspace.v1'

function hydrate(): PersistedTeamsWorkspace {
  const empty: PersistedTeamsWorkspace = {
    selectedConversationId: null,
    selectedTitle: null,
    chatSessions: {}
  }
  if (typeof window === 'undefined') return empty
  try {
    const raw = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? 'null') as Record<
      string,
      unknown
    > | null
    if (raw === null || typeof raw !== 'object') return empty
    const id = raw.selectedConversationId
    const title = raw.selectedTitle
    const sessions = raw.chatSessions
    const selected = typeof id === 'string' && id !== '' ? id : null
    return {
      selectedConversationId: selected,
      selectedTitle: selected !== null && typeof title === 'string' ? title : null,
      chatSessions:
        sessions !== null && typeof sessions === 'object'
          ? Object.fromEntries(
              Object.entries(sessions).filter(
                (entry): entry is [string, number] => Number.isInteger(entry[1]) && entry[1] > 0
              )
            )
          : {}
    }
  } catch {
    return empty
  }
}

function persist(state: PersistedTeamsWorkspace): void {
  // 弹出窗 / 轻窗与主窗共用 localStorage，在那里选会话不该改掉主窗的现场。
  if (typeof window === 'undefined' || tabsInert()) return
  try {
    const { selectedConversationId, selectedTitle, chatSessions } = state
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ selectedConversationId, selectedTitle, chatSessions })
    )
  } catch {
    /* quota / private mode —— 状态留在内存里 */
  }
}

export const useTeamsWorkspace = create<TeamsWorkspaceState>((set, get) => ({
  filter: 'all',
  chatType: null,
  searchQuery: '',
  ...hydrate(),
  focusMessageId: null,
  aiSidebarOpen: true,
  avatarRefreshNonce: 0,
  composerInjection: null,

  setFilter: (filter) =>
    set(isStatusFilter(filter) ? { filter } : { filter: 'all', chatType: filter }),
  setChatType: (chatType) => set({ chatType }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setAiSidebarOpen: (aiSidebarOpen) => set({ aiSidebarOpen }),
  toggleAiSidebar: () => set({ aiSidebarOpen: !get().aiSidebarOpen }),
  bumpAvatarRefresh: () =>
    set((state) => ({ avatarRefreshNonce: state.avatarRefreshNonce + 1 })),

  injectComposerDraft: (input) => {
    set((state) => ({
      composerInjection: {
        ...input,
        nonce: (state.composerInjection?.nonce ?? 0) + 1
      }
    }))
    if (get().selectedConversationId !== input.conversationId) {
      get().selectConversation(input.conversationId)
    }
  },
  consumeComposerInjection: (nonce) =>
    set((state) =>
      state.composerInjection?.nonce === nonce ? { composerInjection: null } : {}
    ),

  selectConversation: (conversationId, opts) => {
    const prev = get()
    set({
      selectedConversationId: conversationId,
      selectedTitle:
        opts?.title ||
        (conversationId === prev.selectedConversationId ? prev.selectedTitle : null),
      focusMessageId: opts?.focusMessageId ?? null
    })
    persist(get())
    if (conversationId !== null && !tabsInert()) {
      useTabWorkspace.getState().showDomainHome('teams')
    }
  },
  setConversationTitle: (conversationId, title) => {
    const state = get()
    if (state.selectedConversationId !== conversationId || state.selectedTitle === title) return
    set({ selectedTitle: title })
    persist(get())
  },
  bindChatSession: (conversationId, sessionId) => {
    const { chatSessions } = get()
    if ((chatSessions[conversationId] ?? null) === sessionId) return
    const { [conversationId]: _previous, ...rest } = chatSessions
    set({ chatSessions: sessionId === null ? rest : { ...rest, [conversationId]: sessionId } })
    persist(get())
  },

  clearFocusMessage: () => set({ focusMessageId: null })
}))

export function resetTeamsWorkspace(): void {
  useTeamsWorkspace.setState({
    filter: 'all',
    chatType: null,
    searchQuery: '',
    selectedConversationId: null,
    selectedTitle: null,
    chatSessions: {},
    focusMessageId: null,
    aiSidebarOpen: true,
    avatarRefreshNonce: 0,
    composerInjection: null
  })
}
