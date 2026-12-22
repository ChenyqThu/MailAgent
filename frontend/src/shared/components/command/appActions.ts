// 带结果提示的几个全局动作：⌘K、设置页和 Mac 菜单栏共用。

import type { useNavigate } from '@tanstack/react-router'
import type { TFunction } from 'i18next'

import { useMatterWorkspace } from '@shared/components/matters/matterWorkspaceStore'
import type { useMailApi } from '@shared/hooks/useMailApi'
import { toastFailure } from '@shared/lib/toastFailure'
import { navigateToDomain } from '@shared/navigation/domain-location'
import { toastInfo, toastSuccess } from '@shared/state/toast'
import { setUpdaterStatus, updaterStateLabelKey } from '@shared/state/updater'

type MailApi = ReturnType<typeof useMailApi>

export function openNewMatter(navigate: ReturnType<typeof useNavigate>): void {
  // 先请求弹窗再跳转：事项页挂载时读到请求就打开它。
  useMatterWorkspace.getState().openCreate()
  navigateToDomain(navigate, 'matters')
}

export async function checkForUpdate(api: MailApi, t: TFunction): Promise<void> {
  toastInfo(t('settings.update.checking'))
  try {
    const status = await api.updater.check()
    setUpdaterStatus(status)
    if (status.state === 'error') throw new Error(status.message ?? '')
    const notify = status.state === 'not-available' ? toastSuccess : toastInfo
    notify(
      t(updaterStateLabelKey(status.state), {
        version: status.latestVersion ?? '',
        percent: Math.round(status.downloadPercent ?? 0)
      })
    )
  } catch (err) {
    toastFailure({ title: t('palette.commands.checkUpdateFailed'), error: err, t })
  }
}

export async function exportDiagnostics(api: MailApi, t: TFunction): Promise<void> {
  if (!api.admin.exportDiagnostics) return
  try {
    const result = await api.admin.exportDiagnostics()
    // saved=false 是用户取消了保存对话框，不提示。
    if (result.saved) {
      toastSuccess(t('settings.general.diagnostics.saved', { defaultValue: '诊断包已保存' }))
    }
  } catch (err) {
    toastFailure({ title: t('settings.general.diagnostics.failed'), error: err, t })
  }
}
