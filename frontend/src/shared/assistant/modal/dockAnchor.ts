// AI Chat FAB / dock 的锚对象：激活的邮件 / 事项标签，或 Teams 页里选中的会话。
// Teams 占用共享主标签，一个会话没有自己的标签，所以它的锚与 AI 会话绑定放在 teams store。

import { useMemo } from 'react'

import {
  MAIN_SLOT,
  selectDockAnchorTab,
  useTabWorkspace,
  type TabDescriptor,
  type TabWorkspaceState
} from '@shared/state/tab-workspace'
import { bindTabChatSession } from '@shared/state/tab-workspace-bridge'
import { useTeamsWorkspace } from '@shared/state/teams'

export interface TeamsDockAnchor {
  readonly kind: 'teams'
  readonly id: string
  readonly conversationId: string
  readonly title: string
  readonly chatSessionId?: number
}

export type DockAnchor = TabDescriptor | TeamsDockAnchor

const TEAMS_ANCHOR_PREFIX = 'teams:'

/** 与标签 id 同一命名空间；`teams` 不是标签种类，两者不会相撞。 */
export function teamsAnchorId(conversationId: string): string {
  return `${TEAMS_ANCHOR_PREFIX}${conversationId}`
}

function teamsAnchor(
  conversationId: string,
  title: string | null,
  chatSessionId: number | undefined
): TeamsDockAnchor {
  return {
    kind: 'teams',
    id: teamsAnchorId(conversationId),
    conversationId,
    title: title ?? '',
    chatSessionId
  }
}

function selectOnTeamsPage(state: TabWorkspaceState): boolean {
  return state.active === MAIN_SLOT && state.mainPage === 'teams'
}

export function getDockAnchor(): DockAnchor | null {
  const workspace = useTabWorkspace.getState()
  if (!selectOnTeamsPage(workspace)) return selectDockAnchorTab(workspace)
  const { selectedConversationId: id, selectedTitle, chatSessions } = useTeamsWorkspace.getState()
  return id === null ? null : teamsAnchor(id, selectedTitle, chatSessions[id])
}

export function useDockAnchor(): DockAnchor | null {
  const tab = useTabWorkspace(selectDockAnchorTab)
  const onTeamsPage = useTabWorkspace(selectOnTeamsPage)
  const id = useTeamsWorkspace((s) => s.selectedConversationId)
  const title = useTeamsWorkspace((s) => s.selectedTitle)
  const chatSessionId = useTeamsWorkspace((s) => (id === null ? undefined : s.chatSessions[id]))
  return useMemo(() => {
    if (!onTeamsPage) return tab
    return id === null ? null : teamsAnchor(id, title, chatSessionId)
  }, [tab, onTeamsPage, id, title, chatSessionId])
}

/** 把 dock 里这场对话记到它所属的锚对象上（`anchorId` 不一定是此刻激活的那个）。 */
export function bindDockSession(anchorId: string | null, sessionId: number | null): void {
  if (anchorId?.startsWith(TEAMS_ANCHOR_PREFIX)) {
    useTeamsWorkspace
      .getState()
      .bindChatSession(anchorId.slice(TEAMS_ANCHOR_PREFIX.length), sessionId)
    return
  }
  bindTabChatSession(anchorId, sessionId)
}
