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

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  BriefcaseBusiness,
  Clock3,
  Download,
  ExternalLink,
  FileDown,
  FolderInput,
  FolderOpen,
  Mail,
  Pencil,
  RotateCcw,
  Sparkles,
  TextCursorInput,
  Trash2
} from 'lucide-react'

import type { LibraryFile, LibraryFileDetail } from '@shared/api/types/library'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import type { ShortcutId } from '@shared/keymap'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import type { PopmenuItem } from '@shared/components/ui/Popmenu'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import { useMattersEnabled } from '@shared/components/matters/hooks'
import { MatterPickerDialog } from '@shared/components/matters/MatterPickerDialog'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'
import { formatFileSize } from '@shared/format'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { useViewMemory } from '@shared/hooks/useViewMemory'
import { cn } from '@shared/lib/cn'
import { isDeferredHidden } from '@shared/lib/deferredCommit'
import { errorKindOf } from '@shared/lib/describeError'
import { caps } from '@shared/lib/caps'
import { isEditableTarget } from '@shared/hooks/useShortcut'
import { openNewComposeWithAttachments } from '@shared/state/compose-new'
import { useLibraryDraft, useLibraryDrafts } from '@shared/state/library-drafts'
import { selectedTabIn, useTabWorkspace } from '@shared/state/tab-workspace'

import {
  deleteActionLabelKey,
  desktopOnlyReason,
  fileBlockedReason,
  displayName,
  displayPath,
  fileTimeLabel,
  headingFilename,
  isProjection,
  isUntitledName,
  LIBRARY_TRASH_HIDE_SCOPE,
  libraryErrorReason,
  libraryErrorText,
  libraryIconTone,
  matterResourceKeyOf,
  openActionLabel,
  splitFilename,
  trashDaysLeft,
  type LibraryFileRef
} from './fileMeta'
import { toastLibraryFailure } from './failure'
import { FileRelations } from './FileRelations'
import { HistoryDrawer } from './HistoryDrawer'
import { useLibraryFileQuery, useLibraryTextQuery, useMountSummary } from './hooks'
import { HtmlPreview } from './HtmlPreview'
import { ImagePreview } from './ImagePreview'
import { activatesFocusedControl, isLibraryContentKey } from './libraryKeys'
import { MarkdownEditor, type MarkdownMode } from './MarkdownEditor'
import { OtherFilePreview } from './OtherFilePreview'
import { OpenWithButton, ParsedTextView } from './ParsedTextView'
import { FileStatusPill, Notice, Pill, SourcePill, TextStatusPill } from './parts'
import { TeamsProvenanceBar } from './TeamsProvenanceBar'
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
  /** 置灰的原因：给了就改用 aria-disabled，按钮仍可聚焦，悬停看得到原因。 */
  blockedReason?: string
  /** 开关型动作的当前状态。 */
  pressed?: boolean
  shortcutId?: ShortcutId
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
    <HoverTip asChild text={label} shortcut="libraryBack">
      <button
        type="button"
        onClick={onBack}
        data-testid="library-preview-back"
        className="-ml-1 mb-2 flex max-w-full items-center gap-1 rounded px-1 py-0.5 text-meta text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
      >
        <ArrowLeft size={13} strokeWidth={2} aria-hidden className="shrink-0" />
        <span className="truncate">{label}</span>
      </button>
    </HoverTip>
  )
}

/** 编辑时文件名就地可改：只改主文件名，扩展名固定（校验同「重命名」对话框）。回车或离开输入框时提交。 */
function FilenameField({
  file,
  onRename
}: {
  file: LibraryFileDetail
  /** 完整的新文件名。失败就抛错，输入框留着并显示原因。 */
  onRename(filename: string): Promise<void>
}): ReactElement {
  const { t } = useTranslation()
  const { stem, ext } = splitFilename(file.filename)
  const [name, setName] = useState(stem)
  const [error, setError] = useState<string | null>(null)
  // 名字在别处变了（自动命名、撤销、另一处的重命名）：跟上。
  const [shownStem, setShownStem] = useState(stem)
  if (shownStem !== stem) {
    setShownStem(stem)
    setName(stem)
    setError(null)
  }
  // 回车提交之后紧跟一次失焦：文件名还没刷新过来之前，同一个名字不提交两遍。
  const submitted = useRef<{ name: string; from: string } | null>(null)
  // Esc 放弃改名引起的那次失焦不提交。
  const cancelled = useRef(false)
  const trimmed = name.trim()
  const invalid = trimmed.includes('/') || trimmed.startsWith('.')
  const message = invalid ? t('library.rename.invalid') : error

  async function commit(): Promise<void> {
    if (trimmed === '') {
      setName(stem)
      return
    }
    if (invalid || trimmed === stem) return
    if (submitted.current?.name === trimmed && submitted.current.from === file.filename) return
    submitted.current = { name: trimmed, from: file.filename }
    try {
      await onRename(trimmed + ext)
    } catch (err) {
      submitted.current = null
      setError(
        libraryErrorReason(err) === 'name_taken'
          ? t('library.rename.taken')
          : libraryErrorText(err, t)
      )
    }
  }

  return (
    <form
      className="min-w-0"
      onSubmit={(event: FormEvent) => {
        event.preventDefault()
        void commit()
      }}
    >
      <div className="flex min-w-0 items-center gap-1">
        <input
          value={name}
          onChange={(e) => {
            setName(e.target.value)
            setError(null)
          }}
          onKeyDown={(e) => {
            // 没改动时 Esc 交给编辑器收起编辑；改了一半时只放弃这次改名，留在编辑里。
            if (e.key !== 'Escape' || e.nativeEvent.isComposing || name === stem) return
            e.preventDefault()
            e.stopPropagation()
            setName(stem)
            setError(null)
            cancelled.current = true
            e.currentTarget.blur()
          }}
          onBlur={() => {
            if (cancelled.current) cancelled.current = false
            else void commit()
          }}
          aria-label={t('library.rename.label')}
          aria-invalid={message !== null}
          className="h-7 min-w-0 flex-1 rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-2 text-lead font-medium text-ink-fg outline-none transition-colors duration-fast focus-visible:border-coral/60"
        />
        {ext === '' ? null : <span className="shrink-0 text-aux text-ink-fg-2">{ext}</span>}
      </div>
      {message === null ? null : (
        <p role="alert" className="mt-1 text-meta text-fail">
          {message}
        </p>
      )}
    </form>
  )
}

function FileHeader({
  file,
  primary,
  onHistory,
  menu,
  backLink,
  onChat,
  nameEditor
}: {
  file: LibraryFileDetail
  /** 这类文件最常用的那一个动作。 */
  primary: ActionSpec
  /** 投影行没有历史。 */
  onHistory?(): void
  menu: readonly PopmenuItem[]
  backLink: ReactNode
  onChat(): void
  /** 编辑时代替标题，就地改文件名。 */
  nameEditor?: ReactNode
}): ReactElement {
  const { t } = useTranslation()
  const unsaved = useLibraryDraft(file.id) !== undefined
  const tone = libraryIconTone(file)
  const I = tone.Icon
  const path = displayPath(file.path, t)
  const blocked = primary.blockedReason
  const primaryButton = (
    <Button
      size="sm"
      disabled={blocked === undefined ? primary.disabled : undefined}
      aria-disabled={blocked === undefined ? undefined : true}
      aria-pressed={primary.pressed}
      variant={primary.pressed ? 'secondary' : 'default'}
      className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      onClick={() => {
        if (blocked === undefined) primary.onClick()
      }}
    >
      {primary.icon}
      {primary.label}
    </Button>
  )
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
          {nameEditor ?? (
            <h1 className="truncate text-lead font-medium text-ink-fg">{displayName(file)}</h1>
          )}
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
          {blocked !== undefined ? (
            <HoverTip asChild text={blocked}>
              {primaryButton}
            </HoverTip>
          ) : primary.shortcutId === undefined ? (
            primaryButton
          ) : (
            <HoverTip asChild text={primary.label} shortcut={primary.shortcutId}>
              {primaryButton}
            </HoverTip>
          )}
          <Button size="sm" variant="secondary" onClick={onChat}>
            <Sparkles size={13} aria-hidden />
            {t('library.actions.chat')}
          </Button>
          {onHistory ? (
            <HoverTip asChild text={t('library.actions.history')} shortcut="libraryHistory">
              <Button size="sm" variant="secondary" onClick={onHistory}>
                <Clock3 size={13} aria-hidden />
                {t('library.actions.history')}
              </Button>
            </HoverTip>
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
  const desktopOnly = desktopOnlyReason(t)
  const canRename = file !== null && file.id !== null && !readonly && present
  const canTrash = file !== null && file.id !== null && !readonly && file.status !== 'trashed'
  // 挂载区的删除交给系统废纸篓，网页版做不到。
  const trashBlocked = file !== null && file.mount_id > 0 && desktopOnly !== null
  const canHistory = file !== null && file.id !== null
  // 跨对象入口：库内文件按 library_file_id、邮件附件按 attachment_id 交出去。
  const mattersEnabled = useMattersEnabled()
  const resourceKey = file === null ? null : matterResourceKeyOf(file)
  const [matterPickerOpen, setMatterPickerOpen] = useState(false)
  const canAddToMatter = mattersEnabled && resourceKey !== null && file?.status !== 'trashed'
  // 打开、改名、用邮件发送这几个要读原件的动作，置灰时说的原因。
  const blockedReason =
    file === null ? undefined : (fileBlockedReason(file, mountUnavailable, t) ?? undefined)
  const canSendByEmail = resourceKey !== null && present && !mountUnavailable
  const sendByEmail = (target: LibraryFile): void => {
    openNewComposeWithAttachments([
      target.id !== null
        ? { filename: target.filename, size: target.size_bytes, libraryFileId: target.id }
        : { filename: target.filename, size: target.size_bytes, attachmentId: target.attachment_id }
    ])
  }

  const startEdit = useCallback((event: KeyboardEvent): boolean => {
    if (!isLibraryContentKey(event) || activatesFocusedControl(event)) return false
    event.preventDefault()
    setMode('edit')
    return true
  }, [])
  const editable = canEdit && !editing && !history
  useKeymapShortcut('libraryEdit', startEdit, { enabled: editable })
  useKeymapShortcut(
    'libraryRename',
    (event) => {
      if (!isLibraryContentKey(event) || file === null) return false
      event.preventDefault()
      actions.rename(file)
      return true
    },
    { enabled: canRename && !history }
  )
  useKeymapShortcut(
    'libraryTrash',
    (event) => {
      // 输入框里的 ⌘⌫ 是删到行首。裸 Delete 只归聚焦的文件行（FolderView），
      // 看着打开的文件时误按一下不该把它移进废纸篓。
      if (!isLibraryContentKey(event) || isEditableTarget(event.target) || file === null)
        return false
      if (!event.metaKey && !event.ctrlKey) return false
      event.preventDefault()
      actions.trash(file)
      return true
    },
    { enabled: canTrash && !trashBlocked && !history }
  )
  useKeymapShortcut(
    'libraryHistory',
    (event) => {
      if (!isLibraryContentKey(event)) return false
      event.preventDefault()
      setHistory(true)
      return true
    },
    { enabled: canHistory && !history }
  )
  const parsedMarkdown = text.data?.markdown ?? null
  useRegisterPaletteCommands(
    'library-file',
    file === null
      ? []
      : [
          {
            id: 'edit',
            label: t('palette.commands.editFile'),
            keywords: ['edit', '编辑'],
            icon: Pencil,
            shortcut: 'libraryEdit',
            enabled: editable,
            run: () => setMode('edit')
          },
          {
            id: 'chat',
            label: t('library.actions.chat'),
            keywords: ['ask ai', 'chat', '问 AI', '对话'],
            icon: Sparkles,
            run: () => onChat(file)
          },
          {
            id: 'keep',
            label: t('library.actions.keepToLibrary'),
            keywords: ['save to library', '存到资料库'],
            icon: FileDown,
            enabled: projection && present,
            run: () => actions.keep(file)
          },
          {
            id: 'open',
            label: openActionLabel(file, t),
            keywords: ['open', 'download', '打开', '下载'],
            icon: caps.nativeFiles ? ExternalLink : Download,
            enabled: present && !mountUnavailable,
            run: () => actions.open(file)
          },
          {
            id: 'reveal',
            label: t('library.actions.reveal'),
            keywords: ['finder', 'reveal', '访达'],
            icon: FolderOpen,
            enabled: !projection && present && !mountUnavailable && desktopOnly === null,
            run: () => actions.reveal(file)
          },
          {
            id: 'addToMatter',
            label: t('library.crossLink.addToMatter'),
            keywords: ['matter', 'link', '事项', '关联'],
            icon: BriefcaseBusiness,
            enabled: canAddToMatter,
            run: () => setMatterPickerOpen(true)
          },
          {
            id: 'sendByEmail',
            label: t('library.crossLink.sendByEmail'),
            keywords: ['email', 'send', 'attach', '邮件', '发送', '附件'],
            icon: Mail,
            enabled: canSendByEmail,
            run: () => sendByEmail(file)
          },
          {
            id: 'history',
            label: t('library.actions.history'),
            keywords: ['history', 'versions', '历史', '版本'],
            icon: Clock3,
            shortcut: 'libraryHistory',
            enabled: canHistory,
            run: () => setHistory(true)
          },
          {
            id: 'savemd',
            label: t('library.actions.saveParsedMd'),
            keywords: ['markdown', '另存'],
            icon: FileDown,
            enabled: file.kind !== 'markdown' && !readonly && parsedMarkdown !== null,
            run: () => {
              if (parsedMarkdown !== null) actions.saveParsedMarkdown(file, parsedMarkdown)
            }
          },
          {
            id: 'rename',
            label: t('library.actions.rename'),
            keywords: ['rename', '重命名', '改名'],
            icon: TextCursorInput,
            shortcut: 'libraryRename',
            enabled: canRename,
            run: () => actions.rename(file)
          },
          {
            id: 'move',
            label: t('library.actions.moveTo'),
            keywords: ['move', '移动'],
            icon: FolderInput,
            enabled: canTrash,
            run: () => actions.move(file)
          },
          {
            id: 'trash',
            label: t(deleteActionLabelKey(file)),
            keywords: ['delete', 'trash', '删除', '废纸篓'],
            icon: Trash2,
            shortcut: 'libraryTrash',
            enabled: canTrash && !trashBlocked,
            run: () => actions.trash(file)
          }
        ],
    {
      title: t('palette.context.libraryFile', { name: file === null ? '' : displayName(file) }),
      enabled: file !== null && !history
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

  // 第一次保存时还叫「未命名」、正文有一级标题：用标题给它起名（回执里可撤销）。只试一次。
  const autoNamed = useRef(false)
  const nameFromHeading = (saved: string): void => {
    if (autoNamed.current || file === null || !isUntitledName(file.filename, t)) return
    const heading = headingFilename(saved)
    if (heading === null) return
    autoNamed.current = true
    actions.renameTo(file, `${heading}.md`).catch((err: unknown) => {
      // 同名文件已经在了：留着原名，不打扰。
      if (libraryErrorReason(err) !== 'name_taken')
        toastLibraryFailure(t('library.rename.failed'), err, t)
    })
  }

  // 新建之后什么都没写就离开：这个空的「未命名」文件移到废纸篓（可撤销），不在文件夹里越堆越多。
  // 清理放到下一拍：StrictMode 的「卸载再挂载」和依赖变化都会先跑一次 cleanup，紧接着的 setup 会取消它。
  const latest = useRef(file)
  useEffect(() => {
    latest.current = file
  })
  const leaveCleanup = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (initialMode !== 'edit') return
    if (leaveCleanup.current !== null) clearTimeout(leaveCleanup.current)
    return () => {
      leaveCleanup.current = setTimeout(() => {
        const last = latest.current
        // 挂载区的删除进系统废纸篓、要先确认，不替用户做。
        if (last === null || last.id === null || last.status !== 'present' || last.mount_id > 0)
          return
        if ((last.content ?? '') !== '' || !isUntitledName(last.filename, t)) return
        if (useLibraryDrafts.getState().drafts[last.id] !== undefined) return
        // 还停在它上面：只是被搜索结果盖住、去了别的主菜单、或开着搜索页，并没有离开。
        const at = selectedTabIn(useTabWorkspace.getState(), 'library')
        if (at !== null && (at.kind !== 'file' || at.targetId === last.id)) return
        // 用户自己刚删了它（还在撤销窗口里）。
        if (isDeferredHidden(LIBRARY_TRASH_HIDE_SCOPE, last.id)) return
        actions.trash(last, { quiet: true })
      }, 0)
    }
  }, [actions, initialMode, t])

  // 解析文字自己带滚动区（ParsedTextView），这里只管 Markdown。
  const scrollRef = useRef<HTMLDivElement>(null)
  const { onScroll } = useViewMemory('file', file?.kind === 'markdown' ? file.id : null, {
    scrollRef,
    ready: file !== null
  })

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

  const openSpec: ActionSpec = {
    id: 'open',
    label: openActionLabel(file, t),
    icon: caps.nativeFiles ? (
      <ExternalLink size={13} aria-hidden />
    ) : (
      <Download size={13} aria-hidden />
    ),
    disabled: !present || mountUnavailable,
    blockedReason,
    onClick: () => actions.open(file)
  }
  const editLabel = t(editing ? 'library.preview.hideEditor' : 'library.actions.edit')
  const primary: ActionSpec = canEdit
    ? {
        id: 'edit',
        label: editLabel,
        shortcutId: editing ? 'libraryBack' : 'libraryEdit',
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
          blockedReason,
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
      description: openSpec.blockedReason,
      onSelect: openSpec.onClick
    })
  }
  if (!projection) {
    menu.push({
      kind: 'action',
      id: 'reveal',
      label: t('library.actions.reveal'),
      icon: <FolderOpen size={13} aria-hidden />,
      disabled: !present || mountUnavailable || desktopOnly !== null,
      description: desktopOnly ?? undefined,
      onSelect: () => actions.reveal(file)
    })
  }
  if (resourceKey !== null && file.status !== 'trashed') {
    menu.push({
      kind: 'action',
      id: 'addToMatter',
      label: t('library.crossLink.addToMatter'),
      icon: <BriefcaseBusiness size={13} aria-hidden />,
      disabled: !mattersEnabled,
      description: mattersEnabled ? undefined : t('library.crossLink.mattersOff'),
      onSelect: () => setMatterPickerOpen(true)
    })
    menu.push({
      kind: 'action',
      id: 'sendByEmail',
      label: t('library.crossLink.sendByEmail'),
      icon: <Mail size={13} aria-hidden />,
      disabled: !canSendByEmail,
      description: blockedReason,
      onSelect: () => sendByEmail(file)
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
      shortcutId: 'libraryRename',
      disabled: !present,
      description: blockedReason,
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
      shortcutId: 'libraryTrash',
      tone: 'danger',
      disabled: trashBlocked,
      description: trashBlocked ? (desktopOnly ?? undefined) : undefined,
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
        nameEditor={
          editing ? (
            <FilenameField
              file={file}
              onRename={(filename) => {
                // 用户自己起了名字：之后保存不再按标题改名（改名结果可能还没刷新回来）。
                autoNamed.current = true
                return actions.renameTo(file, filename)
              }}
            />
          ) : undefined
        }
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
      <TeamsProvenanceBar file={file} />
      <FileRelations file={file} onSelectFile={onSelectFile} />
      <div
        ref={scrollRef}
        onScroll={(e) => onScroll(e.currentTarget.scrollTop)}
        className="flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-thin"
      >
        {mountUnavailable ? (
          // 挂载不可用 = 一次盘都不读；元信息与历史仍在（design §8.2）。
          <div className="grid flex-1 place-items-center px-6 py-10 text-center text-aux text-ink-fg-3">
            {t('library.preview.mountOffline')}
          </div>
        ) : file.kind === 'markdown' ? (
          <MarkdownEditor
            file={file}
            mode={editing ? 'edit' : 'read'}
            readonly={!canEdit}
            onModeChange={setMode}
            onSaved={nameFromHeading}
          />
        ) : file.kind === 'html' && present && caps.libPreviewHtml ? (
          <HtmlPreview file={file} />
        ) : file.kind === 'html' &&
          present &&
          text.isSuccess &&
          (parsedMarkdown ?? '').trim() === '' ? (
          // 网页版没有桌面端的 libpreview:// 协议，网页框只会是一片白；也没有解析文字可看。
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center text-aux text-ink-fg-3">
            <span>{t('library.preview.htmlWebOnly')}</span>
            <OpenWithButton file={file} onOpen={() => actions.open(file)} />
          </div>
        ) : file.kind === 'html' && !present && (parsedMarkdown ?? '').trim() === '' ? (
          // 原件不在了，网页框只会指向一个空地址：说明原因，不留一片白。
          <div className="grid flex-1 place-items-center px-6 py-10 text-center text-aux text-ink-fg-3">
            {t('library.preview.imageMissing')}
          </div>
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
      {resourceKey !== null && mattersEnabled ? (
        <MatterPickerDialog
          open={matterPickerOpen}
          onOpenChange={setMatterPickerOpen}
          resource={{ externalKey: resourceKey, title: file.filename }}
        />
      ) : null}
      {projection && present ? (
        <div className="shrink-0 border-t border-ink-border px-4 py-2">
          <Pill tone="info">{t('library.tree.readonlyRoot')}</Pill>
        </div>
      ) : null}
    </div>
  )
}
