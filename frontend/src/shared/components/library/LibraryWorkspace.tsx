// 资料库域的页面外壳（design §2.1 / §2.3 / §9.5；mockup A1 + B + C）：左树 = 本域的二级栏，
// 右内容区 = 文件夹视图或预览面，右侧 dock 挂 AI chat。
//
// 🔴 只导出组件，**不注册路由** —— `libraryRoute` / `LibraryLayout` / registry 那一串是
// P1-L8（导航接入）的活，那条 lane 单独一个 commit，revert 即整域消失。
//
// 深链 `/library?file={id}`（design §9.5）在这里落地：进域 + 逐层展开所在文件夹 + 选中文件；
// 文件 missing / trashed 时进域并 toast。参数从 `location.href` 里读，不用 `useSearch({from})`
// —— 那个字面量要等 L8 注册完路由才存在（见 deeplink.ts）。

import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useRouterState } from '@tanstack/react-router'
import {
  FilePlus,
  FolderOpen,
  FolderPlus,
  FolderTree,
  LayoutGrid,
  List,
  Search,
  TextCursorInput,
  Trash2,
  TriangleAlert,
  Upload
} from 'lucide-react'

import type { LibraryFile } from '@shared/api/types/library'
import { AssistantChatDock } from '@shared/assistant/modal/AssistantChatDock'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { Button } from '@shared/components/ui/button'
import { PageFrame } from '@shared/components/layout/PageFrame'
import { useDebouncedValue } from '@shared/hooks/useDebouncedValue'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { useMediaQuery } from '@shared/hooks/useMediaQuery'
import { isInsideOverlay } from '@shared/hooks/useShortcut'
import { TRASH_SLUG } from '@shared/libraryConstants'
import { useDomainCollapsed, useDomainWidth, useNavShell } from '@shared/state/nav-shell'
import {
  openChatModal,
  prefillChatPrompt,
  startLibraryChatWithPrompt
} from '@shared/state/ai-chat-panel'
import { useLibraryTree } from '@shared/state/library-tree'
import { useHistoryPage } from '@shared/navigation/useNavHistory'
import { useMainBreadcrumb } from '@shared/state/main-breadcrumb'
import type { MainPage } from '@shared/state/tab-workspace'
import { toastInfo } from '@shared/state/toast'

import { parseLibraryFileParam } from './deeplink'
import { toastLibraryFailure } from './failure'
import {
  displayPath,
  isProjection,
  pathLabels,
  refKey,
  refOf,
  type LibraryFileRef
} from './fileMeta'
import { FilePreview } from './FilePreview'
import { FolderView } from './FolderView'
import {
  buildAttachmentChatPrompt,
  buildLibraryChatPrompt,
  libraryMentionRefOf
} from './libraryChat'
import { isLibraryContentKey, LIBRARY_CONTENT_ATTR } from './libraryKeys'
import { LibrarySearchResults } from './LibrarySearchPanel'
import {
  createWithFreeName,
  settlePendingTrash,
  useInvalidateLibrary,
  useLibraryApi,
  useLibraryFileQuery,
  useLibraryTreeQuery,
  useLibraryUpload
} from './hooks'
import { LibraryTreePanel } from './LibraryTreePanel'
import { useRemoveMountWithUndo } from './mountHooks'
import { revealLibraryTarget } from './libraryIpc'
import { useLibraryFileActions } from './useLibraryFileActions'
import { useLibraryFolderActions } from './useLibraryFolderActions'
import { useAddMountFlow } from './useAddMountFlow'

const LIBRARY_MAIN_PAGE: MainPage = 'library'

/** 两列几何抄 ContactsWorkspace：树列宽读 `--app-second-w`（nav shell 按域记忆的那份），
 *  内容列 `minmax(430px,1fr)`，窄窗塌成单列。 */
const WORKSPACE_GRID_CLASS =
  'grid h-full min-h-0 grid-cols-[var(--app-second-w,336px)_minmax(430px,1fr)] max-[860px]:grid-cols-1'
/** 与上面那条 `max-[860px]` 断点是同一个值 —— 镜像不猜数（同 ContactsWorkspace）。 */
const WORKSPACE_STACKED_QUERY = '(max-width: 860px)'

export function LibraryWorkspace(): ReactElement {
  const { t } = useTranslation()
  const api = useLibraryApi()
  const upload = useLibraryUpload()
  const invalidate = useInvalidateLibrary()

  const stacked = useMediaQuery(WORKSPACE_STACKED_QUERY)
  const listCollapsed = useDomainCollapsed('library')
  const listWidth = useDomainWidth('library')

  const expanded = useLibraryTree((s) => s.expanded)
  const selectedPath = useLibraryTree((s) => s.selectedPath)
  const selectedFileId = useLibraryTree((s) => s.selectedFileId)
  const selectFolder = useLibraryTree((s) => s.selectFolder)
  const selectFile = useLibraryTree((s) => s.selectFile)
  const revealPath = useLibraryTree((s) => s.revealPath)
  const setExpanded = useLibraryTree((s) => s.setExpanded)
  const view = useLibraryTree((s) => s.view)
  const setView = useLibraryTree((s) => s.setView)

  // 投影行没有 library id（`id: null`），store 的 `selectedFileId` 装不下它 —— 另存一份
  // attachment 寻址。两者互斥：选中哪一种就把另一种清掉。
  const [attachmentRef, setAttachmentRef] = useState<LibraryFileRef | null>(null)
  // 刚新建的文件：打开就进编辑。离开之后再打开，和别的文件一样先看。
  const [createdId, setCreatedId] = useState<number | null>(null)
  // 全库搜索的关键词。非空 = 内容区显示结果面（不是「另开一个页面」，清空即原样回来）。
  const [query, setQuery] = useState('')
  const debouncedQuery = useDebouncedValue(query, 200)
  const effectiveQuery = query.trim() === '' ? '' : debouncedQuery
  const searching = query.trim() !== ''
  // 正在看的文件是从搜索结果打开的：结果列表留在底下，返回时原样露出来。
  const [fromSearch, setFromSearch] = useState(false)
  const changeQuery = useCallback((next: string): void => {
    setQuery(next)
    setFromSearch(false)
  }, [])
  const fileRef: LibraryFileRef | null =
    selectedFileId !== null ? { id: selectedFileId } : attachmentRef

  // 别处（左栏速览浮层）直接改了 store 里的文件夹：和点左树一样，收起附件预览和搜索结果，
  // 不然树跳过去了、内容区还盖着原来的东西。本页自己跳转时（从搜索结果打开文件、改名跟随）
  // 先把 ownTreeMove 置上，不算。
  const ownTreeMove = useRef(false)
  useEffect(
    () =>
      useLibraryTree.subscribe((state, prev) => {
        if (state.selectedPath === prev.selectedPath || ownTreeMove.current) return
        setQuery('')
        setFromSearch(false)
        setAttachmentRef(null)
        setCreatedId(null)
      }),
    []
  )
  const moveTree = useCallback((move: () => void): void => {
    ownTreeMove.current = true
    try {
      move()
    } finally {
      ownTreeMove.current = false
    }
  }, [])

  const path = selectedPath ?? 'my-docs'
  // 当前文件夹落在哪个挂载根下（`mount.path` 恒 `@<label>`）—— ro / 不可用两档决定内容区
  // 有没有写动作。库内四根 `mount_id = 0`，找不到即库根，恒可写。
  const tree = useLibraryTreeQuery()
  const mount =
    tree.data?.mounts.find((m) => path === m.path || path.startsWith(`${m.path}/`)) ?? null
  const unknownMount = path.startsWith('@') && mount === null
  // 停在一个刚被移除的文件夹里。选中项不动：撤销之后内容自己回来。
  const mountGone = unknownMount && tree.data !== undefined
  // 挂载的盘拔了 / 目录移走：文件夹读不出来，「重试」也不会好，直接说原因、给出路。
  const offlineMount = mount !== null && mount.status !== 'ok' ? mount : null
  const { remove: removeMount } = useRemoveMountWithUndo()
  const removeOfflineMount = (): void => {
    if (offlineMount !== null)
      removeMount({ id: offlineMount.id, label: offlineMount.label, available: false })
  }
  const previewing = fileRef !== null && !mountGone && (!searching || fromSearch)
  const previewKey = previewing ? refKey(fileRef) : null
  const segments = pathLabels(path, t)
  const breadcrumb = displayPath(path, t)
  /** 预览面返回按钮上的落点名 —— 当前文件夹的末段（顶层走 i18n，同面包屑）。 */
  const currentFolderLabel = segments[segments.length - 1] ?? path
  useMainBreadcrumb(LIBRARY_MAIN_PAGE, breadcrumb)

  const openFile = useCallback(
    (file: Pick<LibraryFile, 'id' | 'attachment_id'>): void => {
      const ref = refOf(file)
      if (ref === null) return
      if ('id' in ref) {
        setAttachmentRef(null)
        selectFile(ref.id)
      } else {
        selectFile(null)
        setAttachmentRef(ref)
      }
    },
    [selectFile]
  )

  const selectRef = useCallback(
    (ref: LibraryFileRef): void => {
      if ('id' in ref) {
        setAttachmentRef(null)
        selectFile(ref.id)
      } else {
        selectFile(null)
        setAttachmentRef(ref)
      }
    },
    [selectFile]
  )

  const openFolder = useCallback(
    (next: string): void => {
      changeQuery('')
      setAttachmentRef(null)
      setCreatedId(null)
      selectFolder(next)
      setExpanded(next, true)
    },
    [changeQuery, selectFolder, setExpanded]
  )

  const clearFile = useCallback((): void => {
    selectFile(null)
    setAttachmentRef(null)
  }, [selectFile])

  const clearSelection = useCallback((): void => {
    clearFile()
    setCreatedId(null)
    setFromSearch(false)
  }, [clearFile])

  // 去某个文件：清掉搜索词（否则结果面继续盖着预览）、树与「返回」都指到它所在的文件夹、选中它。
  const goToFile = useCallback(
    (file: Pick<LibraryFile, 'id' | 'attachment_id' | 'parent_path'>): void => {
      changeQuery('')
      setCreatedId(null)
      revealPath(file.parent_path)
      openFile(file)
    },
    [changeQuery, openFile, revealPath]
  )

  const openHit = useCallback(
    (file: Pick<LibraryFile, 'id' | 'attachment_id' | 'parent_path'>): void => {
      setFromSearch(true)
      setCreatedId(null)
      moveTree(() => revealPath(file.parent_path))
      openFile(file)
    },
    [moveTree, openFile, revealPath]
  )

  // query-optional: 只给前进后退的历史菜单取文件名，读不到就用文件夹名
  const previewed = useLibraryFileQuery(previewing ? fileRef : null).data
  useHistoryPage(
    LIBRARY_MAIN_PAGE,
    {
      container: path,
      item: previewKey,
      title: previewed?.filename ?? currentFolderLabel,
      view: { path: selectedPath, fileRef, query, fromSearch }
    },
    (_item, saved) => {
      const folder = saved.path
      if (folder !== null) moveTree(() => revealPath(folder))
      setCreatedId(null)
      setQuery(saved.query)
      setFromSearch(saved.fromSearch)
      if (saved.fileRef === null) clearFile()
      else selectRef(saved.fileRef)
    }
  )

  // ── 键盘与焦点 ────────────────────────────────────────────────────────────
  const rootRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)

  const focusSearch = useCallback((): void => {
    if (listCollapsed && !stacked) useNavShell.getState().setCollapsed('library', false)
    // 展开之前输入框是 visibility:hidden，聚焦不上：等这一帧画完。
    requestAnimationFrame(() => {
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    })
  }, [listCollapsed, stacked])
  const onSearchKey = useCallback(
    (event: KeyboardEvent): boolean => {
      const { target } = event
      const inside =
        target === document.body ||
        (target instanceof Element &&
          rootRef.current?.contains(target) === true &&
          !isInsideOverlay(target))
      if (!inside) return false
      event.preventDefault()
      focusSearch()
      return true
    },
    [focusSearch]
  )
  useKeymapShortcut('librarySearch', onSearchKey)
  const addMount = useAddMountFlow((next) => {
    openFolder(next)
    revealPath(next)
  })
  useRegisterPaletteCommands(
    'library',
    [
      {
        id: 'search',
        label: t('palette.commands.searchLibrary'),
        keywords: ['search library', '搜索资料库'],
        icon: Search,
        shortcut: 'librarySearch',
        run: focusSearch
      },
      {
        id: 'addFolder',
        label: t('library.mount.add'),
        keywords: ['add folder', 'mount', '添加文件夹', '挂载'],
        icon: FolderPlus,
        requires: 'nativeFiles',
        run: () => void addMount.begin()
      }
    ],
    { title: t('palette.context.library'), level: 'page' }
  )

  const enterResults = useCallback((): void => {
    setFromSearch(false)
    requestAnimationFrame(() =>
      contentRef.current?.querySelector<HTMLElement>('[data-testid="library-search-row"]')?.focus()
    )
  }, [])

  // 打开文件后焦点进内容区（E / Esc 从这里起作用）；返回时回到打开它的那一行。焦点在树、搜索框
  // 或对话面板上就不动它。
  const lastPreviewKey = useRef<string | null>(null)
  useEffect(() => {
    const previous = lastPreviewKey.current
    lastPreviewKey.current = previewKey
    const content = contentRef.current
    if (previous === previewKey || content === null) return
    const active = document.activeElement
    if (active !== null && active !== document.body && !content.contains(active)) return
    const opener =
      previewKey !== null
        ? undefined
        : Array.from(content.querySelectorAll<HTMLElement>('[data-file-key]')).find(
            (el) => el.dataset.fileKey === previous && el.closest('[hidden]') === null
          )
    ;(opener ?? content).focus({ preventScroll: true })
  }, [previewKey])

  // 选中并展开到某个文件夹（新建的文件夹可能在折叠着的上级里）。
  const showFolder = useCallback(
    (next: string): void => {
      openFolder(next)
      revealPath(next)
    },
    [openFolder, revealPath]
  )
  const folderActions = useLibraryFolderActions({
    onRenamed: (from, to) => {
      const current = useLibraryTree.getState().selectedPath
      if (current === from || current?.startsWith(`${from}/`)) {
        const { selectedFileId } = useLibraryTree.getState()
        moveTree(() => selectFolder(to + current.slice(from.length)))
        // 选文件夹会关掉正开着的文件；改名不该让它消失。
        selectFile(selectedFileId)
      }
    },
    onTrashed: (folderPath) => {
      const current = useLibraryTree.getState().selectedPath
      if (current === folderPath || current?.startsWith(`${folderPath}/`))
        openFolder(folderPath.slice(0, folderPath.lastIndexOf('/')))
    }
  })
  const newFolderIn = useCallback(
    (parentPath: string): void =>
      folderActions.create(parentPath, (created) => showFolder(created.path)),
    [folderActions, showFolder]
  )

  const actions = useLibraryFileActions({
    // 删除之后那份预览指向的行已经进了废纸篓：回到文件夹视图，别停在一个死引用上。
    // 移动 / 另存 / 另存解析版则相反 —— 新落点就是用户下一步想看的东西，直接跟过去。
    onTrashed: clearSelection,
    onPurged: clearSelection,
    onMoved: goToFile,
    onRestored: goToFile,
    onKept: (kept) => openFile(kept),
    onDerived: (derived) => openFile(derived)
  })

  // ── 深链落地（design §9.5）────────────────────────────────────────────────
  const href = useRouterState({ select: (s) => s.location.href })
  const deepLinkId = parseLibraryFileParam(href)
  const consumed = useRef<number | null>(null)
  useEffect(() => {
    if (deepLinkId === null || consumed.current === deepLinkId) return
    consumed.current = deepLinkId
    let cancelled = false
    void (async () => {
      try {
        const file = await api.file(deepLinkId)
        if (cancelled) return
        if (file.status === 'missing') {
          toastInfo(t('library.deeplink.missingToast'))
          return
        }
        if (file.status === 'trashed') {
          // 废纸篓里的文件仍然可选中 —— 但要先把用户送到废纸篓，否则他看到的是一个
          // 「不在任何文件夹里」的预览面。
          revealPath(TRASH_SLUG)
          toastInfo(t('library.deeplink.trashedToast'))
        } else {
          revealPath(file.parent_path)
        }
        changeQuery('')
        setAttachmentRef(null)
        selectFile(deepLinkId)
      } catch {
        if (!cancelled) toastInfo(t('library.deeplink.missingToast'))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [api, changeQuery, deepLinkId, revealPath, selectFile, t])

  const newMarkdown = useCallback(
    (folderPath: string): void => {
      void (async () => {
        try {
          const untitled = t('library.folder.untitledName')
          const created = await createWithFreeName(
            (n) => (n === 1 ? `${untitled}.md` : `${untitled} ${n}.md`),
            async (filename) => {
              await settlePendingTrash(folderPath, filename)
              return api.createTextFile({ parent_path: folderPath, filename, content: '' })
            }
          )
          void invalidate.changed({ folders: [folderPath] })
          openFolder(folderPath)
          // 预览按文件重建，`initialMode` 只在那一刻读：要先落定，再选中文件。
          flushSync(() => setCreatedId(created.id))
          openFile(created)
        } catch (err) {
          toastLibraryFailure(t('library.toast.createFailed'), err, t)
        }
      })()
    },
    [api, invalidate, openFile, openFolder, t]
  )

  // 「导入文件…」：树的右键菜单和文件夹工具条共用一个文件选择框。
  const fileInputRef = useRef<HTMLInputElement>(null)
  const importTarget = useRef<string | null>(null)
  const importInto = useCallback((folderPath: string): void => {
    importTarget.current = folderPath
    fileInputRef.current?.click()
  }, [])

  // 「问 AI」按钮（design §9.4 「资料库页 dock」+ L16）：**不加 ConversationContextSource
  // 第五档**，走显式声明那条路 —— 唤出 dock 并预置一枚与用户自己 @ 出来逐字一样的库文件提及。
  // 投影行（邮件附件）没有库文件 id、做不成提及：预填一句写明附件名和附件编号的话。
  const openChatFor = useCallback(
    (file: LibraryFile): void => {
      const ref = libraryMentionRefOf(file)
      if (ref === null) {
        const prompt = buildAttachmentChatPrompt(file, (key, vars) => t(key, vars))
        if (prompt === null) openChatModal()
        else prefillChatPrompt(prompt)
        return
      }
      startLibraryChatWithPrompt(
        ref,
        buildLibraryChatPrompt(ref, (key, vars) => t(key, vars))
      )
    },
    [t]
  )

  const projection = isProjection({ path })
  const trash = path === TRASH_SLUG || path.startsWith(`${TRASH_SLUG}/`)
  const readonly =
    projection ||
    trash ||
    unknownMount ||
    (mount !== null && (mount.mode === 'ro' || mount.status !== 'ok'))
  const canCreateHere = !readonly && selectedPath !== null
  // 根（顶层和挂载根）的改名、移除在左树的菜单里；这里只管根下面的子文件夹。
  const subfolder = !readonly && path.includes('/')

  const onNewKey = useCallback(
    (event: KeyboardEvent): boolean => {
      if (!isLibraryContentKey(event)) return false
      event.preventDefault()
      newMarkdown(path)
      return true
    },
    [newMarkdown, path]
  )
  useKeymapShortcut('libraryNew', onNewKey, { enabled: canCreateHere })
  useRegisterPaletteCommands(
    'library-folder',
    [
      {
        id: 'new-markdown',
        label: t('library.tree.menu.newMarkdown'),
        keywords: ['new markdown', 'note', '新建', '笔记'],
        icon: FilePlus,
        shortcut: 'libraryNew',
        run: () => newMarkdown(path)
      },
      {
        id: 'import',
        label: t('library.tree.menu.importFile'),
        keywords: ['import', 'upload', '导入', '上传'],
        icon: Upload,
        run: () => importInto(path)
      },
      {
        id: 'new-folder',
        label: t('library.tree.menu.newFolder'),
        keywords: ['new folder', '新建文件夹'],
        icon: FolderPlus,
        enabled: canCreateHere,
        run: () => newFolderIn(path)
      },
      {
        id: 'rename-folder',
        label: t('library.tree.menu.renameFolder'),
        keywords: ['rename folder', '重命名文件夹'],
        icon: TextCursorInput,
        enabled: subfolder,
        run: () => folderActions.rename(path)
      },
      {
        id: 'trash-folder',
        label: t('library.tree.menu.trashFolder'),
        keywords: ['delete folder', 'trash', '删除文件夹', '废纸篓'],
        icon: Trash2,
        // 挂载区的删除只走系统废纸篓，同左树菜单。
        enabled: subfolder && !path.startsWith('@'),
        run: () => folderActions.trash(path)
      },
      {
        id: 'reveal-folder',
        label: t('library.tree.menu.revealInFinder'),
        keywords: ['finder', 'reveal', '访达'],
        icon: FolderOpen,
        enabled: !projection && !trash && offlineMount === null,
        requires: 'nativeFiles',
        run: () => void revealLibraryTarget({ kind: 'folder', path })
      },
      {
        id: 'toggle-view',
        label: t(view === 'grid' ? 'library.folder.switchToList' : 'library.folder.switchToGrid'),
        keywords: ['grid', 'list', 'view', '网格', '列表', '视图'],
        icon: view === 'grid' ? List : LayoutGrid,
        enabled: !trash && !previewing && !searching,
        run: () => setView(view === 'grid' ? 'list' : 'grid')
      }
    ],
    {
      title: t('palette.context.libraryFolder', { name: currentFolderLabel }),
      level: 'page',
      enabled: selectedPath !== null && !mountGone
    }
  )

  return (
    <PageFrame
      labelKey="nav.domain.library"
      mainClassName="flex-1 min-w-0 overflow-hidden"
      rightDock={<AssistantChatDock />}
    >
      <div ref={rootRef} className={WORKSPACE_GRID_CLASS}>
        <div
          className="nav-second-col flex-col border-r border-ink-border"
          data-nav-second
          // 🔴 折叠态靠这个属性拿到 `.nav-second-col[data-collapsed='true']{visibility:hidden}`：
          // 只把宽收成 0 的话内容仍可被键盘聚焦（Tab 能跳进一棵看不见的树）。
          data-collapsed={!stacked && listCollapsed ? 'true' : 'false'}
          style={stacked ? { width: '100%' } : undefined}
        >
          <div
            // 内层按记忆宽定宽：220ms 过渡期间树不跟着重排。
            className="nav-second-col-inner min-h-0 flex-1 flex-col"
            style={{ width: stacked ? '100%' : listWidth }}
          >
            <LibraryTreePanel
              selectedPath={selectedPath}
              expanded={expanded}
              searchQuery={query}
              onSearchChange={changeQuery}
              searchInputRef={searchInputRef}
              onEnterSearchResults={enterResults}
              onSelectFolder={openFolder}
              onExpandedChange={(next) => {
                for (const p of next) if (!expanded.has(p)) setExpanded(p, true)
                for (const p of expanded) if (!next.includes(p)) setExpanded(p, false)
              }}
              onNewMarkdown={newMarkdown}
              onImport={importInto}
              onReveal={(folderPath) =>
                void revealLibraryTarget({ kind: 'folder', path: folderPath })
              }
              onOpenDraft={(id) =>
                void api
                  .file(id)
                  .then(goToFile, (err: unknown) =>
                    toastLibraryFailure(t('library.preview.loadFailed'), err, t)
                  )
              }
              folderActions={folderActions}
            />
          </div>
        </div>
        <div
          ref={contentRef}
          tabIndex={-1}
          {...{ [LIBRARY_CONTENT_ATTR]: '' }}
          className="flex h-full min-h-0 flex-col overflow-hidden outline-none"
        >
          {/* 全库搜索的输入口在左树头部（dogfood 0903 第 3 件：页头那条通栏太重）；内容区只按
              关键词切面 —— 有关键词时结果面**顶掉**文件夹 / 预览，清空即回到原来看的东西。
              它与文件夹工具条上那个窄的「在当前文件夹中过滤」仍是两件事，刻意不合成一个框。

              被盖住的文件夹和结果面只是 hidden、不卸载：过滤词、滚动位置和已加载的分页都还在。
              hidden 的那层不能带 flex 之类的 display 类，否则盖不住。 */}
          {searching ? (
            <div hidden={previewing} className="min-h-0 flex-1">
              <LibrarySearchResults query={effectiveQuery} onSelectFile={openHit} />
            </div>
          ) : null}
          {previewing ? (
            <div className="min-h-0 flex-1">
              <FilePreview
                // 换文件 = 换实例：编辑还是阅读、历史抽屉开没开，都是「这一个文件」的局部状态。
                // 没保存的草稿按文件 id 存在 `state/library-drafts`，不随实例消失。
                key={previewKey}
                fileRef={fileRef}
                actions={actions}
                initialMode={'id' in fileRef && fileRef.id === createdId ? 'edit' : 'read'}
                onBack={clearSelection}
                backLabel={currentFolderLabel}
                searchQuery={fromSearch ? query.trim() : undefined}
                onSelectFile={selectRef}
                onChat={openChatFor}
              />
            </div>
          ) : null}
          {mountGone ? (
            searching ? null : (
              <EmptyState
                fill
                icon={<FolderTree size={20} strokeWidth={1.8} aria-hidden />}
                title={t('library.empty.mountRemovedTitle')}
                hint={t('library.empty.mountRemovedHint')}
              />
            )
          ) : offlineMount !== null ? (
            searching || previewing ? null : (
              <EmptyState
                fill
                icon={<TriangleAlert size={20} strokeWidth={1.8} aria-hidden />}
                title={t('library.empty.mountOfflineTitle')}
                hint={t('library.empty.mountOfflineHint')}
                action={
                  <Button size="sm" variant="secondary" onClick={removeOfflineMount}>
                    {t('library.tree.menu.unmount')}
                  </Button>
                }
              />
            )
          ) : selectedPath !== null ? (
            <div hidden={searching || previewing} className="min-h-0 flex-1">
              <FolderView
                path={path}
                readonly={readonly}
                trash={trash}
                actions={actions}
                onOpenFile={openFile}
                onOpenFolder={openFolder}
                onDropFiles={(files) => void upload(path, files)}
                onNewMarkdown={(folder = path) => newMarkdown(folder)}
                onNewFolder={() => newFolderIn(path)}
                folderActions={folderActions}
                onImport={() => importInto(path)}
                onSearchLibrary={(q) => {
                  changeQuery(q)
                  focusSearch()
                }}
              />
            </div>
          ) : searching || previewing ? null : (
            <EmptyState
              icon={<FolderTree size={20} strokeWidth={1.8} aria-hidden />}
              title={t('library.empty.pickFolderTitle')}
            />
          )}
        </div>
      </div>
      {folderActions.dialog}
      {addMount.dialog}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        data-testid="library-import-input"
        onChange={(event) => {
          const folder = importTarget.current
          const files = Array.from(event.target.files ?? [])
          event.target.value = ''
          importTarget.current = null
          if (folder === null || files.length === 0) return
          openFolder(folder)
          void upload(folder, files)
        }}
      />
      {actions.dialogs}
    </PageFrame>
  )
}
