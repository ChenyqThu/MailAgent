// 删除自定义 Agent：后端是硬删除（连带免审批规则），没有恢复接口，所以点删除只是先把它藏
// 起来，撤销窗口过了才真正删。

import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type { ReportAgentConfig } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { deferCommit } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'

import { AGENT_HIDE_SCOPE } from './hideScope'
import { clearSettingsDraft } from './settings/settingsDraft'

export function useDeferredDeleteAgent(): (
  agent: Pick<ReportAgentConfig, 'id' | 'title'>,
  opts?: { onUndo?: () => void }
) => void {
  const { t } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()
  return ({ id, title }, opts) => {
    deferCommit({
      title: t('agents.custom.deleted', { name: title }),
      hide: { scope: AGENT_HIDE_SCOPE, ids: [id] },
      commit: async () => {
        await api.report.deleteAgent(id)
        clearSettingsDraft(id)
        // 重拉失败时也不能让它从旧缓存里冒回来。
        qc.setQueryData<ReportAgentConfig[]>(qk.report.config(), (rows) =>
          rows?.filter((row) => row.id !== id)
        )
        await Promise.all([
          qc.invalidateQueries({ queryKey: qk.report.config() }),
          // 事项里「交给哪个 Agent」的候选是另一份缓存。
          qc.invalidateQueries({ queryKey: qk.matters.config() })
        ])
      },
      undo: opts?.onUndo,
      onError: (error) => {
        toastFailure({ title: t('agents.custom.deleteFailed', { name: title }), error, t })
        void qc.invalidateQueries({ queryKey: qk.report.config() })
      }
    })
  }
}
