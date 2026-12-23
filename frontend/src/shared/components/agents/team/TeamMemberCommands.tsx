// 当前成员在 ⌘K 里的命令：立即运行、启用 / 停用、切换视图档；自定义 Agent 另有删除、导出和
// 添加触发条件。不渲染任何东西。

import { useTranslation } from 'react-i18next'
import { Download, Play, Plus, Power, SlidersHorizontal, Trash2 } from 'lucide-react'

import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'

import type { TeamMember, TeamViewTab } from './teamMembers'
import { useMemberActions } from './useMemberActions'

export function TeamMemberCommands({
  member,
  title,
  tab,
  recordLabel,
  onTab
}: {
  member: TeamMember
  title: string
  tab: TeamViewTab
  /** 第一档的名字：对话、执行，或事项跟进的会话。 */
  recordLabel: string
  onTab: (tab: TeamViewTab) => void
}): null {
  const { t } = useTranslation()
  const actions = useMemberActions(member)
  const id = member.cfg?.id ?? ''
  const none = (): void => undefined
  const other: TeamViewTab = tab === 'settings' ? 'record' : 'settings'
  useRegisterPaletteCommands(
    'agent',
    [
      {
        id: `agentRun:${id}`,
        label: t('agentSettings.header.tryRun'),
        keywords: ['run now agent', '运行'],
        icon: Play,
        enabled: actions.run !== null,
        run: actions.run ?? none
      },
      {
        id: `agentToggle:${id}`,
        label: t(
          member.cfg?.enabled ? 'palette.commands.agentDisable' : 'palette.commands.agentEnable'
        ),
        keywords: ['enable disable turn on off agent', '启用 停用 开关'],
        icon: Power,
        enabled: actions.toggle !== null,
        run: actions.toggle ?? none
      },
      {
        id: `agentTab:${other}`,
        label: t('palette.commands.agentTab', {
          tab: other === 'settings' ? t('team.tabs.settings') : recordLabel
        }),
        keywords: ['switch view tab settings records', '切换'],
        icon: SlidersHorizontal,
        enabled: member.tabs.includes(other),
        run: () => onTab(other)
      },
      {
        id: `agentAddTrigger:${id}`,
        label: t('agents.custom.trigger.add'),
        keywords: ['add trigger when schedule event', '触发 条件 定时 事件'],
        icon: Plus,
        enabled: actions.addTrigger !== null,
        run: actions.addTrigger ?? none
      },
      {
        id: `agentExport:${id}`,
        label: t('agents.custom.export'),
        keywords: ['export agent json download', '导出 下载'],
        icon: Download,
        enabled: actions.exportConfig !== null,
        run: actions.exportConfig ?? none
      },
      {
        id: `agentDelete:${id}`,
        label: t('palette.commands.agentDelete'),
        keywords: ['delete remove agent', '删除'],
        icon: Trash2,
        enabled: actions.remove !== null,
        run: actions.remove ?? none
      }
    ],
    { title: t('palette.context.agent', { name: title }) }
  )
  return null
}
