// 文件夹的新建 / 改名 / 移到废纸篓。树的节点菜单、文件夹工具条和「移到…」对话框共用这一份。
//
// 移到废纸篓走 deferCommit：撤销窗口里文件夹先从树和列表里藏起来，到期才真的把里面的文件逐个
// 移进废纸篓（各自可以从废纸篓恢复）。只有库内的文件夹能这样删；挂载的文件夹是用户自己的目录。

import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import type { LibraryFolderNode } from '@shared/api/types/library'
import { deferCommit, offerUndo } from '@shared/lib/deferredCommit'
import { TRASH_SLUG } from '@shared/libraryConstants'
import { toastSuccess } from '@shared/state/toast'

import { toastLibraryFailure } from './failure'
import { pathLabels } from './fileMeta'
import { FolderNameDialog } from './FolderNameDialog'
import { useInvalidateLibrary, useLibraryApi } from './hooks'

/** 撤销窗口里藏起来的文件夹（按虚拟路径）。 */
export const LIBRARY_FOLDER_HIDE_SCOPE = 'library-folder-trash'

/** `path` 本身或它的某一层上级在 `hidden` 里。 */
export function isUnderHiddenFolder(path: string, hidden: ReadonlySet<string>): boolean {
  if (hidden.size === 0) return false
  for (const folder of hidden) if (path === folder || path.startsWith(`${folder}/`)) return true
  return false
}

function parentOf(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf('/')))
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

export interface LibraryFolderActions {
  /** 在 `parentPath` 下新建文件夹；建好后交给 `onCreated`（调用方展开并选中它）。 */
  create(parentPath: string, onCreated?: (folder: LibraryFolderNode) => void): void
  rename(path: string): void
  trash(path: string): void
  dialog: ReactNode
}

export function useLibraryFolderActions(
  handlers: {
    /** 改名之后：正停在旧路径里的话，跟到新路径。 */
    onRenamed?(from: string, to: string): void
    /** 删掉的文件夹（或它的上级）正被选中时，退回上一级。 */
    onTrashed?(path: string): void
  } = {}
): LibraryFolderActions {
  const { t } = useTranslation()
  const api = useLibraryApi()
  const invalidate = useInvalidateLibrary()
  const [dialog, setDialog] = useState<
    | { kind: 'create'; parentPath: string; onCreated?: (folder: LibraryFolderNode) => void }
    | { kind: 'rename'; path: string }
    | null
  >(null)
  const { onRenamed, onTrashed } = handlers

  const renameTo = useCallback(
    async (path: string, name: string): Promise<string> => {
      const renamed = await api.renameFolder(path, name)
      await invalidate.changed({ folders: [parentOf(path), path, renamed.path] })
      onRenamed?.(path, renamed.path)
      return renamed.path
    },
    [api, invalidate, onRenamed]
  )

  const trash = useCallback(
    (path: string): void => {
      const name = pathLabels(path, t).at(-1) ?? nameOf(path)
      onTrashed?.(path)
      deferCommit({
        title: t('library.folderName.trashedToast', { name }),
        hide: { scope: LIBRARY_FOLDER_HIDE_SCOPE, ids: [path] },
        commit: async () => {
          const result = await api.trashFolder(path)
          await invalidate.changed({ folders: [parentOf(path), path, TRASH_SLUG] })
          if (!result.removed) toastSuccess(t('library.folderName.keptUnindexed', { name }))
        },
        onError: (err) => toastLibraryFailure(t('library.folderName.trashFailed'), err, t)
      })
    },
    [api, invalidate, onTrashed, t]
  )

  const node = useMemo(
    () =>
      dialog === null ? null : dialog.kind === 'create' ? (
        <FolderNameDialog
          key={`create:${dialog.parentPath}`}
          title={t('library.folderName.createTitle')}
          confirmLabel={t('library.folderName.create')}
          initial={t('library.folderName.untitled')}
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            const created = await api.createFolder(dialog.parentPath, name)
            await invalidate.changed({ folders: [dialog.parentPath] })
            dialog.onCreated?.(created)
          }}
        />
      ) : (
        <FolderNameDialog
          key={`rename:${dialog.path}`}
          title={t('library.folderName.renameTitle')}
          confirmLabel={t('library.folderName.rename')}
          initial={nameOf(dialog.path)}
          current={nameOf(dialog.path)}
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            const from = dialog.path
            const to = await renameTo(from, name)
            offerUndo({
              title: t('library.folderName.renamedToast', { name: nameOf(to) }),
              undo: async () => {
                await renameTo(to, nameOf(from))
              },
              onUndoError: (err) => toastLibraryFailure(t('undo.failed'), err, t)
            })
          }}
        />
      ),
    [api, dialog, invalidate, renameTo, t]
  )

  return useMemo(
    () => ({
      create: (parentPath, onCreated) => setDialog({ kind: 'create', parentPath, onCreated }),
      rename: (path) => setDialog({ kind: 'rename', path }),
      trash,
      dialog: node
    }),
    [node, trash]
  )
}
