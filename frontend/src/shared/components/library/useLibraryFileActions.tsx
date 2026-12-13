// 文件动作的单一实现（design §2.3 动作条；mockup C11 / C12 / C13 / G4）：用系统应用打开 / 访达显示 /
// 存到资料库 / 重命名 / 移到… / 删除（→ .trash 或系统废纸篓）/ 恢复 / 立即永久删除 / 另存解析版。
// 文件夹视图的行菜单与预览面的动作条共用同一份 —— 两处各写一遍就会有两套确认框文案。
//
// 对话框由本 hook 持有，调用方把 `dialogs` 渲染一次即可。写操作成功后只重拉受影响的文件夹、树和
// 文件详情（`useInvalidateLibrary().changed`），关窗和提示都不等它。F3：另存 / 另存解析版的回执恒带「打开」深链。

import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import type { InfiniteData } from '@tanstack/react-query'

import type { LibraryFile, LibraryFolderPage } from '@shared/api/types/library'
import { ConfirmDialog } from '@shared/components/ui/ConfirmDialog'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { deferCommit, isFlushingAll, offerUndo, runUndoable } from '@shared/lib/deferredCommit'
import { caps } from '@shared/lib/caps'
import { toastFailure } from '@shared/lib/toastFailure'
import { TRASH_SLUG } from '@shared/libraryConstants'
import { useLibraryDrafts } from '@shared/state/library-drafts'
import { toastSuccess } from '@shared/state/toast'

import { useLibraryOpenToast } from './deeplink'
import { FolderPickerDialog } from './FolderPickerDialog'
import { toastLibraryFailure } from './failure'
import {
  displayPath,
  LIBRARY_MOVE_HIDE_SCOPE,
  LIBRARY_TRASH_HIDE_SCOPE,
  libraryErrorText,
  pathLabels,
  splitFilename,
  trashPathKey
} from './fileMeta'
import {
  createWithFreeName,
  settlePendingTrash,
  useDropFromFolder,
  useInvalidateLibrary,
  useLibraryApi,
  withoutFile
} from './hooks'
import {
  openLibraryTarget,
  openTargetOf,
  revealLibraryTarget,
  trashLibraryTarget
} from './libraryIpc'
import { RenameFileDialog } from './RenameFileDialog'

/** 一批几百个文件时不同时打出几百个请求，挤占同一后端上的其他读写。 */
const BATCH_CONCURRENCY = 6

/** 同 Promise.allSettled，结果顺序与输入一致；同一时刻最多 BATCH_CONCURRENCY 个在跑，
 *  关窗冲刷时不限（见 isFlushingAll）。 */
async function settleInBatches<T, R>(
  items: readonly T[],
  run: (item: T) => Promise<R>
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length)
  const limit = isFlushingAll() ? items.length : BATCH_CONCURRENCY
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      try {
        results[i] = { status: 'fulfilled', value: await run(items[i]) }
      } catch (reason) {
        results[i] = { status: 'rejected', reason }
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker())
  )
  return results
}

export interface LibraryFileActions {
  open(file: LibraryFile): void
  reveal(file: LibraryFile): void
  keep(file: LibraryFile): void
  /** 「存到资料库」的裸入口：邮件详情的附件行没有 library 行对象，只有 attachment id +
   *  文件名。与投影行的 `keep` 走同一个选择器、同一个端点、同一句带深链的回执。 */
  keepAttachment(target: { attachmentId: number; filename: string }): void
  move(file: LibraryFile): void
  /** 多选的「移到…」：选好位置后整批进一次撤销窗口，窗口结束才真正移动。没移成的留在原处。 */
  moveMany(files: readonly LibraryFile[]): void
  rename(file: LibraryFile): void
  /** 不开对话框直接改名（编辑页头部的文件名框、首次保存时按标题自动命名）。回执里可撤销；失败抛错。 */
  renameTo(file: LibraryFile, filename: string): Promise<void>
  /** `quiet`：只移走、给撤销，不触发 `onTrashed`（不把用户从当前页面带走）。 */
  trash(file: LibraryFile, options?: { quiet?: boolean }): void
  /** 多选的「移到废纸篓」：整批一条撤销。本机文件夹（挂载区）的文件进系统废纸篓、撤不回来，
   *  不在批量里，调用方要先用 `batchTrashable` 筛过并说明。 */
  trashMany(files: readonly LibraryFile[]): void
  restore(file: LibraryFile): void
  purge(file: LibraryFile): void
  /** 「另存解析版为 markdown」：`source='derived'`、`source_ref=原文件 id`，此后独立演化。 */
  saveParsedMarkdown(file: LibraryFile, markdown: string): void
  /** 正在恢复的文件：这期间「恢复」按钮要禁用，重复提交会报错。 */
  restoringIds: ReadonlySet<number>
  dialogs: ReactNode
}

export interface LibraryFileActionHandlers {
  onMoved?(file: LibraryFile): void
  onTrashed?(file: LibraryFile): void
  /** 撤销「移到废纸篓」之后：把用户带回这个文件。 */
  onRestored?(file: LibraryFile): void
  onPurged?(file: LibraryFile): void
  onKept?(file: LibraryFile): void
  onDerived?(file: LibraryFile): void
}

/** `trash` 只用于挂载区的文件（进系统废纸篓）；库内文件直接移走，给撤销。 */
type Confirm = { kind: 'trash' | 'purge'; file: LibraryFile }

interface MoveVariables {
  fileId: number
  filename: string
  fromPath: string
  targetPath: string
}

/** 选择器的目标已经归一成「要往哪个端点发什么」：`keep` 只需要 attachment id，`move` 只需要
 *  file id。对话框自己只吃 `{filename, path}`（`path` 仅 move 的「从 → 到」预览用得着）。 */
type PickerTarget =
  | { mode: 'keep'; attachmentId: number; filename: string; path?: string }
  | { mode: 'move'; fileId: number; filename: string; path: string; parentPath: string }
  | { mode: 'move-many'; files: readonly LibraryFile[]; parentPath: string }

/** 能进批量「移到废纸篓」的文件：库内文件。挂载区的进系统废纸篓、要逐个确认。 */
export function batchTrashable(file: LibraryFile): boolean {
  return file.id !== null && file.mount_id === 0
}

export function useLibraryFileActions(handlers: LibraryFileActionHandlers = {}): LibraryFileActions {
  const { t } = useTranslation()
  const api = useLibraryApi()
  const invalidate = useInvalidateLibrary()
  const dropFromFolder = useDropFromFolder()
  const openToast = useLibraryOpenToast()
  const [picker, setPicker] = useState<PickerTarget | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const [renaming, setRenaming] = useState<LibraryFile | null>(null)
  const [busy, setBusy] = useState(false)
  const [restoringIds, setRestoringIds] = useState<ReadonlySet<number>>(() => new Set())

  const open = useCallback(
    (file: LibraryFile): void => {
      const target = openTargetOf(file)
      if (!target) return
      // 网页版没有系统应用可用：下载原件。
      if (!caps.nativeFiles) {
        const link = document.createElement('a')
        link.href =
          target.kind === 'file'
            ? api.inlineUrl(target.fileId)
            : target.kind === 'attachment'
              ? api.attachmentInlineUrl(target.attachmentId)
              : ''
        link.download = file.filename
        link.click()
        return
      }
      void openLibraryTarget(target).then((result) => {
        if (!result.ok) toastLibraryFailure(t('library.toast.openFailed'), result, t)
      })
    },
    [api, t]
  )

  const reveal = useCallback(
    (file: LibraryFile): void => {
      const target = openTargetOf(file)
      if (!target) return
      void revealLibraryTarget(target).then((result) => {
        if (!result.ok) toastLibraryFailure(t('library.toast.openFailed'), result, t)
      })
    },
    [t]
  )

  const { mutate: moveFile } = useOptimisticMutation({
    mutationFn: async ({ fileId, filename, targetPath }: MoveVariables) => {
      await settlePendingTrash(targetPath, filename)
      return api.moveFile(fileId, targetPath)
    },
    optimistic: ({ fileId, fromPath }) => [
      patchCache<InfiniteData<LibraryFolderPage>>(['library', 'folder', fromPath], (data) =>
        withoutFile(data, fileId)
      )
    ],
    errorTitle: t('library.toast.moveFailed'),
    errorDetail: (err) => libraryErrorText(err, t),
    retryable: true,
    onSuccess: (moved, { fileId, fromPath, targetPath }, { undo }) => {
      void invalidate.changed({ folders: [moved.parent_path], fileId })
      handlers.onMoved?.(moved)
      offerUndo({
        title: t('library.toast.movedTo', { path: displayPath(targetPath, t) }),
        undo: () =>
          undo(async () => {
            const back = await api.moveFile(fileId, fromPath)
            void invalidate.changed({ folders: [moved.parent_path, fromPath], fileId })
            handlers.onMoved?.(back)
          }),
        onUndoError: (err) => toastLibraryFailure(t('undo.failed'), err, t)
      })
    }
  })

  const renameFile = useCallback(
    async (file: LibraryFile, filename: string): Promise<void> => {
      if (file.id === null) return
      const id = file.id
      const folder = file.parent_path
      const rename = async (next: string): Promise<string> => {
        await settlePendingTrash(folder, next)
        const renamed = await api.moveFile(id, `${folder}/${next}`, { exact: true })
        void invalidate.changed({ folders: [folder], fileId: id })
        return renamed.filename
      }
      // 服务端会把文件名里不能用的字符换掉，回执说实际的名字。
      const name = await rename(filename)
      offerUndo({
        title: t('library.toast.renamedTo', { name }),
        undo: () => rename(file.filename),
        onUndoError: (err) => toastLibraryFailure(t('undo.failed'), err, t)
      })
    },
    [api, invalidate, t]
  )

  /** 批量写入的结局：没成功的几个说清数量，文件名进「复制详情」。它们没动过，撤销窗口里隐藏的
   *  行随后放回原处。 */
  const reportBatchFailures = useCallback(
    (
      results: readonly PromiseSettledResult<unknown>[],
      files: readonly LibraryFile[],
      titleKey: string
    ): void => {
      const failed = files.flatMap((file, i) => {
        const result = results[i]
        return result.status === 'rejected' ? [{ file, error: result.reason as unknown }] : []
      })
      if (failed.length === 0) return
      toastFailure({
        title: t(titleKey, { n: failed.length }),
        error: failed[0].error,
        t,
        detail: t('library.selection.leftInPlace'),
        details: failed
          .map(({ file, error }) => `${file.filename}: ${libraryErrorText(error, t)}`)
          .join('\n')
      })
    },
    [t]
  )

  const moveBatch = useCallback(
    (files: readonly LibraryFile[], fromPath: string, targetPath: string): void => {
      const moving = files.filter((file) => file.id !== null)
      if (moving.length === 0) return
      runUndoable({
        mode: 'defer',
        label: t('library.selection.moved', {
          n: moving.length,
          path: displayPath(targetPath, t)
        }),
        hide: { scope: LIBRARY_MOVE_HIDE_SCOPE, ids: moving.map((file) => file.id as number) },
        commit: async () => {
          const results = await settleInBatches(moving, async (file) => {
            await settlePendingTrash(targetPath, file.filename)
            return api.moveFile(file.id as number, targetPath)
          })
          await invalidate.changed({ folders: [fromPath, targetPath] })
          reportBatchFailures(results, moving, 'library.selection.moveFailed')
        }
      })
    },
    [api, invalidate, reportBatchFailures, t]
  )

  const trashMany = useCallback(
    (files: readonly LibraryFile[]): void => {
      const trashing = files.filter(batchTrashable)
      if (trashing.length === 0) return
      runUndoable({
        mode: 'defer',
        label: t('library.selection.trashed', { n: trashing.length }),
        hide: {
          scope: LIBRARY_TRASH_HIDE_SCOPE,
          ids: trashing.flatMap((file) => [file.id as number, trashPathKey(file.path)])
        },
        commit: async () => {
          const results = await settleInBatches(trashing, (file) =>
            api.trashFile(file.id as number)
          )
          await invalidate.changed({
            folders: [...new Set(trashing.map((file) => file.parent_path)), TRASH_SLUG]
          })
          reportBatchFailures(results, trashing, 'library.selection.trashFailed')
        }
      })
    },
    [api, invalidate, reportBatchFailures, t]
  )

  const runPicker = useCallback(
    async (targetPath: string): Promise<void> => {
      if (!picker) return
      if (picker.mode === 'move-many') {
        setPicker(null)
        moveBatch(picker.files, picker.parentPath, targetPath)
        return
      }
      if (picker.mode === 'move') {
        setPicker(null)
        moveFile({
          fileId: picker.fileId,
          filename: picker.filename,
          fromPath: picker.parentPath,
          targetPath
        })
        return
      }
      setBusy(true)
      try {
        const kept = await api.keepAttachment(picker.attachmentId, targetPath)
        void invalidate.changed({ folders: [kept.parent_path] })
        setPicker(null)
        // F3：回执恒带一个「打开」深链 —— 没有去处的回执一律视为缺陷（design §9.5）。
        if (kept.id !== null) {
          openToast(t('library.toast.keptTo', { path: displayPath(kept.path, t) }), kept.id)
        }
        handlers.onKept?.(kept)
      } catch (err) {
        toastLibraryFailure(
          t('library.folder.uploadFailedToast', { name: picker.filename }),
          err,
          t
        )
      } finally {
        setBusy(false)
      }
    },
    [api, handlers, invalidate, moveBatch, moveFile, openToast, picker, t]
  )

  const trash = useCallback(
    (file: LibraryFile, options?: { quiet?: boolean }): void => {
      if (file.id === null) return
      // 挂载区的文件进的是系统废纸篓，应用内撤不回来，所以先确认。
      if (file.mount_id > 0) {
        setConfirm({ kind: 'trash', file })
        return
      }
      const id = file.id
      deferCommit({
        title: t('library.trash.deletedToastLibrary', { name: file.filename }),
        hide: { scope: LIBRARY_TRASH_HIDE_SCOPE, ids: [id, trashPathKey(file.path)] },
        commit: async () => {
          await api.trashFile(id)
          await invalidate.changed({ folders: [file.parent_path, TRASH_SLUG], fileId: id })
        },
        undo: () => handlers.onRestored?.(file),
        onError: (err) => toastLibraryFailure(t('library.trash.trashFailed'), err, t)
      })
      if (options?.quiet !== true) handlers.onTrashed?.(file)
    },
    [api, handlers, invalidate, t]
  )

  const runConfirm = useCallback(async (): Promise<void> => {
    const { kind, file } = confirm ?? {}
    const id = file?.id
    if (kind === undefined || file === undefined || id == null) return
    setBusy(true)
    try {
      if (kind === 'trash') {
        // 🔴 挂载区删除走**系统废纸篓**（F12 / design §8.2）：服务端对挂载区文件的
        // `DELETE /library/file/{id}` 恒拒 `E_AUTH_FAILED` —— 那是有意的，我们不接管用户
        // 自己目录里的文件。
        const target = openTargetOf(file)
        const result = target
          ? await trashLibraryTarget(target)
          : ({ ok: false, code: 'E_INVALID_ARG', message: 'no target' } as const)
        if (!result.ok) {
          toastLibraryFailure(t('library.trash.trashFailed'), result, t)
          return
        }
        setConfirm(null)
        dropFromFolder(file.parent_path, id)
        toastSuccess(t('library.trash.deletedToastMount'))
        handlers.onTrashed?.(file)
        // 索引要重扫才知道文件没了。大目录要扫好几秒，扫完再刷新列表，早了会把这一行带回来。
        void api
          .rescan(file.mount_id)
          .catch(() => undefined)
          .then(() => invalidate.changed({ folders: [file.parent_path], fileId: id }))
      } else {
        await api.purgeFile(id)
        useLibraryDrafts.getState().clear(id)
        setConfirm(null)
        dropFromFolder(TRASH_SLUG, id)
        handlers.onPurged?.(file)
        void invalidate.changed({ folders: [TRASH_SLUG] })
      }
    } catch (err) {
      toastLibraryFailure(
        t(kind === 'purge' ? 'library.trash.purgeFailed' : 'library.trash.trashFailed'),
        err,
        t
      )
    } finally {
      setBusy(false)
    }
  }, [api, confirm, dropFromFolder, handlers, invalidate, t])

  const restore = useCallback(
    (file: LibraryFile): void => {
      if (file.id === null) return
      const id = file.id
      setRestoringIds((prev) => new Set(prev).add(id))
      // 恢复几乎总能成：这一行先离开废纸篓，没恢复成再重读废纸篓把它带回来。
      dropFromFolder(TRASH_SLUG, id)
      void (async () => {
        try {
          await settlePendingTrash(file.parent_path, file.filename)
          const restored = await api.restoreFile(id)
          openToast(
            t('library.trash.restoredToast', {
              folder: pathLabels(restored.parent_path, t).at(-1) ?? ''
            }),
            id
          )
          // 刷新完才放开按钮：在那之前这一行还在，再点一次会报错。
          await invalidate.changed({ folders: [TRASH_SLUG, restored.parent_path], fileId: id })
        } catch (err) {
          toastLibraryFailure(t('library.trash.restoreFailed'), err, t)
          await invalidate.folder(TRASH_SLUG)
        } finally {
          setRestoringIds((prev) => {
            const next = new Set(prev)
            next.delete(id)
            return next
          })
        }
      })()
    },
    [api, dropFromFolder, invalidate, openToast, t]
  )

  const saveParsedMarkdown = useCallback(
    (file: LibraryFile, markdown: string): void => {
      if (file.id === null) return
      const id = file.id
      const name = splitFilename(file.filename).stem
      void (async () => {
        try {
          const derived = await createWithFreeName(
            (n) =>
              n === 1
                ? `${t('library.preview.derivedFilename', { name })}.md`
                : `${t('library.preview.derivedFilenameN', { name, n })}.md`,
            (filename) =>
              api.createTextFile({
                parent_path: file.parent_path,
                filename,
                content: markdown,
                source: 'derived',
                source_ref: String(id)
              })
          )
          void invalidate.changed({ folders: [derived.parent_path] })
          if (derived.id !== null) {
            openToast(t('library.toast.derivedSaved', { name: derived.filename }), derived.id)
          }
          handlers.onDerived?.(derived)
        } catch (err) {
          toastLibraryFailure(t('library.toast.derivedFailed'), err, t)
        }
      })()
    },
    [api, handlers, invalidate, openToast, t]
  )

  const dialogs = useMemo(
    () => (
      <>
        {picker ? (
          <FolderPickerDialog
            open
            onOpenChange={(next) => {
              if (!next) setPicker(null)
            }}
            mode={picker.mode === 'move-many' ? 'move' : picker.mode}
            file={
              picker.mode === 'move-many' ? { filename: '', parentPath: picker.parentPath } : picker
            }
            count={picker.mode === 'move-many' ? picker.files.length : 1}
            disabledPaths={picker.mode === 'keep' ? [] : [picker.parentPath]}
            busy={busy}
            onConfirm={(target) => void runPicker(target)}
          />
        ) : null}
        {renaming ? (
          <RenameFileDialog
            file={renaming}
            onClose={() => setRenaming(null)}
            onRename={(filename) => renameFile(renaming, filename)}
          />
        ) : null}
        <ConfirmDialog
          open={confirm !== null}
          onOpenChange={(next) => {
            if (!next) setConfirm(null)
          }}
          title={
            confirm === null
              ? ''
              : confirm.kind === 'purge'
                ? t('library.trash.deleteForeverConfirmTitle', { name: confirm.file.filename })
                : t('library.trash.deleteConfirmTitleMount', { name: confirm.file.filename })
          }
          description={
            confirm?.kind === 'purge'
              ? t('library.trash.deleteForeverConfirmBody')
              : t('library.trash.deleteConfirmBodyMount')
          }
          confirmLabel={
            confirm?.kind === 'purge'
              ? t('library.trash.deleteForeverConfirm')
              : t('library.trash.moveToSystemTrash')
          }
          busy={busy}
          onConfirm={() => void runConfirm()}
        />
      </>
    ),
    [busy, confirm, picker, renameFile, renaming, runConfirm, runPicker, t]
  )

  return useMemo(
    () => ({
      open,
      reveal,
      keep: (file) => {
        if (typeof file.attachment_id !== 'number') return
        setPicker({
          mode: 'keep',
          attachmentId: file.attachment_id,
          filename: file.filename,
          path: file.path
        })
      },
      keepAttachment: (target) => setPicker({ mode: 'keep', ...target }),
      move: (file) => {
        if (file.id === null) return
        setPicker({
          mode: 'move',
          fileId: file.id,
          filename: file.filename,
          path: file.path,
          parentPath: file.parent_path
        })
      },
      moveMany: (files) => {
        const movable = files.filter((file) => file.id !== null)
        if (movable.length === 0) return
        setPicker({ mode: 'move-many', files: movable, parentPath: movable[0].parent_path })
      },
      rename: (file) => {
        if (file.id !== null) setRenaming(file)
      },
      renameTo: renameFile,
      trash,
      trashMany,
      restore,
      purge: (file) => setConfirm({ kind: 'purge', file }),
      saveParsedMarkdown,
      restoringIds,
      dialogs
    }),
    [dialogs, open, renameFile, restore, restoringIds, reveal, saveParsedMarkdown, trash, trashMany]
  )
}
