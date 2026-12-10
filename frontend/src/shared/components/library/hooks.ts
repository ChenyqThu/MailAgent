// 资料库内容区的数据层（design §3 端点全表）：一把 API 单例 + 本域 query key + 按 ref 选端点。
//
// 🔴 投影行（`id: null`）走 `/library/attachment/{attachment_id}` 三条兄弟端点，形状与
// `/library/file/{id}` 家族逐字同形（主 session 09-03 拍板）—— 端点选择只在这里做一次，
// 预览面的子视图一律吃 `LibraryFileRef`，不分支。
//
// 排序 / 过滤都发给服务端（`q` / `sort` / `dir`）：分页 200 之后客户端只能排当前页。

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
  type QueryKey,
  type UseInfiniteQueryResult,
  type UseQueryResult
} from '@tanstack/react-query'

import {
  createLibraryApi,
  isLibraryVersionConflict,
  type LibraryApi,
  type LibraryFolderQuery,
  type LibraryFolderSort,
  type LibrarySortDirection
} from '@shared/api/library'
import type {
  LibraryFile,
  LibraryFileDetail,
  LibraryFileText,
  LibraryFolderPage,
  LibraryHistoryEntry,
  LibraryHistorySnapshot,
  LibraryMountSummary,
  LibraryTreeResponse
} from '@shared/api/types/library'
import { resolveApiBaseUrl } from '@shared/components/settings/custom-ai/shared'
import { formatFileSize } from '@shared/format'
import { TRASH_SLUG, UPLOAD_MAX_BYTES, type LibraryKind } from '@shared/libraryConstants'
import { commitDeferredFor, useDeferredHidden } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { toastError, toastSuccess, useToastStore } from '@shared/state/toast'

import { useLibraryOpenToast } from './deeplink'
import { toastLibraryFailure } from './failure'
import {
  displayPath,
  LIBRARY_TRASH_HIDE_SCOPE,
  refKey,
  trashPathKey,
  type LibraryFileRef
} from './fileMeta'
import { trashLibraryTarget } from './libraryIpc'

export function useLibraryApi(): LibraryApi {
  return useMemo(() => createLibraryApi(resolveApiBaseUrl()), [])
}

/** 本域的 query key。前缀 `['library']` 一刀失效整域（写操作后用）。 */
export const libQk = {
  all: qk.library.all,
  tree: qk.library.tree,
  folder: (path: string, query: Pick<LibraryFolderQuery, 'q' | 'sort' | 'dir'>) =>
    [
      ...qk.library.folder(path),
      query.q ?? '',
      query.sort ?? 'name',
      query.dir ?? 'asc'
    ] as const,
  file: (ref: LibraryFileRef) => qk.library.file(refKey(ref)),
  text: (ref: LibraryFileRef) => qk.library.text(refKey(ref)),
  history: qk.library.history,
  snapshot: (fileId: number, historyId: number) =>
    ['library', 'snapshot', fileId, historyId] as const
}

export function fetchDetail(api: LibraryApi, ref: LibraryFileRef): Promise<LibraryFileDetail> {
  return 'id' in ref ? api.file(ref.id) : api.attachment(ref.attachmentId)
}

export function fetchText(api: LibraryApi, ref: LibraryFileRef): Promise<LibraryFileText> {
  return 'id' in ref ? api.text(ref.id) : api.attachmentText(ref.attachmentId)
}

/** 原件字节的 URL。🔴 不能直接当 `<img src>`：renderer 的 CSP `img-src` 不含 loopback，
 *  只能 fetch 回来转 blob:（connect-src 放行 127.0.0.1）。 */
export function inlineUrlOf(api: LibraryApi, ref: LibraryFileRef): string {
  return 'id' in ref ? api.inlineUrl(ref.id) : api.attachmentInlineUrl(ref.attachmentId)
}

export function useLibraryTreeQuery(enabled = true): UseQueryResult<LibraryTreeResponse> {
  const api = useLibraryApi()
  return useQuery<LibraryTreeResponse>({
    queryKey: libQk.tree(),
    queryFn: () => api.tree(),
    enabled,
    staleTime: 15_000
  })
}

export interface FolderListOptions {
  q?: string
  sort: LibraryFolderSort
  dir: LibrarySortDirection
}

/** 文件夹内容分页（`FOLDER_PAGE_SIZE`）；`offset` 是 pageParam，换过滤 / 排序换 key 重头拉。 */
export function useLibraryFolderPages(
  path: string | null,
  options: FolderListOptions
): UseInfiniteQueryResult<InfiniteData<LibraryFolderPage>> {
  const api = useLibraryApi()
  const trimmed = options.q?.trim() ?? ''
  const base: Pick<LibraryFolderQuery, 'q' | 'sort' | 'dir'> = {
    q: trimmed === '' ? undefined : trimmed,
    sort: options.sort,
    dir: options.dir
  }
  return useInfiniteQuery<LibraryFolderPage>({
    queryKey: libQk.folder(path ?? '', base),
    queryFn: ({ pageParam }) => api.folder(path ?? '', { ...base, offset: pageParam as number }),
    initialPageParam: 0,
    // 🔴 翻页判据是服务端算好的 `has_more`，不是 `offset + files.length < total`：
    // 投影行与库内行来自两个数据源，`total` 与本页长度不保证同口径。
    getNextPageParam: (last) => (last.has_more ? last.offset + last.files.length : undefined),
    enabled: path !== null,
    // 换过滤词 / 排序时保留上一份数据，避免列表闪一下骨架。换文件夹不保留：标题已经是新的，
    // 下面还列着旧文件夹的文件，会点错、也会把文件拖错地方。
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === (path ?? '') ? previous : undefined,
    staleTime: 10_000
  })
}

export function useLibraryFileQuery(ref: LibraryFileRef | null): UseQueryResult<LibraryFileDetail> {
  const api = useLibraryApi()
  return useQuery<LibraryFileDetail>({
    queryKey: ref ? libQk.file(ref) : ['library', 'file', 'none'],
    queryFn: () => fetchDetail(api, ref as LibraryFileRef),
    enabled: ref !== null,
    staleTime: 5_000
  })
}

const TEXT_POLL_INTERVAL_MS = 3000
/** 等这么久还没好就停下，改由用户手动刷新。 */
const TEXT_POLL_LIMIT_MS = 120_000

function isParsing(text: LibraryFileText | undefined): boolean {
  return text?.text_status === 'pending' || text?.stale === true
}

export interface LibraryTextState {
  text: UseQueryResult<LibraryFileText>
  /** 等了很久还没解析好，已经不再自动取了。 */
  stalled: boolean
  /** 再取一次，没好就接着等。 */
  keepWaiting(): void
}

export function useLibraryTextQuery(ref: LibraryFileRef | null, enabled = true): LibraryTextState {
  const api = useLibraryApi()
  const [gaveUp, setGaveUp] = useState(false)
  const text = useQuery<LibraryFileText>({
    queryKey: ref ? libQk.text(ref) : ['library', 'text', 'none'],
    queryFn: () => fetchText(api, ref as LibraryFileRef),
    enabled: ref !== null && enabled,
    staleTime: 30_000,
    // 还在解析、或解析版比文件旧：过一会儿再取，好了自动显示。
    refetchInterval: ({ state }) =>
      !gaveUp && isParsing(state.data) ? TEXT_POLL_INTERVAL_MS : false
  })
  const parsing = isParsing(text.data)
  useEffect(() => {
    if (!parsing || gaveUp) return
    const timer = setTimeout(() => setGaveUp(true), TEXT_POLL_LIMIT_MS)
    return () => clearTimeout(timer)
  }, [gaveUp, parsing])
  return {
    text,
    stalled: gaveUp && parsing,
    keepWaiting: () => {
      setGaveUp(false)
      void text.refetch()
    }
  }
}

export function useLibraryHistoryQuery(
  fileId: number | null,
  enabled: boolean
): UseQueryResult<LibraryHistoryEntry[]> {
  const api = useLibraryApi()
  return useQuery<LibraryHistoryEntry[]>({
    queryKey: fileId !== null ? libQk.history(fileId) : ['library', 'history', 'none'],
    queryFn: () => api.history(fileId as number),
    enabled: fileId !== null && enabled,
    staleTime: 5_000
  })
}

/** 单条快照的正文。列表端点只给 `snapshot_bytes`，展开某一行才拉这一条（`historyId=null` = 没展开）。
 *  快照是**不可变的历史行**，`staleTime: Infinity` —— 同一条永远不需要重拉。 */
export function useLibraryHistorySnapshotQuery(
  fileId: number | null,
  historyId: number | null
): UseQueryResult<LibraryHistorySnapshot> {
  const api = useLibraryApi()
  const on = fileId !== null && historyId !== null
  return useQuery<LibraryHistorySnapshot>({
    queryKey: on ? libQk.snapshot(fileId, historyId) : ['library', 'snapshot', 'none'],
    queryFn: () => api.historySnapshot(fileId as number, historyId as number),
    enabled: on,
    staleTime: Infinity
  })
}

/** 页内搜索一次取多少条。⌘K 那条 lane 是 `LIBRARY_MAX_HITS`（8，弹层里只放得下这些）；
 *  页内是完整结果面，给得多一些，仍远低于服务端上限 100。 */
export const SEARCH_PAGE_LIMIT = 30

/** 挂载根的只读 / 不可用判据来自树响应里的挂载投影（服务端不在文件行上重复这两个布尔）。 */
export function useMountSummary(mountId: number): LibraryMountSummary | null {
  const tree = useLibraryTreeQuery(mountId > 0)
  if (mountId <= 0) return null
  return tree.data?.mounts.find((m) => m.id === mountId) ?? null
}

/** 文件变动之后只重拉受影响的部分，见 `useInvalidateLibrary().changed`。界面自己的写入和后端的
 *  `library.changed` 事件（`useEventBridge`）共用这一份。 */
export function invalidateLibraryChange(
  qc: QueryClient,
  { folders, fileIds }: { folders: readonly string[]; fileIds: readonly number[] }
): Promise<void> {
  const paths = new Set<unknown>(
    folders.flatMap((path) => [path, path.split('/').slice(0, -1).join('/')])
  )
  const keys: QueryKey[] = [libQk.tree(), qk.library.search()]
  for (const id of fileIds) keys.push(libQk.file({ id }), libQk.text({ id }), libQk.history(id))
  void qc.invalidateQueries({ queryKey: libQk.all(), refetchType: 'none' })
  return Promise.all([
    ...keys.map((queryKey) => qc.invalidateQueries({ queryKey })),
    qc.invalidateQueries({
      predicate: ({ queryKey }) =>
        queryKey[0] === 'library' && queryKey[1] === 'folder' && paths.has(queryKey[2])
    })
  ]).then(() => undefined)
}

export function useInvalidateLibrary(): {
  all(): Promise<void>
  tree(): Promise<void>
  folder(path: string): Promise<void>
  file(ref: LibraryFileRef): Promise<void>
  /** 一次写入之后只重拉受影响的部分：树、这些文件夹（连同它们的上一级，那里显示文件数）、
   *  搜索结果、这个文件的详情与历史。其余的只标成过期，下次用到时再拉。调用方不必等它，关窗和
   *  提示不该等刷新。 */
  changed(scope: { folders: readonly string[]; fileId?: number }): Promise<void>
} {
  const qc = useQueryClient()
  return useMemo(
    () => ({
      all: () => qc.invalidateQueries({ queryKey: libQk.all() }),
      tree: () => qc.invalidateQueries({ queryKey: libQk.tree() }),
      folder: (path: string) => qc.invalidateQueries({ queryKey: qk.library.folder(path) }),
      file: (ref: LibraryFileRef) =>
        Promise.all([
          qc.invalidateQueries({ queryKey: libQk.file(ref) }),
          qc.invalidateQueries({ queryKey: libQk.text(ref) })
        ]).then(() => undefined),
      changed: ({ folders, fileId }) =>
        invalidateLibraryChange(qc, { folders, fileIds: fileId === undefined ? [] : [fileId] })
    }),
    [qc]
  )
}

/** 冲突态「重拉当前版本」（design §4：409 body 到不了 UI，靠再 GET 一次）。 */
export function useRefetchDetail(): (ref: LibraryFileRef) => Promise<LibraryFileDetail> {
  const api = useLibraryApi()
  const qc = useQueryClient()
  return useCallback(
    (ref: LibraryFileRef) =>
      qc.fetchQuery({
        queryKey: libQk.file(ref),
        queryFn: () => fetchDetail(api, ref),
        staleTime: 0
      }),
    [api, qc]
  )
}

/** 文件夹列表缓存里去掉一个文件（该文件夹的每份筛选 / 排序各是一条缓存，逐条调用）。 */
export function withoutFile(
  data: InfiniteData<LibraryFolderPage>,
  fileId: number
): InfiniteData<LibraryFolderPage> {
  if (!data.pages.some((page) => page.files.some((file) => file.id === fileId))) return data
  return {
    ...data,
    pages: data.pages.map((page) => ({
      ...page,
      total: page.total - 1,
      files: page.files.filter((file) => file.id !== fileId)
    }))
  }
}

/** 写入已经成功、但服务端列表要过一会儿才更新时，先把这一行从文件夹列表里拿掉。 */
export function useDropFromFolder(): (path: string, fileId: number) => void {
  const qc = useQueryClient()
  return useCallback(
    (path, fileId) => {
      const queryKey = qk.library.folder(path)
      // 在途的读取返回时会把这一行带回来。
      void qc.cancelQueries({ queryKey })
      qc.setQueriesData<InfiniteData<LibraryFolderPage>>(
        { queryKey },
        (data) => data && withoutFile(data, fileId)
      )
    },
    [qc]
  )
}

/** 滤掉撤销窗口里的文件。每个列出库内文件的列表都要过一遍。 */
export function useWithoutPendingTrash<T extends Pick<LibraryFile, 'id'>>(
  files: readonly T[]
): readonly T[] {
  const hidden = useDeferredHidden(LIBRARY_TRASH_HIDE_SCOPE)
  return useMemo(
    () =>
      hidden.size === 0
        ? files
        : files.filter((file) => file.id === null || !hidden.has(String(file.id))),
    [files, hidden]
  )
}

/** 往某个位置放文件之前调用：撤销窗口里的文件其实还占着原位置，先让它真正进废纸篓。 */
export function settlePendingTrash(folderPath: string, filename: string): Promise<void> {
  return commitDeferredFor(LIBRARY_TRASH_HIDE_SCOPE, trashPathKey(`${folderPath}/${filename}`))
}

const MAX_NAME_ATTEMPTS = 20

/** 按 `nameOf(1)`、`nameOf(2)`…… 依次尝试建文件，直到不重名；别的错误照常抛出。 */
export async function createWithFreeName<T>(
  nameOf: (attempt: number) => string,
  create: (filename: string) => Promise<T>
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await create(nameOf(attempt))
    } catch (err) {
      if (!isLibraryVersionConflict(err) || attempt >= MAX_NAME_ATTEMPTS) throw err
    }
  }
}

/** 有正文语义、写入会进历史的类型（`service.py::TEXT_KINDS`）。 */
const TEXT_KINDS: readonly LibraryKind[] = ['markdown', 'html', 'text']

/** 存下来的名字是不是因为重名才换的。非法字符和 Unicode 写法的归一不算。 */
export function renamedOnConflict(requested: string, saved: string): boolean {
  const key = (name: string): string => name.normalize('NFC').replace(/[^\p{L}\p{N}.]/gu, '_')
  const wanted = key(requested)
  const got = key(saved)
  return got !== wanted && got.replace(/_\d+(\.[^.]*)?$/, '$1') === wanted
}

interface Replaceable {
  original: LibraryFileDetail & { id: number }
  content: string
}

/** 新文件能不能直接替换同名的那一份。只有文本类能：替换走普通写入，原内容进历史、随时能
 *  回滚。读不全、不是 UTF-8、或原内容还没进历史的不行。查不出来就当不能，不影响已经存好的新文件。 */
async function findReplaceable(
  api: LibraryApi,
  originalName: string,
  saved: LibraryFile
): Promise<Replaceable | null> {
  if (saved.id === null || !TEXT_KINDS.includes(saved.kind)) return null
  try {
    const wanted = trashPathKey(originalName)
    const page = await api.folder(saved.parent_path, { q: originalName })
    const match = page.files.find((file) => trashPathKey(file.filename) === wanted)
    if (match?.id == null) return null
    const [original, incoming, history] = await Promise.all([
      api.file(match.id),
      api.file(saved.id),
      api.history(match.id)
    ])
    if (!history.some((entry) => entry.new_hash === original.content_hash)) return null
    if (original.content === null || original.is_utf8 === false) return null
    if (incoming.content === null || incoming.is_utf8 === false) return null
    return { original: { ...original, id: match.id }, content: incoming.content }
  } catch {
    return null
  }
}

/** 逐个提示重名文件的上限，再多就合成一条。 */
const MAX_RENAMED_TOASTS = 3

const UPLOAD_CONCURRENCY = 3

/** 拖入 / 「导入文件…」共用的上传：`POST /library/files`（octet-stream），同时传 3 个，右上角
 *  显示进度；超过大小上限的跳过并单独提示。同名时两份都留，文本类的可以改成替换。返回入库的
 *  文件对象。 */
export function useLibraryUpload(): (
  folderPath: string,
  files: readonly File[]
) => Promise<LibraryFile[]> {
  const { t } = useTranslation()
  const api = useLibraryApi()
  const invalidate = useInvalidateLibrary()
  const openToast = useLibraryOpenToast()

  const replaceOriginal = useCallback(
    async ({ original, content }: Replaceable, copy: LibraryFile): Promise<void> => {
      const { id } = original
      try {
        await api.writeFile(id, { content, expected_hash: original.content_hash })
      } catch (err) {
        toastLibraryFailure(t('library.folder.replaceFailed', { name: original.filename }), err, t)
        return
      }
      openToast(
        t('library.folder.replacedToast', { name: original.filename }),
        id,
        t('library.folder.replacedHint')
      )
      try {
        if (copy.id === null) return
        if (copy.mount_id > 0) {
          // 挂载的文件夹里的删除走系统废纸篓，索引要重扫才知道文件没了。
          const result = await trashLibraryTarget({ kind: 'file', fileId: copy.id })
          if (!result.ok) throw new Error(result.message)
          await api.rescan(copy.mount_id)
        } else {
          await api.trashFile(copy.id)
        }
      } catch (err) {
        toastLibraryFailure(t('library.trash.trashFailed'), err, t)
      } finally {
        void invalidate.changed({ folders: [original.parent_path, TRASH_SLUG], fileId: id })
      }
    },
    [api, invalidate, openToast, t]
  )

  return useCallback(
    async (folderPath, files) => {
      const accepted: File[] = []
      for (const file of files) {
        if (file.size <= UPLOAD_MAX_BYTES) accepted.push(file)
        else {
          toastError(
            t('library.folder.tooLargeToast', {
              name: file.name,
              limit: formatFileSize(UPLOAD_MAX_BYTES)
            })
          )
        }
      }
      if (accepted.length === 0) return []

      const uploaded: LibraryFile[] = []
      const renamed: { name: string; saved: LibraryFile }[] = []
      const { push, setProgress, dismiss } = useToastStore.getState()
      const progressId = push({
        title: t('library.folder.uploadingToast', { n: accepted.length }),
        progress: 0
      })
      let next = 0
      let done = 0
      const worker = async (): Promise<void> => {
        while (next < accepted.length) {
          const file = accepted[next++]
          try {
            await settlePendingTrash(folderPath, file.name)
            const saved = await api.uploadFile({
              parent_path: folderPath,
              filename: file.name,
              bytes: await file.arrayBuffer(),
              on_conflict: 'rename'
            })
            uploaded.push(saved)
            if (renamedOnConflict(file.name, saved.filename))
              renamed.push({ name: file.name, saved })
          } catch (err) {
            toastLibraryFailure(t('library.folder.uploadFailedToast', { name: file.name }), err, t)
          }
          done += 1
          setProgress(progressId, done / accepted.length)
        }
      }
      await Promise.all(Array.from({ length: UPLOAD_CONCURRENCY }, worker))
      dismiss(progressId)
      if (uploaded.length > 0) {
        void invalidate.changed({ folders: [folderPath] })
        const plain = uploaded.length - renamed.length
        if (plain > 0) {
          toastSuccess(
            t('library.folder.uploadedToast', { n: plain, folder: displayPath(folderPath, t) })
          )
        }
      }
      if (renamed.length > MAX_RENAMED_TOASTS) {
        toastSuccess(t('library.folder.uploadedManyRenamedToast', { n: renamed.length }))
      } else {
        for (const { name, saved } of renamed) {
          if (saved.id === null) continue
          const replaceable = await findReplaceable(api, name, saved)
          openToast(
            t('library.folder.uploadedRenamedToast', { name: saved.filename }),
            saved.id,
            undefined,
            replaceable === null
              ? undefined
              : {
                  label: t('library.folder.replaceOriginal'),
                  onClick: () => void replaceOriginal(replaceable, saved)
                }
          )
        }
      }
      return uploaded
    },
    [api, invalidate, openToast, replaceOriginal, t]
  )
}
