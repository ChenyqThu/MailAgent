// 二级栏的文件夹树（design §2.2 / §8.2；mockup A1–A3）：多根 + 挂载分组 + 废纸篓，选中 pill /
// 文件数角标 / 只读锁 / 不可用警示 / 节点右键菜单。呈现层是收编的 `ui/FileTree`，数据层是
// `components/library/tree.ts`；这里只做「树节点 → FileTreeNode」的映射与菜单。
//
// 头部（dogfood 0903 第 3 件）：全库搜索框从内容区顶上那条通栏搬到这里，形状抄通讯录清单列
// 头部（`ContactListPane`）—— 两行、搜索 flex-1、右侧 26px 工具钮。排序也一并搬上来：它改的是
// `library-tree` store 里那份全局 sortKey/sortDir，FolderView 只是读它，**同一份状态不放两个控件**。
//
// i18n：内置根按 slug 直查 `library.tree.roots.<slug>`；两处 path→key 偏移在这里处理 ——
// 废纸篓 path 是 `.trash`（key `trash`），挂载分组头是合成的 `__mounts__`（key `mounts`）。
//
// 挂载根（design §8.2）：底部「添加文件夹」+ 根节点菜单（重命名标签 / 切只读 / 在访达中显示 /
// 从资料库移除）。🔴 树里**没有绝对路径可显示** —— 数据来自 `GET /library/tree` 内嵌的
// `LibraryMountSummary`，那个类型没有 `abs_path` 字段。

import { useCallback, useMemo, useRef, useState, type ReactElement, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import {
  ArrowUpDown,
  Bot,
  Ellipsis,
  ExternalLink,
  FolderMinus,
  Lock,
  LockOpen,
  Mail,
  MessagesSquare,
  Plus,
  RotateCcw,
  Tag,
  Trash2,
  TriangleAlert,
  User
} from 'lucide-react'

import type { LibraryTreeResponse } from '@shared/api/types/library'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import type { LibraryMountSummary } from '@shared/api/types/library'
import { Button } from '@shared/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { FileTree, type FileTreeNode } from '@shared/components/ui/FileTree'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { cn } from '@shared/lib/cn'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { PROJECTION_SLUG, TRASH_SLUG } from '@shared/libraryConstants'
import { useLibraryTree, type LibrarySortKey } from '@shared/state/library-tree'

import { desktopOnlyReason, isProjection, pathLabels, rootLabelKey } from './fileMeta'
import { LibrarySearchBar } from './LibrarySearchPanel'
import { Notice } from './parts'
import { useAddMountFlow } from './useAddMountFlow'
import { useCursorMenu } from './cursorMenu'
import { toastLibraryFailure } from './failure'
import { libQk, useLibraryTreeQuery } from './hooks'
import { useMountMutations, useRemoveMountWithUndo } from './mountHooks'
import { buildLibraryTree, MOUNTS_GROUP_PATH, type LibraryTreeNode } from './tree'
import { UnsavedDraftsMenu } from './UnsavedDraftsMenu'
import {
  isUnderHiddenFolder,
  LIBRARY_FOLDER_HIDE_SCOPE,
  type LibraryFolderActions
} from './useLibraryFolderActions'

const ICON_SIZE = 14

/** 头部工具钮：逐属性抄通讯录清单列的 `TOOL_BUTTON_CLASS`（26px 方钮 + 8% 前景 hover 底）。 */
const TOOL_BUTTON_CLASS =
  'grid size-[26px] shrink-0 place-items-center rounded-[var(--r-ctl)] text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.08] hover:text-ink-fg aria-disabled:cursor-not-allowed aria-disabled:opacity-50'

/** 排序值域与文案 —— 从 FolderView 的工具条搬上来（同一份 store 状态只留一个控件）。 */
const SORT_KEYS: readonly LibrarySortKey[] = ['name', 'size', 'type', 'date']
const SORT_LABEL_KEY: Record<LibrarySortKey, string> = {
  name: 'library.folder.sortName',
  size: 'library.folder.sortSize',
  type: 'library.folder.sortType',
  date: 'library.folder.sortDate'
}

const ROOT_ICONS: Record<string, ReactElement> = {
  'mail-attachments': <Mail size={ICON_SIZE} strokeWidth={1.9} aria-hidden />,
  'chat-attachments': <MessagesSquare size={ICON_SIZE} strokeWidth={1.9} aria-hidden />,
  'agent-docs': <Bot size={ICON_SIZE} strokeWidth={1.9} aria-hidden />,
  'my-docs': <User size={ICON_SIZE} strokeWidth={1.9} aria-hidden />
}

interface Props {
  selectedPath: string | null
  expanded: ReadonlySet<string>
  /** 全库搜索词。住在 workspace（内容区要按它切结果面），头部只是它的输入口。 */
  searchQuery: string
  onSearchChange(next: string): void
  searchInputRef?: RefObject<HTMLInputElement | null>
  onEnterSearchResults?(): void
  onSelectFolder(path: string): void
  onExpandedChange(next: string[]): void
  onNewMarkdown(folderPath: string): void
  onImport(folderPath: string): void
  onReveal(folderPath: string): void
  /** 「未保存的修改」入口里选了一个文件。 */
  onOpenDraft(fileId: number): void
  folderActions: LibraryFolderActions
}

export function LibraryTreePanel({
  selectedPath,
  expanded,
  searchQuery,
  onSearchChange,
  searchInputRef,
  onEnterSearchResults,
  onSelectFolder,
  onExpandedChange,
  onNewMarkdown,
  onImport,
  onReveal,
  onOpenDraft,
  folderActions
}: Props): ReactElement {
  const { t } = useTranslation()
  const tree = useLibraryTreeQuery()
  const {
    open: menuOpen,
    close: closeMenu,
    openAt: openMenuAt,
    payload: menuPayload,
    anchorProps: menuAnchorProps,
    anchorRef: menuAnchorRef
  } = useCursorMenu<LibraryTreeNode>()
  // 选中并展开到新加的文件夹：它可能落在折叠着的「挂载的文件夹」分组里。
  const showFolder = useCallback(
    (next: string): void => {
      onSelectFolder(next)
      useLibraryTree.getState().revealPath(next)
    },
    [onSelectFolder]
  )
  const addMount = useAddMountFlow(showFolder)
  const desktopOnly = desktopOnlyReason(t)
  const hiddenFolders = useDeferredHidden(LIBRARY_FOLDER_HIDE_SCOPE)
  const mounts = useMountMutations()
  const qc = useQueryClient()
  const { remove: removeMount } = useRemoveMountWithUndo()
  const [renaming, setRenaming] = useState<{ id: number; label: string } | null>(null)
  const [sortOpen, setSortOpen] = useState(false)
  const sortTrigger = useRef<HTMLButtonElement | null>(null)
  const sortKey = useLibraryTree((s) => s.sortKey)
  const sortDir = useLibraryTree((s) => s.sortDir)
  const setSort = useLibraryTree((s) => s.setSort)

  // 投影区与废纸篓的排序由服务端定死（`library.folder.sortDisabledHint`）—— 判据与
  // FolderView 那支逐字一致，选中的是哪个文件夹就锁哪个。
  const path = selectedPath ?? ''
  const sortLocked =
    isProjection({ path }) || path === TRASH_SLUG || path.startsWith(`${TRASH_SLUG}/`)

  const sortItems = useMemo((): readonly PopmenuItem[] => {
    const keys: PopmenuItem[] = SORT_KEYS.map((key) => ({
      kind: 'radio',
      id: key,
      label: t(SORT_LABEL_KEY[key]),
      checked: sortKey === key,
      closeOnSelect: true,
      // 不带方向 = store 的「点同一项切正反、换项回该项的自然序」（见 setSort）。
      onSelect: () => setSort(key)
    }))
    const dirs: PopmenuItem[] = (['asc', 'desc'] as const).map((dir) => ({
      kind: 'radio',
      id: `dir-${dir}`,
      label: t(dir === 'asc' ? 'library.folder.sortAsc' : 'library.folder.sortDesc'),
      checked: sortDir === dir,
      closeOnSelect: true,
      onSelect: () => setSort(sortKey, dir)
    }))
    return [...keys, { kind: 'separator', id: 'sort-dir' }, ...dirs]
  }, [setSort, sortDir, sortKey, t])

  const roots = useMemo(
    () =>
      buildLibraryTree({
        folders: tree.data?.folders ?? [],
        mounts: tree.data?.mounts ?? []
      }),
    [tree.data]
  )
  const byPath = useMemo(() => {
    const map = new Map<string, LibraryTreeNode>()
    const walk = (nodes: readonly LibraryTreeNode[]): void => {
      for (const node of nodes) {
        map.set(node.path, node)
        walk(node.children)
      }
    }
    walk(roots)
    return map
  }, [roots])

  const selectedNode = useMemo(() => {
    const node = selectedPath === null ? undefined : byPath.get(selectedPath)
    return node === undefined || node.kind === 'group' ? null : node
  }, [byPath, selectedPath])

  // 🔴 切只读**不问**有没有文件正在编辑：F5 拍板是「编辑器降级只读并保留未保存文本」，
  // 不是拒绝切换。降级由 `FilePreview` 按 `mount.mode` 自己完成（本次 PATCH 失效树查询
  // → 它读到 ro → 编辑面收起，草稿留在 `state/library-drafts` 里）。
  const toggleMountMode = useCallback(
    (mount: LibraryMountSummary): void => {
      const toMode = mount.mode === 'ro' ? 'rw' : 'ro'
      void mounts.patch(mount.id, { mode: toMode }).catch((err: unknown) => {
        toastLibraryFailure(
          t(toMode === 'ro' ? 'library.tree.toReadonlyFailed' : 'library.tree.toWritableFailed'),
          err,
          t
        )
      })
    },
    [mounts, t]
  )

  // 选中挂载根时，节点菜单里的改标签、切只读 / 可写、从资料库移除在 ⌘K 里也能找到。
  const selectedMount =
    selectedNode?.kind === 'root' && selectedNode.mount !== null ? selectedNode : null
  const mountOf = selectedMount?.mount ?? null
  useRegisterPaletteCommands(
    'library-mount',
    mountOf === null || selectedMount === null
      ? []
      : [
          {
            id: 'rename-label',
            label: t('library.tree.menu.renameLabel'),
            keywords: ['rename', 'label', '改标签', '重命名'],
            icon: Tag,
            enabled: !selectedMount.unavailable,
            run: () => setRenaming({ id: mountOf.id, label: mountOf.label })
          },
          {
            id: 'toggle-mode',
            label: t(
              mountOf.mode === 'ro' ? 'library.tree.menu.toWritable' : 'library.tree.menu.toReadonly'
            ),
            keywords: ['readonly', 'writable', '只读', '可写'],
            icon: mountOf.mode === 'ro' ? LockOpen : Lock,
            enabled: !selectedMount.unavailable,
            run: () => toggleMountMode(mountOf)
          },
          {
            id: 'unmount',
            label: t('library.tree.menu.unmount'),
            keywords: ['remove', 'unmount', '移除', '挂载'],
            icon: FolderMinus,
            run: () =>
              removeMount({
                id: mountOf.id,
                label: mountOf.label,
                available: !selectedMount.unavailable
              })
          }
        ],
    {
      title: t('library.tree.mountPaletteTitle', { name: mountOf?.label ?? '' }),
      level: 'page',
      enabled: mountOf !== null
    }
  )

  const nodes = useMemo(() => {
    const toNode = (node: LibraryTreeNode): FileTreeNode => {
      let name = node.name
      let icon: ReactElement | undefined
      if (node.kind === 'group') {
        name = t('library.tree.roots.mounts')
        icon = <span />
      } else if (node.kind === 'trash') {
        name = t('library.tree.roots.trash')
        icon = <Trash2 size={ICON_SIZE} strokeWidth={1.9} aria-hidden />
      } else if (node.kind === 'root' && node.mount !== null) {
        icon = <ExternalLink size={ICON_SIZE} strokeWidth={1.9} aria-hidden />
      } else if (node.kind === 'root') {
        name = t(rootLabelKey(node.path))
        icon = ROOT_ICONS[node.path]
      } else if (node.path === `${PROJECTION_SLUG}/unknown`) {
        // 服务端把 date_received 为空的附件落进字面量 `unknown` 桶，别让它裸露。
        name = t('library.folder.unknownDateGroup')
      }
      const trailing =
        node.unavailable || node.readonly || node.fileCount > 0 ? (
          <span className="flex items-center gap-1">
            {node.unavailable ? (
              <TriangleAlert
                size={11}
                strokeWidth={2}
                className="text-warn"
                aria-hidden
                data-library-mount-warning
              />
            ) : node.readonly ? (
              <HoverTip
                portal
                side="right"
                text={t(
                  node.path.startsWith(PROJECTION_SLUG)
                    ? `library.tree.rootHint.${PROJECTION_SLUG}`
                    : 'library.mount.roHint'
                )}
              >
                <Lock size={10} strokeWidth={2} className="text-ink-fg-3" aria-hidden />
              </HoverTip>
            ) : null}
            {node.fileCount > 0 ? (
              <span className="font-mono tabular-nums">{node.fileCount}</span>
            ) : null}
          </span>
        ) : undefined
      return {
        value: node.path,
        name,
        type: 'folder',
        icon,
        trailing,
        disabled: node.unavailable,
        description: node.unavailable ? t('library.tree.mountUnavailable') : undefined,
        className:
          node.kind === 'group'
            ? 'mt-3 text-micro font-mono uppercase tracking-widest text-ink-fg-3'
            : undefined,
        children: node.children
          .filter((child) => !isUnderHiddenFolder(child.path, hiddenFolders))
          .map(toNode)
      }
    }
    // 加载中只出内置根（目录尚未建 ≠ 不能点）；挂载分组和废纸篓等数据到了再出，
    // 位置先由下面的骨架占住。
    const shown = tree.isPending
      ? roots.filter((node) => node.kind === 'root' && node.mount === null)
      : roots
    return shown.map(toNode)
  }, [hiddenFolders, roots, t, tree.isPending])

  const menuItems = useMemo((): readonly PopmenuItem[] => {
    const node = menuPayload
    if (node === null) return []
    if (node.kind === 'trash')
      return [{ kind: 'label', id: 'notice', label: t('library.trash.notice') }]
    if (node.path.startsWith(PROJECTION_SLUG)) {
      return [
        { kind: 'label', id: 'ro', label: t('library.tree.readonlyRoot') },
        {
          kind: 'action',
          id: 'reveal',
          label: t('library.tree.menu.revealInFinder'),
          disabled: true,
          onSelect: () => undefined
        }
      ]
    }
    const reveal: PopmenuItem = {
      kind: 'action',
      id: 'reveal',
      label: t('library.tree.menu.revealInFinder'),
      disabled: desktopOnly !== null,
      description: desktopOnly ?? undefined,
      onSelect: () => onReveal(node.path)
    }
    const newFolder: PopmenuItem = {
      kind: 'action',
      id: 'newfolder',
      label: t('library.tree.menu.newFolder'),
      onSelect: () => folderActions.create(node.path, (created) => showFolder(created.path))
    }
    const renameFolder: PopmenuItem = {
      kind: 'action',
      id: 'rename-folder',
      label: t('library.tree.menu.renameFolder'),
      onSelect: () => folderActions.rename(node.path)
    }
    // 挂载根：这一支必须排在 `node.readonly` 短路之前 —— 只读挂载根照样要能改名 / 切回可写 / 移除。
    if (node.kind === 'root' && node.mount !== null) {
      const mount = node.mount
      const unmount: PopmenuItem = {
        kind: 'action',
        id: 'unmount',
        label: t('library.tree.menu.unmount'),
        onSelect: () =>
          removeMount({ id: mount.id, label: mount.label, available: !node.unavailable })
      }
      const unmountHint: PopmenuItem = {
        kind: 'custom',
        id: 'unmount-hint',
        content: (
          <p className="text-aux text-ink-fg-3">{t('library.tree.menu.unmountHint')}</p>
        )
      }
      // 卷拔了 / 目录移走：读盘的动作全无意义，但移除必须留着，否则这一根永远摘不掉。
      if (node.unavailable) return [unmount, unmountHint]
      const toMode = mount.mode === 'ro' ? 'rw' : 'ro'
      return [
        ...(mount.mode === 'rw' ? [newFolder, { kind: 'separator' as const, id: 's-new' }] : []),
        {
          kind: 'action',
          id: 'rename-label',
          label: t('library.tree.menu.renameLabel'),
          onSelect: () => setRenaming({ id: mount.id, label: mount.label })
        },
        {
          kind: 'action',
          id: 'toggle-mode',
          label: t(
            toMode === 'ro' ? 'library.tree.menu.toReadonly' : 'library.tree.menu.toWritable'
          ),
          onSelect: () => toggleMountMode(mount)
        },
        { kind: 'separator', id: 's0' },
        reveal,
        { kind: 'separator', id: 's1' },
        unmount,
        unmountHint
      ]
    }
    if (node.readonly) return [reveal]
    // 子文件夹（不是根）：可以改名；库内的还能整个移到废纸篓。挂载区的删除只走系统废纸篓，这里不给。
    const folderItems: PopmenuItem[] =
      node.kind !== 'folder'
        ? []
        : node.path.startsWith('@')
          ? [{ kind: 'separator', id: 's2' }, renameFolder]
          : [
              { kind: 'separator', id: 's2' },
              renameFolder,
              {
                kind: 'action',
                id: 'trash-folder',
                label: t('library.tree.menu.trashFolder'),
                description: t('library.tree.menu.trashFolderHint'),
                tone: 'danger',
                onSelect: () => folderActions.trash(node.path)
              }
            ]
    return [
      ...(node.kind === 'root'
        ? [
            {
              kind: 'label' as const,
              id: 'root-hint',
              label: t(`library.tree.rootHint.${node.path}`)
            }
          ]
        : []),
      {
        kind: 'action',
        id: 'newmd',
        label: t('library.tree.menu.newMarkdown'),
        onSelect: () => onNewMarkdown(node.path)
      },
      {
        kind: 'action',
        id: 'import',
        label: t('library.tree.menu.importFile'),
        onSelect: () => onImport(node.path)
      },
      newFolder,
      { kind: 'separator', id: 's1' },
      reveal,
      ...folderItems
    ]
  }, [
    desktopOnly,
    folderActions,
    menuPayload,
    onImport,
    onNewMarkdown,
    onReveal,
    removeMount,
    showFolder,
    t,
    toggleMountMode
  ])

  const addFolderButton = (
    <button
      type="button"
      aria-disabled={desktopOnly !== null}
      aria-description={desktopOnly ?? undefined}
      onClick={() => {
        if (desktopOnly === null) void addMount.begin()
      }}
      className="mt-2 flex h-[30px] w-full items-center gap-2 rounded-[var(--r-ctl)] px-2 text-left text-body text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-transparent"
    >
      <span className="grid w-3.5 shrink-0 place-items-center" />
      <Plus size={ICON_SIZE} strokeWidth={2} aria-hidden />
      <span className="flex-1 truncate">{t('library.tree.addFolder')}</span>
    </button>
  )

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 头部两行，形状抄通讯录清单列（`ContactListPane`）：① 域名 + 计数；② 搜索 + 排序。
          🔴 因此这里**不再用 `nav-panel-header`** —— 那是固定 41px 的单行域头，塞不下第二行；
          容器的 padding / 分隔线换成通讯录那一份（px-3 / pb-2 / pt-2.5 / border-b）。 */}
      <div className="shrink-0 border-b border-ink-border px-3 pb-2 pt-2.5">
        <div className="flex items-center gap-2">
          <span className="flex-1 truncate text-body font-medium text-ink-fg">
            {t('library.tree.domainTitle')}
          </span>
          {tree.data ? (
            <span className="shrink-0 font-mono text-micro tabular-nums text-ink-fg-3">
              {tree.data.file_count}
            </span>
          ) : null}
        </div>
        <div className="mt-2 flex items-center gap-1.5">
          <LibrarySearchBar
            value={searchQuery}
            onChange={onSearchChange}
            inputRef={searchInputRef}
            showShortcut
            onEnterResults={onEnterSearchResults}
          />
          <div className="relative">
            <HoverTip
              portal
              side="bottom"
              text={
                sortLocked
                  ? t('library.folder.sortDisabledHint')
                  : t('common.labelValue', {
                      label: t('library.folder.sortAria'),
                      value: t(SORT_LABEL_KEY[sortKey])
                    })
              }
            >
              {/* 用 aria-disabled 而不是 disabled：锁住时也要能聚焦、能悬停，才看得到原因。 */}
              <button
                ref={sortTrigger}
                type="button"
                aria-haspopup="menu"
                aria-expanded={sortOpen}
                aria-label={
                  sortLocked
                    ? t('common.labelValue', {
                        label: t('library.folder.sortAria'),
                        value: t('library.folder.sortDisabledHint')
                      })
                    : t('library.folder.sortAria')
                }
                data-testid="library-tree-sort"
                aria-disabled={sortLocked}
                onClick={() => {
                  if (!sortLocked) setSortOpen((open) => !open)
                }}
                className={cn(TOOL_BUTTON_CLASS, sortOpen && 'bg-ink-fg/[0.08] text-ink-fg')}
              >
                <ArrowUpDown size={14} />
              </button>
            </HoverTip>
            <Popmenu
              open={sortOpen}
              onClose={() => setSortOpen(false)}
              ariaLabel={t('library.folder.sortAria')}
              items={sortItems}
              triggerRef={sortTrigger}
              align="end"
              width={200}
            />
          </div>
          {/* 节点菜单的可见入口：右键和 ⇧F10 之外，鼠标和键盘用户都能从这里打开选中文件夹的操作。 */}
          <HoverTip portal side="bottom" text={t('library.tree.folderActions')}>
            <button
              type="button"
              aria-haspopup="menu"
              aria-label={t('library.tree.folderActions')}
              data-testid="library-tree-folder-menu"
              aria-disabled={selectedNode === null}
              onClick={(event) => {
                if (selectedNode === null) return
                const rect = event.currentTarget.getBoundingClientRect()
                openMenuAt(
                  { clientX: rect.left, clientY: rect.bottom, preventDefault: () => undefined },
                  selectedNode
                )
              }}
              className={TOOL_BUTTON_CLASS}
            >
              <Ellipsis size={14} />
            </button>
          </HoverTip>
        </div>
        <UnsavedDraftsMenu onOpenFile={onOpenDraft} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5 scrollbar-thin">
        {tree.isError && (
          <Notice tone="fail" className="mx-0.5 mb-1.5">
            <span className="block">{t('library.tree.loadFailed')}</span>
            <Button
              size="sm"
              variant="secondary"
              className="mt-1.5"
              onClick={() => void tree.refetch()}
            >
              <RotateCcw size={13} aria-hidden />
              {t('common.reload')}
            </Button>
          </Notice>
        )}
        <FileTree
          nodes={nodes}
          value={selectedPath}
          onValueChange={(value) => {
            // 分组头只负责展开折叠，不是文件夹。
            if (value !== MOUNTS_GROUP_PATH) onSelectFolder(value)
          }}
          expandedIds={[...expanded]}
          onExpandedChange={onExpandedChange}
          ariaLabel={t('library.tree.domainTitle')}
          onNodeContextMenu={(node, event) => {
            const target = byPath.get(node.value)
            if (!target || target.kind === 'group') return
            // 不可用的挂载根仍要能右键 —— 「从资料库移除」是它唯一的出口（卷拔了 / 目录移走）。
            const isMountRoot = target.kind === 'root' && target.mount !== null
            if (target.unavailable && !isMountRoot) return
            openMenuAt(event, target)
          }}
        />
        {tree.isPending && (
          // 高度约等于「分组头 + 一行挂载 + 废纸篓」：数据到了，下面的「添加文件夹」基本不跳。
          <div data-testid="library-tree-loading" className="h-[102px] px-2 pt-4">
            <Skeleton rows={2} width="2/3" />
          </div>
        )}
        {desktopOnly === null ? (
          addFolderButton
        ) : (
          <HoverTip portal side="right" text={desktopOnly} className="flex w-full">
            {addFolderButton}
          </HoverTip>
        )}
      </div>
      <span {...menuAnchorProps} />
      <Popmenu
        open={menuOpen && menuItems.length > 0}
        onClose={closeMenu}
        ariaLabel={t('library.tree.nodeMenuAria', {
          name: menuPayload === null ? '' : (pathLabels(menuPayload.path, t).at(-1) ?? '')
        })}
        portal
        triggerRef={menuAnchorRef}
        align="start"
        width={240}
        items={menuItems}
      />
      {addMount.dialog}
      <RenameMountDialog
        target={renaming}
        onClose={() => setRenaming(null)}
        onSubmit={(label) => {
          const id = renaming?.id ?? 0
          const before = tree.data?.mounts.find((m) => m.id === id)?.path
          void mounts.patch(id, { label }).then(
            () => {
              setRenaming(null)
              // 显示名就是路径前缀：正停在这个文件夹里的话，选中项跟着换到新路径。
              const after = qc
                .getQueryData<LibraryTreeResponse>(libQk.tree())
                ?.mounts.find((m) => m.id === id)?.path
              const { selectedPath: current, selectFolder, setExpanded } =
                useLibraryTree.getState()
              if (before === undefined || after === undefined || before === after) return
              if (current === before || current?.startsWith(`${before}/`)) {
                // 不走 onSelectFolder：那会退出正看着的文件。
                const next = after + current.slice(before.length)
                selectFolder(next)
                setExpanded(next, true)
              }
            },
            (err: unknown) =>
              toastLibraryFailure(t('library.tree.renameLabelFailed'), err, t)
          )
        }}
        busy={mounts.busy}
      />
    </div>
  )
}

interface MountTarget {
  id: number
  label: string
}

/** 重命名挂载标签。改的是 `@label` 这个虚拟路径前缀，磁盘上什么都不动。 */
function RenameMountDialog({
  target,
  onClose,
  onSubmit,
  busy
}: {
  target: MountTarget | null
  onClose(): void
  onSubmit(label: string): void
  busy: boolean
}): ReactElement {
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      {target !== null ? (
        // key = 挂载 id：换一根时重挂，输入框回到那一根的当前标签。
        <RenameMountBody
          key={target.id}
          target={target}
          onClose={onClose}
          onSubmit={onSubmit}
          busy={busy}
        />
      ) : null}
    </Dialog>
  )
}

function RenameMountBody({
  target,
  onClose,
  onSubmit,
  busy
}: {
  target: MountTarget
  onClose(): void
  onSubmit(label: string): void
  busy: boolean
}): ReactElement {
  const { t } = useTranslation()
  const [label, setLabel] = useState(target.label)
  const trimmed = label.trim()
  const canSubmit = !busy && trimmed !== ''
  return (
    <DialogContent dismiss={{ dirty: busy || label !== target.label }} className="w-[440px]">
      <form
        className="grid gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          if (canSubmit) onSubmit(trimmed)
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('library.tree.menu.renameLabel')}</DialogTitle>
        </DialogHeader>
        <label className="block">
          <span className="mb-1 block text-aux text-ink-fg-1">{t('library.mount.label')}</span>
          <Input value={label} onChange={(e) => setLabel(e.target.value)} autoFocus />
          <span className="mt-1 block text-aux text-ink-fg-3">
            {t('common.labelValue', {
              label: t('library.mount.agentPath'),
              value: `@${trimmed === '' ? target.label : trimmed}`
            })}
          </span>
        </label>
        <DialogFooter>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" size="sm" disabled={!canSubmit}>
            {t('library.tree.menu.saveLabel')}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  )
}
