// ⌘K 里按标题打开对话、群聊和报告。数据和三个页面共用缓存，面板打开时才读。

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { FileText, MessagesSquare, Users } from 'lucide-react'

import { MANUAL_CHAT_REPORT_AGENT_ID } from '@shared/api/reportBlocks'
import { navigateToGroupSession } from '@shared/components/agents/groups/navigation'
import { useReportConfig, useReportList } from '@shared/components/agents/hooks'
import { reportNameOf } from '@shared/components/agents/reportName'
import { titleOf } from '@shared/components/agents/sessionTitle'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { navigateToReport } from '@shared/navigation/registry'
import { CHAT_SESSION_HIDE_SCOPE } from '@shared/state/active-chat'
import { GROUP_SESSION_HIDE_SCOPE } from '@shared/state/groups-view'
import { requestOpenAgentSession } from '@shared/state/ai-chat-panel'
import type { PaletteCommand } from '@shared/state/command-context'
import { useCommandPalette } from '@shared/state/command-palette'

const STALE_MS = 30_000
const MAX_LABEL_CHARS = 60

interface Openable {
  id: string
  name: string
  open(): void
}

function openCommands(
  kind: string,
  icon: PaletteCommand['icon'],
  label: (name: string) => string,
  rows: readonly Openable[]
): PaletteCommand[] {
  const titles = rows.map((row) => row.name)
  return rows.map(({ id, name, open }, index) => ({
    id: `${kind}:${id}`,
    label: label(name.length > MAX_LABEL_CHARS ? `${name.slice(0, MAX_LABEL_CHARS)}…` : name),
    title: { titles, index },
    icon,
    run: open
  }))
}

export function useOpenObjectCommands(): PaletteCommand[] {
  const { t } = useTranslation()
  const api = useMailApi()
  const navigate = useNavigate()
  const enabled = useCommandPalette((s) => s.open)

  const { data: chats } = useQuery({
    queryKey: [...qk.chat.allSessions(), 'interactive'] as const,
    queryFn: () => api.chat.listAllSessions({ includeArchived: true, origin: 'interactive' }),
    staleTime: STALE_MS,
    enabled
  })
  const hiddenChats = useDeferredHidden(CHAT_SESSION_HIDE_SCOPE)
  const hiddenGroups = useDeferredHidden(GROUP_SESSION_HIDE_SCOPE)
  const { data: groups } = useQuery({
    queryKey: qk.chat.groupOriginSessions(),
    queryFn: () => api.chat.listAllSessions({ origin: 'group' }),
    staleTime: STALE_MS,
    enabled
  })
  const { items: reports } = useReportList(undefined, { enabled })
  const { agents } = useReportConfig()

  return useMemo(() => {
    if (!enabled) return []
    const agentNames = {
      [MANUAL_CHAT_REPORT_AGENT_ID]: t('agents.reports.assistantAuthor'),
      ...Object.fromEntries(agents.map((agent) => [agent.id, agent.title || agent.id]))
    }
    return [
      ...openCommands(
        'openChat',
        MessagesSquare,
        (name) => t('palette.commands.openChat', { name }),
        (chats ?? [])
          .filter((chat) => !hiddenChats.has(String(chat.id)))
          .map((chat) => ({
            id: String(chat.id),
            name: titleOf(chat, t),
            open: () => {
              requestOpenAgentSession(chat.id)
              void navigate({ to: '/sessions' })
            }
          }))
      ),
      ...openCommands(
        'openGroup',
        Users,
        (name) => t('palette.commands.openGroup', { name }),
        (groups ?? [])
          .filter((group) => !hiddenGroups.has(String(group.id)))
          .map((group) => ({
            id: String(group.id),
            name: group.title?.trim() || t('groupChat.defaultTitle'),
            open: () => navigateToGroupSession(navigate, group.id)
          }))
      ),
      ...openCommands(
        'openReport',
        FileText,
        (name) => t('palette.commands.openReport', { name }),
        reports.map((report) => ({
          id: report.id,
          name: [reportNameOf(report, agentNames, t), report.headline?.trim()]
            .filter(Boolean)
            .join(' · '),
          open: () => navigateToReport(navigate, report.id)
        }))
      )
    ]
  }, [enabled, t, navigate, chats, hiddenChats, groups, hiddenGroups, reports, agents])
}
