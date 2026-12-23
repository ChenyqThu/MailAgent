// 针对一位成员的操作：⌘K 命令和成员菜单共用这一份判断。

import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'

import type { ReportAgentConfig } from '@shared/api/types'
import { toastFailure } from '@shared/lib/toastFailure'

import { canRunNow } from '../agentRun'
import { exportAgentConfig } from '../exportAgentConfig'
import { navigateToAgentSettingsField, useAgentsNavigation } from '../navigation'
import { useDeferredDeleteAgent } from '../useDeferredDeleteAgent'
import { useHasUnsaved } from '../settings/settingsDraft'
import { useAgentEnabled } from '../settings/useAgentEnabled'
import { useRunAgent } from '../useRunNowWithFeedback'
import type { TeamMember } from './teamMembers'

/** 没有配置行的成员（主助手、事项跟进）只用得到空值，相关操作对它们不出现。 */
const NO_CONFIG: Pick<ReportAgentConfig, 'id' | 'title' | 'enabled'> = {
  id: '',
  title: '',
  enabled: false
}

export interface MemberActions {
  /** 不能做的操作是 null。 */
  run: (() => void) | null
  /** 拨到另一边。预处理跟随全局设置，要在它的设置页里改并保存。 */
  toggle: (() => void) | null
  addTrigger: (() => void) | null
  exportConfig: (() => void) | null
  remove: (() => void) | null
}

export function useMemberActions(member: TeamMember): MemberActions {
  const { t } = useTranslation()
  const { cfg } = member
  const agent = cfg ?? NO_CONFIG
  const enable = useAgentEnabled(agent, useHasUnsaved(agent.id))
  const runAgent = useRunAgent()
  const deleteAgent = useDeferredDeleteAgent()
  const navigate = useNavigate()
  const custom = cfg?.type === 'custom' ? cfg : null
  return {
    run: cfg && canRunNow(cfg) ? () => runAgent.start(cfg) : null,
    toggle: cfg && cfg.type !== 'preprocess' ? () => enable.onChange(!cfg.enabled) : null,
    addTrigger: custom && (() => navigateToAgentSettingsField(navigate, custom.id, 'trigger')),
    exportConfig:
      custom &&
      (() => {
        exportAgentConfig(custom).catch((error: unknown) =>
          toastFailure({
            title: t('agents.custom.exportFailed', { name: custom.title }),
            error,
            t
          })
        )
      }),
    // 可撤销（8 秒内），和设置页底部的「删除」是同一条路。
    remove:
      custom &&
      (() =>
        deleteAgent(custom, { onUndo: () => useAgentsNavigation.getState().openConfig(custom.id) }))
  }
}
