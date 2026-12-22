import type { TFunction } from 'i18next'

import type { ReportAgentConfig } from '@shared/api/types'

export const BUILTIN_EXECUTOR = 'matter_followup'

/** 谁来做的显示名。列表里已经没有的（停用或删掉的自定义 Agent）用通用说法，不露编号。 */
export function executorLabel(
  id: string | null | undefined,
  agents: readonly ReportAgentConfig[],
  t: TFunction
): string {
  if (!id || id === BUILTIN_EXECUTOR) return t('matters.dispatch.builtinExecutor')
  return agents.find((agent) => agent.id === id)?.title || t('matters.dispatch.customExecutor')
}
