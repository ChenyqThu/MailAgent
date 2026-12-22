// 盯着标签条上打开的那些资料库文件：名字变了标签跟着变，文件没了就把标签关掉。

import { useEffect, useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueries } from '@tanstack/react-query'
import { useShallow } from 'zustand/react/shallow'

import type { LibraryFileDetail } from '@shared/api/types/library'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { errorKindOf } from '@shared/lib/describeError'
import { selectedTabIn, useTabWorkspace } from '@shared/state/tab-workspace'
import { closeObjectTab, setObjectTabTitle } from '@shared/state/tab-workspace-bridge'
import { toastInfo } from '@shared/state/toast'

import { displayName, LIBRARY_TRASH_HIDE_SCOPE } from './fileMeta'
import { fetchDetail, libQk, useLibraryApi } from './hooks'
import { isUnderHiddenFolder, LIBRARY_FOLDER_HIDE_SCOPE } from './useLibraryFolderActions'

/** 停在资料库的哪个文件标签上。 */
export function useSelectedFileId(): number | null {
  return useTabWorkspace((s) => {
    const tab = selectedTabIn(s, 'library')
    return tab?.kind === 'file' ? tab.targetId : null
  })
}

/** `onLost`：正看着的文件没了，标签关掉之前调用。`trashed` = 它在废纸篓里，还能看。
 *  返回正看着的那个文件标签的详情。 */
export function useLibraryFileTabs(
  onLost: (fileId: number, trashed: boolean) => void
): LibraryFileDetail | undefined {
  const { t } = useTranslation()
  const api = useLibraryApi()
  const ids = useTabWorkspace(
    useShallow((s) => s.tabs.filter((tab) => tab.kind === 'file').map((tab) => tab.targetId))
  )
  const selectedId = useSelectedFileId()
  const trashingFiles = useDeferredHidden(LIBRARY_TRASH_HIDE_SCOPE)
  const trashingFolders = useDeferredHidden(LIBRARY_FOLDER_HIDE_SCOPE)
  const details = useQueries({
    queries: ids.map((id) => ({
      queryKey: libQk.file({ id }),
      queryFn: () => fetchDetail(api, { id }),
      staleTime: 60_000
    }))
  })

  const files = useMemo(
    () =>
      ids.map((id, i) => {
        const { data, error, isFetching } = details[i]
        const removing =
          trashingFiles.has(String(id)) ||
          (data !== undefined && isUnderHiddenFolder(data.parent_path, trashingFolders))
        return {
          id,
          title: data === undefined ? '' : displayName(data),
          removing,
          // 正在重读时手上的结果可能是旧的：刚恢复的文件会被当成还在废纸篓里。
          trashed: !isFetching && data?.status === 'trashed',
          missing: !isFetching && error !== null && errorKindOf(error) === 'notFound'
        }
      }),
    [details, ids, trashingFiles, trashingFolders]
  )

  useEffect(() => {
    for (const { id, title, removing, trashed, missing } of files) {
      if (!removing && !trashed && !missing) {
        setObjectTabTitle('file', id, title)
        continue
      }
      if (id === selectedId) {
        onLost(id, trashed && !removing)
        if (missing && !removing) toastInfo(t('library.deeplink.missingToast'))
      }
      closeObjectTab('file', id, { reopenable: false })
    }
  }, [files, onLost, selectedId, t])

  return details[ids.indexOf(selectedId ?? -1)]?.data
}
