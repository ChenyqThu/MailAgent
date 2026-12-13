// 当前成员在 ⌘K 里的命令：立即运行、启用 / 停用、切换视图档；自定义 Agent 另有删除、导出和
// 添加触发条件。不渲染任何东西。

import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'
import { Download, Play, Plus, Power, SlidersHorizontal, Trash2 } from 'lucide-react'

import type { ReportAgentConfig } from '@shared/api/types'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import { toastFailure } from '@shared/lib/toastFailure'

import { canRunNow } from '../agentRun'
import { exportAgentConfig } from '../exportAgentConfig'
import { navigateToAgentSettingsField, useAgentsNavigation } from '../navigation'
import { useDeferredDeleteAgent } from '../useDeferredDeleteAgent'
import { useHasUnsaved } from '../settings/settingsDraft'
import { useAgentEnabled } from '../settings/useAgentEnabled'
import { useRunAgent } from '../useRunNowWithFeedback'
import type { TeamMember, TeamViewTab } from './teamMembers'

/** 没有配置行的成员（主助手、事项跟进）只用得到空值，相关命令对它们不出现。 */
const NO_CONFIG: Pick<ReportAgentConfig, 'id' | 'title' | 'enabled'> = {
  id: '',
  title: '',
  enabled: false
}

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
  const { cfg } = member
  const agent = cfg ?? NO_CONFIG
  const enable = useAgentEnabled(agent, useHasUnsaved(agent.id))
  const runAgent = useRunAgent()
  const deleteAgent = useDeferredDeleteAgent()
  const navigate = useNavigate()
  const custom = cfg?.type === 'custom' ? cfg : null
  const other: TeamViewTab = tab === 'settings' ? 'record' : 'settings'
  useRegisterPaletteCommands(
    'agent',
    [
      {
        id: `agentRun:${agent.id}`,
        label: t('agentSettings.header.tryRun'),
        keywords: ['run now agent', '运行'],
        icon: Play,
        enabled: canRunNow(cfg),
        run: () => {
          if (cfg) runAgent.start(cfg)
        }
      },
      {
        id: `agentToggle:${agent.id}`,
        label: t(agent.enabled ? 'palette.commands.agentDisable' : 'palette.commands.agentEnable'),
        keywords: ['enable disable turn on off agent', '启用 停用 开关'],
        icon: Power,
        // 预处理跟随全局设置，要在它的设置页里改并保存。
        enabled: cfg !== null && cfg.type !== 'preprocess',
        run: () => enable.onChange(!agent.enabled)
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
        id: `agentAddTrigger:${agent.id}`,
        label: t('agents.custom.trigger.add'),
        keywords: ['add trigger when schedule event', '触发 条件 定时 事件'],
        icon: Plus,
        enabled: custom !== null,
        run: () => {
          if (custom) navigateToAgentSettingsField(navigate, custom.id, 'trigger')
        }
      },
      {
        id: `agentExport:${agent.id}`,
        label: t('agents.custom.export'),
        keywords: ['export agent json download', '导出 下载'],
        icon: Download,
        enabled: custom !== null,
        run: () => {
          if (!custom) return
          exportAgentConfig(custom).catch((error: unknown) =>
            toastFailure({
              title: t('agents.custom.exportFailed', { name: custom.title }),
              error,
              t
            })
          )
        }
      },
      {
        // 可撤销（8 秒内），和设置页底部的「删除」是同一条路。
        id: `agentDelete:${agent.id}`,
        label: t('palette.commands.agentDelete'),
        keywords: ['delete remove agent', '删除'],
        icon: Trash2,
        enabled: custom !== null,
        run: () => {
          if (custom)
            deleteAgent(custom, {
              onUndo: () => useAgentsNavigation.getState().openConfig(custom.id)
            })
        }
      }
    ],
    { title: t('palette.context.agent', { name: title }) }
  )
  return null
}
