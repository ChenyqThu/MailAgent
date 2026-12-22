// 文件夹视图（design §2.3；mockup B1–B3、C13 废纸篓）：网格 / 列表双视图 + 服务端排序 + 服务端过滤
// + 投影区说明条 + 空态 + 拖入复制入库 + 行菜单。
//
// 🔴 过滤与排序都发给服务端：分页 200 之后，客户端只能排 / 筛当前这一页（第 2 页起就是错的）。
// 投影区的 `q` 在服务端同时匹配文件名与来源列（主题 / 发件人，F4）；投影文件夹忽略 sort
// （固定按邮件日期倒序）。
//
// 排序**控件**不在这条工具条上（dogfood 0903 第 3 件搬去了左树头部）：它改的是 `library-tree`
// store 里那份全局 sortKey/sortDir，这里只读。工具条留下的两件都是「这一个文件夹」的：过滤词
// 与网格 / 列表。

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  ChevronRight,
  Eye,
  FilePlus2,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  Import,
  MoreHorizontal,
  RotateCcw,
  Search,
  SquareCheck,
  TextCursorInput,
  Trash2,
  X
} from 'lucide-react'

import type { LibraryFile, LibraryFolderEntry } from '@shared/api/types/library'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { SkeletonRow } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'
import { formatFileSize } from '@shared/format'
import { useDebouncedValue } from '@shared/hooks/useDebouncedValue'
import {
  matchesKeymap,
  useKeymapPresence,
  useKeymapShortcut
} from '@shared/hooks/useKeymapShortcut'
import { isEditableTarget } from '@shared/hooks/useShortcut'
import { cn } from '@shared/lib/cn'
import { commitDeferredFor, useDeferredHidden } from '@shared/lib/deferredCommit'
import { useLibraryTree } from '@shared/state/library-tree'

import { TOP_LEVEL_SLUGS } from '@shared/libraryConstants'

import { useCursorMenu } from './cursorMenu'
import {
  canOpenInTab,
  deleteActionLabelKey,
  desktopOnlyReason,
  displayName,
  displayPath,
  pathLabels,
  rootLabelKey,
  fileTimeLabel,
  isProjection,
  LIBRARY_MOVE_HIDE_SCOPE,
  LIBRARY_TRASH_HIDE_SCOPE,
  libraryErrorText,
  libraryIconTone,
  openActionLabel,
  refKey,
  refOf,
  trashDaysLeft
} from './fileMeta'
import { useLibraryFolderPages, useWithoutPendingTrash } from './hooks'
import { ActorName, DraftPill, FileStatusPill, Pill, SourcePill, TextStatusPill } from './parts'
import { revealLibraryTarget } from './libraryIpc'
import { batchTrashable, type LibraryFileActions } from './useLibraryFileActions'
import {
  isUnderHiddenFolder,
  LIBRARY_FOLDER_HIDE_SCOPE,
  type LibraryFolderActions
} from './useLibraryFolderActions'

const FILTER_DEBOUNCE_MS = 250

const NO_SELECTION: ReadonlySet<number> = new Set()

function hasFiles(event: DragEvent): boolean {
  return Array.from(event.dataTransfer?.types ?? []).includes('Files')
}

function KindLabel({ file }: { file: Pick<LibraryFile, 'kind'> }): ReactElement {
  const { t } = useTranslation()
  return <>{t(`library.common.kind.${file.kind}`)}</>
}

/** 打开按钮的身份：从预览返回时，按它把焦点放回原来那一个。 */
function fileKeyOf(file: LibraryFile): string | undefined {
  const ref = refOf(file)
  return ref === null ? undefined : refKey(ref)
}

/** 方向键在条目之间移动焦点用的身份（文件夹和文件都算一个条目）。 */
function navKeyOf(file: LibraryFile): string {
  return fileKeyOf(file) ?? `p:${file.path}`
}

/** 列表和网格共用的「每个条目只有一个 Tab 停靠」：只有 `tabKey` 那一个能 Tab 进来，其余靠方向键。 */
interface RovingProps {
  navKey: string
  tabKey: string | null
  onItemKeyDown?(event: KeyboardEvent<HTMLButtonElement>): void
}

function rovingAttrs({ navKey, tabKey, onItemKeyDown }: RovingProps): {
  'data-nav-item': string
  tabIndex: number
  onKeyDown?(event: KeyboardEvent<HTMLButtonElement>): void
} {
  return {
    'data-nav-item': navKey,
    tabIndex: navKey === tabKey ? 0 : -1,
    onKeyDown: onItemKeyDown
  }
}

/* ── 网格磁贴（照 AttachmentList 的配方重排：2 列 / 9×9 色调方块 / 名 + 大小两行） ─────── */

/** 多选时选中的那几项：底色和边框跟焦点环区分开，读屏另有一句「已选中」。 */
function SelectedMark({ selected }: { selected: boolean }): ReactElement | null {
  const { t } = useTranslation()
  return selected ? <span className="sr-only">{t('library.selection.selected')}</span> : null
}

function Tile({
  file,
  selected,
  onOpen,
  onOpenInNewTab,
  onMenu,
  onContextMenu,
  ...roving
}: {
  file: LibraryFile
  selected: boolean
  /** 点击时带着修饰键：⌘ 点击、⇧ 点击是多选，不打开。 */
  onOpen(event: MouseEvent<HTMLElement>): void
  onOpenInNewTab(): void
  onMenu(el: HTMLButtonElement): void
  onContextMenu(event: MouseEvent<HTMLElement>): void
} & RovingProps): ReactElement {
  const { t } = useTranslation()
  const selectedMarkId = useId()
  const tone = libraryIconTone(file)
  const I = tone.Icon
  return (
    <div
      onContextMenu={onContextMenu}
      onAuxClick={(e) => {
        if (e.button === 1) onOpenInNewTab()
      }}
      data-selected={selected || undefined}
      className={cn(
        'group/tile relative flex items-start gap-3 rounded-md border border-ink-border bg-ink-2 px-3 py-2.5',
        selected && 'border-coral/60 bg-coral/[0.08]',
        file.status !== 'present' && 'opacity-65'
      )}
    >
      {/* 图标只是点击面，键盘停靠留给文件名那一个按钮：每个文件只占一个 Tab。 */}
      {/* eslint-disable-next-line mailagent/icon-button-needs-tip -- 对读屏隐藏的点击面，名字在旁边的文件名按钮上 */}
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        onClick={onOpen}
        className={cn(
          'grid size-9 shrink-0 place-items-center rounded-md border',
          tone.bg,
          tone.border
        )}
      >
        <I size={16} strokeWidth={2} className={tone.text} />
      </button>
      <button
        type="button"
        onClick={onOpen}
        data-file-key={fileKeyOf(file)}
        aria-label={t('library.folder.openAria', { name: file.filename })}
        aria-describedby={selected ? selectedMarkId : undefined}
        {...rovingAttrs(roving)}
        className="min-w-0 flex-1 self-center text-left"
      >
        <div className="truncate text-aux font-medium text-ink-fg">{displayName(file)}</div>
        <div className="font-mono text-meta tabular-nums text-ink-fg-2">
          {file.size_bytes != null ? formatFileSize(file.size_bytes) : '—'}
          <span className="mx-1 text-ink-fg-3">·</span>
          <KindLabel file={file} />
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1">
          <SourcePill file={file} />
          <TextStatusPill file={file} />
          <FileStatusPill file={file} />
          <DraftPill fileId={file.id} />
        </div>
      </button>
      <HoverTip asChild text={t('library.folder.moreAria')}>
        <button
          type="button"
          tabIndex={-1}
          aria-label={t('library.folder.moreAria')}
          onClick={(e) => onMenu(e.currentTarget)}
          className="absolute right-1.5 top-1.5 grid size-6 place-items-center rounded text-ink-fg-3 opacity-60 transition-opacity duration-fast hover:bg-ink-4 hover:text-ink-fg group-focus-within/tile:opacity-100 group-hover/tile:opacity-100"
        >
          <MoreHorizontal size={13} strokeWidth={2} aria-hidden />
        </button>
      </HoverTip>
      {selected ? (
        <span id={selectedMarkId} className="sr-only">
          {t('library.selection.selected')}
        </span>
      ) : null}
    </div>
  )
}

/* ── 列表行 ────────────────────────────────────────────────────── */

function columns(projection: boolean): string {
  return projection
    ? '20px minmax(0,2.2fr) 78px 124px 74px minmax(0,1.6fr) 88px 28px'
    : '20px minmax(0,2.6fr) 78px 124px 74px minmax(0,1.2fr) 88px 28px'
}

function Row({
  file,
  projection,
  selected,
  onOpen,
  onOpenInNewTab,
  onMenu,
  onContextMenu,
  ...roving
}: {
  file: LibraryFile
  projection: boolean
  selected: boolean
  onOpen(event: MouseEvent<HTMLElement>): void
  onOpenInNewTab(): void
  onMenu(el: HTMLButtonElement): void
  onContextMenu(event: MouseEvent<HTMLElement>): void
} & RovingProps): ReactElement {
  const { t } = useTranslation()
  const tone = libraryIconTone(file)
  const I = tone.Icon
  const sourceText = projection
    ? (file.source_label ?? '')
    : t(`library.common.sourceLabel.${file.source}`)
  return (
    <div
      onContextMenu={onContextMenu}
      onAuxClick={(e) => {
        if (e.button === 1) onOpenInNewTab()
      }}
      data-selected={selected || undefined}
      className={cn(
        'group/row grid items-center gap-3 border-b border-ink-border-soft px-3 py-1.5 text-aux',
        selected ? 'bg-coral/[0.08] hover:bg-coral/[0.12]' : 'hover:bg-ink-3/60',
        file.status !== 'present' && 'opacity-60'
      )}
      style={{ gridTemplateColumns: columns(projection) }}
    >
      <span className={cn('grid size-5 place-items-center rounded', tone.bg)}>
        <I size={12} strokeWidth={2} className={tone.text} />
      </span>
      <button
        type="button"
        onClick={onOpen}
        data-file-key={fileKeyOf(file)}
        {...rovingAttrs(roving)}
        className="min-w-0 text-left"
      >
        <span className="flex items-center gap-1.5">
          <span className="truncate text-ink-fg">{displayName(file)}</span>
          <DraftPill fileId={file.id} />
        </span>
        <SelectedMark selected={selected} />
        {displayName(file) !== file.filename ? (
          <span className="block truncate font-mono text-micro text-ink-fg-3">{file.filename}</span>
        ) : null}
      </button>
      <span className="font-mono text-meta tabular-nums text-ink-fg-2">
        {file.size_bytes != null ? formatFileSize(file.size_bytes) : '—'}
      </span>
      <span className="font-mono text-meta tabular-nums text-ink-fg-2">{fileTimeLabel(file)}</span>
      <span className="text-meta text-ink-fg-2">
        <KindLabel file={file} />
      </span>
      <span className="min-w-0 truncate text-meta text-ink-fg-2" title={sourceText}>
        {sourceText}
      </span>
      <span className="truncate text-meta text-ink-fg-2">
        {file.created_by === null ? '—' : <ActorName who={file.created_by} />}
      </span>
      <HoverTip asChild text={t('library.folder.moreAria')}>
        <button
          type="button"
          tabIndex={-1}
          aria-label={t('library.folder.moreAria')}
          onClick={(e) => onMenu(e.currentTarget)}
          className="grid size-6 place-items-center rounded text-ink-fg-2 opacity-60 transition-opacity duration-fast hover:bg-ink-4 hover:text-ink-fg focus-visible:opacity-100 group-hover/row:opacity-100"
        >
          <MoreHorizontal size={13} strokeWidth={2} aria-hidden />
        </button>
      </HoverTip>
    </div>
  )
}

/* ── 子文件夹（网格磁贴 / 列表行）──────────────────────────────────
   dogfood 0903：文件夹视图原本只画文件，于是「一个文件夹下全是子文件夹」被渲染成空态
   （`mail-attachments` 根、按月分组那一层就是这个形态）。左树能进，但内容区看着像空的。
   这里把服务端一直在返的 `folders` 画出来，排在文件之前 —— 与文件管理器同序。 */

function folderCountLabel(
  entry: LibraryFolderEntry,
  t: (k: string, v?: Record<string, unknown>) => string
): string {
  return entry.file_count > 0 ? t('library.folder.folderItems', { count: entry.file_count }) : ''
}

function FolderTile({
  entry,
  label,
  onOpen,
  onContextMenu,
  ...roving
}: {
  entry: LibraryFolderEntry
  label: string
  onOpen(): void
  onContextMenu(event: MouseEvent<HTMLElement>): void
} & RovingProps): ReactElement {
  const { t } = useTranslation()
  const count = folderCountLabel(entry, t)
  return (
    <button
      type="button"
      onClick={onOpen}
      onContextMenu={onContextMenu}
      {...rovingAttrs(roving)}
      data-testid="library-folder-tile"
      aria-label={t('library.folder.openFolderAria', { name: label })}
      className="group/folder flex items-center gap-3 rounded-md border border-ink-border bg-ink-2 px-3 py-2.5 text-left transition-colors duration-fast hover:bg-ink-3"
    >
      <span className="grid size-9 shrink-0 place-items-center rounded-md border border-ink-border bg-ink-3">
        <Folder size={16} strokeWidth={2} className="text-ink-fg-1" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-aux font-medium text-ink-fg">{label}</span>
        <span className="block font-mono text-meta tabular-nums text-ink-fg-2">
          {count || t('library.folder.kindFolder')}
        </span>
      </span>
      <ChevronRight size={14} strokeWidth={2} aria-hidden className="shrink-0 text-ink-fg-3" />
    </button>
  )
}

function FolderRow({
  entry,
  label,
  projection,
  onOpen,
  onContextMenu,
  ...roving
}: {
  entry: LibraryFolderEntry
  label: string
  projection: boolean
  onOpen(): void
  onContextMenu(event: MouseEvent<HTMLElement>): void
} & RovingProps): ReactElement {
  const { t } = useTranslation()
  return (
    <div
      onContextMenu={onContextMenu}
      data-testid="library-folder-row"
      className="group/row grid items-center gap-3 border-b border-ink-border-soft px-3 py-1.5 text-aux hover:bg-ink-3/60"
      style={{ gridTemplateColumns: columns(projection) }}
    >
      <span className="grid size-5 place-items-center rounded bg-ink-3">
        <Folder size={12} strokeWidth={2} className="text-ink-fg-1" />
      </span>
      <button
        type="button"
        onClick={onOpen}
        {...rovingAttrs(roving)}
        aria-label={t('library.folder.openFolderAria', { name: label })}
        className="min-w-0 text-left"
      >
        <span className="block truncate text-ink-fg">{label}</span>
      </button>
      <span className="font-mono text-meta tabular-nums text-ink-fg-3">—</span>
      <span className="font-mono text-meta tabular-nums text-ink-fg-3">—</span>
      <span className="text-aux text-ink-fg-2">{t('library.folder.kindFolder')}</span>
      <span className="truncate text-meta text-ink-fg-2">{folderCountLabel(entry, t)}</span>
      <span />
      <span />
    </div>
  )
}

function ListHeader({ projection }: { projection: boolean }): ReactElement {
  const { t } = useTranslation()
  return (
    <div
      className="grid items-center gap-3 border-b border-ink-border px-3 py-1.5 font-mono text-micro uppercase tracking-widest text-ink-fg-3"
      style={{ gridTemplateColumns: columns(projection) }}
    >
      <span />
      <span>{t('library.folder.colName')}</span>
      <span>{t('library.folder.colSize')}</span>
      <span>{t('library.folder.colMtime')}</span>
      <span>{t('library.folder.colKind')}</span>
      <span>{t('library.folder.colSource')}</span>
      <span>{t('library.folder.colCreator')}</span>
      <span />
    </div>
  )
}

/* ── 废纸篓行（C13）：原位置 + 剩余天数 + 恢复 / 立即永久删除 ──────────── */

function TrashRow({
  file,
  actions,
  onOpen,
  roving
}: {
  file: LibraryFile
  actions: LibraryFileActions
  onOpen(): void
  roving: RovingProps
}): ReactElement {
  const { t } = useTranslation()
  const days = trashDaysLeft(file)
  const restoring = file.id !== null && actions.restoringIds.has(file.id)
  const origin = displayPath(file.parent_path, t)
  return (
    <div
      data-testid="library-trash-row"
      className="flex items-center gap-3 border-b border-ink-border-soft px-4 py-2"
    >
      <div className="min-w-0 flex-1">
        {/* 永久删除之前先能看一眼内容：文件名打开预览（只读，预览里也能恢复）。 */}
        <button
          type="button"
          onClick={onOpen}
          data-file-key={fileKeyOf(file)}
          {...rovingAttrs(roving)}
          className="block max-w-full truncate text-left text-aux text-ink-fg hover:underline"
        >
          {file.filename}
        </button>
        {/* 🔴 「原位置」= `parent_path`（软删时服务端**有意保留**它供 restore），不是 `path`
            —— 后者已经被搬成 `.trash/{id}/{filename}`，显示出来等于没说文件原来在哪。
            行是 truncate 的，长路径靠 title 兜住。 */}
        <div
          title={origin}
          data-trash-origin={file.parent_path}
          className="truncate text-aux text-ink-fg-3"
        >
          {t('library.trash.originalLocation', { path: origin })}
        </div>
      </div>
      <Pill tone={days <= 5 ? 'warn' : 'ink'}>{t('library.trash.fileTrashedHint', { days })}</Pill>
      <Button
        size="sm"
        variant="secondary"
        data-testid="library-trash-restore"
        disabled={restoring}
        onClick={() => actions.restore(file)}
      >
        <RotateCcw size={13} aria-hidden />
        {t(restoring ? 'library.trash.restoring' : 'library.trash.restoreAction')}
      </Button>
      {/* F11：立即永久删除。二次确认在 `useLibraryFileActions` 的对话框里 —— 这里只开框。 */}
      <Button
        size="sm"
        variant="ghost"
        data-testid="library-trash-purge"
        disabled={restoring}
        className="text-fail hover:bg-fail/10 hover:text-fail"
        onClick={() => actions.purge(file)}
      >
        <Trash2 size={13} aria-hidden />
        {t('library.trash.deleteForeverAction')}
      </Button>
    </div>
  )
}

/** 按当前视图画骨架：加载完成时，内容出现在骨架原来的位置上。 */
function FolderSkeleton({ grid }: { grid: boolean }): ReactElement {
  if (!grid) {
    return (
      <div data-testid="library-folder-loading">
        {Array.from({ length: 8 }, (_, i) => (
          <SkeletonRow key={`library-row-skeleton-${i}`} />
        ))}
      </div>
    )
  }
  return (
    <div
      data-testid="library-folder-loading"
      className="grid animate-pulse grid-cols-2 gap-2 p-3 motion-reduce:animate-none"
    >
      {Array.from({ length: 8 }, (_, i) => (
        <div
          key={`library-tile-skeleton-${i}`}
          className="flex items-start gap-3 rounded-md border border-ink-border bg-ink-2 px-3 py-2.5"
        >
          <div className="size-9 shrink-0 rounded-md bg-ink-3" />
          <div className="min-w-0 flex-1 space-y-2 py-0.5">
            <div className="h-3 w-2/3 rounded bg-ink-3" />
            <div className="h-3 w-1/3 rounded bg-ink-3" />
            <div className="h-3 w-1/4 rounded bg-ink-3" />
          </div>
        </div>
      ))}
    </div>
  )
}

/* ── 主体 ──────────────────────────────────────────────────────── */

export interface FolderViewProps {
  path: string
  /** 投影根 / ro 挂载 / 不可用挂载 / 废纸篓：没有拖入、没有写动作。 */
  readonly: boolean
  trash: boolean
  actions: LibraryFileActions
  onOpenFile(file: LibraryFile): void
  /** 中键点击、右键菜单「在新标签页打开」。⌘ 点击是多选，不走这里。 */
  onOpenInNewTab(file: LibraryFile): void
  /** 进入子文件夹（内容区双列同步：树也跟着展开 / 选中，见 LibraryWorkspace.openFolder）。 */
  onOpenFolder(path: string): void
  onDropFiles(files: File[]): void
  /** 不传 `folder` 时建在当前文件夹。 */
  onNewMarkdown(folder?: string): void
  onNewFolder(): void
  /** 子文件夹的菜单和键位（改名、移到废纸篓、在里面新建）。不传就只有「打开」和「在访达中显示」。 */
  folderActions?: LibraryFolderActions
  /** 选文件导入到这个文件夹。 */
  onImport(): void
  /** 这个文件夹里没找到：拿同一个词去搜整个资料库。 */
  onSearchLibrary(query: string): void
}

export function FolderView({
  path,
  readonly,
  trash,
  actions,
  onOpenFile,
  onOpenInNewTab,
  onOpenFolder,
  onDropFiles,
  onNewMarkdown,
  onNewFolder,
  folderActions,
  onImport,
  onSearchLibrary
}: FolderViewProps): ReactElement {
  const { t } = useTranslation()
  const projection = isProjection({ path })
  const view = useLibraryTree((s) => s.view)
  const sortKey = useLibraryTree((s) => s.sortKey)
  const sortDir = useLibraryTree((s) => s.sortDir)
  const setView = useLibraryTree((s) => s.setView)

  const [filter, setFilter] = useState('')
  const filterInput = useRef<HTMLInputElement>(null)
  const debounced = useDebouncedValue(filter, FILTER_DEBOUNCE_MS)
  // 清空立即生效，不等防抖 —— 换文件夹时尤其如此，否则新文件夹会先按旧的词筛一遍。
  const activeFilter = filter.trim() === '' ? '' : debounced.trim()
  // 换文件夹清过滤词（过滤是「这一个文件夹」的，design §2.3 B3）。
  const [prevPath, setPrevPath] = useState(path)
  // 选择也是「这一个文件夹」的。
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<number>>(NO_SELECTION)
  const [selectAnchor, setSelectAnchor] = useState<number | null>(null)
  if (prevPath !== path) {
    setPrevPath(path)
    setFilter('')
    setSelectedIds(NO_SELECTION)
    setSelectAnchor(null)
  }

  const pages = useLibraryFolderPages(path, { q: activeFilter, sort: sortKey, dir: sortDir })
  const loaded = useMemo(() => (pages.data?.pages ?? []).flatMap((p) => p.files), [pages.data])
  const kept = useWithoutPendingTrash(loaded)
  // 批量移动的撤销窗口里，那几个文件先从这里拿走。
  const moving = useDeferredHidden(LIBRARY_MOVE_HIDE_SCOPE)
  const files = useMemo(
    () =>
      trash
        ? loaded
        : moving.size === 0
          ? kept
          : kept.filter((file) => file.id === null || !moving.has(String(file.id))),
    [kept, loaded, moving, trash]
  )
  // 打开废纸篓时，撤销窗口里的文件立即真正移进来：刚删的东西在这里找不到，会以为丢了。
  // 之后用「恢复」把它拿回去，等同撤销。
  const pendingTrash = useDeferredHidden(LIBRARY_TRASH_HIDE_SCOPE)
  useEffect(() => {
    if (!trash) return
    for (const id of pendingTrash) void commitDeferredFor(LIBRARY_TRASH_HIDE_SCOPE, id)
  }, [pendingTrash, trash])
  const total = pages.data?.pages[0]?.total ?? 0
  // 🔴 子文件夹只在第 0 页给（服务端每页都返同一份，`folders` 不分页），所以取第 0 页而不是
  // 跨页 flatMap —— 后者会在翻页后把同一批文件夹重复画出来。
  //
  // 过滤词对文件夹是**客户端**匹配，与文件相反：文件分页所以必须服务端筛，文件夹一次给全，
  // 客户端筛才是对的（服务端 `q` 根本不看文件夹）。
  const hiddenFolders = useDeferredHidden(LIBRARY_FOLDER_HIDE_SCOPE)
  const folders = useMemo(() => {
    const all = (pages.data?.pages[0]?.folders ?? []).filter(
      (f) => !isUnderHiddenFolder(f.path, hiddenFolders)
    )
    const needle = activeFilter.toLowerCase()
    if (needle === '') return all
    return all.filter((f) => f.name.toLowerCase().includes(needle))
  }, [activeFilter, hiddenFolders, pages.data])

  // 每个条目只有一个 Tab 停靠：最近获得焦点的那一个，还没有就是第一个。
  const navKeys = useMemo(
    () => [...folders.map((f) => `d:${f.path}`), ...files.map(navKeyOf)],
    [files, folders]
  )
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
  const tabKey =
    focusedKey !== null && navKeys.includes(focusedKey) ? focusedKey : (navKeys[0] ?? null)
  const desktopOnly = desktopOnlyReason(t)

  const [menuFile, setMenuFile] = useState<LibraryFile | null>(null)
  const menuTrigger = useRef<HTMLButtonElement | null>(null)
  const cursorMenu = useCursorMenu<LibraryFile>()
  const shownMenuFile = menuFile ?? cursorMenu.payload
  const [dragging, setDragging] = useState(false)
  const dragDepth = useRef(0)
  const rootRef = useRef<HTMLDivElement>(null)

  // ⌘K 里的「这一行」：列表里最近聚焦过的那个文件（焦点随后进了 ⌘K 输入框，所以不看当前焦点）。
  const focusedFile =
    focusedKey === null ? null : (files.find((file) => navKeyOf(file) === focusedKey) ?? null)
  const rowWritable = focusedFile !== null && !readonly && !isProjection(focusedFile)

  // ── 多选：只在能写的文件夹里，只选库内文件（子文件夹、投影区、只读挂载、废纸篓都不进）。──
  const selectable = !readonly && !trash
  const selectableFiles = useMemo(
    () => (selectable ? files.filter((file) => file.id !== null) : []),
    [files, selectable]
  )
  // 只认此刻列表里看得见的：过滤词筛掉的、撤销窗口里拿走的不算在内，也不会被批量动作带上。
  const selectedFiles = useMemo(
    () => selectableFiles.filter((file) => selectedIds.has(file.id as number)),
    [selectableFiles, selectedIds]
  )
  const selecting = selectedFiles.length > 0
  const trashableSelected = selectedFiles.filter(batchTrashable)
  const isSelected = (file: LibraryFile): boolean =>
    selecting && file.id !== null && selectedIds.has(file.id)
  const toggleSelected = (file: LibraryFile): void => {
    if (!selectable || file.id === null) return
    const id = file.id
    setSelectAnchor(id)
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }
  /** ⇧ 点击：从上一次点选的那一项连到这一项，加进已选的里。 */
  const extendSelection = (file: LibraryFile): void => {
    if (!selectable || file.id === null) return
    const order = selectableFiles.map((f) => f.id as number)
    const to = order.indexOf(file.id)
    const from = selectAnchor === null ? -1 : order.indexOf(selectAnchor)
    if (from < 0) {
      toggleSelected(file)
      return
    }
    const range = order.slice(Math.min(from, to), Math.max(from, to) + 1)
    setSelectedIds((prev) => new Set([...prev, ...range]))
  }
  const selectAll = (): void => {
    setSelectedIds(new Set(selectableFiles.map((file) => file.id as number)))
  }
  const clearSelection = (): void => {
    setSelectAnchor(null)
    setSelectedIds(NO_SELECTION)
  }
  // 不清选择：撤销窗口里这几项被拿走，选择随之消失；撤销或没做成时它们带着选中状态回来，可以直接再试。
  const moveSelection = (): void => actions.moveMany(selectedFiles)
  const trashSelection = (): void => {
    if (trashableSelected.length > 0) actions.trashMany(trashableSelected)
  }
  const activateFile = (file: LibraryFile, event: MouseEvent<HTMLElement>): void => {
    if (selectable && file.id !== null && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      toggleSelected(file)
    } else if (selectable && file.id !== null && event.shiftKey) {
      event.preventDefault()
      extendSelection(file)
    } else {
      onOpenFile(file)
    }
  }
  useKeymapPresence(['librarySelectToggle'], selectableFiles.length > 0)
  useKeymapShortcut(
    'librarySelectAll',
    (event) => {
      // 输入框里的 ⌘A 是全选文字。
      if (isEditableTarget(event.target)) return false
      event.preventDefault()
      selectAll()
      return true
    },
    { enabled: selectableFiles.length > 0, root: rootRef }
  )
  useKeymapShortcut(
    'librarySelectClear',
    (event) => {
      event.preventDefault()
      clearSelection()
      return true
    },
    { enabled: selecting, root: rootRef }
  )
  useRegisterPaletteCommands(
    'library-selection',
    [
      {
        id: 'select-all',
        label: t('library.selection.selectAll'),
        keywords: ['select all', '全选'],
        icon: SquareCheck,
        shortcut: 'librarySelectAll',
        enabled: selectedFiles.length < selectableFiles.length,
        run: selectAll
      },
      {
        id: 'move-selected',
        label: t('library.selection.paletteMove', { n: selectedFiles.length }),
        keywords: ['move', '移动'],
        icon: FolderInput,
        enabled: selecting,
        run: moveSelection
      },
      {
        id: 'trash-selected',
        label: t('library.selection.paletteTrash', { n: trashableSelected.length }),
        keywords: ['delete', 'trash', '删除', '废纸篓'],
        icon: Trash2,
        enabled: trashableSelected.length > 0,
        run: trashSelection
      },
      {
        id: 'clear-selection',
        label: t('library.selection.clear'),
        keywords: ['deselect', '取消选择'],
        icon: X,
        shortcut: 'librarySelectClear',
        enabled: selecting,
        run: clearSelection
      }
    ],
    {
      title: selecting
        ? t('library.selection.paletteTitle', { n: selectedFiles.length })
        : t('shortcutHelp.scope.librarySelection'),
      level: 'object',
      enabled: selectableFiles.length > 0,
      root: rootRef
    }
  )

  useRegisterPaletteCommands(
    'library-row',
    focusedFile === null
      ? []
      : [
          {
            id: 'open',
            label: t('library.folder.menuOpen'),
            keywords: ['open', 'preview', '打开', '预览'],
            icon: Eye,
            run: () => onOpenFile(focusedFile)
          },
          {
            id: 'select',
            label: t(
              isSelected(focusedFile)
                ? 'library.selection.paletteDeselect'
                : 'library.selection.paletteSelect',
              { name: displayName(focusedFile) }
            ),
            keywords: ['select', '选中', '多选'],
            icon: SquareCheck,
            shortcut: 'librarySelectToggle',
            enabled: selectable && focusedFile.id !== null,
            run: () => toggleSelected(focusedFile)
          },
          {
            id: 'reveal',
            label: t('library.actions.reveal'),
            keywords: ['finder', 'reveal', '访达'],
            icon: FolderOpen,
            enabled: focusedFile.status === 'present' && !trash,
            requires: 'nativeFiles',
            run: () => actions.reveal(focusedFile)
          },
          {
            id: 'move',
            label: t('library.actions.moveTo'),
            keywords: ['move', '移动'],
            icon: FolderInput,
            enabled: rowWritable,
            run: () => actions.move(focusedFile)
          },
          {
            id: 'rename',
            label: t('library.actions.rename'),
            keywords: ['rename', '重命名', '改名'],
            icon: TextCursorInput,
            shortcut: 'libraryRename',
            enabled: rowWritable && focusedFile.status === 'present',
            run: () => actions.rename(focusedFile)
          },
          {
            id: 'trash',
            label: t(deleteActionLabelKey(focusedFile)),
            keywords: ['delete', 'trash', '删除', '废纸篓'],
            icon: Trash2,
            shortcut: 'libraryTrash',
            // 挂载区的删除交给系统废纸篓，网页版做不到（同行菜单）。
            enabled: rowWritable && !(focusedFile.mount_id > 0 && desktopOnly !== null),
            run: () => actions.trash(focusedFile)
          }
        ],
    {
      title: t('palette.context.libraryFile', {
        name: focusedFile === null ? '' : displayName(focusedFile)
      }),
      level: 'object',
      enabled: focusedFile !== null,
      root: rootRef
    }
  )

  useEffect(() => {
    dragDepth.current = 0
  }, [path])

  const fileMenuItems = ((): readonly PopmenuItem[] => {
    const file = shownMenuFile
    if (file === null) return []
    const items: PopmenuItem[] = [
      {
        kind: 'action',
        id: 'open',
        label: t('library.folder.menuOpen'),
        onSelect: () => onOpenFile(file)
      },
      ...(canOpenInTab(file)
        ? [
            {
              kind: 'action' as const,
              id: 'new-tab',
              label: t('tabs.openInNewTab'),
              onSelect: () => onOpenInNewTab(file)
            }
          ]
        : []),
      {
        kind: 'action',
        id: 'system',
        label: openActionLabel(file, t),
        disabled: file.status !== 'present',
        onSelect: () => actions.open(file)
      },
      {
        kind: 'action',
        id: 'reveal',
        label: t('library.actions.reveal'),
        disabled: file.status !== 'present' || desktopOnly !== null,
        description: desktopOnly ?? undefined,
        onSelect: () => actions.reveal(file)
      }
    ]
    if (selectable && file.id !== null) {
      const fileSelected = selectedIds.has(file.id)
      items.push(
        { kind: 'separator', id: 's-select' },
        {
          kind: 'action',
          id: 'select',
          label: t(fileSelected ? 'library.selection.deselect' : 'library.selection.select'),
          shortcutId: 'librarySelectToggle',
          onSelect: () => toggleSelected(file)
        },
        {
          kind: 'action',
          id: 'select-all',
          label: t('library.selection.selectAll'),
          shortcutId: 'librarySelectAll',
          onSelect: selectAll
        }
      )
    }
    if (isProjection(file)) {
      items.push({ kind: 'separator', id: 's1' })
      items.push({
        kind: 'action',
        id: 'keep',
        label: t('library.actions.keepToLibrary'),
        disabled: file.status !== 'present',
        onSelect: () => actions.keep(file)
      })
    } else if (!readonly) {
      items.push({ kind: 'separator', id: 's1' })
      items.push({
        kind: 'action',
        id: 'rename',
        label: t('library.actions.rename'),
        shortcutId: 'libraryRename',
        disabled: file.status !== 'present',
        onSelect: () => actions.rename(file)
      })
      items.push({
        kind: 'action',
        id: 'move',
        label: t('library.actions.moveTo'),
        onSelect: () => actions.move(file)
      })
      // 挂载区的删除交给系统废纸篓，网页版做不到。
      const systemTrash = file.mount_id > 0 && desktopOnly !== null
      items.push({
        kind: 'action',
        id: 'del',
        // F12：挂载区删的是磁盘上的真文件、进系统废纸篓，文案必须与库内那条分开。
        label: t(deleteActionLabelKey(file)),
        shortcutId: 'libraryTrash',
        tone: 'danger',
        disabled: systemTrash,
        description: systemTrash ? (desktopOnly ?? undefined) : undefined,
        onSelect: () => actions.trash(file)
      })
    }
    return items
  })()

  const openMenu = (file: LibraryFile, el: HTMLButtonElement): void => {
    menuTrigger.current = el
    setMenuFile(file)
  }
  const openMenuAtCursor = (file: LibraryFile, event: MouseEvent<HTMLElement>): void => {
    setMenuFile(null)
    cursorMenu.openAt(event, file)
  }

  // 子文件夹的菜单：和左树上同一个文件夹的菜单给同样的动作。
  const folderMenu = useCursorMenu<LibraryFolderEntry>()
  // 根下面的子文件夹才能改名；挂载区的删除只走系统废纸篓（同左树）。
  const folderWritable = !readonly && folderActions !== undefined
  const canTrashFolder = (entry: LibraryFolderEntry): boolean =>
    folderWritable && !entry.path.startsWith('@')
  const folderMenuItems = ((): readonly PopmenuItem[] => {
    const entry = folderMenu.payload
    if (entry === null) return []
    const items: PopmenuItem[] = [
      {
        kind: 'action',
        id: 'open',
        label: t('library.folder.menuOpen'),
        onSelect: () => onOpenFolder(entry.path)
      }
    ]
    if (!projection) {
      items.push({
        kind: 'action',
        id: 'reveal',
        label: t('library.tree.menu.revealInFinder'),
        disabled: desktopOnly !== null,
        description: desktopOnly ?? undefined,
        onSelect: () => void revealLibraryTarget({ kind: 'folder', path: entry.path })
      })
    }
    if (folderWritable) {
      items.push(
        { kind: 'separator', id: 's-new' },
        {
          kind: 'action',
          id: 'newmd',
          label: t('library.tree.menu.newMarkdown'),
          onSelect: () => onNewMarkdown(entry.path)
        },
        {
          kind: 'action',
          id: 'newfolder',
          label: t('library.tree.menu.newFolder'),
          onSelect: () => folderActions.create(entry.path, (created) => onOpenFolder(created.path))
        },
        { kind: 'separator', id: 's-edit' },
        {
          kind: 'action',
          id: 'rename-folder',
          label: t('library.tree.menu.renameFolder'),
          shortcutId: 'libraryRename',
          onSelect: () => folderActions.rename(entry.path)
        }
      )
      if (canTrashFolder(entry))
        items.push({
          kind: 'action',
          id: 'trash-folder',
          label: t('library.tree.menu.trashFolder'),
          description: t('library.tree.menu.trashFolderHint'),
          shortcutId: 'libraryTrash',
          tone: 'danger',
          onSelect: () => folderActions.trash(entry.path)
        })
    }
    return items
  })()
  const openFolderMenu = (
    entry: LibraryFolderEntry,
    event: Parameters<typeof folderMenu.openAt>[0]
  ): void => {
    setMenuFile(null)
    cursorMenu.close()
    folderMenu.openAt(event, entry)
  }

  // 方向键在条目间移动（列表 ↑↓，网格两列 ←→↑↓）；Enter 是按钮本身的点击。
  const moveFocus = (event: KeyboardEvent<HTMLButtonElement>): boolean => {
    // 网格固定两列（`grid-cols-2`）。
    const steps: Record<string, number> =
      view === 'grid'
        ? { ArrowDown: 2, ArrowUp: -2, ArrowRight: 1, ArrowLeft: -1 }
        : { ArrowDown: 1, ArrowUp: -1 }
    const step = steps[event.key]
    if (step === undefined || event.altKey || event.metaKey || event.ctrlKey) return false
    const items = Array.from(
      event.currentTarget
        .closest('[data-nav-list]')
        ?.querySelectorAll<HTMLElement>('[data-nav-item]') ?? []
    )
    const next = items[items.indexOf(event.currentTarget) + step]
    event.preventDefault()
    next?.focus()
    return true
  }
  const fileKeyDown = (file: LibraryFile, event: KeyboardEvent<HTMLButtonElement>): void => {
    if (moveFocus(event)) return
    const writable = !readonly && !isProjection(file)
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault()
      const rect = event.currentTarget.getBoundingClientRect()
      setMenuFile(null)
      cursorMenu.openAt(
        { clientX: rect.left, clientY: rect.bottom, preventDefault: () => undefined },
        file
      )
    } else if (selectable && file.id !== null && matchesKeymap(event, 'librarySelectToggle')) {
      // 空格不再「按下」这个打开按钮。
      event.preventDefault()
      if (!event.repeat) toggleSelected(file)
    } else if (writable && matchesKeymap(event, 'libraryTrash')) {
      event.preventDefault()
      // 聚焦的这一行在多选里：整批移到废纸篓（同工具条，一条撤销）。
      if (isSelected(file) && selectedFiles.length > 1 && batchTrashable(file)) trashSelection()
      else if (!(file.mount_id > 0 && desktopOnly !== null)) actions.trash(file)
    } else if (writable && matchesKeymap(event, 'libraryRename') && file.status === 'present') {
      event.preventDefault()
      actions.rename(file)
    }
  }
  const folderKeyDown = (
    entry: LibraryFolderEntry,
    event: KeyboardEvent<HTMLButtonElement>
  ): void => {
    if (moveFocus(event)) return
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault()
      const rect = event.currentTarget.getBoundingClientRect()
      openFolderMenu(entry, {
        clientX: rect.left,
        clientY: rect.bottom,
        preventDefault: () => undefined
      })
    } else if (
      folderActions !== undefined &&
      canTrashFolder(entry) &&
      matchesKeymap(event, 'libraryTrash')
    ) {
      event.preventDefault()
      folderActions.trash(entry.path)
    } else if (
      folderActions !== undefined &&
      folderWritable &&
      matchesKeymap(event, 'libraryRename')
    ) {
      event.preventDefault()
      folderActions.rename(entry.path)
    }
  }
  const roving = (navKey: string): RovingProps => ({ navKey, tabKey })
  const rememberFocus = (event: FocusEvent<HTMLDivElement>): void => {
    const key = event.target.getAttribute('data-nav-item')
    if (key !== null) setFocusedKey(key)
  }

  const onDragEnter = (event: DragEvent<HTMLDivElement>): void => {
    if (readonly || !hasFiles(event)) return
    event.preventDefault()
    dragDepth.current += 1
    setDragging(true)
  }
  const onDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (readonly || !hasFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }
  const onDragLeave = (): void => {
    if (readonly) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragging(false)
  }
  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    if (readonly || !hasFiles(event)) return
    event.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    const dropped = Array.from(event.dataTransfer.files)
    if (dropped.length > 0) onDropFiles(dropped)
  }

  // 顶层那五个是磁盘 slug，显示要走 i18n；再往下是真实目录名，原样显示。
  const folderLabel = (entry: LibraryFolderEntry): string =>
    (TOP_LEVEL_SLUGS as readonly string[]).includes(entry.path)
      ? t(rootLabelKey(entry.path))
      : entry.name

  const folderName = pathLabels(path, t).at(-1) ?? path
  const empty = !pages.isPending && files.length === 0 && folders.length === 0

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-ink-border-soft px-4 py-2">
        <span className="sr-only" aria-live="polite">
          {selecting ? t('library.selection.count', { n: selectedFiles.length }) : ''}
        </span>
        {/* 文件夹级过滤：窄框贴工具条，与全库搜索（页头宽框 + 结果分组）形态刻意不同。 */}
        <label className="flex h-7 w-[220px] items-center gap-1.5 rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-2">
          <Search size={12} strokeWidth={2} aria-hidden className="shrink-0 text-ink-fg-3" />
          <input
            ref={filterInput}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t('library.folder.filterPlaceholder')}
            aria-label={t('library.folder.filterPlaceholder')}
            className="min-w-0 flex-1 bg-transparent text-meta text-ink-fg outline-none placeholder:text-ink-fg-3"
          />
        </label>
        {selecting ? (
          <div
            role="toolbar"
            aria-label={t('library.selection.toolbarAria')}
            data-testid="library-selection-bar"
            className="flex flex-wrap items-center gap-2"
          >
            <span className="text-aux font-medium text-ink-fg">
              {t('library.selection.count', { n: selectedFiles.length })}
            </span>
            <Button size="sm" variant="secondary" onClick={moveSelection}>
              <FolderInput size={13} aria-hidden />
              {t('library.actions.moveTo')}
            </Button>
            <HoverTip
              asChild
              text={
                trashableSelected.length === 0
                  ? t('library.selection.trashMountHint')
                  : t('library.actions.moveToTrash')
              }
            >
              <Button
                size="sm"
                variant="secondary"
                aria-disabled={trashableSelected.length === 0 || undefined}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                onClick={trashSelection}
              >
                <Trash2 size={13} aria-hidden />
                {t('library.actions.moveToTrash')}
              </Button>
            </HoverTip>
            <HoverTip asChild text={t('library.selection.clear')} shortcut="librarySelectClear">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  clearSelection()
                  // 这个按钮随即消失：焦点交回列表里那个 Tab 停靠点，不掉到 body 上。
                  rootRef.current
                    ?.querySelector<HTMLElement>('[data-nav-item][tabindex="0"]')
                    ?.focus()
                }}
              >
                <X size={13} aria-hidden />
                {t('library.selection.clear')}
              </Button>
            </HoverTip>
          </div>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          {readonly || trash || selecting ? null : (
            <>
              <HoverTip asChild text={t('library.tree.menu.newMarkdown')} shortcut="libraryNew">
                <Button size="sm" variant="secondary" onClick={() => onNewMarkdown()}>
                  <FilePlus2 size={13} aria-hidden />
                  {t('library.tree.menu.newMarkdown')}
                </Button>
              </HoverTip>
              <Button size="sm" variant="secondary" onClick={onImport}>
                <Import size={13} aria-hidden />
                {t('library.tree.menu.importFile')}
              </Button>
              <Button size="sm" variant="secondary" onClick={onNewFolder}>
                <FolderPlus size={13} aria-hidden />
                {t('library.tree.menu.newFolder')}
              </Button>
            </>
          )}
          <SegmentedControl
            value={view}
            onChange={setView}
            ariaLabel={t('library.folder.viewAria')}
            options={[
              { value: 'grid', label: t('library.folder.viewGrid') },
              { value: 'list', label: t('library.folder.viewList') }
            ]}
          />
        </div>
      </div>

      <div
        className="relative min-h-0 flex-1 overflow-y-auto scrollbar-thin"
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        data-dragging={dragging ? 'true' : undefined}
      >
        {projection ? (
          <div className="sticky top-0 z-10 border-b border-ink-border-soft bg-ink-1/95 px-4 py-1.5 text-aux text-ink-fg-2">
            {t('library.tree.projectionNotice')}
          </div>
        ) : null}
        {trash ? (
          <div className="border-b border-ink-border-soft px-4 py-1.5 text-aux text-ink-fg-2">
            {t('library.trash.notice')}
          </div>
        ) : null}

        {pages.isRefetchError ? (
          <StaleDataNotice
            updatedAt={pages.dataUpdatedAt}
            onRetry={() => void pages.refetch()}
            className="mx-3 mt-3"
          />
        ) : null}

        {pages.isPending || (empty && pages.isPlaceholderData) ? (
          // 换了过滤词、新结果还没到：上一个词的「没有」不等于这个词也没有。
          <FolderSkeleton grid={view === 'grid' && !trash} />
        ) : pages.data === undefined ? (
          <QueryErrorState
            title={t('library.folder.loadFailed')}
            hint={libraryErrorText(pages.error, t)}
            onRetry={() => void pages.refetch()}
            error={pages.error}
            className="py-16"
          />
        ) : empty && activeFilter !== '' ? (
          <EmptyState
            className="py-16"
            title={t('library.empty.filteredTitle', { q: activeFilter })}
            action={
              <div className="flex flex-wrap items-center justify-center gap-1.5">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setFilter('')
                    filterInput.current?.focus()
                  }}
                >
                  {t('library.empty.clearFilter')}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => onSearchLibrary(activeFilter)}>
                  {t('library.empty.searchAll', { q: activeFilter })}
                </Button>
              </div>
            }
          />
        ) : empty ? (
          // 废纸篓的空态是它自己的一句：普通文件夹那句「把文件拖进来，或新建 markdown」
          // 在这里是错的（废纸篓不能拖入、也不能新建）。
          <div
            data-testid={trash ? 'library-trash-empty' : undefined}
            className="grid place-items-center gap-1 px-6 py-16 text-center"
          >
            <div className="text-aux text-ink-fg-1">
              {t(trash ? 'library.trash.emptyTitle' : 'library.empty.folderTitle')}
            </div>
            <div className="text-meta text-ink-fg-3">
              {t(
                trash
                  ? 'library.trash.emptyHint'
                  : readonly
                    ? 'library.empty.readonlyHint'
                    : 'library.empty.folderHint'
              )}
            </div>
          </div>
        ) : trash ? (
          <div data-nav-list onFocus={rememberFocus}>
            {files.map((file) => (
              <TrashRow
                key={file.id ?? file.path}
                file={file}
                actions={actions}
                onOpen={() => onOpenFile(file)}
                roving={{ ...roving(navKeyOf(file)), onItemKeyDown: moveFocus }}
              />
            ))}
          </div>
        ) : view === 'grid' ? (
          <div data-nav-list className="grid grid-cols-2 gap-2 p-3" onFocus={rememberFocus}>
            {folders.map((entry) => (
              <FolderTile
                key={`d:${entry.path}`}
                entry={entry}
                label={folderLabel(entry)}
                onOpen={() => onOpenFolder(entry.path)}
                onContextMenu={(event) => openFolderMenu(entry, event)}
                {...roving(`d:${entry.path}`)}
                onItemKeyDown={(event) => folderKeyDown(entry, event)}
              />
            ))}
            {files.map((file) => (
              <Tile
                key={file.id ?? `a:${file.attachment_id}`}
                file={file}
                selected={isSelected(file)}
                onOpen={(event) => activateFile(file, event)}
                onOpenInNewTab={() => onOpenInNewTab(file)}
                onMenu={(el) => openMenu(file, el)}
                onContextMenu={(event) => openMenuAtCursor(file, event)}
                {...roving(navKeyOf(file))}
                onItemKeyDown={(event) => fileKeyDown(file, event)}
              />
            ))}
          </div>
        ) : (
          <div data-nav-list onFocus={rememberFocus}>
            <ListHeader projection={projection} />
            {folders.map((entry) => (
              <FolderRow
                key={`d:${entry.path}`}
                entry={entry}
                label={folderLabel(entry)}
                projection={projection}
                onOpen={() => onOpenFolder(entry.path)}
                onContextMenu={(event) => openFolderMenu(entry, event)}
                {...roving(`d:${entry.path}`)}
                onItemKeyDown={(event) => folderKeyDown(entry, event)}
              />
            ))}
            {files.map((file) => (
              <Row
                key={file.id ?? `a:${file.attachment_id}`}
                file={file}
                projection={projection}
                selected={isSelected(file)}
                onOpen={(event) => activateFile(file, event)}
                onOpenInNewTab={() => onOpenInNewTab(file)}
                onMenu={(el) => openMenu(file, el)}
                onContextMenu={(event) => openMenuAtCursor(file, event)}
                {...roving(navKeyOf(file))}
                onItemKeyDown={(event) => fileKeyDown(file, event)}
              />
            ))}
          </div>
        )}

        {pages.hasNextPage ? (
          <div className="flex flex-col items-center gap-1.5 px-4 py-3">
            {pages.isFetchNextPageError ? (
              <span role="alert" className="text-aux text-fail">
                {t('library.folder.loadMoreFailed')}
              </span>
            ) : null}
            <Button
              size="sm"
              variant="secondary"
              disabled={pages.isFetchingNextPage}
              onClick={() => void pages.fetchNextPage()}
            >
              {t('library.folder.loadMore', { shown: files.length, total })}
            </Button>
          </div>
        ) : null}

        {dragging ? (
          <div className="pointer-events-none absolute inset-2 grid place-items-center rounded-[var(--r-card)] border-2 border-dashed border-coral/70 bg-coral/[0.08]">
            <span className="rounded-full bg-ink-0/85 px-3 py-1.5 text-aux font-medium text-ink-fg">
              {t('library.folder.dropTarget', { folder: folderName })}
            </span>
          </div>
        ) : null}

        <span {...cursorMenu.anchorProps} />
        <span {...folderMenu.anchorProps} />
        {folderMenu.payload !== null ? (
          <Popmenu
            open
            onClose={folderMenu.close}
            ariaLabel={t('library.folder.fileMenuAria', { name: folderLabel(folderMenu.payload) })}
            title={folderLabel(folderMenu.payload)}
            portal
            align="start"
            width={252}
            triggerRef={folderMenu.anchorRef}
            items={folderMenuItems}
          />
        ) : null}
        {shownMenuFile ? (
          <Popmenu
            open
            onClose={() => {
              setMenuFile(null)
              cursorMenu.close()
            }}
            ariaLabel={t('library.folder.fileMenuAria', { name: shownMenuFile.filename })}
            title={shownMenuFile.filename}
            portal
            align={menuFile ? 'end' : 'start'}
            width={252}
            triggerRef={menuFile ? menuTrigger : cursorMenu.anchorRef}
            items={fileMenuItems}
          />
        ) : null}
      </div>
    </div>
  )
}
