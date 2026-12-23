// ⌘K 里按标题打开对话、群聊和报告。数据和三个页面共用缓存。

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { FileText, MessagesSquare } from 'lucide-react'

import { MANUAL_CHAT_REPORT_AGENT_ID } from '@shared/api/reportBlocks'
import { useReportConfig, useReportList } from '@shared/components/agents/hooks'
import { reportNameOf } from '@shared/components/agents/reportName'
import { titleOf } from '@shared/components/agents/sessionTitle'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { navigateToReport } from '@shared/navigation/registry'
import { CHAT_SESSION_HIDE_SCOPE } from '@shared/state/active-chat'
import { requestOpenAgentSession } from '@shared/state/ai-chat-panel'
import type { PaletteCommand } from '@shared/state/command-context'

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

  const { data: chats } = useQuery({
    queryKey: [...qk.chat.allSessions(), 'interactive'] as const,
    queryFn: () => api.chat.listAllSessions({ includeArchived: true, origin: 'interactive' }),
    staleTime: STALE_MS
  })
  const hiddenChats = useDeferredHidden(CHAT_SESSION_HIDE_SCOPE)
  const { items: reports } = useReportList()
  const { agents } = useReportConfig()

  return useMemo(() => {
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
        'openReport',
        FileText,
        (name) => t('palette.commands.openReport', { name }),
        reports.map((report) => ({
          id: report.id,
          // 自定义报告在页面上只叫它的标题，这里再带上写它的 Agent，按名字也能搜到。
          name: [
            report.cadence === 'custom'
              ? (agentNames[report.agent_id] ?? report.agent_id)
              : reportNameOf(report, agentNames, t),
            report.headline?.trim()
          ]
            .filter(Boolean)
            .join(' · '),
          open: () => navigateToReport(navigate, report.id)
        }))
      )
    ]
  }, [t, navigate, chats, hiddenChats, reports, agents])
}
