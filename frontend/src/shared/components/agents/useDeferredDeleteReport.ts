// 删除报告：后端没有恢复接口，所以点删除只是先把它藏起来，撤销窗口过了才真正删。

import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { useMailApi } from '@shared/hooks/useMailApi'
import { deferCommit } from '@shared/lib/deferredCommit'
import { errorKindOf } from '@shared/lib/describeError'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'

import { REPORT_HIDE_SCOPE } from './hideScope'

export function useDeferredDeleteReport(): (
  id: string,
  title: string,
  opts?: { onUndo?: () => void }
) => void {
  const { t } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()
  return (id, title, opts) => {
    deferCommit({
      title: t('agents.reports.deleted', { title }),
      hide: { scope: REPORT_HIDE_SCOPE, ids: [id] },
      commit: async () => {
        try {
          await api.report.delete(id)
        } catch (error) {
          // 已经在别处删掉了，结果就是用户要的。
          if (errorKindOf(error) !== 'notFound') throw error
        }
        await Promise.all([
          qc.invalidateQueries({ queryKey: qk.report.list() }),
          qc.invalidateQueries({ queryKey: ['report', 'latest'] })
        ])
      },
      undo: opts?.onUndo,
      onError: (error) =>
        toastFailure({ title: t('agents.reports.deleteFailed', { title }), error, t })
    })
  }
}
