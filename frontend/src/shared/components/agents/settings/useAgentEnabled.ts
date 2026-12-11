// 页头「启用此 Agent」：拨动即生效，可撤销。只写 enabled 这一列，别的设置仍随「保存」提交。
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type { ReportAgentConfig } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { offerUndo } from '@shared/lib/deferredCommit'
import { inOrder } from '@shared/lib/inOrder'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { useToastStore } from '@shared/state/toast'

/** 每位成员最近一条启用 / 停用提示。再次拨动时收掉旧的，免得两条「撤销」同时留着。 */
const lastToast = new Map<string, number>()

/** 每位成员还没结束的写入：最新一次的编号，以及后台确认过的开关值。全部结束后移除。 */
const inFlight = new Map<string, { latest: number; confirmed: boolean }>()
let lastWrite = 0

export function useAgentEnabled(
  cfg: Pick<ReportAgentConfig, 'id' | 'title' | 'enabled'>,
  hasUnsaved: boolean
): { on: boolean; onChange: (on: boolean) => void } {
  const { t } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()
  // 只改 enabled，不整份回滚：整份配置退回拨动前的快照时，期间存下的授权改动会跟着倒退。
  const show = (enabled: boolean): void => {
    qc.setQueryData<ReportAgentConfig[]>(qk.report.config(), (rows) =>
      rows?.map((row) => (row.id === cfg.id ? { ...row, enabled } : row))
    )
  }
  /** 连着拨或撤销时按先后顺序写。只有最新一次决定界面：失败退回后台确认过的值。返回这次写完后
   *  是不是仍为最新一次。 */
  const write = async (enabled: boolean): Promise<boolean> => {
    const id = ++lastWrite
    const state = inFlight.get(cfg.id) ?? { latest: id, confirmed: !enabled }
    state.latest = id
    inFlight.set(cfg.id, state)
    const superseded = (): boolean => state.latest !== id
    const reading = qc.cancelQueries({ queryKey: qk.report.config() })
    show(enabled)
    try {
      await inOrder(`agent-enabled:${cfg.id}`, async () => {
        await reading
        await api.report.setConfig(cfg.id, { enabled })
      })
      state.confirmed = enabled
    } catch (error) {
      if (superseded()) return false
      show(state.confirmed)
      throw error
    } finally {
      if (!superseded()) {
        inFlight.delete(cfg.id)
        void qc.invalidateQueries({ queryKey: qk.report.config() })
      }
    }
    return !superseded()
  }
  const onChange = async (enabled: boolean): Promise<void> => {
    const previous = lastToast.get(cfg.id)
    if (previous !== undefined) useToastStore.getState().dismiss(previous)
    try {
      if (!(await write(enabled))) return
    } catch (error) {
      toastFailure({ title: t('agentSettings.enableFailed', { name: cfg.title }), error, t })
      return
    }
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
  return { on: cfg.enabled, onChange: (enabled) => void onChange(enabled) }
}
