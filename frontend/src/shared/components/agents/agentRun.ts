// 能不能「立即运行」的判断，⌘K、团队页顶部条、成员菜单和失败的记录共用。

import type { ReportAgentConfig } from '@shared/api/types'

import { readTriggerForm, whenMode } from './settings/customTriggerForm'

/** 现在能不能手动运行：自定义 Agent 要已启用，且不是「不定时」。 */
export function canRunNow(
  cfg: Pick<ReportAgentConfig, 'type' | 'enabled' | 'trigger'> | null
): boolean {
  if (cfg?.type === 'report') return true
  return (
    cfg?.type === 'custom' && cfg.enabled && whenMode(readTriggerForm(cfg.trigger)) !== 'manual'
  )
}

/** 只差「启用」这一步就能运行。 */
export function runNeedsEnable(
  cfg: Pick<ReportAgentConfig, 'type' | 'enabled' | 'trigger'> | null
): boolean {
  return cfg !== null && !canRunNow(cfg) && canRunNow({ ...cfg, enabled: true })
}
