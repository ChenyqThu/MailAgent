// /teams workspace module-level UI state (mirrors matterWorkspaceStore / active-email).
// Syncs selected conversationId <-> TabDescriptor (kind='teams') via teamsTabIdentity.

import { create } from 'zustand'

import type { TeamsConversationFilter, TeamsOutboundMentionInput } from '@shared/api/teams'
import {
  registerTeamsIdentity,
  teamsConversationIdOf,
  teamsNumericId
} from '@shared/components/teams/teamsTabIdentity'
import { usePopoutMode } from './popout-mode'
import { selectActiveTargetId, useTabWorkspace } from './tab-workspace'
import { openObjectTab, replaceObjectTab } from './tab-workspace-bridge'

export interface TeamsComposerInjection {
  conversationId: string
  bodyMarkdown: string
  quotedMessageId?: number | null
  replyRootId?: number | null
  mentions?: TeamsOutboundMentionInput[]
  proposedOutboundId?: string | null
  nonce: number
}

export interface TeamsWorkspaceState {
  filter: TeamsConversationFilter
  searchQuery: string
  selectedConversationId: string | null
  focusMessageId: number | null
  aiSidebarOpen: boolean
  avatarRefreshNonce: number
  composerInjection: TeamsComposerInjection | null
  setFilter(filter: TeamsConversationFilter): void
  setSearchQuery(q: string): void
  setAiSidebarOpen(open: boolean): void
  toggleAiSidebar(): void
  bumpAvatarRefresh(): void
  injectComposerDraft(input: Omit<TeamsComposerInjection, 'nonce'>): void
  consumeComposerInjection(nonce: number): void
  selectConversation(
    conversationId: string | null,
    opts?: { mode?: 'open' | 'replace'; title?: string; focusMessageId?: number | null }
  ): void
  clearFocusMessage(): void
}

function restoredConversationId(): string | null {
  const targetId = selectActiveTargetId(useTabWorkspace.getState(), 'teams')
  return teamsConversationIdOf(targetId)
}

function forwardTeamsSelectToTab(
  conversationId: string,
  opts?: { mode?: 'open' | 'replace'; title?: string }
): boolean {
  if (usePopoutMode.getState().isPopout) return true
  const numericId = registerTeamsIdentity(conversationId)
  if (opts?.mode === 'replace') return replaceObjectTab('teams', numericId, opts?.title)
  return openObjectTab('teams', numericId, opts?.title)
}

export const useTeamsWorkspace = create<TeamsWorkspaceState>((set, get) => ({
  filter: 'all',
  searchQuery: '',
  selectedConversationId: restoredConversationId(),
  focusMessageId: null,
  aiSidebarOpen: true,
  avatarRefreshNonce: 0,
  composerInjection: null,

  setFilter: (filter) => set({ filter }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setAiSidebarOpen: (aiSidebarOpen) => set({ aiSidebarOpen }),
  toggleAiSidebar: () => set({ aiSidebarOpen: !get().aiSidebarOpen }),
  bumpAvatarRefresh: () =>
    set((state) => ({ avatarRefreshNonce: state.avatarRefreshNonce + 1 })),

  injectComposerDraft: (input) => {
    const curSelected = get().selectedConversationId
    set((state) => ({
      composerInjection: {
        ...input,
        nonce: (state.composerInjection?.nonce ?? 0) + 1
      }
    }))
    if (curSelected !== input.conversationId) {
      get().selectConversation(input.conversationId)
    }
  },
  consumeComposerInjection: (nonce) =>
    set((state) =>
      state.composerInjection?.nonce === nonce ? { composerInjection: null } : {}
    ),

  selectConversation: (conversationId, opts) => {
    const prev = {
      selectedConversationId: get().selectedConversationId,
      focusMessageId: get().focusMessageId
    }
    set({
      selectedConversationId: conversationId,
      focusMessageId: opts?.focusMessageId ?? null
    })
    if (!conversationId) return
    const accepted = forwardTeamsSelectToTab(conversationId, opts)
    if (!accepted) set(prev)
  },

  clearFocusMessage: () => set({ focusMessageId: null })
}))

useTabWorkspace.subscribe((state, prev) => {
  if (usePopoutMode.getState().isPopout) return
  const projected = selectActiveTargetId(state, 'teams')
  const prevProjected = selectActiveTargetId(prev, 'teams')
  if (projected !== prevProjected && projected !== null) {
    const convId = teamsConversationIdOf(projected)
    if (convId !== null && convId !== useTeamsWorkspace.getState().selectedConversationId) {
      useTeamsWorkspace.setState({ selectedConversationId: convId, focusMessageId: null })
    }
    return
  }
  const cur = useTeamsWorkspace.getState().selectedConversationId
  if (cur === null || projected !== null) return
  const curId = teamsNumericId(cur)
  if (curId === null) return
  const existedBefore = prev.tabs.some((t) => t.kind === 'teams' && t.targetId === curId)
  const existsNow = state.tabs.some((t) => t.kind === 'teams' && t.targetId === curId)
  if (existedBefore && !existsNow) {
    useTeamsWorkspace.setState({ selectedConversationId: null, focusMessageId: null })
  }
})

export const failedTeamsAvatarUrls = new Set<string>()

export function resetFailedTeamsAvatarCache(): void {
  failedTeamsAvatarUrls.clear()
}

export function resetTeamsWorkspace(): void {
  useTeamsWorkspace.setState({
    filter: 'all',
    searchQuery: '',
    selectedConversationId: null,
    focusMessageId: null,
    aiSidebarOpen: true,
    avatarRefreshNonce: 0,
    composerInjection: null
  })
}
