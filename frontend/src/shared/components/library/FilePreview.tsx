// 预览面（design §2.3 动作条 + §2.4 预览矩阵；mockup C1–C8）：文件头 + 状态横幅 + 按 kind 分派
// 的正文 + 历史抽屉。
//
// 这一层只做三件事，别的都下沉给子视图：
//   ① 取行对象（`useLibraryFileQuery`，投影行走 attachment 兄弟端点，端点选择在 hooks 层）；
//   ② 按「文件在哪个根 / 是什么类型 / 解析好没有 / 还在不在」算动作条与正文形态；
//   ③ 把动作交给 `useLibraryFileActions`（文件夹行菜单与这里共用一份实现）。
//
// 🔴 三条判据不要各写各的：
//   · `projection`（投影行）—— 只读、没有 library id、没有历史，动作收窄到「另存 / 打开 / 访达」；
//   · `mountUnavailable`（挂载根拔了）—— **不读盘**，正文整段留空，只保留元信息（mockup C8）；
//   · `readonly` = 投影 ∨ 只读挂载 ∨ 挂载不可用 —— 决定编辑 / 移动 / 删除 / 另存解析版在不在。

import { useCallback, useState, type ReactElement, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  Clock3,
  ExternalLink,
  FileDown,
  FolderInput,
  FolderOpen,
  Pencil,
  RotateCcw,
  Sparkles,
  TextCursorInput,
  Trash2
} from 'lucide-react'

import type { LibraryFile, LibraryFileDetail } from '@shared/api/types/library'
import { Button } from '@shared/components/ui/button'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import type { PopmenuItem } from '@shared/components/ui/Popmenu'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'
import { formatFileSize } from '@shared/format'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { cn } from '@shared/lib/cn'
import { errorKindOf } from '@shared/lib/describeError'
import { shortcutHint } from '@shared/lib/formatShortcut'
import { useLibraryDraft } from '@shared/state/library-drafts'

import {
  deleteActionLabelKey,
  displayName,
  displayPath,
  fileTimeLabel,
  isProjection,
  libraryErrorText,
  libraryIconTone,
  openWithApp,
  trashDaysLeft,
  type LibraryFileRef
} from './fileMeta'
import { FileRelations } from './FileRelations'
import { HistoryDrawer } from './HistoryDrawer'
import { useLibraryFileQuery, useLibraryTextQuery, useMountSummary } from './hooks'
import { HtmlPreview } from './HtmlPreview'
import { ImagePreview } from './ImagePreview'
import { isLibraryContentKey } from './libraryKeys'
import { MarkdownEditor, type MarkdownMode } from './MarkdownEditor'
import { OtherFilePreview } from './OtherFilePreview'
import { ParsedTextView } from './ParsedTextView'
import { FileStatusPill, Notice, Pill, SourcePill, TextStatusPill } from './parts'
import type { LibraryFileActions } from './useLibraryFileActions'

/** 不内联的两类（design §2.4 最后一行）：视频 / 音频，以及 iCloud 未下载的占位文件。
 *  其余（office / csv / text / other）一律走解析视图 —— 三种 `text_status` 的面在那里面。 */
function isNonInlineKind(file: Pick<LibraryFile, 'kind' | 'mime'>): boolean {
  if (file.kind === 'placeholder') return true
  const mime = file.mime ?? ''
  return mime.startsWith('video/') || mime.startsWith('audio/')
}

function StatusBanner({
  file,
  mountUnavailable,
  restoring,
  onRestore
}: {
  file: LibraryFileDetail
  mountUnavailable: boolean
  restoring: boolean
  onRestore(): void
}): ReactElement | null {
  const { t } = useTranslation()
  if (mountUnavailable) {
    return (
      <div className="px-4 pt-3">
        <Notice tone="warn">{t('library.tree.mountUnavailable')}</Notice>
      </div>
    )
  }
  if (file.status === 'missing') {
    return (
      <div className="px-4 pt-3">
        <Notice tone="warn">
          <span className="font-medium">{t('library.preview.fileStatusMissing')}</span>
          <span className="ml-1.5 text-ink-fg-2">{t('library.preview.fileStatusMissingHint')}</span>
        </Notice>
      </div>
    )
  }
  if (file.status === 'trashed') {
    return (
      <div className="flex items-center gap-2 px-4 pt-3">
        <div className="min-w-0 flex-1">
          <Notice tone="info">
            {t('library.trash.fileTrashedLabel')}
            <span className="ml-1.5 text-ink-fg-2">
              {t('library.trash.fileTrashedHint', { days: trashDaysLeft(file) })}
            </span>
          </Notice>
        </div>
        <Button size="sm" variant="secondary" disabled={restoring} onClick={onRestore}>
          <RotateCcw size={13} aria-hidden />
          {t(restoring ? 'library.trash.restoring' : 'library.trash.restoreAction')}
        </Button>
      </div>
    )
  }
  return null
}

interface ActionSpec {
  id: string
  label: string
  icon: ReactNode
  onClick(): void
  disabled?: boolean
  /** 开关型动作的当前状态。 */
  pressed?: boolean
  title?: string
}

/** 返回入口。从搜索结果打开的文件回到结果列表，其余回到当前文件夹。 */
function BackLink({
  folder,
  searchQuery,
  onBack
}: {
  folder: string
  searchQuery?: string
  onBack(): void
}): ReactElement {
  const { t } = useTranslation()
  const label =
    searchQuery === undefined
      ? t('library.preview.back', { folder })
      : t('library.search.backToResults', { q: searchQuery })
  return (
    <button
      type="button"
      onClick={onBack}
      title={shortcutHint(label, 'libraryBack')}
      data-testid="library-preview-back"
      className="-ml-1 mb-2 flex max-w-full items-center gap-1 rounded px-1 py-0.5 text-meta text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
    >
      <ArrowLeft size={13} strokeWidth={2} aria-hidden className="shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  )
}

function FileHeader({
  file,
  primary,
  onHistory,
  menu,
  backLink,
  onChat
}: {
  file: LibraryFileDetail
  /** 这类文件最常用的那一个动作。 */
  primary: ActionSpec
  /** 投影行没有历史。 */
  onHistory?(): void
  menu: readonly PopmenuItem[]
  backLink: ReactNode
  onChat(): void
}): ReactElement {
  const { t } = useTranslation()
  const unsaved = useLibraryDraft(file.id) !== undefined
  const tone = libraryIconTone(file)
  const I = tone.Icon
  const path = displayPath(file.path, t)
  return (
    <header className="border-b border-ink-border px-4 py-3">
      {/* dogfood 0903：预览面**整块顶掉**文件夹视图（不是抽屉、不是分栏），所以没有返回入口时
          只能靠左树重新点一次文件夹才回得去。这一行就是那条回路。 */}
      {backLink}
      <div className="flex items-start gap-3">
        <span
          className={cn(
            'grid size-10 shrink-0 place-items-center rounded-lg border',
            tone.bg,
            tone.border
          )}
        >
          <I size={18} strokeWidth={1.9} className={tone.text} />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-lead font-medium text-ink-fg">{displayName(file)}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-ink-fg-2">
            <span className="font-mono tabular-nums">
              {file.size_bytes != null ? formatFileSize(file.size_bytes) : '—'}
            </span>
            <span className="text-ink-fg-3">·</span>
            <span>{t(`library.common.kind.${file.kind}`)}</span>
            <span className="text-ink-fg-3">·</span>
            <span className="font-mono tabular-nums">{fileTimeLabel(file)}</span>
            <SourcePill file={file} />
            <TextStatusPill file={file} />
            <FileStatusPill file={file} />
            {unsaved ? <Pill tone="warn">{t('library.preview.unsavedPill')}</Pill> : null}
          </div>
          <div className="mt-1 truncate text-micro text-ink-fg-3" title={path}>
            {path}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
          <Button
            size="sm"
            disabled={primary.disabled}
            aria-pressed={primary.pressed}
            title={primary.title}
            variant={primary.pressed ? 'secondary' : 'default'}
            onClick={primary.onClick}
          >
            {primary.icon}
            {primary.label}
          </Button>
          <Button size="sm" variant="secondary" onClick={onChat}>
            <Sparkles size={13} aria-hidden />
            {t('library.actions.chat')}
          </Button>
          {onHistory ? (
            <Button size="sm" variant="secondary" onClick={onHistory}>
              <Clock3 size={13} aria-hidden />
              {t('library.actions.history')}
            </Button>
          ) : null}
          <OverflowMenu items={menu} />
        </div>
      </div>
    </header>
  )
}

export interface FilePreviewProps {
  fileRef: LibraryFileRef
  actions: LibraryFileActions
  /** 打开时就进编辑（刚新建的文件）。默认先看。 */
  initialMode?: MarkdownMode
  /** 返回按钮的落点：清掉选中文件，内容区回到当前文件夹视图。 */
  onBack(): void
  /** 返回按钮里那个文件夹名（已过 i18n）。 */
  backLabel: string
  /** 这个文件是从搜索结果打开的：返回按钮说明回到哪一次搜索。 */
  searchQuery?: string
  /** F2 回链 / 深链落点：换成另一个文件。 */
  onSelectFile(ref: LibraryFileRef): void
  /** P1 只开 dock（预置 @ 提及是 P2）。 */
  onChat(file: LibraryFileDetail): void
}

export function FilePreview({
  fileRef,
  actions,
  initialMode = 'read',
  onBack,
  backLabel,
  searchQuery,
  onSelectFile,
  onChat
}: FilePreviewProps): ReactElement {
  const { t } = useTranslation()
  const detail = useLibraryFileQuery(fileRef)
  const [mode, setMode] = useState<MarkdownMode>(initialMode)
  const [history, setHistory] = useState(false)
  const loaded = detail.data ?? null
  const mount = useMountSummary(loaded?.mount_id ?? 0)
  // 「另存解析版」在头部，正文在 ParsedTextView —— 同一个 query key，TanStack 只发一次请求。
  const { text } = useLibraryTextQuery(fileRef, loaded !== null && loaded.kind !== 'markdown')
  // 解析状态以正文那份为准：它会在解析途中自己更新，文件信息不会。
  const file = loaded && { ...loaded, text_status: text.data?.text_status ?? loaded.text_status }

  const projection = file !== null && isProjection(file)
  const mountUnavailable = mount !== null && mount.status !== 'ok'
  const readonly = projection || mountUnavailable || (mount !== null && mount.mode === 'ro')
  const present = file?.status === 'present'
  // 太大的文件服务端不给正文（`content` 为 null）：这时保存会用几个字盖掉整份原文。
  // 不是 UTF-8 的文件给了正文，但里面有认不出的字，保存会把它们写死在原文里。
  const canEdit =
    file?.kind === 'markdown' &&
    !readonly &&
    present &&
    file.content !== null &&
    file.is_utf8 !== false
  const editing = canEdit && mode === 'edit'

  const startEdit = useCallback((event: KeyboardEvent): boolean => {
    if (!isLibraryContentKey(event)) return false
    event.preventDefault()
    setMode('edit')
    return true
  }, [])
  const editable = canEdit && !editing && !history
  useKeymapShortcut('libraryEdit', startEdit, { enabled: editable })
  useRegisterPaletteCommands(
    'library-file',
    [
      {
        id: 'edit',
        label: t('palette.commands.editFile'),
        keywords: ['edit', '编辑'],
        icon: Pencil,
        shortcut: 'libraryEdit',
        run: () => setMode('edit')
      }
    ],
    {
      title: t('palette.context.libraryFile', { name: file === null ? '' : displayName(file) }),
      enabled: editable
    }
  )
  const goBack = useCallback(
    (event: KeyboardEvent): boolean => {
      if (!isLibraryContentKey(event)) return false
      event.preventDefault()
      onBack()
      return true
    },
    [onBack]
  )
  // 编辑时的 Esc 归编辑器（收起编辑），再按一次才返回。
  useKeymapShortcut('libraryBack', goBack, { enabled: !editing && !history })

  // 🔴 返回入口在这两个早退分支里也要有：文件读不出来（挂载拔了 / 行被清了）时，没有它
  // 用户就被钉在一个空错误面上，只能去左树重新点一次文件夹。
  const backLink = <BackLink folder={backLabel} searchQuery={searchQuery} onBack={onBack} />
  if (detail.isPending) {
    return (
      <div className="p-4">
        {backLink}
        <Skeleton rows={8} width="2/3" />
      </div>
    )
  }
  // 有旧内容时，重新加载失败不该把正在看（或正在改）的文件换成错误页；文件没了除外。
  if (file === null || (detail.isError && errorKindOf(detail.error) === 'notFound')) {
    return (
      <div className="p-4">
        {backLink}
        <QueryErrorState
          title={t('library.preview.loadFailed')}
          hint={libraryErrorText(detail.error, t)}
          onRetry={() => void detail.refetch()}
          error={detail.error}
          className="py-16"
        />
      </div>
    )
  }

  const app = openWithApp(file)
  const parsedMarkdown = text.data?.markdown ?? null

  const openSpec: ActionSpec = {
    id: 'open',
    label: app
      ? t('library.actions.openWith', { app: t(`library.common.app.${app}`) })
      : t('library.actions.openSystem'),
    icon: <ExternalLink size={13} aria-hidden />,
    disabled: !present || mountUnavailable,
    onClick: () => actions.open(file)
  }
  const editLabel = t(editing ? 'library.preview.hideEditor' : 'library.actions.edit')
  const primary: ActionSpec = canEdit
    ? {
        id: 'edit',
        label: editLabel,
        title: shortcutHint(editLabel, editing ? 'libraryBack' : 'libraryEdit'),
        pressed: editing,
        icon: <Pencil size={13} aria-hidden />,
        onClick: () => setMode(editing ? 'read' : 'edit')
      }
    : projection
      ? {
          id: 'keep',
          label: t('library.actions.keepToLibrary'),
          icon: <FileDown size={13} aria-hidden />,
          disabled: !present,
          onClick: () => actions.keep(file)
        }
      : openSpec

  const menu: PopmenuItem[] = []
  if (primary !== openSpec) {
    menu.push({
      kind: 'action',
      id: openSpec.id,
      label: openSpec.label,
      icon: openSpec.icon,
      disabled: openSpec.disabled,
      onSelect: openSpec.onClick
    })
  }
  if (!projection) {
    menu.push({
      kind: 'action',
      id: 'reveal',
      label: t('library.actions.reveal'),
      icon: <FolderOpen size={13} aria-hidden />,
      disabled: !present || mountUnavailable,
      onSelect: () => actions.reveal(file)
    })
  }
  if (file.kind !== 'markdown' && !readonly && parsedMarkdown !== null) {
    menu.push({
      kind: 'action',
      id: 'savemd',
      label: t('library.actions.saveParsedMd'),
      icon: <FileDown size={13} aria-hidden />,
      onSelect: () => actions.saveParsedMarkdown(file, parsedMarkdown)
    })
  }
  if (!readonly && file.status !== 'trashed') {
    menu.push({
      kind: 'action',
      id: 'rename',
      label: t('library.actions.rename'),
      icon: <TextCursorInput size={13} aria-hidden />,
      disabled: !present,
      onSelect: () => actions.rename(file)
    })
    menu.push({
      kind: 'action',
      id: 'move',
      label: t('library.actions.moveTo'),
      icon: <FolderInput size={13} aria-hidden />,
      onSelect: () => actions.move(file)
    })
    menu.push({ kind: 'separator', id: 'before-delete' })
    menu.push({
      kind: 'action',
      id: 'delete',
      // F12：挂载区那条是「移到系统废纸篓」——不是库内 `.trash`，文案在这里就分开。
      label: t(deleteActionLabelKey(file)),
      icon: <Trash2 size={13} aria-hidden />,
      tone: 'danger',
      onSelect: () => actions.trash(file)
    })
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <FileHeader
        file={file}
        primary={primary}
        onHistory={file.id === null ? undefined : () => setHistory(true)}
        menu={menu}
        backLink={backLink}
        onChat={() => onChat(file)}
      />
      {detail.isError ? (
        <StaleDataNotice
          updatedAt={detail.dataUpdatedAt}
          onRetry={() => void detail.refetch()}
          className="mx-4 mt-3"
        />
      ) : null}
      <StatusBanner
        file={file}
        mountUnavailable={mountUnavailable}
        restoring={file.id !== null && actions.restoringIds.has(file.id)}
        onRestore={() => actions.restore(file)}
      />
      {/* dogfood 0903 第 2 件：这份资料与邮件 / 会话 / 原文件 / 事项的关联（design §9.2 的
          「反向」那条）。数据全来自已有的列与已有的端点，本组件不新造关联。 */}
      <FileRelations file={file} onSelectFile={onSelectFile} />
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-thin">
        {mountUnavailable ? (
          // 挂载不可用 = 一次盘都不读；元信息与历史仍在（design §8.2）。
          <div className="grid flex-1 place-items-center px-6 py-10 text-center text-meta text-ink-fg-3">
            {t('library.preview.noInline')}
          </div>
        ) : file.kind === 'markdown' ? (
          <MarkdownEditor
            file={file}
            mode={editing ? 'edit' : 'read'}
            readonly={!canEdit}
            onModeChange={setMode}
          />
        ) : file.kind === 'html' ? (
          <HtmlPreview file={file} />
        ) : file.kind === 'image' ? (
          <ImagePreview file={file} fileRef={fileRef} onOpenExternal={() => actions.open(file)} />
        ) : isNonInlineKind(file) ? (
          <OtherFilePreview
            file={file}
            onOpenExternal={() => actions.open(file)}
            onReveal={() => actions.reveal(file)}
          />
        ) : (
          <ParsedTextView
            file={file}
            fileRef={fileRef}
            onOpenExternal={() => actions.open(file)}
            onReveal={() => actions.reveal(file)}
          />
        )}
      </div>
      {file.id !== null ? (
        <HistoryDrawer open={history} onOpenChange={setHistory} file={file} />
      ) : null}
      {projection && present ? (
        <div className="shrink-0 border-t border-ink-border px-4 py-2">
          <Pill tone="info">{t('library.tree.readonlyRoot')}</Pill>
        </div>
      ) : null}
    </div>
  )
}
