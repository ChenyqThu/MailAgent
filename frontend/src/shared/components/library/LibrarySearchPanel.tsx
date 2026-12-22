// 资料库页内的全库搜索（design §9.1；mockup B3 / E1）：页头一个宽输入框 + 结果面。
//
// 与文件夹工具条上那个窄的「在当前文件夹中过滤」是**两件事，刻意不合成一个框**：
// 过滤是当前这一个文件夹的行筛选（服务端 `q`，不跨文件夹、无相关度）；这里是走
// `GET /library/search` 的全库检索（FTS 双表 + 语义腿 RRF 混合），结果带路径 / snippet / lane。
//
// 三条服务端语义决定了这一面的形态，改之前先读它们：
//   ① 🔴 **中文 1 字 = 出提示、不出结果**：`warnings` 带 `cjk_too_short:<字>` 且零命中。
//      渲染成「没有匹配的文件」就是把「这次根本没查」说成「查了没有」——只有 warnings 为空
//      的零命中才是真的没有。
//   ② 🔴 snippet 的命中标记是**字面 `[` / `]`**（`src/library/repository.py::search` 的
//      `snippet(…, '[', ']', …)`），不是 `<mark>` ⇒ 走 `parseLibrarySnippet` 切段、按 React
//      节点渲染，**正文一个字符都不进 innerHTML**（与 ⌘K 那条 lane 同一份切法）。
//   ③ 语义腿在不在**不进 `warnings`**（服务端有意为之：能力缺席是常态，塞进去 UI 只能整条
//      忽略）⇒「当前只按关键词匹配」这句必须由这里按 `semantic.available` 自己渲。
//
// 文案与 placeholder **不许暗示有字段语法**：资料库检索是纯关键词，抄邮件的 `from:` 说明会
// 让模型 / 用户往里塞字段，被当字面文本召回归零且没有任何 warning。

import {
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactElement,
  type RefObject
} from 'react'
import { useTranslation } from 'react-i18next'
import { useRouter } from '@tanstack/react-router'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { RotateCcw, Search, X } from 'lucide-react'

import type { LibrarySearchHit } from '@shared/api/types/library'
import { parseLibrarySnippet } from '@shared/components/command/paletteLibrary'
import { ListCoverage } from '@shared/components/feedback/ListCoverage'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popmenu } from '@shared/components/ui/Popmenu'
import { formatFileSize } from '@shared/format'
import { useQueryView } from '@shared/hooks/useQueryView'
import { cn } from '@shared/lib/cn'
import { qk } from '@shared/lib/queryKeys'
import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'
import { scrollToAnchorWhenReady } from '@shared/components/settings/aiTabAnchors'

import { useCursorMenu } from './cursorMenu'
import {
  canOpenInTab,
  displayName,
  displayPath,
  fileTimeLabel,
  isProjection,
  libraryErrorText,
  libraryIconTone,
  refKey,
  refOf
} from './fileMeta'
import { SEARCH_PAGE_LIMIT, useLibraryApi, useWithoutPendingTrash } from './hooks'
import { LibrarySearchWarnings } from './LibrarySearchWarnings'
import { DraftPill, Notice, Pill } from './parts'
import { useProgressiveLibrarySearch } from './useProgressiveLibrarySearch'

const SEMANTIC_NOTE_HIDDEN_KEY = 'mailagent.library.semanticNoteHidden.v1'

/** 「没开语义检索」那句说明每次搜索都会出现；用户点过「不再提示」就记下来，跨重启有效。 */
function useSemanticNoteHidden(): [boolean, () => void] {
  const [hidden, setHidden] = useState(() => {
    try {
      return window.localStorage.getItem(SEMANTIC_NOTE_HIDDEN_KEY) === '1'
    } catch {
      return false
    }
  })
  const hide = (): void => {
    setHidden(true)
    try {
      window.localStorage.setItem(SEMANTIC_NOTE_HIDDEN_KEY, '1')
    } catch {
      // 存储不可用：这次会话里收起就好。
    }
  }
  return [hidden, hide]
}

/** 服务端单次最多给 100 条；「显示更多」每次多要一页，到顶为止。 */
const SEARCH_MAX_LIMIT = 100
/** 邮件附件小节先露出几条，其余点开再看：附件放在最上面，不能把库内文件整页挤下去。 */
const ATTACHMENT_PEEK = 3

/** 全库搜索的输入框。dogfood 0903 第 3 件后它住在**左树头部**（`LibraryTreePanel`），不再是
 *  内容区顶上那条通栏 —— 所以这里只画那一枚 pill，外框（padding / 分隔线）归头部管。
 *
 *  形状逐属性抄通讯录清单列头部第二行（`ContactListPane` 的搜索 label）：h-7 / gap-[7px] /
 *  px-2.5 / Search 13 / 清除钮 `hover:bg-ink-fg/[0.08]` + X 11。唯一一处有意不同是
 *  `focus-within:border-coral/60`：通讯录那枚没有焦点态，而这枚原来有，跟着抄等于把已有的
 *  焦点提示删掉。 */
export function LibrarySearchBar({
  value,
  onChange,
  inputRef,
  showShortcut = false,
  onEnterResults
}: {
  value: string
  onChange(next: string): void
  inputRef?: RefObject<HTMLInputElement | null>
  /** 悬停提示里写聚焦这个框的「/」。文件选择器里这个键不起作用，不传。 */
  showShortcut?: boolean
  /** 按 ↓：把焦点移到第一条结果上。 */
  onEnterResults?(): void
}): ReactElement {
  const { t } = useTranslation()
  const composingRef = useRef(false)
  const [composing, setComposing] = useState(false)
  const [draft, setDraft] = useState(value)
  const displayed = composing ? draft : value

  function clear(): void {
    composingRef.current = false
    setComposing(false)
    setDraft('')
    onChange('')
  }

  return (
    <label className="flex h-7 min-w-0 flex-1 items-center gap-[7px] rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-2.5 focus-within:border-coral/60">
      <Search size={13} aria-hidden className="shrink-0 text-ink-fg-3" />
      <HoverTip
        asChild
        text={t('library.search.placeholder')}
        shortcut={showShortcut ? 'librarySearch' : undefined}
      >
        <input
          ref={inputRef}
          value={displayed}
          onChange={(e) => {
            const next = e.target.value
            setDraft(next)
            if (!composingRef.current) onChange(next)
          }}
          onCompositionStart={(e) => {
            composingRef.current = true
            setComposing(true)
            setDraft(e.currentTarget.value)
          }}
          onCompositionEnd={(e) => {
            composingRef.current = false
            setComposing(false)
            const next = e.currentTarget.value
            setDraft(next)
            onChange(next)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') {
              e.preventDefault()
              if (displayed !== '') clear()
              e.currentTarget.blur()
            } else if (e.key === 'ArrowDown' && onEnterResults) {
              e.preventDefault()
              onEnterResults()
            }
          }}
          data-testid="library-search-input"
          placeholder={t('library.search.placeholder')}
          aria-label={t('library.folder.searchLibraryPlaceholder')}
          className="min-w-0 flex-1 bg-transparent text-body text-ink-fg outline-none placeholder:text-ink-fg-3"
        />
      </HoverTip>
      {displayed !== '' ? (
        <button
          type="button"
          data-testid="library-search-clear"
          aria-label={t('library.search.clear')}
          onClick={clear}
          className="grid size-5 shrink-0 place-items-center rounded-[var(--r-ctl)] text-ink-fg-3 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.08] hover:text-ink-fg-1"
        >
          <X size={11} aria-hidden />
        </button>
      ) : null}
    </label>
  )
}

function HitRow({
  hit,
  onSelect,
  onOpenInNewTab,
  onContextMenu
}: {
  hit: LibrarySearchHit
  onSelect(): void
  onOpenInNewTab(): void
  onContextMenu(event: MouseEvent<HTMLElement>): void
}): ReactElement {
  const { t } = useTranslation()
  const tone = libraryIconTone(hit)
  const Icon = tone.Icon
  // 切段一次，渲染时只映射节点 —— 正文不进 innerHTML（见文件头 ②）。
  const segments = useMemo(() => parseLibrarySnippet(hit.snippet), [hit.snippet])
  const ref = refOf(hit)
  const attachment = isProjection(hit)
  return (
    <button
      type="button"
      data-testid="library-search-row"
      data-file-key={ref === null ? undefined : refKey(ref)}
      onClick={(e) => (e.metaKey || e.ctrlKey ? onOpenInNewTab() : onSelect())}
      onAuxClick={(e) => {
        if (e.button === 1) onOpenInNewTab()
      }}
      onContextMenu={onContextMenu}
      className="flex w-full items-start gap-2.5 border-b border-ink-border-soft px-4 py-2 text-left transition-colors duration-fast hover:bg-ink-3/60"
    >
      <span className={cn('mt-0.5 grid size-5 shrink-0 place-items-center rounded', tone.bg)}>
        <Icon size={12} strokeWidth={2} className={tone.text} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="min-w-0 truncate text-aux text-ink-fg">{displayName(hit)}</span>
          <DraftPill fileId={hit.id} />
          {attachment ? <Pill tone="ink">{t('library.search.fromMailAttachment')}</Pill> : null}
          {/* 只在正文里找不到这个词时说明为什么它也在结果里；关键词命中不挂标记。 */}
          {hit.lane === 'vec' ? (
            <span className="text-aux text-ink-fg-3">{t('library.search.matchVec')}</span>
          ) : null}
          <span className="ml-auto shrink-0 font-mono text-micro tabular-nums text-ink-fg-3">
            {fileTimeLabel(hit)}
            {hit.size_bytes != null ? ` · ${formatFileSize(hit.size_bytes)}` : ''}
          </span>
        </span>
        <span className="mt-0.5 block truncate text-micro text-ink-fg-3">
          {attachment && hit.source_label ? hit.source_label : displayPath(hit.path, t)}
        </span>
        {segments.length > 0 ? (
          <span
            data-testid="library-search-snippet"
            className="mt-0.5 block line-clamp-2 text-meta leading-5 text-ink-fg-2"
          >
            {segments.map((segment, index) =>
              segment.hit ? (
                <mark key={index} className="rounded-[2px] bg-coral/25 px-0.5 text-ink-fg">
                  {segment.text}
                </mark>
              ) : (
                <span key={index}>{segment.text}</span>
              )
            )}
          </span>
        ) : null}
      </span>
    </button>
  )
}

/** 结果行之间用 ↑ / ↓ 移动（从搜索框按 ↓ 进来之后接着走）。 */
function moveRowFocus(event: KeyboardEvent<HTMLDivElement>): void {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  if (step === 0) return
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>('[data-testid="library-search-row"]')
  )
  const index = rows.findIndex((row) => row === document.activeElement)
  if (index < 0) return
  event.preventDefault()
  rows[index + step]?.focus()
}

export function LibrarySearchResults({
  query,
  onSelectFile,
  onOpenInNewTab
}: {
  query: string
  /** 库内文件带 id；邮件附件 `id` 为 null、带 `attachment_id`，调用方按 `refOf` 去打开。 */
  onSelectFile(hit: LibrarySearchHit): void
  /** ⌘ 点击、中键点击、右键菜单。 */
  onOpenInNewTab(hit: LibrarySearchHit): void
}): ReactElement {
  const { t } = useTranslation()
  const menu = useCursorMenu<LibrarySearchHit>()
  const metaCls = useCjkMonoSwap('text-meta')
  const router = useRouter({ warn: false })
  const api = useLibraryApi()
  const [semanticNoteHidden, hideSemanticNote] = useSemanticNoteHidden()
  const trimmed = query.trim()
  // 「显示更多」加大的条数只对当时那个词有效，换了词回到一页。
  const [more, setMore] = useState({ query: '', limit: SEARCH_PAGE_LIMIT })
  const limit = more.query === trimmed ? more.limit : SEARCH_PAGE_LIMIT
  // 展开的附件小节同样只对当时那个词有效。
  const [attachmentsOpenFor, setAttachmentsOpenFor] = useState<string | null>(null)
  const attachmentsOpen = attachmentsOpenFor === trimmed
  const search = useProgressiveLibrarySearch({
    api,
    query,
    limit,
    includeAttachments: true,
    queryKeyPrefix: qk.library.search()
  })
  const view = useQueryView(search)

  const addressable = useWithoutPendingTrash(
    useMemo(() => (search.data?.hits ?? []).filter((hit) => refOf(hit) !== null), [search.data])
  )
  const attachments = addressable.filter(isProjection)
  const files = addressable.filter((hit) => !isProjection(hit))
  const shownAttachments = attachmentsOpen ? attachments : attachments.slice(0, ATTACHMENT_PEEK)

  if (trimmed !== '' && search.isError && search.data === undefined) {
    return (
      <QueryErrorState
        title={t('library.search.failed')}
        hint={libraryErrorText(search.error, t)}
        onRetry={() => void search.refetch()}
        error={search.error}
        className="py-16"
      />
    )
  }
  if (trimmed === '' || search.data === undefined) {
    return <Skeleton rows={5} className="px-4 py-3" width="2/3" />
  }

  const { warnings, semantic } = search.data
  const hasMore = search.data.has_more === true
  const openSemanticSettings =
    router === undefined
      ? null
      : (): void => {
          void router.navigate({
            to: '/settings',
            search: { tab: 'realtime', anchor: SETTINGS_ANCHORS.librarySemantic }
          })
          scrollToAnchorWhenReady(SETTINGS_ANCHORS.librarySemantic)
        }
  const showSemanticNote = semantic?.available === false && !semanticNoteHidden
  const menuHit = menu.payload
  const row = (hit: LibrarySearchHit): ReactElement => (
    <HitRow
      key={hit.id ?? `a:${hit.attachment_id}`}
      hit={hit}
      onSelect={() => onSelectFile(hit)}
      onOpenInNewTab={() => onOpenInNewTab(hit)}
      onContextMenu={(event) => menu.openAt(event, hit)}
    />
  )
  return (
    <div className="h-full min-h-0 overflow-y-auto scrollbar-thin" onKeyDown={moveRowFocus}>
      {/* 这一行始终占位，只换文字：语义结果开始和结束时，下面的列表都不会上下移动。 */}
      <div
        role="status"
        data-testid={search.isEnhancing ? 'library-search-enhancing' : undefined}
        className={cn(
          'flex min-h-[29px] flex-wrap items-center gap-x-1.5 border-b border-ink-border-soft px-4 py-1.5 text-ink-fg-2',
          metaCls
        )}
      >
        {search.isEnhancing ? (
          t('library.search.enhancingSemantic')
        ) : (
          <>
            {addressable.length > 0 ? (
              <span>
                {t(hasMore ? 'library.search.resultCountPartial' : 'library.search.resultCount', {
                  n: addressable.length
                })}
              </span>
            ) : null}
            {/* 语义检索没开：附在数量后面说一句，不顶掉数量；给去设置里开的入口。 */}
            {showSemanticNote ? (
              <>
                {addressable.length > 0 ? <span aria-hidden>·</span> : null}
                <span className="text-ink-fg-3">{t('library.search.noSemantic')}</span>
              </>
            ) : null}
            {showSemanticNote && openSemanticSettings ? (
              <button
                type="button"
                className="text-ink-fg-1 underline underline-offset-2 hover:text-ink-fg"
                onClick={openSemanticSettings}
              >
                {t('library.search.enableSemantic')}
              </button>
            ) : null}
            {showSemanticNote ? (
              <button
                type="button"
                className="text-ink-fg-3 hover:text-ink-fg-1"
                onClick={hideSemanticNote}
              >
                {t('library.search.hideSemanticNote')}
              </button>
            ) : null}
          </>
        )}
      </div>
      {search.isError ? (
        <div className="px-4 py-2">
          <Notice tone="fail">
            <span className="flex flex-wrap items-center justify-between gap-2">
              {t('library.search.failed')}
              <Button size="sm" variant="secondary" onClick={() => void search.refetch()}>
                <RotateCcw size={13} aria-hidden />
                {t('common.reload')}
              </Button>
            </span>
          </Notice>
        </div>
      ) : null}
      <LibrarySearchWarnings warnings={warnings} className="px-4 py-2" />
      <div
        data-testid="library-search-list"
        aria-busy={search.isPlaceholderData}
        className={cn('transition-opacity duration-fast', search.isPlaceholderData && 'opacity-60')}
      >
        {/* 邮件附件单独一节放在最上面：和库内文件不按同一把尺子排序，混在后面会沉底。 */}
        {attachments.length > 0 ? (
          <section aria-label={t('library.search.attachmentsSection')}>
            <div className="border-b border-ink-border-soft bg-ink-2/60 px-4 py-1 text-aux text-ink-fg-2">
              {t('library.search.attachmentsSection')}
            </div>
            {shownAttachments.map(row)}
            {attachments.length > shownAttachments.length ? (
              <button
                type="button"
                className="w-full border-b border-ink-border-soft px-4 py-1.5 text-left text-aux text-ink-fg-2 hover:bg-ink-3/60"
                onClick={() => setAttachmentsOpenFor(trimmed)}
              >
                {t('library.search.moreAttachments', {
                  n: attachments.length - shownAttachments.length
                })}
              </button>
            ) : null}
          </section>
        ) : null}
        {attachments.length > 0 && files.length > 0 ? (
          <div className="border-b border-ink-border-soft bg-ink-2/60 px-4 py-1 text-aux text-ink-fg-2">
            {t('library.search.filesSection')}
          </div>
        ) : null}
        {files.map(row)}
      </div>
      {hasMore ? (
        <ListCoverage
          view={view}
          shown={addressable.length}
          hasMore
          unitLabel={(n) => t('library.search.fileCount', { n })}
          onMore={
            limit < SEARCH_MAX_LIMIT
              ? () =>
                  setMore({
                    query: trimmed,
                    limit: Math.min(limit + SEARCH_PAGE_LIMIT, SEARCH_MAX_LIMIT)
                  })
              : undefined
          }
          loadingMore={search.isPlaceholderData}
          className="px-4 py-2"
        />
      ) : null}
      {addressable.length === 0 && warnings.length === 0 ? (
        <div
          data-testid="library-search-empty"
          className="grid place-items-center gap-1 px-6 py-16 text-center"
        >
          <div className="text-aux text-ink-fg-1">{t('library.search.empty')}</div>
          <div className="text-aux text-ink-fg-3">
            {t('library.search.emptyHintWithAttachments')}
          </div>
        </div>
      ) : null}
      <span {...menu.anchorProps} />
      {menuHit !== null ? (
        <Popmenu
          open
          onClose={menu.close}
          ariaLabel={t('library.folder.fileMenuAria', { name: displayName(menuHit) })}
          title={displayName(menuHit)}
          portal
          align="start"
          width={252}
          triggerRef={menu.anchorRef}
          items={[
            {
              kind: 'action',
              id: 'open',
              label: t('library.folder.menuOpen'),
              onSelect: () => onSelectFile(menuHit)
            },
            ...(canOpenInTab(menuHit)
              ? [
                  {
                    kind: 'action' as const,
                    id: 'new-tab',
                    label: t('tabs.openInNewTab'),
                    onSelect: () => onOpenInNewTab(menuHit)
                  }
                ]
              : [])
          ]}
        />
      ) : null}
    </div>
  )
}
