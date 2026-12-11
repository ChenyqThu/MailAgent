// 「立即运行」的回执：已开始 / 今天次数用完没执行 / 没能开始；报告类同步生成，直接报结果。

import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import type { ReportAgentConfig } from '@shared/api/types'
import { runErrorText } from '@shared/lib/runErrorText'
import { toastFailure } from '@shared/lib/toastFailure'
import { navigateToReport } from '@shared/navigation/registry'
import { toastInfo, useToastStore } from '@shared/state/toast'

import { useRunNow } from './hooks'
import { navigateToTeamRecordKey } from './navigation'
import { hasUnsaved } from './settings/settingsDraft'

const VIEW_TOAST_MS = 8_000

type RunTarget = Pick<ReportAgentConfig, 'id' | 'title' | 'type'>

/** 按行启动。自定义 Agent 有没保存的修改时不运行：跑的会是保存过的旧设置。 */
export function useRunAgent(): { start: (agent: RunTarget) => void; isRunning: boolean } {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { run, isRunning } = useRunNow()

  const start = async (agent: RunTarget): Promise<void> => {
    if (isRunning) return
    if (agent.type === 'custom' && hasUnsaved(agent.id)) {
      toastInfo(t('agents.custom.runNeedsSave'))
      return
    }
    const { id, title: name } = agent
    const push = useToastStore.getState().push
    if (agent.type === 'custom') {
      const { jobId, skipped } = await run(id, { type: 'custom' })
      if (skipped) {
        toastInfo(t('agents.custom.runs.skippedHint'))
        return
      }
      push({
        variant: 'success',
        title: t('agentSettings.header.runStarted', { name }),
        ttlMs: VIEW_TOAST_MS,
        action:
          jobId == null
            ? undefined
            : {
                label: t('agents.custom.runs.viewRecord'),
                onClick: () => navigateToTeamRecordKey(navigate, id, `run:${jobId}`)
              }
      })
      return
    }
    const result = await run(id)
    if (result.status === 'ready') {
      push({
        variant: 'success',
        title: t('agentSettings.header.reportReady'),
        ttlMs: VIEW_TOAST_MS,
        action: {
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
        detail: result.error ? runErrorText(result.error, t) : null
      })
    }
  }

  return {
    start: (agent) => {
      start(agent).catch((error: unknown) => {
        toastFailure({
          title:
            agent.type === 'custom'
              ? t('agentSettings.header.runFailed', { name: agent.title })
              : t('agentSettings.header.reportFailed'),
          error,
          t
        })
      })
    },
    isRunning
  }
}

export function useRunNowWithFeedback(agent: RunTarget | null): {
  start: () => void
  isRunning: boolean
} {
  const { start, isRunning } = useRunAgent()
  return { start: () => agent && start(agent), isRunning }
}
