import type { TFunction } from 'i18next'

import type { ReportListItem } from '@shared/api/types'

/** 列表行的抬头同款：自定义报告写 Agent 名，按周期生成的写「日报 08/27」。 */
export function reportNameOf(
  item: ReportListItem,
  agentNames: Readonly<Record<string, string>>,
  t: TFunction
): string {
  return item.cadence === 'custom'
    ? (agentNames[item.agent_id] ?? item.agent_id)
    : `${t(`agents.cadence.${item.cadence}`)} ${item.report_date.slice(5).replace('-', '/')}`
}
