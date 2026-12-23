// 文件夹视图：操作条（已选文件的操作、列表 / 网格、文件夹菜单）、标题区（说明、过滤、新建、导入）、
// 文件列表；拖入文件复制入库。
//
// 🔴 过滤与排序都发给服务端：分页 200 之后，客户端只能排 / 筛当前这一页（第 2 页起就是错的）。
// 投影区的 `q` 在服务端同时匹配文件名与来源列（主题 / 发件人）；投影文件夹忽略 sort（固定按邮件
// 日期倒序）。列名和左树头部的排序菜单改的是同一份：`library-tree` store 里的 sortKey/sortDir。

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
  type ReactElement,
  type ReactNode
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowDown,
  ArrowUp,
  Eye,
  Folder,
  FolderInputIcon,
  FolderOpenIcon,
  LayoutGridIcon,
  List,
  MoreHorizontal,
  SearchIcon,
  SquareCheck,
  TextCursorInput,
  Trash2,
  X
} from '@shared/components/icons'

import type { LibraryFile, LibraryFolderEntry } from '@shared/api/types/library'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import { Button } from '@shared/components/ui/button'
import { Checkbox } from '@shared/components/ui/checkbox'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { PageHeader } from '@shared/components/ui/PageHeader'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { StatusText } from '@shared/components/ui/StatusText'
import { EmptyState } from '@shared/components/feedback/EmptyState'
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
import { useLibraryTree, type LibrarySortKey } from '@shared/state/library-tree'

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
  fileTime,
  isProjection,
  isSortLocked,
  LIBRARY_MOVE_HIDE_SCOPE,
  LIBRARY_TRASH_HIDE_SCOPE,
  libraryErrorText,
  openActionLabel,
  refKey,
  refOf,
  trashDaysLeft
} from './fileMeta'
import { useLibraryFolderPages, useWithoutPendingTrash } from './hooks'
import { ActorName, FileIcon, FileStatus } from './parts'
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

/** 点在一项里的按钮和勾选框上归它们自己管，点其他地方等同点这一项。 */
function onItemClick(
  open: (event: MouseEvent<HTMLElement>) => void
): (event: MouseEvent<HTMLElement>) => void {
  return (event) => {
    if ((event.target as Element).closest('button, input') === null) open(event)
  }
}

/** ⇧ 点击是连选，不让浏览器选中一片文字。 */
function keepTextUnselected(event: MouseEvent<HTMLElement>): void {
  if (event.shiftKey) event.preventDefault()
}

const ITEM_FOCUS =
  'has-[[data-nav-item]:focus-visible]:ring-2 has-[[data-nav-item]:focus-visible]:ring-inset has-[[data-nav-item]:focus-visible]:ring-coral/70'
const ITEM_SELECTED = '[background-image:var(--sel-wash)]'

/** 多选勾选框：指针移入、键盘走到这一项，或已经选了别的文件时出现。 */
function SelectBox({
  name,
  selected,
  visible,
  tabbable,
  onToggle,
  onExtend,
  className
}: {
  name: string
  selected: boolean
  visible: boolean
  tabbable: boolean
  onToggle(): void
  onExtend(): void
  className?: string
}): ReactElement {
  const { t } = useTranslation()
  const extending = useRef(false)
  return (
    <span
      className={cn(
        'inline-flex transition-opacity duration-fast',
        !visible &&
          'opacity-0 group-hover/item:opacity-100 group-has-[:focus-visible]/item:opacity-100',
        className
      )}
    >
      <Checkbox
        checked={selected}
        tabIndex={tabbable ? 0 : -1}
        aria-label={t(
          selected ? 'library.selection.paletteDeselect' : 'library.selection.paletteSelect',
          { name }
        )}
        // 勾选变化的回调里读不到 ⇧，先在点击时记下。
        onClick={(event) => {
          extending.current = event.shiftKey
        }}
        onCheckedChange={() => (extending.current ? onExtend() : onToggle())}
      />
    </span>
  )
}

function ItemMenuButton({
  onMenu,
  className
}: {
  onMenu(el: HTMLButtonElement): void
  className?: string
}): ReactElement {
  const { t } = useTranslation()
  return (
    <HoverTip asChild text={t('library.folder.moreAria')}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        tabIndex={-1}
        aria-label={t('library.folder.moreAria')}
        onClick={(e) => onMenu(e.currentTarget)}
        className={cn('w-7 shrink-0 px-0 text-ink-fg-3 group-hover/item:text-ink-fg-1', className)}
      >
        <MoreHorizontal className="size-4" />
      </Button>
    </HoverTip>
  )
}

/** 多选时选中的那几项，读屏另有一句「已选中」。 */
function SelectedMark({ id, selected }: { id?: string; selected: boolean }): ReactElement | null {
  const { t } = useTranslation()
  return selected ? (
    <span id={id} className="sr-only">
      {t('library.selection.selected')}
    </span>
  ) : null
}

interface FileItemProps extends RovingProps {
  file: LibraryFile
  /** 这个文件夹能不能多选。 */
  selectable: boolean
  selected: boolean
  /** 已经选了至少一个：所有勾选框都露出来。 */
  selecting: boolean
  /** 点击时带着修饰键：⌘ 点击、⇧ 点击是多选，不打开。 */
  onOpen(event: MouseEvent<HTMLElement>): void
  onOpenInNewTab(): void
  onToggle(): void
  onExtend(): void
  onMenu(el: HTMLButtonElement): void
  onContextMenu(event: MouseEvent<HTMLElement>): void
}

/* ── 网格：大图标、文件名、一行说明 ─────────────────────────────── */

const TILE_CLASS =
  'group/item relative flex min-w-0 cursor-default flex-col rounded-[var(--r-card)] p-3 transition-colors duration-fast hover:bg-ink-fg/[0.04]'
const TILE_NAME_CLASS =
  'mt-2 line-clamp-2 break-words text-aux font-medium text-ink-fg [overflow-wrap:anywhere]'

function Tile({
  file,
  selectable,
  selected,
  selecting,
  onOpen,
  onOpenInNewTab,
  onToggle,
  onExtend,
  onMenu,
  onContextMenu,
  ...roving
}: FileItemProps): ReactElement {
  const { t } = useTranslation()
  const selectedMarkId = useId()
  const time = fileTime(file, t)
  return (
    <div
      onClick={onItemClick(onOpen)}
      onMouseDown={keepTextUnselected}
      onContextMenu={onContextMenu}
      onAuxClick={(e) => {
        if (e.button === 1) onOpenInNewTab()
      }}
      data-selected={selected || undefined}
      className={cn(TILE_CLASS, ITEM_FOCUS, selected && ITEM_SELECTED)}
    >
      <button
        type="button"
        onClick={onOpen}
        data-file-key={fileKeyOf(file)}
        aria-label={t('library.folder.openAria', { name: file.filename })}
        aria-describedby={selected ? selectedMarkId : undefined}
        {...rovingAttrs(roving)}
        className={cn(
          'min-w-0 cursor-default text-left focus-visible:outline-none',
          file.status !== 'present' && 'opacity-60'
        )}
      >
        <FileIcon file={file} large />
        <span className={TILE_NAME_CLASS}>{displayName(file)}</span>
        <span className="block truncate text-aux tabular-nums text-ink-fg-2" title={time.full}>
          {file.size_bytes != null ? `${formatFileSize(file.size_bytes)} · ` : ''}
          {time.label}
        </span>
        <FileStatus file={file} />
      </button>
      {selectable && file.id !== null ? (
        <SelectBox
          name={displayName(file)}
          selected={selected}
          visible={selecting}
          tabbable={roving.navKey === roving.tabKey}
          onToggle={onToggle}
          onExtend={onExtend}
          className="absolute right-10 top-3.5"
        />
      ) : null}
      <ItemMenuButton onMenu={onMenu} className="absolute right-1.5 top-2" />
      <SelectedMark id={selectedMarkId} selected={selected} />
    </div>
  )
}

/* ── 列表 ──────────────────────────────────────────────────────── */

const ROW_CLASS =
  'group/item flex h-10 cursor-default items-center gap-4 border-b border-[var(--hairline)] text-aux transition-colors duration-fast hover:bg-ink-fg/[0.04]'
const CHECK_CELL = '-mr-1 flex w-4 shrink-0'
const MENU_CELL = 'flex w-7 shrink-0'

/** 名称之外的几列。放不下时先收创建者，再收来源、类型，最后收大小；修改时间一直在。 */
function cells(
  projection: boolean
): Record<'size' | 'time' | 'kind' | 'source' | 'creator', string> {
  return {
    size: 'w-[76px] shrink-0 truncate tabular-nums [@container_(max-width:560px)]:hidden',
    time: 'w-[124px] shrink-0 truncate tabular-nums',
    kind: 'w-[104px] shrink-0 truncate [@container_(max-width:720px)]:hidden',
    // 邮件附件这一列是邮件主题，长得多，也比类型有用。
    source: projection
      ? 'min-w-0 flex-[0.7] truncate [@container_(max-width:600px)]:hidden'
      : 'w-[72px] shrink-0 truncate [@container_(max-width:820px)]:hidden',
    creator: 'w-[88px] shrink-0 truncate [@container_(max-width:920px)]:hidden'
  }
}

function Row({
  file,
  projection,
  selectable,
  selected,
  selecting,
  onOpen,
  onOpenInNewTab,
  onToggle,
  onExtend,
  onMenu,
  onContextMenu,
  ...roving
}: FileItemProps & { projection: boolean }): ReactElement {
  const { t } = useTranslation()
  const cell = cells(projection)
  const time = fileTime(file, t)
  const name = displayName(file)
  const sourceText = projection
    ? (file.source_label ?? '')
    : t(`library.common.sourceLabel.${file.source}`)
  return (
    <div
      onClick={onItemClick(onOpen)}
      onMouseDown={keepTextUnselected}
      onContextMenu={onContextMenu}
      onAuxClick={(e) => {
        if (e.button === 1) onOpenInNewTab()
      }}
      data-selected={selected || undefined}
      className={cn(ROW_CLASS, 'text-ink-fg-2', ITEM_FOCUS, selected && ITEM_SELECTED)}
    >
      {selectable ? (
        <span className={CHECK_CELL}>
          {file.id === null ? null : (
            <SelectBox
              name={name}
              selected={selected}
              visible={selecting}
              tabbable={roving.navKey === roving.tabKey}
              onToggle={onToggle}
              onExtend={onExtend}
            />
          )}
        </span>
      ) : null}
      <span
        title={name === file.filename ? undefined : file.filename}
        className={cn(
          'flex min-w-0 flex-1 items-center gap-2.5',
          file.status !== 'present' && 'opacity-60'
        )}
      >
        <FileIcon file={file} />
        <button
          type="button"
          onClick={onOpen}
          data-file-key={fileKeyOf(file)}
          {...rovingAttrs(roving)}
          className="min-w-0 cursor-default truncate text-left text-ink-fg focus-visible:outline-none"
        >
          {name}
          <SelectedMark selected={selected} />
        </button>
        <FileStatus file={file} className="w-auto shrink-0" />
      </span>
      <span className={cell.size}>
        {file.size_bytes != null ? formatFileSize(file.size_bytes) : '—'}
      </span>
      <span className={cell.time} title={time.full}>
        {time.label}
      </span>
      <span className={cell.kind}>{t(`library.common.kind.${file.kind}`)}</span>
      <span className={cell.source} title={sourceText}>
        {sourceText}
      </span>
      <span className={cell.creator}>
        {file.created_by === null ? '—' : <ActorName who={file.created_by} />}
      </span>
      <span className={MENU_CELL}>
        <ItemMenuButton onMenu={onMenu} />
      </span>
    </div>
  )
}

/* ── 子文件夹，排在文件之前 ─────────────────────────────────────── */

function folderCountLabel(
  entry: LibraryFolderEntry,
  t: (k: string, v?: Record<string, unknown>) => string
): string {
  return entry.file_count > 0 ? t('library.folder.folderItems', { count: entry.file_count }) : ''
}

interface FolderItemProps extends RovingProps {
  entry: LibraryFolderEntry
  label: string
  onOpen(): void
  onContextMenu(event: MouseEvent<HTMLElement>): void
}

function FolderTile({
  entry,
  label,
  onOpen,
  onContextMenu,
  ...roving
}: FolderItemProps): ReactElement {
  const { t } = useTranslation()
  return (
    <div
      onClick={onItemClick(onOpen)}
      onContextMenu={onContextMenu}
      className={cn(TILE_CLASS, ITEM_FOCUS)}
    >
      <button
        type="button"
        onClick={onOpen}
        {...rovingAttrs(roving)}
        data-testid="library-folder-tile"
        aria-label={t('library.folder.openFolderAria', { name: label })}
        className="min-w-0 cursor-default text-left focus-visible:outline-none"
      >
        <Folder size={32} strokeWidth={1.4} aria-hidden className="text-ink-fg-1" />
        <span className={TILE_NAME_CLASS}>{label}</span>
        <span className="block truncate text-aux tabular-nums text-ink-fg-2">
          {folderCountLabel(entry, t) || t('library.folder.kindFolder')}
        </span>
      </button>
    </div>
  )
}

function FolderRow({
  entry,
  label,
  selectable,
  onOpen,
  onContextMenu,
  ...roving
}: FolderItemProps & { selectable: boolean }): ReactElement {
  const { t } = useTranslation()
  const cell = cells(false)
  return (
    <div
      onClick={onItemClick(onOpen)}
      onContextMenu={onContextMenu}
      data-testid="library-folder-row"
      className={cn(ROW_CLASS, 'text-ink-fg-2', ITEM_FOCUS)}
    >
      {selectable ? <span className={CHECK_CELL} /> : null}
      <span className="flex min-w-0 flex-1 items-center gap-2.5">
        <Folder size={16} strokeWidth={1.8} aria-hidden className="shrink-0 text-ink-fg-1" />
        <button
          type="button"
          onClick={onOpen}
          {...rovingAttrs(roving)}
          aria-label={t('library.folder.openFolderAria', { name: label })}
          className="min-w-0 cursor-default truncate text-left text-ink-fg focus-visible:outline-none"
        >
          {label}
        </button>
      </span>
      <span className={cell.size}>{folderCountLabel(entry, t)}</span>
      <span className={cell.time} />
      <span className={cell.kind} />
      <span className={cell.source} />
      <span className={cell.creator} />
      <span className={MENU_CELL} />
    </div>
  )
}

/** 能排序的列名。再点一次同一列换方向。 */
function SortHeader({ sort, children }: { sort: LibrarySortKey; children: string }): ReactElement {
  const { t } = useTranslation()
  const dir = useLibraryTree((s) => (s.sortKey === sort ? s.sortDir : null))
  const setSort = useLibraryTree((s) => s.setSort)
  const Arrow = dir === 'asc' ? ArrowUp : ArrowDown
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      aria-label={t('library.folder.sortByColumn', {
        name: children,
        state: dir
          ? t(dir === 'asc' ? 'library.folder.sortAsc' : 'library.folder.sortDesc')
          : 'none'
      })}
      onClick={() => setSort(sort)}
      className={cn(
        '-ml-1.5 h-7 max-w-full gap-1 px-1.5 text-aux font-normal',
        dir === null ? 'text-ink-fg-2' : 'text-ink-fg'
      )}
    >
      <span className="truncate">{children}</span>
      {dir === null ? null : <Arrow className="size-3" aria-hidden />}
    </Button>
  )
}

function ListHeader({
  projection,
  sortLocked,
  selectable
}: {
  projection: boolean
  sortLocked: boolean
  selectable: boolean
}): ReactElement {
  const { t } = useTranslation()
  const cell = cells(projection)
  const label = (sort: LibrarySortKey, text: string): ReactNode =>
    sortLocked ? text : <SortHeader sort={sort}>{text}</SortHeader>
  return (
    <div className="flex h-9 items-center gap-4 border-b border-[var(--hairline)] text-aux text-ink-fg-2">
      {selectable ? <span className={CHECK_CELL} /> : null}
      <span className="min-w-0 flex-1">{label('name', t('library.folder.colName'))}</span>
      <span className={cell.size}>{label('size', t('library.folder.colSize'))}</span>
      <span className={cell.time}>{label('date', t('library.folder.colMtime'))}</span>
      <span className={cell.kind}>{label('type', t('library.folder.colKind'))}</span>
      <span className={cell.source}>{t('library.folder.colSource')}</span>
      <span className={cell.creator}>{t('library.folder.colCreator')}</span>
      <span className={MENU_CELL} />
    </div>
  )
}

/* ── 废纸篓行：原位置、剩余天数、恢复、立即永久删除 ─────────────────── */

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
      onClick={onItemClick(onOpen)}
      className={cn(
        'flex cursor-default items-center gap-2.5 border-b border-[var(--hairline)] py-2 transition-colors duration-fast hover:bg-ink-fg/[0.04]',
        ITEM_FOCUS
      )}
    >
      <FileIcon file={file} />
      <div className="min-w-0 flex-1">
        {/* 永久删除之前先能看一眼内容：点开是只读预览，预览里也能恢复。 */}
        <button
          type="button"
          onClick={onOpen}
          data-file-key={fileKeyOf(file)}
          {...rovingAttrs(roving)}
          className="block max-w-full cursor-default truncate text-left text-aux text-ink-fg focus-visible:outline-none"
        >
          {file.filename}
        </button>
        {/* 「原位置」是 `parent_path`（软删时服务端有意保留它供恢复）；`path` 已经搬成了
            `.trash/{id}/{filename}`。 */}
        <div
          title={origin}
          data-trash-origin={file.parent_path}
          className="truncate text-aux text-ink-fg-2"
        >
          {t('library.trash.originalLocation', { path: origin })}
        </div>
      </div>
      <StatusText tone={days <= 5 ? 'warn' : 'neutral'} className="shrink-0 tabular-nums">
        {t('library.trash.fileTrashedHint', { days })}
      </StatusText>
      <Button
        size="sm"
        variant="ghost"
        data-testid="library-trash-restore"
        disabled={restoring}
        onClick={() => actions.restore(file)}
      >
        {t(restoring ? 'library.trash.restoring' : 'library.trash.restoreAction')}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        data-testid="library-trash-purge"
        disabled={restoring}
        className="text-fail hover:bg-fail/10 hover:text-fail"
        onClick={() => actions.purge(file)}
      >
        {t('library.trash.deleteForeverAction')}
      </Button>
    </div>
  )
}

const TILE_GRID = '-mx-3 grid grid-cols-[repeat(auto-fill,minmax(152px,1fr))] gap-x-2 gap-y-3'

/** 按当前视图画骨架：加载完成时，内容出现在骨架原来的位置上。 */
function FolderSkeleton({ grid }: { grid: boolean }): ReactElement {
  return (
    <div
      data-testid="library-folder-loading"
      className={cn('animate-pulse motion-reduce:animate-none', grid && TILE_GRID)}
    >
      {Array.from({ length: 8 }, (_, i) =>
        grid ? (
          <div key={`library-tile-skeleton-${i}`} className="space-y-2 p-3">
            <div className="size-8 rounded-[var(--r-ctl)] bg-ink-3" />
            <div className="h-3 w-2/3 rounded-[var(--r-small)] bg-ink-3" />
            <div className="h-3 w-1/2 rounded-[var(--r-small)] bg-ink-3" />
          </div>
        ) : (
          <div
            key={`library-row-skeleton-${i}`}
            className="flex h-10 items-center gap-2.5 border-b border-[var(--hairline)]"
          >
            <div className="size-4 rounded-[var(--r-small)] bg-ink-3" />
            <div className="h-3 w-2/5 rounded-[var(--r-small)] bg-ink-3" />
          </div>
        )
      )}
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
  /** 打开这个文件夹的操作菜单（和左树上右键同一份），参数是触发按钮。 */
  onFolderMenu(trigger: HTMLElement): void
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
  onFolderMenu,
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
        icon: FolderInputIcon,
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
            icon: FolderOpenIcon,
            enabled: focusedFile.status === 'present' && !trash,
            requires: 'nativeFiles',
            run: () => actions.reveal(focusedFile)
          },
          {
            id: 'move',
            label: t('library.actions.moveTo'),
            keywords: ['move', '移动'],
            icon: FolderInputIcon,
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

  // 方向键在条目间移动（列表 ↑↓，网格 ←→↑↓）；Enter 是按钮本身的点击。
  const moveFocus = (event: KeyboardEvent<HTMLButtonElement>): boolean => {
    const items = Array.from(
      event.currentTarget
        .closest('[data-nav-list]')
        ?.querySelectorAll<HTMLElement>('[data-nav-item]') ?? []
    )
    // 网格一行几个随宽度变：和第一个顶边齐平的有几个，就是几列。
    const top = items[0]?.getBoundingClientRect().top
    const perRow = items.filter((item) => item.getBoundingClientRect().top === top).length
    const steps: Record<string, number> =
      view === 'grid' && !trash
        ? { ArrowDown: perRow, ArrowUp: -perRow, ArrowRight: 1, ArrowLeft: -1 }
        : { ArrowDown: 1, ArrowUp: -1 }
    const step = steps[event.key]
    if (step === undefined || event.altKey || event.metaKey || event.ctrlKey) return false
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

  const labels = pathLabels(path, t)
  const folderName = labels.at(-1) ?? path
  const root = path.split('/')[0]
  const permission = root.startsWith('@')
    ? t(readonly ? 'library.tree.mountRo' : 'library.tree.mountRw')
    : t(`library.tree.rootHint.${root}`)
  const description = trash
    ? t('library.trash.notice')
    : projection
      ? t('library.tree.projectionNotice')
      : labels.length > 1
        ? `${t('library.folder.inFolder', { folder: labels.slice(0, -1).join(' / ') })} · ${permission}`
        : permission
  const empty = !pages.isPending && files.length === 0 && folders.length === 0
  const fileItemProps = (file: LibraryFile): FileItemProps => ({
    file,
    selectable,
    selected: isSelected(file),
    selecting,
    onOpen: (event) => activateFile(file, event),
    onOpenInNewTab: () => onOpenInNewTab(file),
    onToggle: () => toggleSelected(file),
    onExtend: () => extendSelection(file),
    onMenu: (el) => openMenu(file, el),
    onContextMenu: (event) => openMenuAtCursor(file, event),
    ...roving(navKeyOf(file)),
    onItemKeyDown: (event) => fileKeyDown(file, event)
  })
  const folderItemProps = (entry: LibraryFolderEntry): FolderItemProps => ({
    entry,
    label: folderLabel(entry),
    onOpen: () => onOpenFolder(entry.path),
    onContextMenu: (event) => openFolderMenu(entry, event),
    ...roving(`d:${entry.path}`),
    onItemKeyDown: (event) => folderKeyDown(entry, event)
  })

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-0.5 px-3 [container-type:inline-size]">
        <span className="sr-only" aria-live="polite">
          {selecting ? t('library.selection.count', { n: selectedFiles.length }) : ''}
        </span>
        {selecting ? (
          <div
            role="toolbar"
            aria-label={t('library.selection.toolbarAria')}
            data-testid="library-selection-bar"
            className="flex min-w-0 items-center gap-0.5"
          >
            <span className="shrink-0 pl-5 pr-2 text-aux font-medium tabular-nums text-ink-fg">
              {t('library.selection.count', { n: selectedFiles.length })}
            </span>
            {selectedFiles.length < selectableFiles.length ? (
              <HoverTip asChild text={t('library.selection.selectAll')} shortcut="librarySelectAll">
                <Button size="sm" variant="ghost" onClick={selectAll}>
                  {t('library.selection.selectAll')}
                </Button>
              </HoverTip>
            ) : null}
            <Button size="sm" variant="ghost" onClick={moveSelection}>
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
                variant="ghost"
                aria-disabled={trashableSelected.length === 0 || undefined}
                className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                onClick={trashSelection}
              >
                {t('library.actions.moveToTrash')}
              </Button>
            </HoverTip>
            <HoverTip asChild text={t('library.selection.clear')} shortcut="librarySelectClear">
              <Button
                size="sm"
                variant="ghost"
                aria-label={t('library.selection.clear')}
                className="w-7 shrink-0 px-0"
                onClick={() => {
                  clearSelection()
                  // 这个按钮随即消失：焦点交回列表里那个 Tab 停靠点，不掉到 body 上。
                  rootRef.current
                    ?.querySelector<HTMLElement>('[data-nav-item][tabindex="0"]')
                    ?.focus()
                }}
              >
                <X className="size-4" />
              </Button>
            </HoverTip>
          </div>
        ) : null}
        {trash ? null : (
          <SegmentedControl
            className="ml-auto shrink-0"
            value={view}
            onChange={setView}
            ariaLabel={t('library.folder.viewAria')}
            options={[
              {
                value: 'list',
                ariaLabel: t('library.folder.viewList'),
                label: <List size={14} strokeWidth={2} aria-hidden />
              },
              {
                value: 'grid',
                ariaLabel: t('library.folder.viewGrid'),
                label: <LayoutGridIcon size={14} />
              }
            ]}
          />
        )}
        {trash || projection ? null : (
          <HoverTip asChild side="bottom" text={t('library.tree.folderActions')}>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-haspopup="menu"
              aria-label={t('library.tree.folderActions')}
              data-testid="library-folder-menu"
              className="ml-1 w-8 shrink-0 px-0"
              onClick={(event) => onFolderMenu(event.currentTarget)}
            >
              <MoreHorizontal className="size-4" />
            </Button>
          </HoverTip>
        )}
      </div>

      <div
        className="relative min-h-0 flex-1"
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
        data-dragging={dragging ? 'true' : undefined}
      >
        <div className="h-full overflow-y-auto scrollbar-thin [container-type:inline-size]">
          <PageHeader
            width="wide"
            title={folderName}
            description={description}
            className="pt-2 [@container_(max-width:760px)]:flex-col [@container_(max-width:760px)]:gap-3"
            actions={
              <>
                <label className="relative block w-48">
                  <span className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-ink-fg-3">
                    <SearchIcon size={14} active={false} />
                  </span>
                  <Input
                    ref={filterInput}
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder={t('library.folder.filterPlaceholder')}
                    aria-label={t('library.folder.filterPlaceholder')}
                    className="pl-8"
                  />
                </label>
                {readonly || trash ? null : (
                  <>
                    <HoverTip
                      asChild
                      text={t('library.tree.menu.newMarkdown')}
                      shortcut="libraryNew"
                    >
                      <Button variant="secondary" onClick={() => onNewMarkdown()}>
                        {t('library.tree.menu.newMarkdown')}
                      </Button>
                    </HoverTip>
                    <Button variant="secondary" onClick={onImport}>
                      {t('library.tree.menu.importFile')}
                    </Button>
                  </>
                )}
              </>
            }
          />

          <div className="mx-auto w-full max-w-[var(--page-w-wide)] px-8 pb-10">
            {pages.isRefetchError ? (
              <StaleDataNotice
                updatedAt={pages.dataUpdatedAt}
                onRetry={() => void pages.refetch()}
                className="mb-3"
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
              // 废纸篓不能拖入、也不能新建，说自己的那一句。
              <div data-testid={trash ? 'library-trash-empty' : undefined}>
                <EmptyState
                  className="py-16"
                  title={t(trash ? 'library.trash.emptyTitle' : 'library.empty.folderTitle')}
                  hint={t(
                    trash
                      ? 'library.trash.emptyHint'
                      : readonly
                        ? 'library.empty.readonlyHint'
                        : 'library.empty.folderHint'
                  )}
                />
              </div>
            ) : trash ? (
              <div
                data-nav-list
                onFocus={rememberFocus}
                className="border-t border-[var(--hairline)]"
              >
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
              <div data-nav-list className={TILE_GRID} onFocus={rememberFocus}>
                {folders.map((entry) => (
                  <FolderTile key={`d:${entry.path}`} {...folderItemProps(entry)} />
                ))}
                {files.map((file) => (
                  <Tile key={file.id ?? `a:${file.attachment_id}`} {...fileItemProps(file)} />
                ))}
              </div>
            ) : (
              <div data-nav-list onFocus={rememberFocus}>
                <ListHeader
                  projection={projection}
                  sortLocked={isSortLocked(path)}
                  selectable={selectable}
                />
                {folders.map((entry) => (
                  <FolderRow
                    key={`d:${entry.path}`}
                    selectable={selectable}
                    {...folderItemProps(entry)}
                  />
                ))}
                {files.map((file) => (
                  <Row
                    key={file.id ?? `a:${file.attachment_id}`}
                    projection={projection}
                    {...fileItemProps(file)}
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
          </div>
        </div>

        {dragging ? (
          <div className="pointer-events-none absolute inset-2 grid place-items-center rounded-[var(--r-card)] border-2 border-dashed border-coral/70 bg-coral/[0.08]">
            <span className="rounded-full bg-ink-0/85 px-3 py-1.5 text-aux font-medium text-ink-fg">
              {t('library.folder.dropTarget', { folder: folderName })}
            </span>
          </div>
        ) : null}
      </div>

      {/* 这两个锚点是 fixed 定位，不能放进上面的滚动区：容器查询会让它们按滚动区定位。 */}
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
  )
}
