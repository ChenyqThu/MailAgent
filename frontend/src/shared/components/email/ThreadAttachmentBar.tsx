// Thread-wide attachment preview strip, mounted above the body in EmailDetail.
//
// The detail pane only shows ONE message (the thread is folded in the list, not
// stacked here — see EmailDetail's "ThreadBundle 撤出" note), so attachments
// scattered across older replies are otherwise invisible until you click each
// message. This strip aggregates the non-inline attachments the open message
// could actually have known about into one horizontally-scrollable row:
//
//   - scope = the active message + every thread member dated at or before it.
//     A later reply was not part of this message's context, so its attachments
//     must NOT show up here (reading the 4/22 mail never surfaces the 5/21
//     file). See `priorSiblingIds` for the rule + its unknown-date edges;
//   - cards run newest message first (left) → oldest last (right);
//   - the active message's attachments come from props (already in hand);
//   - each in-scope sibling is fetched lazily via `attachment.list(id)`
//     (metadata only, no body) and rendered incrementally as each resolves —
//     a long thread doesn't block the strip on its slowest member;
//   - image originals ≤ THUMBNAIL_MAX_BYTES show a real thumbnail (the first
//     THUMBNAIL_RENDER_LIMIT of them, to bound the readDataUrl fan-out); larger
//     images / the rest / non-images show a type icon and read on preview-click;
//   - each card labels its source (sender · relative time) and offers persistent
//     preview (lightbox) / open / download plus a "More" menu. Clicking any card
//     opens the file itself; cards from an earlier message offer 「跳到这封邮件」
//     in their "More" menu.
//
// This is the only place the open message's attachments appear, so the strip
// starts expanded when it has any.

import { useCallback, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { type QueryClient, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  CornerDownRight,
  Download,
  ExternalLink,
  Eye,
  FileDown,
  FolderOpen,
  LibraryBig,
  Mail,
  Paperclip
} from 'lucide-react'

import { cn } from '@shared/lib/cn'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import type { PopmenuItem } from '@shared/components/ui/Popmenu'
import { useLibraryFileActions } from '@shared/components/library/useLibraryFileActions'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { isAttachmentOpenBlocked } from '@shared/lib/attachmentOpenPolicy'
import { caps } from '@shared/lib/caps'
import { toastFailure } from '@shared/lib/toastFailure'
import { formatFileSize, formatRelativeTime } from '@shared/format'
import { parseSender } from '@shared/lib/mail_parse'
import { useMailApi } from '@shared/hooks/useMailApi'
import { desktopMacEnabled } from '@shared/navigation/useNavGates'
import { qk } from '@shared/lib/queryKeys'
import { useActiveEmail } from '@shared/state/active-email'
import { toastError, toastSuccess, useToastStore } from '@shared/state/toast'
import type { EmailDetail } from '@shared/api/types'

import { ImageLightbox } from './EmailBodyFrame'
import {
  attachmentTypeLabel,
  canPreviewImage,
  isImageAttachment,
  pickIconTone,
  readDataUrlOrThrow,
  THUMBNAIL_MAX_BYTES,
  THUMBNAIL_RENDER_LIMIT
} from './attachmentPreview'

type Attachment = NonNullable<EmailDetail['attachments']>[number]

interface Props {
  threadId: string | null
  activeInternalId: number
  activeSenderName: string | null
  activeSender: string
  activeDate: string | null
  activeAttachments: ReadonlyArray<Attachment>
}

interface CardItem {
  att: Attachment
  sourceId: number
}

// A user-facing attachment: non-inline, and not a docx→PDF / xlsx→CSV derived
// row (those are offered from the original's "More" menu).
function isVisibleAttachment(a: Attachment): boolean {
  return !a.is_inline && (a.derived_from === null || a.derived_from === undefined)
}

function senderLabel(name: string | null, sender: string): string {
  const trimmed = (name ?? '').trim()
  if (trimmed) return trimmed
  const parsed = parseSender(sender)
  return parsed.name || parsed.email || sender
}

// `date_received` is ISO 8601 (tz-aware preferred) or bare "YYYY-MM-DD HH:MM:SS".
// Parse to epoch ms so mixed shapes order correctly — a raw string compare would
// mis-rank a tz-suffixed stamp against a bare one. Unparseable → null.
function toTime(iso: string | null): number | null {
  if (iso == null || iso === '') return null
  const t = Date.parse(iso)
  return Number.isNaN(t) ? null : t
}

// THE scope rule — the render path and "Download all" both call this, because if
// they disagreed the strip would download files it never showed (an H1-class
// "what you see ≠ what you get" bug).
//
// Scope = active message + every sibling dated at or before it; equal timestamps
// count as "current and past" (<=). Edges:
//   - active date unknown → we can't order the thread at all, so keep every
//     sibling (prior behaviour) rather than blanking the strip;
//   - sibling date unknown → it can't be placed on the timeline, so exclude it
//     rather than risk surfacing a future reply's attachment.
function priorSiblingIds(
  members: ReadonlyArray<{ internal_id: number; date_received?: string | null }>,
  activeInternalId: number,
  activeDate: string | null
): number[] {
  const activeTime = toTime(activeDate)
  const out: number[] = []
  for (const m of members) {
    if (m.internal_id === activeInternalId) continue
    if (activeTime === null) {
      out.push(m.internal_id)
      continue
    }
    const t = toTime(m.date_received ?? null)
    if (t === null || t > activeTime) continue
    out.push(m.internal_id)
  }
  return out
}

// 邮件列表缓存里这条线程的成员行（列表行带 attach_count）。线程列表和各封的附件列表读回来之前，
// 只能靠它判断较早的回复有没有附件，决定要不要先占位。
function cachedThreadMembers(
  client: QueryClient,
  threadId: string | null
): Array<{ internal_id: number; date_received: string | null; attach_count: number }> {
  if (threadId == null || threadId === '') return []
  const byId = new Map<
    number,
    { internal_id: number; date_received: string | null; attach_count: number }
  >()
  for (const [, data] of client.getQueriesData<unknown>({ queryKey: qk.emails.all() })) {
    if (!Array.isArray(data)) continue
    for (const row of data as Array<Record<string, unknown>>) {
      const id = row?.internal_id
      if (typeof id !== 'number' || row.thread_id !== threadId || byId.has(id)) continue
      if (typeof row.attach_count !== 'number') continue
      byId.set(id, {
        internal_id: id,
        date_received: typeof row.date_received === 'string' ? row.date_received : null,
        attach_count: row.attach_count
      })
    }
  }
  return [...byId.values()]
}

export function ThreadAttachmentBar({
  threadId,
  activeInternalId,
  activeSenderName,
  activeSender,
  activeDate,
  activeAttachments
}: Props): React.ReactElement | null {
  const { t } = useTranslation()
  const metaCls = useCjkMonoSwap('text-meta')
  const mailApi = useMailApi()
  const queryClient = useQueryClient()
  const setActive = useActiveEmail((s) => s.setActive)
  const bodyId = useId()
  const [previewSrc, setPreviewSrc] = useState<string | null>(null)
  const [thumbFailed, setThumbFailed] = useState<ReadonlySet<number>>(() => new Set())
  // Expanded when the open message has attachments of its own. With only older
  // replies' files the strip is a discoverability affordance, so it (and its
  // thumbnail reads) stays out of the way until asked for. Reset when the user
  // moves to another message (render-phase reset per React docs — no effect, no
  // cascading-render lint).
  const hasOwn = activeAttachments.some(isVisibleAttachment)
  const [expanded, setExpanded] = useState(hasOwn)
  const [expandedFor, setExpandedFor] = useState(activeInternalId)
  if (activeInternalId !== expandedFor) {
    setExpandedFor(activeInternalId)
    setExpanded(hasOwn)
  }
  const titleClass = useCjkMonoSwap('text-meta font-mono uppercase')
  const libraryActions = useLibraryFileActions()
  // 网页版拿不到本机文件，只有预览和下载。
  const canOpen = caps.nativeFiles

  // Thread members. `EmailMeta` carries no attachment info (research §2), so the
  // list only tells us WHICH siblings to probe, plus their sender/date for the
  // source label.
  const threadEnabled = threadId != null && threadId !== ''
  const threadQ = useQuery({
    queryKey: qk.email.thread(threadId),
    queryFn: () => mailApi.email.listByThread(threadId),
    enabled: threadEnabled,
    staleTime: 60_000
  })

  const members = useMemo(() => threadQ.data ?? [], [threadQ.data])
  const earlierHasAttachments = useMemo(() => {
    const withAttachments = cachedThreadMembers(queryClient, threadId).filter(
      (m) => m.attach_count > 0
    )
    return priorSiblingIds(withAttachments, activeInternalId, activeDate).length > 0
  }, [queryClient, threadId, activeInternalId, activeDate])
  // Filtering to in-scope siblings HERE (not at render) means a future reply's
  // attachment list is never even fetched — fewer requests, and the M3 thumbnail
  // fan-out narrows naturally.
  const siblingIds = useMemo(
    () => priorSiblingIds(members, activeInternalId, activeDate),
    [members, activeInternalId, activeDate]
  )

  // internal_id → source label + date + parsed time (drives card ordering),
  // covering the active message and every sibling. Active is set LAST so its
  // props (from the authoritative detail record) win over the thread-list row.
  const sourceById = useMemo(() => {
    const map = new Map<number, { label: string; date: string | null; time: number | null }>()
    for (const m of members) {
      map.set(m.internal_id, {
        label: senderLabel(m.sender_name ?? null, m.sender),
        date: m.date_received ?? null,
        time: toTime(m.date_received ?? null)
      })
    }
    map.set(activeInternalId, {
      label: senderLabel(activeSenderName, activeSender),
      date: activeDate,
      time: toTime(activeDate)
    })
    return map
  }, [members, activeInternalId, activeSenderName, activeSender, activeDate])

  // One lazy attachment.list per sibling. `useQueries` over a growing array is
  // fine — each entry resolves independently, giving us the incremental render.
  const siblingAttQueries = useQueries({
    queries: siblingIds.map((id) => ({
      queryKey: qk.attachment.list(id),
      queryFn: () => mailApi.attachment.list(id),
      staleTime: 60_000
    }))
  })

  // Everything settled? (thread list + every sibling list resolved or errored).
  // Gates "Download all" so it never treats a mid-load snapshot as the full set.
  const fullyLoaded =
    (!threadEnabled || threadQ.isSuccess || threadQ.isError) &&
    siblingAttQueries.every((q) => !q.isPending)

  // Active message's attachments (in hand) + each in-scope sibling as its list
  // resolves — siblings still loading are simply skipped this render.
  const cards = useMemo(() => {
    const out: CardItem[] = []
    for (const a of activeAttachments) {
      if (isVisibleAttachment(a)) out.push({ att: a, sourceId: activeInternalId })
    }
    siblingIds.forEach((id, i) => {
      const q = siblingAttQueries[i]
      if (!q || !q.isSuccess || q.data == null) return
      for (const a of q.data) {
        if (isVisibleAttachment(a)) out.push({ att: a, sourceId: id })
      }
    })
    // Newest message first (left) → oldest last (right). Ties broken by newer
    // internal_id; within one message, attachment id ascending so a message's
    // own files keep a stable order as other members stream in.
    return out.sort((x, y) => {
      if (x.sourceId === y.sourceId) return x.att.id - y.att.id
      // Undated sources sort last — only reachable via the activeDate-null
      // fallback, where the thread can't be ordered at all.
      const tx = sourceById.get(x.sourceId)?.time ?? -Infinity
      const ty = sourceById.get(y.sourceId)?.time ?? -Infinity
      if (tx !== ty) return ty - tx
      return y.sourceId - x.sourceId
    })
  }, [activeAttachments, activeInternalId, siblingIds, siblingAttQueries, sourceById])

  const derivedByParent = useMemo(() => {
    const map = new Map<number, Attachment[]>()
    for (const list of [activeAttachments, ...siblingAttQueries.map((q) => q.data ?? [])]) {
      for (const a of list) {
        if (typeof a.derived_from !== 'number') continue
        map.set(a.derived_from, [...(map.get(a.derived_from) ?? []), a])
      }
    }
    return map
  }, [activeAttachments, siblingAttQueries])

  // Thumbnails for the first N image originals under the cap (M3 — bound the
  // readDataUrl fan-out). The rest keep the type icon; preview still reads on
  // demand. `readDataUrlOrThrow` makes a null read a retryable error, not a
  // stuck success (M5); a decode failure falls the card back to its icon (M4).
  const thumbTargets = useMemo(
    () =>
      // Collapsed → read nothing. Default-collapsed has to save the IPC, not
      // just the pixels, or the M3 fan-out work is half wasted. (`attachment.list`
      // still runs — the collapsed row shows the count.)
      expanded
        ? cards
            .filter(
              (c) =>
                isImageAttachment(c.att) && (c.att.size_bytes ?? Infinity) <= THUMBNAIL_MAX_BYTES
            )
            .slice(0, THUMBNAIL_RENDER_LIMIT)
        : [],
    [cards, expanded]
  )
  const thumbQueries = useQueries({
    queries: thumbTargets.map((c) => ({
      queryKey: qk.attachment.dataUrl(c.att.id),
      queryFn: () => readDataUrlOrThrow((i) => mailApi.attachment.readDataUrl(i), c.att.id),
      staleTime: Infinity
    }))
  })
  const thumbById = useMemo(() => {
    const m = new Map<number, string>()
    thumbTargets.forEach((c, i) => {
      const url = thumbQueries[i]?.data
      if (typeof url === 'string' && url.length > 0) m.set(c.att.id, url)
    })
    return m
  }, [thumbTargets, thumbQueries])

  // 连点时只处理第一下，免得往「下载」文件夹里存两份。
  const openingRef = useRef(new Set<number>())
  const openInSystem = useCallback(
    async (a: Attachment, action: 'open' | 'reveal'): Promise<void> => {
      if (openingRef.current.has(a.id)) return
      openingRef.current.add(a.id)
      const failed = (error: unknown): void => {
        const key = action === 'open' ? 'openFailed' : 'revealFailed'
        toastFailure({
          title: t(`emailDetail.attachmentBar.${key}`, { name: a.filename }),
          error,
          t
        })
      }
      try {
        const result = await mailApi.attachment[action](a.id)
        if (result.ok) {
          if (result.newlySaved && action === 'open') {
            toastSuccess(t('emailDetail.attachmentBar.savedTo', { name: result.filename }))
          }
        } else if (result.code === 'E_BLOCKED_TYPE') {
          toastError(t('emailDetail.attachmentBar.openBlocked'))
        } else if (result.code === 'E_NOT_FOUND') {
          toastError(t('emailDetail.attachmentBar.missing'))
        } else {
          failed(result)
        }
      } catch (err) {
        failed(err)
      } finally {
        openingRef.current.delete(a.id)
      }
    },
    [mailApi, t]
  )

  const download = useCallback(
    async (a: Attachment): Promise<void> => {
      try {
        const target = await mailApi.attachment.download(a.id)
        if (target === null) {
          toastError(t('emailDetail.attachmentBar.missing'))
          return
        }
        const action = isAttachmentOpenBlocked(a.filename) ? 'reveal' : 'open'
        useToastStore.getState().push({
          variant: 'success',
          title: t('emailDetail.attachmentBar.savedTo', {
            name: target.split(/[\\/]/).pop() ?? target
          }),
          ttlMs: 5000,
          action: canOpen
            ? {
                label: t(`emailDetail.attachmentBar.${action}`),
                onClick: () => void openInSystem(a, action)
              }
            : undefined
        })
      } catch (err) {
        toastFailure({
          title: t('emailDetail.attachmentBar.downloadFailed', { name: a.filename }),
          error: err,
          t
        })
      }
    },
    [canOpen, mailApi, openInSystem, t]
  )

  const preview = useCallback(
    async (a: Attachment): Promise<void> => {
      // A thumbnail that failed to decode (HEIC / corrupt) already fell back to
      // its icon — don't open the lightbox on the same broken bytes (M4).
      if (thumbFailed.has(a.id)) {
        toastError(t('emailDetail.attachmentBar.previewFailed'))
        return
      }
      // Never issue an unbounded full-file read for a huge / unknown-size image
      // (H2) — point the user at download instead.
      if (!canPreviewImage(a)) {
        toastError(t('emailDetail.attachmentBar.tooLarge'))
        return
      }
      const cached = thumbById.get(a.id)
      if (cached) {
        setPreviewSrc(cached)
        return
      }
      try {
        const url = await queryClient.fetchQuery({
          queryKey: qk.attachment.dataUrl(a.id),
          queryFn: () => readDataUrlOrThrow((i) => mailApi.attachment.readDataUrl(i), a.id),
          staleTime: Infinity
        })
        setPreviewSrc(url)
      } catch {
        toastError(t('emailDetail.attachmentBar.previewFailed'))
      }
    },
    [thumbFailed, thumbById, queryClient, mailApi, t]
  )

  // "Download all" resolves the COMPLETE thread first (thread list + every
  // sibling's attachment.list via fetchQuery), then downloads — so nothing that
  // was still loading (or errored) at click time is silently dropped (H1). The
  // trigger button is also disabled until `fullyLoaded`, so this is belt +
  // suspenders; if any fetch fails the user gets an explicit partial warning.
  const downloadAll = useCallback(async (): Promise<void> => {
    let failed = false
    let sibIds = siblingIds
    if (threadEnabled) {
      try {
        const rows = await queryClient.fetchQuery({
          queryKey: qk.email.thread(threadId),
          queryFn: () => mailApi.email.listByThread(threadId),
          staleTime: 60_000
        })
        // Same scope rule as the render path — otherwise "Download all" would
        // save attachments from future replies the strip never displayed.
        sibIds = priorSiblingIds(rows ?? [], activeInternalId, activeDate)
      } catch {
        failed = true
      }
    }
    const ids: number[] = []
    for (const a of activeAttachments) {
      if (isVisibleAttachment(a)) ids.push(a.id)
    }
    const results = await Promise.allSettled(
      sibIds.map((id) =>
        queryClient.fetchQuery({
          queryKey: qk.attachment.list(id),
          queryFn: () => mailApi.attachment.list(id),
          staleTime: 60_000
        })
      )
    )
    results.forEach((r) => {
      if (r.status === 'rejected') {
        failed = true
        return
      }
      for (const a of r.value ?? []) {
        if (isVisibleAttachment(a)) ids.push(a.id)
      }
    })
    // Sequential: keeps the ~/Downloads collision-rename deterministic; there's
    // no bulk/zip IPC. One summary toast, not one per file.
    let saved = 0
    for (const id of ids) {
      const target = await mailApi.attachment.download(id).catch(() => null)
      if (target !== null) saved += 1
    }
    if (failed) toastError(t('emailDetail.attachmentBar.partialFailed'))
    if (saved < ids.length) {
      toastError(t('emailDetail.attachmentBar.downloadAllFailed', { n: ids.length - saved }))
    } else if (!failed && saved > 0)
      toastSuccess(t('emailDetail.attachmentBar.savedAll', { n: saved }))
  }, [
    siblingIds,
    threadEnabled,
    threadId,
    queryClient,
    mailApi,
    activeInternalId,
    activeDate,
    activeAttachments,
    t
  ])

  const moreItems = (a: Attachment, sourceId: number): PopmenuItem[] => [
    ...(sourceId !== activeInternalId
      ? [
          {
            kind: 'action' as const,
            id: 'jump',
            label: t('emailDetail.attachmentBar.jumpToMessage'),
            icon: <Mail size={13} />,
            onSelect: () => setActive(sourceId, { navTarget: true })
          }
        ]
      : []),
    ...(canOpen
      ? [
          {
            kind: 'action' as const,
            id: 'reveal',
            label: t('emailDetail.attachmentBar.reveal'),
            icon: <FolderOpen size={13} />,
            onSelect: () => void openInSystem(a, 'reveal')
          }
        ]
      : []),
    ...(derivedByParent.get(a.id) ?? []).map((d) => ({
      kind: 'action' as const,
      id: `derived-${d.id}`,
      label: t('emailDetail.attachmentBar.downloadDerived', {
        format: (d.derived_format ?? 'pdf').toUpperCase(),
        size: d.size_bytes != null ? formatFileSize(d.size_bytes) : '—'
      }),
      icon: <FileDown size={13} />,
      onSelect: () => void download(d)
    })),
    ...(desktopMacEnabled()
      ? [
          {
            kind: 'action' as const,
            id: 'keep',
            label: t('library.actions.keepToLibrary'),
            icon: <LibraryBig size={13} />,
            onSelect: () =>
              libraryActions.keepAttachment({ attachmentId: a.id, filename: a.filename })
          }
        ]
      : [])
  ]

  if (cards.length === 0) {
    // 列表缓存说较早的回复有附件、附件列表还在读：先占住标题行的位置，读到了不再把正文往下推。
    // 没有这个依据就不占位，免得多数「有回复、无附件」的线程先插一条占位再收掉，正文跳两次。
    if (fullyLoaded || !earlierHasAttachments) return null
    return (
      <div
        data-testid="attachment-bar-placeholder"
        aria-hidden
        className="mt-3 rounded-[var(--r-card)] border border-ink-border bg-ink-2/40 px-3 py-2"
      >
        <div className="flex min-h-[24px] items-center">
          <Skeleton rows={1} width="1/2" className="flex-1" />
        </div>
      </div>
    )
  }

  return (
    <section
      aria-label={t('emailDetail.attachmentBar.title')}
      // 主题 v3 圆角四档: 卡片档 = --r-card(12). 原 rounded-lg(8) 是 v1
      // Tailwind 圆角表的遗留 (DESIGN.md §4.2 已标 superseded), 与同页
      // AI Fields 卡 (--r-card) 对不齐 (owner 实机 review 点名)。
      className="mt-3 rounded-[var(--r-card)] border border-ink-border bg-ink-2/40 px-3 py-2 animate-in fade-in duration-150 motion-reduce:animate-none"
    >
      {/* min-h 锁死行高 = 展开态最高子元素 ("全部下载" 按钮 py-1 + text-meta
          = 24px)。不锁的话折叠态行高只有 16px (toggle 无 padding), 展开时
          按钮一出现行高跳到 24px, items-center 把标题重新居中 → 标题视觉
          下沉 4px (owner 实机 review)。 */}
      <div className="flex min-h-[24px] items-center gap-2">
        {/* Whole header row toggles (flex-1), not just the chevron. "Download
            all" sits outside it as a sibling so we never nest buttons; when
            collapsed it's hidden and the toggle spans the full row. */}
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-controls={bodyId}
          className={cn(
            'flex flex-1 min-w-0 items-center gap-2 text-left rounded',
            'transition-colors duration-fast'
          )}
        >
          {/* 折叠标识走统一原语: 左置 ChevronDown, 折叠态 -rotate-90 (同
              EmailRow 线程头 / AIFieldsBlock Reply Suggestion / ThreadBundle)。
              原「右置 + rotate-180 上下翻」是全仓唯一的区块折叠头写法。 */}
          <CollapseChevron expanded={expanded} className="text-ink-fg-3" />
          <Paperclip size={13} strokeWidth={2} className="text-ink-fg-2 shrink-0" />
          <span
            className={cn(titleClass, 'text-ink-fg-1 truncate')}
            style={{ letterSpacing: '0.06em' }}
          >
            {t('emailDetail.attachmentBar.title')} · {cards.length}
            {!fullyLoaded && <span className="text-ink-fg-3"> …</span>}
          </span>
        </button>
        {expanded && (
          <button
            type="button"
            onClick={() => void downloadAll()}
            disabled={!fullyLoaded}
            className={cn(
              'shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded',
              'text-ink-fg-2 hover:text-ink-fg-1 hover:bg-ink-4',
              metaCls,
              'transition-colors duration-fast',
              'disabled:opacity-50 disabled:cursor-wait disabled:hover:bg-transparent disabled:hover:text-ink-fg-2'
            )}
          >
            <Download size={12} strokeWidth={2} />
            {fullyLoaded
              ? t('emailDetail.attachmentBar.downloadAll')
              : t('emailDetail.attachmentBar.loading')}
          </button>
        )}
      </div>

      {/* 恒挂载 + grid-rows 高度过渡 (统一原语)。缩略图 IPC 仍由 `expanded`
          在 `thumbTargets` 那层门控 —— 省的是网络/磁盘读, 不是几个 DOM 节点。 */}
      <CollapsibleRegion expanded={expanded} id={bodyId} bodyClassName="pt-2">
        <div className="flex gap-2 overflow-x-auto scrollbar-thin pb-1">
          {cards.map((c) => {
            const a = c.att
            const src = sourceById.get(c.sourceId)
            const isImage = isImageAttachment(a)
            const thumbUrl = thumbFailed.has(a.id) ? undefined : thumbById.get(a.id)
            const tone = pickIconTone(a)
            const I = tone.Icon
            // The open message's own files vs. everything inherited from earlier
            // replies. Marked with the accent border + a "this message" source
            // label (theme v3: accent reads from --c-accent, so both themes and
            // every accent swap follow for free). Deliberately NOT --sel-wash —
            // that token is the *selection* signature (rows / nav), and these
            // cards aren't selectable; reusing it would blur the vocabulary.
            // Past cards keep their existing neutral treatment untouched.
            const isActiveSource = c.sourceId === activeInternalId
            const typeLabel = attachmentTypeLabel(a, t)
            const sizeLabel = a.size_bytes != null ? formatFileSize(a.size_bytes) : '—'
            const openFile = (): void => {
              if (isImage) void preview(a)
              else if (canOpen) void openInSystem(a, 'open')
              else void download(a)
            }
            return (
              <div
                key={`${c.sourceId}-${a.id}`}
                className={cn(
                  // w-32 (128px): compact end of the mac-mail attachment-strip
                  // scale; still ~14 chars of filename at text-aux before
                  // truncating, and fits both 24px action buttons comfortably.
                  'group relative flex flex-col w-32 shrink-0 overflow-hidden bg-ink-2',
                  // Card tier radius (§18.3 --r-card = tile/card).
                  'rounded-[var(--r-card)] border',
                  isActiveSource ? 'border-coral/45' : 'border-ink-border'
                )}
              >
                <HoverTip
                  text={[
                    a.filename,
                    `${typeLabel} · ${sizeLabel}`,
                    ...(!isActiveSource && src
                      ? [
                          t('emailDetail.attachmentBar.fromSource', {
                            sender: src.date
                              ? `${src.label} · ${formatRelativeTime(src.date)}`
                              : src.label
                          })
                        ]
                      : [])
                  ].join('\n')}
                  side="bottom"
                  portal
                  className="w-full min-w-0"
                >
                  <button
                    type="button"
                    onClick={openFile}
                    className={cn(
                      'flex flex-col text-left w-full min-w-0',
                      'hover:bg-ink-4 transition-colors duration-fast'
                    )}
                  >
                    {/* h-14 (56px): enough to recognise a thumbnail, ~30% of the
                      old 80px card height reclaimed. */}
                    <div className="h-14 w-full bg-ink-1/60 grid place-items-center overflow-hidden">
                      {thumbUrl ? (
                        <img
                          src={thumbUrl}
                          alt=""
                          loading="lazy"
                          onError={() =>
                            setThumbFailed((prev) => {
                              const next = new Set(prev)
                              next.add(a.id)
                              return next
                            })
                          }
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div
                          className={cn(
                            'w-8 h-8 rounded-md grid place-items-center border',
                            tone.bg,
                            tone.border
                          )}
                        >
                          <I size={16} strokeWidth={2} className={tone.text} />
                        </div>
                      )}
                    </div>
                    <div className="w-full px-2 pt-1">
                      <div
                        data-testid="attachment-name"
                        className="text-aux text-ink-fg font-medium truncate"
                      >
                        {a.filename}
                      </div>
                      <div className="flex text-meta text-ink-fg-2">
                        <span className="truncate">{typeLabel}</span>
                        <span className="shrink-0 whitespace-pre font-mono tabular-nums">
                          {` · ${sizeLabel}`}
                        </span>
                      </div>
                      {/* Source line. For the open message, sender · date is
                      redundant (the detail header right above already shows
                      From / Date), so it's replaced by the explicit marker. */}
                      {isActiveSource ? (
                        <div className="mt-0.5 text-meta text-coral truncate">
                          {t('emailDetail.attachmentBar.thisMessage')}
                        </div>
                      ) : (
                        src && (
                          <div className="mt-0.5 flex items-center gap-0.5 text-meta text-ink-fg-3 min-w-0">
                            <CornerDownRight
                              size={10}
                              strokeWidth={2}
                              aria-hidden
                              className="shrink-0"
                            />
                            <span className="truncate">
                              {src.label}
                              {src.date && <span> · {formatRelativeTime(src.date)}</span>}
                            </span>
                          </div>
                        )
                      )}
                    </div>
                  </button>
                </HoverTip>
                {/* Buttons stay w-6/h-6 (24px) — compaction must not shrink the
                  hit area below the a11y floor. */}
                <div className="flex items-center gap-0.5 px-1.5 pb-1 pt-0.5">
                  {isImage && (
                    <HoverTip asChild text={t('emailDetail.attachmentBar.preview')} portal>
                      <button
                        type="button"
                        aria-label={t('emailDetail.attachmentBar.preview')}
                        onClick={() => void preview(a)}
                        className={cn(
                          'grid place-items-center w-6 h-6 rounded cursor-pointer',
                          'text-ink-fg-3 hover:text-ink-fg-1 hover:bg-ink-4',
                          'transition-colors duration-fast'
                        )}
                      >
                        <Eye size={13} strokeWidth={2} />
                      </button>
                    </HoverTip>
                  )}
                  {canOpen && (
                    <HoverTip asChild text={t('emailDetail.attachmentBar.open')} portal>
                      <button
                        type="button"
                        aria-label={t('emailDetail.attachmentBar.open')}
                        onClick={() => void openInSystem(a, 'open')}
                        className={cn(
                          'grid place-items-center w-6 h-6 rounded cursor-pointer',
                          'text-ink-fg-3 hover:text-ink-fg-1 hover:bg-ink-4',
                          'transition-colors duration-fast'
                        )}
                      >
                        <ExternalLink size={13} strokeWidth={2} />
                      </button>
                    </HoverTip>
                  )}
                  <HoverTip asChild text={t('emailDetail.attachmentBar.download')} portal>
                    <button
                      type="button"
                      aria-label={t('emailDetail.attachmentBar.download')}
                      onClick={() => void download(a)}
                      className={cn(
                        'grid place-items-center w-6 h-6 rounded cursor-pointer',
                        'text-ink-fg-3 hover:text-ink-fg-1 hover:bg-ink-4',
                        'transition-colors duration-fast'
                      )}
                    >
                      <Download size={13} strokeWidth={2} />
                    </button>
                  </HoverTip>
                  <OverflowMenu
                    label={t('emailDetail.attachmentBar.moreFor', { name: a.filename })}
                    items={moreItems(a, c.sourceId)}
                    width={248}
                    className="h-6 w-6 rounded text-ink-fg-3"
                  />
                </div>
              </div>
            )
          })}
        </div>
      </CollapsibleRegion>

      {libraryActions.dialogs}

      {previewSrc !== null && (
        <ImageLightbox src={previewSrc} onClose={() => setPreviewSrc(null)} />
      )}
    </section>
  )
}
