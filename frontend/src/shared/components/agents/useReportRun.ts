// 报告详情上那个「再跑一次」按钮：叫什么、能不能点、点了会发生什么。报告页和独立窗口共用。

import { useEffect, useRef } from 'react'

import type { ReportListItem } from '@shared/api/types'
import { useNowTick } from '@shared/hooks/useNowTick'

import { canRunNow } from './agentRun'
import { useReportConfig } from './hooks'
import { currentIssueDate, useAgentRunning } from './reportRuns'
import { useRunAgent } from './useRunNowWithFeedback'

export interface ReportRun {
  /** regenerate：重做正在看的这一期；latest：看的是旧的一期，生成的是新的一期；
   *  rerun：自定义 Agent 再运行一次，写出来的是另一份报告。 */
  kind: 'regenerate' | 'latest' | 'rerun'
  busy: boolean
  start: () => void
}

/**
 * `openReport`：新一期生成好、而且还在看点击时的那一份时，切到新的一期。
 * 返回 null 表示这份报告不能再跑：在对话里写的，或者对应的 Agent 已删除、已停用。
 */
export function useReportRun(
  item: ReportListItem | null,
  openReport: (reportId: string) => void
): ReportRun | null {
  const { agents, isLoading, isError } = useReportConfig()
  const { start } = useRunAgent()
  const now = useNowTick()
  const cfg = agents.find((agent) => agent.id === item?.agent_id) ?? null
  // 配置没读出来时，按周期生成的报告照样能跑。
  const type = cfg?.type ?? (item !== null && item.cadence !== 'custom' ? 'report' : 'custom')
  const busy = useAgentRunning(item && { id: item.agent_id, type })

  const viewing = useRef<string | null>(null)
  const id = item?.id ?? null
  useEffect(() => {
    viewing.current = id
    return () => {
      viewing.current = null
    }
  }, [id])

  if (item === null || isLoading) return null
  if (item.cadence === 'custom' ? !canRunNow(cfg) : cfg === null && !isError) return null
  const kind =
    item.cadence === 'custom'
      ? 'rerun'
      : item.report_date === currentIssueDate(item.cadence, cfg, now)
        ? 'regenerate'
        : 'latest'
  return {
    kind,
    busy,
    start: () =>
      start(
        { id: item.agent_id, title: cfg?.title || item.agent_id, type },
        {
          cadence: item.cadence === 'custom' ? undefined : item.cadence,
          onReady: (reportId) => {
            // 列表刷新可能已经把页面换到新的一期。
            if (viewing.current === reportId) return true
            if (viewing.current !== item.id) return false
            openReport(reportId)
            return true
          }
        }
      )
  }
}
