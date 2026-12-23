// 「立即运行」的回执：已开始 / 今天次数用完没执行 / 没能开始；报告类同步生成，直接报结果。

import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import type { ReportAgentConfig, ReportCadence } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { commitDeferredFor, isDeferredHidden } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { navigateToReport } from '@shared/navigation/registry'
import { useDetachedMode } from '@shared/state/detached-mode'
import { toastInfo, useToastStore } from '@shared/state/toast'

import { DEFAULT_MAX_RUNS_PER_DAY } from './custom-agent/shared'
import { REPORT_HIDE_SCOPE } from './hideScope'
import { useRunNow } from './hooks'
import { navigateToAgentSettingsField, navigateToTeamRecordKey } from './navigation'
import { fetchLatestReport, isReportGenerating, isRunPending, useAgentRunning } from './reportRuns'
import { hasUnsaved } from './settings/settingsDraft'

const VIEW_TOAST_MS = 8_000

type RunTarget = Pick<ReportAgentConfig, 'id' | 'title' | 'type'>

export interface StartOptions {
  /** 只对报告类有用，默认按 Agent 自己的周期。 */
  cadence?: ReportCadence
  /** 报告生成好了。返回 true 表示已经把人带到那一份，提示里就不再放「查看报告」。 */
  onReady?: (reportId: string) => boolean
  /** 自定义 Agent 的这次运行已经开始。返回 true 表示已经打开它，提示里就不再放「查看执行记录」。 */
  onStarted?: (jobId: number) => boolean
}

/** 按行启动。自定义 Agent 有没保存的修改时不运行：跑的会是保存过的旧设置。
 *  同一个 Agent 已经在运行（不管从哪里触发的）时只说明，不再发一次。 */
export function useRunAgent(): { start: (agent: RunTarget, opts?: StartOptions) => void } {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const api = useMailApi()
  const qc = useQueryClient()
  const { run } = useRunNow()

  const sayGenerating = (name: string): void =>
    void toastInfo(t('agents.reports.alreadyGenerating', { name }))

  const start = async (agent: RunTarget, opts: StartOptions): Promise<void> => {
    if (isRunPending(qc, agent.id)) {
      if (agent.type === 'report') sayGenerating(agent.title)
      return
    }
    if (agent.type === 'custom' && hasUnsaved(agent.id)) {
      toastInfo(t('agents.custom.runNeedsSave'))
      return
    }
    const { id, title: name } = agent
    const push = useToastStore.getState().push
    if (agent.type === 'custom') {
      const { jobId, skipped } = await run(id, { type: 'custom' })
      if (skipped) {
        const limit =
          qc
            .getQueryData<ReportAgentConfig[]>(qk.report.config())
            ?.find((row) => row.id === id)?.budget?.max_runs_per_day ?? DEFAULT_MAX_RUNS_PER_DAY
        push({
          variant: 'info',
          title: t('agents.custom.runs.skippedToday', { n: limit }),
          ttlMs: VIEW_TOAST_MS,
          action: useDetachedMode.getState().isDetached
            ? undefined
            : {
                label: t('agents.custom.runs.raiseLimit'),
                onClick: () => navigateToAgentSettingsField(navigate, id, 'maxRunsPerDay')
              }
        })
        return
      }
      const opened = jobId != null && (opts.onStarted?.(jobId) ?? false)
      push({
        variant: 'success',
        title: t('agentSettings.header.runStarted', { name }),
        ttlMs: VIEW_TOAST_MS,
        // 独立窗口里没有团队页可跳。
        action:
          opened || jobId == null || useDetachedMode.getState().isDetached
            ? undefined
            : {
                label: t('agents.custom.runs.viewRecord'),
                onClick: () => navigateToTeamRecordKey(navigate, id, `run:${jobId}`)
              }
      })
      return
    }
    // 定时任务或别的窗口也可能正在生成，问一次后端。问不到就照常运行，由运行本身报错。
    const latest = await fetchLatestReport(api, id).catch(() => null)
    if (latest && isDeferredHidden(REPORT_HIDE_SCOPE, latest.id)) {
      // 同一期重做用的是同一个 id：不先删完，到期的删除会把新的一起删掉。
      await commitDeferredFor(REPORT_HIDE_SCOPE, latest.id)
    } else if (isReportGenerating(latest)) {
      // 写进缓存，各处的「正在生成」随之亮起并开始轮询。
      qc.setQueryData(qk.report.latest(id), latest)
      void qc.invalidateQueries({ queryKey: qk.report.list() })
      sayGenerating(name)
      return
    }
    // 等待期间可能又点了一次。
    if (isRunPending(qc, id)) return
    const result = await run(id, { cadence: opts.cadence })
    if (result.status === 'ready') {
      const shown = opts.onReady?.(result.report_id) ?? false
      push({
        variant: 'success',
        title: t('agentSettings.header.reportReady'),
        ttlMs: VIEW_TOAST_MS,
        action: shown
          ? undefined
          : {
              label: t('agentSettings.header.viewReport'),
              onClick: () => navigateToReport(navigate, result.report_id)
            }
      })
    } else if (result.status === 'empty') {
      toastInfo(t('agentSettings.header.reportEmpty'))
    } else if (result.status === 'failed') {
      toastFailure({
        title: t('agentSettings.header.reportFailed'),
        error: result.error ?? '',
        t,
        detail: t('agents.reports.failedHint')
      })
    }
  }

  return {
    start: (agent, opts = {}) => {
      start(agent, opts).catch((error: unknown) => {
        toastFailure({
          title:
            agent.type === 'custom'
              ? t('agentSettings.header.runFailed', { name: agent.title })
              : t('agentSettings.header.reportFailed'),
          error,
          t
        })
      })
    }
  }
}

export function useRunNowWithFeedback(agent: RunTarget | null): {
  start: (opts?: StartOptions) => void
  isRunning: boolean
} {
  const { start } = useRunAgent()
  const isRunning = useAgentRunning(agent)
  return { start: (opts) => agent && start(agent, opts), isRunning }
}
