// 目标文件夹选择（mockup C11「存到资料库」/ C12「移到…」同一个组件参数化）。
// 树来自 `GET /library/tree`；只读区（投影根 / ro 或不可用挂载 / 废纸篓）与调用方点名的路径禁选。

import { useMemo, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderPlus } from 'lucide-react'

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { Button } from '@shared/components/ui/button'
import { FileTree, type FileTreeNode } from '@shared/components/ui/FileTree'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { PROJECTION_SLUG, TRASH_SLUG } from '@shared/libraryConstants'
import { useLibraryTree } from '@shared/state/library-tree'

import { useLibraryTreeQuery } from './hooks'
import { displayPath, libraryErrorText, rootLabelKey } from './fileMeta'
import {
  ancestorPaths,
  BUILT_IN_ROOT_SLUGS,
  buildLibraryTree,
  MOUNTS_GROUP_PATH,
  type LibraryTreeNode
} from './tree'
import { useLibraryFolderActions } from './useLibraryFolderActions'

/** `export` = 报告「导出到资料库」：与 `keep` 同形（都是「往库里新建一个文件」，只有落点
 *  预览没有来源路径），只是标题与描述换成报告的说法。 */
export type FolderPickerMode = 'move' | 'keep' | 'export'

interface Props {
  open: boolean
  onOpenChange(open: boolean): void
  mode: FolderPickerMode
  /** 被移动 / 被存进来 / 被导出的文件：显示名进描述句。`path`（「从 → 到」预览）和
   *  `parentPath`（打开时展开、滚动到它）只在 `move` 档用得着 —— `keep` 的来源是邮件附件、
   *  `export` 的来源是一份报告，两者在库里都还没有路径。 */
  file: { filename: string; path?: string; parentPath?: string }
  /** 一次移动几个文件（只用于 `move`）。多于一个时 `file` 只看 `parentPath`：描述句说明数量，
   *  「从 → 到」两端都是文件夹。 */
  count?: number
  /** 额外禁选的文件夹（如「移到…」里文件当前所在的文件夹）。 */
  disabledPaths?: readonly string[]
  busy?: boolean
  onConfirm(targetPath: string): void
}

const TITLE_KEY: Record<FolderPickerMode, string> = {
  keep: 'library.actions.keepToLibrary',
  move: 'library.actions.moveTo',
  export: 'library.report.exportToLibrary'
}
const DESC_KEY: Record<FolderPickerMode, string> = {
  keep: 'library.picker.keepDesc',
  move: 'library.picker.moveDesc',
  export: 'library.picker.exportDesc'
}

function treeHas(nodes: readonly LibraryTreeNode[], path: string): boolean {
  return nodes.some(
    (node) => (node.path === path && selectable(node)) || treeHas(node.children, path)
  )
}

/** 这一行画出来时滚到看得见的位置。 */
function revealRow(el: HTMLElement | null): void {
  el?.scrollIntoView({ block: 'nearest' })
}

function selectable(node: LibraryTreeNode): boolean {
  if (node.kind === 'group' || node.kind === 'trash') return false
  if (node.readonly || node.unavailable) return false
  return !node.path.startsWith(PROJECTION_SLUG) && node.path !== TRASH_SLUG
}

export function FolderPickerDialog({
  open,
  onOpenChange,
  mode,
  file,
  count = 1,
  disabledPaths = [],
  busy = false,
  onConfirm
}: Props): ReactElement {
  const { t } = useTranslation()
  const tree = useLibraryTreeQuery(open)
  const lastKeepFolder = useLibraryTree((s) => s.lastKeepFolder)
  const setLastKeepFolder = useLibraryTree((s) => s.setLastKeepFolder)
  // 打开时要看得见的那一个：移动 = 文件现在的位置（选不了，只用来定位），其余 = 上次存的位置。
  const [anchor] = useState(() => (mode === 'move' ? (file.parentPath ?? null) : lastKeepFolder))
  const [picked, setPicked] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string[]>(() => [
    ...new Set([
      ...BUILT_IN_ROOT_SLUGS,
      MOUNTS_GROUP_PATH,
      // 连它自己也展开：选不了的文件夹点不开，下面的子文件夹却可以是目标。
      ...(anchor === null ? [] : [...ancestorPaths(anchor), anchor])
    ])
  ])

  const folderActions = useLibraryFolderActions()

  const roots = useMemo(
    () => buildLibraryTree({ folders: tree.data?.folders ?? [], mounts: tree.data?.mounts ?? [] }),
    [tree.data]
  )
  const nodes = useMemo(() => {
    const toNode = (node: LibraryTreeNode): FileTreeNode => {
      const disabled =
        !selectable(node) && node.kind !== 'group'
          ? true
          : disabledPaths.some((p) => node.path === p)
      const name =
        node.kind === 'group' || node.kind === 'trash'
          ? t(rootLabelKey(node.path))
          : node.kind === 'root' && node.mount === null
            ? t(rootLabelKey(node.path))
            : node.name
      return {
        value: node.path,
        name,
        type: 'folder',
        disabled: node.kind === 'group' ? false : disabled,
        muted: node.kind === 'group',
        trailing:
          node.path === anchor ? (
            <span ref={revealRow}>{mode === 'move' ? t('library.picker.currentFolder') : null}</span>
          ) : undefined,
        children: node.children.map(toNode)
      }
    }
    // 投影根与废纸篓整支不进选择器。
    return roots.filter((r) => r.path !== PROJECTION_SLUG && r.kind !== 'trash').map(toNode)
  }, [anchor, disabledPaths, mode, roots, t])

  // 上次的文件夹可能已经没了、或变成只读：在树里而且能选才用。
  const target =
    picked ??
    (mode !== 'move' && anchor !== null && treeHas(roots, anchor) && !disabledPaths.includes(anchor)
      ? anchor
      : null)

  const many = mode === 'move' && count > 1
  const targetLabel = target === null ? '…' : displayPath(target, t)
  const destination = many ? targetLabel : `${targetLabel} / ${file.filename}`
  const confirmable = target !== null && target !== MOUNTS_GROUP_PATH && !busy

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setPicked(null)
        onOpenChange(next)
      }}
    >
      <DialogContent dismiss={busy ? { dirty: true } : 'free'} className="w-[520px]">
        <DialogHeader>
          <DialogTitle>{t(TITLE_KEY[mode])}</DialogTitle>
          <DialogDescription>
            {many
              ? t('library.picker.moveDescMany', { n: count })
              : t(DESC_KEY[mode], { name: file.filename })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2.5">
          <div className="max-h-64 overflow-y-auto rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 p-1 scrollbar-thin">
            {tree.isPending ? (
              <Skeleton rows={4} className="p-2" width="2/3" />
            ) : tree.isError && tree.data === undefined ? (
              <QueryErrorState
                title={t('library.tree.loadFailed')}
                hint={libraryErrorText(tree.error, t)}
                retryLabel={t('common.reload')}
                onRetry={() => void tree.refetch()}
                retrying={tree.isFetching}
                error={tree.error}
                className="py-6"
              />
            ) : (
              <FileTree
                nodes={nodes}
                value={target}
                onValueChange={(value) => {
                  if (value !== MOUNTS_GROUP_PATH) setPicked(value)
                }}
                expandedIds={expanded}
                onExpandedChange={setExpanded}
                ariaLabel={t('library.picker.treeAria')}
              />
            )}
          </div>
          {mode !== 'move' ? (
            <div className="rounded-[var(--r-ctl)] border border-ink-border-soft bg-ink-2 px-2.5 py-1.5 text-micro text-ink-fg-3">
              {destination}
            </div>
          ) : (
            <div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 rounded-[var(--r-ctl)] border border-ink-border-soft bg-ink-2 px-2.5 py-1.5 text-micro">
              <span className="text-ink-fg-3">{t('library.picker.from')}</span>
              <span className="text-ink-fg-2">
                {displayPath((many ? file.parentPath : file.path) ?? '', t)}
              </span>
              <span className="text-ink-fg-3">{t('library.picker.to')}</span>
              <span className="text-ink-fg">{destination}</span>
            </div>
          )}
        </div>
        <DialogFooter>
          {/* 想放的文件夹还没有：在选中的文件夹里建一个，建好就选它。 */}
          <Button
            variant="ghost"
            size="sm"
            className="mr-auto"
            disabled={target === null || target === MOUNTS_GROUP_PATH || busy}
            onClick={() => {
              if (target === null) return
              const parent = target
              folderActions.create(parent, (created) => {
                setExpanded((prev) => (prev.includes(parent) ? prev : [...prev, parent]))
                setPicked(created.path)
              })
            }}
          >
            <FolderPlus size={13} aria-hidden />
            {t('library.tree.menu.newFolder')}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button
            size="sm"
            disabled={!confirmable}
            onClick={() => {
              if (target === null) return
              if (mode !== 'move') setLastKeepFolder(target)
              onConfirm(target)
            }}
          >
            {t(mode === 'move' ? 'library.picker.confirmMove' : 'library.picker.confirmKeep')}
          </Button>
        </DialogFooter>
        {folderActions.dialog}
      </DialogContent>
    </Dialog>
  )
}
