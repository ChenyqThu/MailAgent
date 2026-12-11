// ⌘K 里「立即运行」的两处入口（当前成员、全局按名字找）共用的判断。

import type { ReportAgentConfig } from '@shared/api/types'

import { readTriggerForm, whenMode } from './settings/customTriggerForm'

/** 现在能不能手动运行，同设置页页头的「立即运行」：自定义 Agent 要已启用，且不是「不定时」。 */
export function canRunNow(
  cfg: Pick<ReportAgentConfig, 'type' | 'enabled' | 'trigger'> | null
): boolean {
  if (cfg?.type === 'report') return true
  return (
    cfg?.type === 'custom' && cfg.enabled && whenMode(readTriggerForm(cfg.trigger)) !== 'manual'
  )
}
