// 「添加文件夹」这条流程的编排（design §8.2）：弹系统目录对话框 → 拿到绝对路径 → 交给
// `AddMountDialog` 做确认面板。二级栏树底部与设置页挂载区两个入口共用它。
//
// 与组件分文件的唯一原因是 lint 的 `react-refresh/only-export-components`：一个文件不能既导出
// 组件又导出别的东西。

import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'

import type { LibraryMount, LibraryTreeResponse } from '@shared/api/types/library'
import { toastSuccess } from '@shared/state/toast'

import { AddMountDialog } from './AddMountDialog'
import { toastLibraryFailure } from './failure'
import { libQk } from './hooks'
import { usePickMountFolder } from './mountHooks'

export interface AddMountFlow {
  /** 弹系统目录对话框；用户取消 = 什么都不发生。 */
  begin(): Promise<void>
  /** 摊在调用方的 JSX 里；没在流程中时是 `null`。 */
  dialog: ReactNode
}

/** `onAdded` 拿到新挂载根的虚拟路径（`@标签`），调用方据此展开并选中它。 */
export function useAddMountFlow(onAdded?: (path: string) => void): AddMountFlow {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const pick = usePickMountFolder()
  const [picked, setPicked] = useState<string | null>(null)

  const begin = useCallback(async (): Promise<void> => {
    try {
      const absPath = await pick(t('library.mount.add'))
      if (absPath !== null && absPath !== '') setPicked(absPath)
    } catch (err) {
      toastLibraryFailure(t('library.mount.refusedTitle'), err, t)
    }
  }, [pick, t])

  const added = useCallback(
    (mount: LibraryMount): void => {
      setPicked(null)
      toastSuccess(t('library.mount.addedToast', { label: mount.label, n: mount.file_count }))
      // 添加成功时整域已经重拉过，树里有这一根了；路径以服务端给的为准。
      const path = qc
        .getQueryData<LibraryTreeResponse>(libQk.tree())
        ?.mounts.find((m) => m.id === mount.id)?.path
      if (path !== undefined) onAdded?.(path)
    },
    [onAdded, qc, t]
  )

  return useMemo(
    () => ({
      begin,
      dialog:
        picked === null ? null : (
          <AddMountDialog absPath={picked} onClose={() => setPicked(null)} onAdded={added} />
        )
    }),
    [added, begin, picked]
  )
}
