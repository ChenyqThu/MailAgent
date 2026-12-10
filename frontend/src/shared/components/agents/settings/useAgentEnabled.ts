// 页头「启用此 Agent」：拨动即生效，可撤销。只写 enabled 这一列，别的设置仍随「保存」提交。
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type { ReportAgentConfig } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { offerUndo } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { useToastStore } from '@shared/state/toast'

/** 每位成员最近一条启用 / 停用提示。再次拨动时收掉旧的，免得两条「撤销」同时留着。 */
const lastToast = new Map<string, number>()

export function useAgentEnabled(
  cfg: Pick<ReportAgentConfig, 'id' | 'title' | 'enabled'>,
  hasUnsaved: boolean
): { on: boolean; onChange: (on: boolean) => void } {
  const { t } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()
  const show = (enabled: boolean): void => {
    qc.setQueryData<ReportAgentConfig[]>(qk.report.config(), (rows) =>
      rows?.map((row) => (row.id === cfg.id ? { ...row, enabled } : row))
    )
  }
  // 不用 useOptimisticMutation 的缓存回滚和 undo：它们把整份配置退回拨动前的快照，期间存下的
  // 授权改动会跟着倒退。这里来回都只改 enabled。
  const write = async (enabled: boolean): Promise<void> => {
    await qc.cancelQueries({ queryKey: qk.report.config() })
    show(enabled)
    try {
      await api.report.setConfig(cfg.id, { enabled })
    } catch (error) {
      show(!enabled)
      throw error
    } finally {
      void qc.invalidateQueries({ queryKey: qk.report.config() })
    }
  }
  const toggle = useOptimisticMutation({
    mutationFn: write,
    optimistic: () => [],
    errorTitle: t('agentSettings.enableFailed', { name: cfg.title }),
    onSuccess: (_void, enabled) => {
      const previous = lastToast.get(cfg.id)
      if (previous !== undefined) useToastStore.getState().dismiss(previous)
      lastToast.set(
        cfg.id,
        offerUndo({
          title: t(enabled ? 'agentSettings.enabledToast' : 'agentSettings.disabledToast', {
            name: cfg.title
          }),
          detail: enabled && hasUnsaved ? t('agentSettings.enabledUnsavedDetail') : undefined,
          undo: () => write(!enabled)
        })
      )
    }
  })
  return {
    on: cfg.enabled,
    // 上一次还没写完时不接受新的拨动，免得两次写入先后颠倒。
    onChange: (enabled) => {
      if (!toggle.isPending) toggle.mutate(enabled)
    }
  }
}
