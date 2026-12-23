// 文件页：操作条 + 一栏正文（信息行、关联、提示条、按 kind 分派的正文），右边可以并排开历史版本。
//
// 这一层只做三件事，别的都下沉给子视图：
//   ① 取行对象（`useLibraryFileQuery`，投影行走 attachment 兄弟端点，端点选择在 hooks 层）；
//   ② 按「文件在哪个根 / 是什么类型 / 解析好没有 / 还在不在」算操作条与正文形态；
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
  type ReactNode,
  type RefObject
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeftIcon,
  BriefcaseBusinessIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FileDownIcon,
  FolderInputIcon,
  FolderOpenIcon,
  HistoryIcon,
  MailIcon,
  PencilIcon,
  SparklesIcon,
  TextCursorInput,
  Trash2
} from '@shared/components/icons'

import type { LibraryFile, LibraryFileDetail } from '@shared/api/types/library'
import { Button } from '@shared/components/ui/button'
import { Input } from '@shared/components/ui/input'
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
  fileTime,
  headingFilename,
  isProjection,
  isUntitledName,
  LIBRARY_TRASH_HIDE_SCOPE,
  libraryErrorReason,
  libraryErrorText,
  matterResourceKeyOf,
  openActionLabel,
  splitFilename,
  trashDaysLeft,
  type LibraryFileRef
} from './fileMeta'
import { toastLibraryFailure } from './failure'
import { FileRelations } from './FileRelations'
import { HistoryPanel } from './HistoryPanel'
import { useLibraryFileQuery, useLibraryTextQuery, useMountSummary } from './hooks'
import { HtmlPreview } from './HtmlPreview'
import { ImagePreview } from './ImagePreview'
import { activatesFocusedControl, isLibraryContentKey } from './libraryKeys'
import { MarkdownEditor, type MarkdownMode } from './MarkdownEditor'
import { OtherFilePreview } from './OtherFilePreview'
import { ParsedTextView } from './ParsedTextView'
import { ActorName, Notice, PreviewEmpty } from './parts'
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
    return <Notice tone="warn">{t('library.tree.mountUnavailable')}</Notice>
  }
  if (file.status === 'missing') {
    return (
      <Notice tone="warn">
        <span className="font-medium">{t('library.preview.fileStatusMissing')}</span>
        <span className="ml-1.5">{t('library.preview.fileStatusMissingHint')}</span>
      </Notice>
    )
  }
  if (file.status === 'trashed') {
    return (
      <Notice
        tone="info"
        actions={
          <Button size="sm" variant="ghost" disabled={restoring} onClick={onRestore}>
            {t(restoring ? 'library.trash.restoring' : 'library.trash.restoreAction')}
          </Button>
        }
      >
        {t('library.trash.fileTrashedLabel')}
        <span className="ml-1.5 text-ink-fg-2">
          {t('library.trash.fileTrashedHint', { days: trashDaysLeft(file) })}
        </span>
      </Notice>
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
  /** 图标旁边写不写字。操作条窄了，`roomy` 的先只剩图标，`always` 的最后才收。 */
  text?: 'always' | 'roomy'
}

function ToolButton({
  action,
  buttonRef
}: {
  action: ActionSpec
  buttonRef?: RefObject<HTMLButtonElement | null>
}): ReactElement {
  const blocked = action.blockedReason
  return (
    <HoverTip
      asChild
      side="bottom"
      text={blocked ?? action.label}
      shortcut={blocked === undefined ? action.shortcutId : undefined}
    >
      <Button
        ref={buttonRef}
        type="button"
        size="sm"
        variant="ghost"
        disabled={blocked === undefined ? action.disabled : undefined}
        aria-disabled={blocked === undefined ? undefined : true}
        aria-pressed={action.pressed}
        aria-label={action.label}
        className={cn(
          'shrink-0 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-pressed:bg-ink-3 aria-pressed:text-ink-fg',
          !action.text && 'w-8 px-0'
        )}
        onClick={() => {
          if (blocked === undefined) action.onClick()
        }}
      >
        {action.icon}
        {action.text ? (
          <span
            className={
              action.text === 'always'
                ? '[@container_(max-width:380px)]:hidden'
                : '[@container_(max-width:560px)]:hidden'
            }
          >
            {action.label}
          </span>
        ) : null}
      </Button>
    </HoverTip>
  )
}

/** 返回入口。从搜索结果打开的文件回到结果列表，其余回到当前文件夹。 */
function BackButton({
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
    <HoverTip asChild side="bottom" text={label} shortcut="libraryBack">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        aria-label={label}
        onClick={onBack}
        data-testid="library-preview-back"
        className="w-8 shrink-0 px-0"
      >
        <ArrowLeftIcon size={16} />
      </Button>
    </HoverTip>
  )
}

/** 正文栏：左右留白和页面标题一样，宽度分两档。 */
const COLUMN_CLASS = 'mx-auto w-full px-8 pb-10 pt-3'
const TOOLBAR_CLASS = 'flex h-11 shrink-0 items-center gap-0.5 px-3 [container-type:inline-size]'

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
      className="relative min-w-0 max-w-[420px] flex-1"
      onSubmit={(event: FormEvent) => {
        event.preventDefault()
        void commit()
      }}
    >
      <div className="flex min-w-0 items-center gap-1">
        <Input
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
          className="h-7 min-w-0 flex-1 px-2 font-medium"
        />
        {ext === '' ? null : <span className="shrink-0 text-aux text-ink-fg-2">{ext}</span>}
      </div>
      {message === null ? null : (
        <p
          role="alert"
          className="absolute left-0 top-full z-20 mt-1 rounded-[var(--r-ctl)] bg-ink-1 px-2 py-1 text-aux text-fail [box-shadow:var(--pop-shadow)]"
        >
          {message}
        </p>
      )}
    </form>
  )
}

/** 这类内容要靠宽度才看得清，不收成窄的阅读栏。 */
function needsWidth(file: Pick<LibraryFile, 'kind' | 'mime' | 'filename'>): boolean {
  if (file.kind === 'markdown') return false
  if (file.kind === 'office') return !/\.(docx?|rtf|odt)$/i.test(file.filename)
  return file.kind !== 'text' || /\.(csv|tsv)$/i.test(file.filename)
}

/** 正文上面那一行：类型、大小、时间、作者、来源、所在位置。 */
function FileMeta({ file }: { file: LibraryFileDetail }): ReactElement {
  const { t } = useTranslation()
  const unsaved = useLibraryDraft(file.id) !== undefined
  const time = fileTime(file, t)
  const path = displayPath(file.path, t)
  return (
    <p className="text-aux leading-5 text-ink-fg-2">
      {t(`library.common.kind.${file.kind}`)}
      {file.size_bytes != null ? (
        <span className="tabular-nums"> · {formatFileSize(file.size_bytes)}</span>
      ) : null}
      {' · '}
      <span className="tabular-nums" title={time.full}>
        {time.label}
      </span>
      {file.created_by === null ? null : (
        <>
          {' · '}
          <ActorName who={file.created_by} />
        </>
      )}
      {/* 自己写的和 Agent 写的，作者名字已经说明了来源。 */}
      {file.source === 'user' || file.source === 'agent'
        ? null
        : ` · ${t(`library.common.sourceLabel.${file.source}`)}`}
      {' · '}
      <span title={path}>{displayPath(file.parent_path, t)}</span>
      {unsaved ? (
        <>
          {' · '}
          <span>{t('library.preview.unsavedPill')}</span>
        </>
      ) : null}
    </p>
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
  const historyButton = useRef<HTMLButtonElement>(null)
  const loaded = detail.data ?? null
  const mount = useMountSummary(loaded?.mount_id ?? 0)
  // 「另存解析版」在头部，正文在 ParsedTextView —— 同一个 query key，TanStack 只发一次请求。
  const { text } = useLibraryTextQuery(fileRef, loaded !== null && loaded.kind !== 'markdown')
  // 解析状态以正文那份为准：它会在解析途中自己更新，文件信息不会。
  const file = loaded && { ...loaded, text_status: text.data?.text_status ?? loaded.text_status }

  const draft = useLibraryDraft(loaded?.id ?? null)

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
  const editable = canEdit && !editing
  useKeymapShortcut('libraryEdit', startEdit, { enabled: editable })
  useKeymapShortcut(
    'libraryRename',
    (event) => {
      if (!isLibraryContentKey(event) || file === null) return false
      event.preventDefault()
      actions.rename(file)
      return true
    },
    { enabled: canRename }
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
    { enabled: canTrash && !trashBlocked }
  )
  useKeymapShortcut(
    'libraryHistory',
    (event) => {
      if (!isLibraryContentKey(event)) return false
      event.preventDefault()
      setHistory((open) => !open)
      return true
    },
    { enabled: canHistory }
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
            icon: PencilIcon,
            shortcut: 'libraryEdit',
            enabled: editable,
            run: () => setMode('edit')
          },
          {
            id: 'chat',
            label: t('library.actions.chat'),
            keywords: ['ask ai', 'chat', '问 AI', '对话'],
            icon: SparklesIcon,
            run: () => onChat(file)
          },
          {
            id: 'keep',
            label: t('library.actions.keepToLibrary'),
            keywords: ['save to library', '存到资料库'],
            icon: FileDownIcon,
            enabled: projection && present,
            run: () => actions.keep(file)
          },
          {
            id: 'open',
            label: openActionLabel(file, t),
            keywords: ['open', 'download', '打开', '下载'],
            icon: caps.nativeFiles ? ExternalLinkIcon : DownloadIcon,
            enabled: present && !mountUnavailable,
            run: () => actions.open(file)
          },
          {
            id: 'reveal',
            label: t('library.actions.reveal'),
            keywords: ['finder', 'reveal', '访达'],
            icon: FolderOpenIcon,
            enabled: !projection && present && !mountUnavailable && desktopOnly === null,
            run: () => actions.reveal(file)
          },
          {
            id: 'addToMatter',
            label: t('library.crossLink.addToMatter'),
            keywords: ['matter', 'link', '事项', '关联'],
            icon: BriefcaseBusinessIcon,
            enabled: canAddToMatter,
            run: () => setMatterPickerOpen(true)
          },
          {
            id: 'sendByEmail',
            label: t('library.crossLink.sendByEmail'),
            keywords: ['email', 'send', 'attach', '邮件', '发送', '附件'],
            icon: MailIcon,
            enabled: canSendByEmail,
            run: () => sendByEmail(file)
          },
          {
            id: 'history',
            label: t('library.actions.history'),
            keywords: ['history', 'versions', '历史', '版本'],
            icon: HistoryIcon,
            shortcut: 'libraryHistory',
            enabled: canHistory,
            run: () => setHistory((open) => !open)
          },
          {
            id: 'savemd',
            label: t('library.actions.saveParsedMd'),
            keywords: ['markdown', '另存'],
            icon: FileDownIcon,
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
            icon: FolderInputIcon,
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
      enabled: file !== null
    }
  )
  const goBack = useCallback(
    (event: KeyboardEvent): boolean => {
      if (!isLibraryContentKey(event)) return false
      event.preventDefault()
      if (history) setHistory(false)
      else onBack()
      return true
    },
    [history, onBack]
  )
  // 编辑时的 Esc 归编辑器（收起编辑），之后依次是收起历史版本、返回。
  useKeymapShortcut('libraryBack', goBack, { enabled: !editing })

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

  // 记滚动位置的只有正文读得出来的文件：Markdown 随详情一起到，其余等解析文字。
  const scrollRef = useRef<HTMLDivElement>(null)
  const { onScroll } = useViewMemory('file', file?.id ?? null, {
    scrollRef,
    ready: file?.kind === 'markdown' || text.data?.text_status === 'extracted'
  })

  // 🔴 返回入口在这两个早退分支里也要有：文件读不出来（挂载拔了 / 行被清了）时，没有它
  // 用户就被钉在一个空错误面上，只能去左树重新点一次文件夹。
  const backButton = <BackButton folder={backLabel} searchQuery={searchQuery} onBack={onBack} />
  if (detail.isPending) {
    return (
      <div className="h-full">
        <header className={TOOLBAR_CLASS}>{backButton}</header>
        <Skeleton rows={8} className={cn(COLUMN_CLASS, 'max-w-[var(--page-w-text)]')} width="2/3" />
      </div>
    )
  }
  // 有旧内容时，重新加载失败不该把正在看（或正在改）的文件换成错误页；文件没了除外。
  if (file === null || (detail.isError && errorKindOf(detail.error) === 'notFound')) {
    return (
      <div className="h-full">
        <header className={TOOLBAR_CLASS}>{backButton}</header>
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
    icon: caps.nativeFiles ? <ExternalLinkIcon size={16} /> : <DownloadIcon size={16} />,
    // 能在这里编辑的文件多半不用去别的应用打开，只留图标。
    text: canEdit ? undefined : 'roomy',
    disabled: !present || mountUnavailable,
    blockedReason,
    onClick: () => actions.open(file)
  }
  const editLabel = t(editing ? 'library.preview.hideEditor' : 'library.actions.edit')
  const tools: ActionSpec[] = []
  if (canEdit) {
    tools.push({
      id: 'edit',
      label: editLabel,
      text: 'always',
      shortcutId: editing ? 'libraryBack' : 'libraryEdit',
      pressed: editing,
      icon: <PencilIcon size={16} />,
      onClick: () => setMode(editing ? 'read' : 'edit')
    })
  }
  if (projection) {
    tools.push({
      id: 'keep',
      label: t('library.actions.keepToLibrary'),
      text: 'always',
      icon: <FileDownIcon size={16} />,
      disabled: !present,
      blockedReason,
      onClick: () => actions.keep(file)
    })
  }
  tools.push(
    {
      id: 'chat',
      label: t('library.actions.chat'),
      text: 'always',
      icon: <SparklesIcon size={16} />,
      onClick: () => onChat(file)
    },
    openSpec
  )
  if (file.id !== null) {
    tools.push({
      id: 'history',
      label: t('library.actions.history'),
      shortcutId: 'libraryHistory',
      pressed: history,
      icon: <HistoryIcon size={16} />,
      onClick: () => setHistory((open) => !open)
    })
  }

  const menu: PopmenuItem[] = []
  // 邮件附件平时用「存到资料库」拿出来；这里看不了内容时，多给一条去访达里找原件的路。
  if (
    !projection ||
    isNonInlineKind(file) ||
    file.text_status === 'failed' ||
    file.text_status === 'unsupported'
  )
    menu.push({
      kind: 'action',
      id: 'reveal',
      label: t('library.actions.reveal'),
      icon: <FolderOpenIcon size={13} />,
      disabled: !present || mountUnavailable || desktopOnly !== null,
      description: desktopOnly ?? undefined,
      onSelect: () => actions.reveal(file)
    })
  if (resourceKey !== null && file.status !== 'trashed') {
    menu.push({
      kind: 'action',
      id: 'addToMatter',
      label: t('library.crossLink.addToMatter'),
      icon: <BriefcaseBusinessIcon size={13} />,
      disabled: !mattersEnabled,
      description: mattersEnabled ? undefined : t('library.crossLink.mattersOff'),
      onSelect: () => setMatterPickerOpen(true)
    })
    menu.push({
      kind: 'action',
      id: 'sendByEmail',
      label: t('library.crossLink.sendByEmail'),
      icon: <MailIcon size={13} />,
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
      icon: <FileDownIcon size={13} />,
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
      icon: <FolderInputIcon size={13} />,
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

  const conflicted = editing && draft !== undefined && draft.baseHash !== file.content_hash
  const wide = needsWidth(file) || conflicted
  return (
    <div className="relative flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className={TOOLBAR_CLASS}>
          {backButton}
          {editing ? (
            <FilenameField
              file={file}
              onRename={(filename) => {
                // 用户自己起了名字：之后保存不再按标题改名（改名结果可能还没刷新回来）。
                autoNamed.current = true
                return actions.renameTo(file, filename)
              }}
            />
          ) : (
            <h1 className="flex min-w-0 text-body font-semibold text-ink-fg">
              {canRename ? (
                <HoverTip
                  asChild
                  side="bottom"
                  text={t('library.actions.rename')}
                  shortcut="libraryRename"
                >
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="min-w-0 shrink px-2 text-body font-semibold text-ink-fg"
                    onClick={() => actions.rename(file)}
                  >
                    <span className="truncate">{displayName(file)}</span>
                  </Button>
                </HoverTip>
              ) : (
                <span className="truncate px-2" title={displayName(file)}>
                  {displayName(file)}
                </span>
              )}
            </h1>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-0.5 pl-2">
            {tools.map((action) => (
              <ToolButton
                key={action.id}
                action={action}
                buttonRef={action.id === 'history' ? historyButton : undefined}
              />
            ))}
            <OverflowMenu items={menu} />
          </div>
        </header>
        <div
          ref={scrollRef}
          onScroll={(e) => onScroll(e.currentTarget.scrollTop)}
          className="min-h-0 flex-1 overflow-y-auto scrollbar-thin"
        >
          <div
            className={cn(
              COLUMN_CLASS,
              'flex flex-col',
              // 编辑时正好占满一屏：编辑框和冲突时的当前版本各自滚动，保存一直看得到。
              editing ? 'h-full min-h-[480px]' : 'min-h-full',
              wide ? 'max-w-[var(--page-w-wide)]' : 'max-w-[var(--page-w-text)]'
            )}
          >
            <FileMeta file={file} />
            {/* 这份资料与邮件、会话、原文件、事项的关联。数据全来自已有的列与已有的端点。 */}
            <FileRelations file={file} onSelectFile={onSelectFile} />
            <div className="mt-3 space-y-2 empty:hidden">
              {detail.isError ? (
                <StaleDataNotice
                  updatedAt={detail.dataUpdatedAt}
                  onRetry={() => void detail.refetch()}
                />
              ) : null}
              <StatusBanner
                file={file}
                mountUnavailable={mountUnavailable}
                restoring={file.id !== null && actions.restoringIds.has(file.id)}
                onRestore={() => actions.restore(file)}
              />
              {projection && present ? <Notice>{t('library.tree.readonlyRoot')}</Notice> : null}
              <TeamsProvenanceBar file={file} />
            </div>
            <div className={cn('flex flex-1 flex-col pt-3', editing && 'min-h-0')}>
              {mountUnavailable ? (
                // 挂载不可用 = 一次盘都不读；元信息与历史仍在。
                <PreviewEmpty title={t('library.preview.mountOffline')} />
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
                <PreviewEmpty title={t('library.preview.htmlWebOnly')} />
              ) : file.kind === 'html' && !present && (parsedMarkdown ?? '').trim() === '' ? (
                // 原件不在了，网页框只会指向一个空地址：说明原因，不留一片白。
                <PreviewEmpty title={t('library.preview.imageMissing')} />
              ) : file.kind === 'image' ? (
                <ImagePreview file={file} fileRef={fileRef} />
              ) : isNonInlineKind(file) ? (
                <OtherFilePreview file={file} />
              ) : (
                <ParsedTextView file={file} fileRef={fileRef} />
              )}
            </div>
          </div>
        </div>
      </div>
      {file.id !== null ? (
        <HistoryPanel
          open={history}
          onOpenChange={(open) => {
            setHistory(open)
            // 关闭按钮随侧栏一起消失：焦点交回打开它的那个按钮。
            if (!open) historyButton.current?.focus()
          }}
          file={file}
        />
      ) : null}
      {resourceKey !== null && mattersEnabled ? (
        <MatterPickerDialog
          open={matterPickerOpen}
          onOpenChange={setMatterPickerOpen}
          resource={{ externalKey: resourceKey, title: file.filename }}
        />
      ) : null}
    </div>
  )
}
