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

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { type QueryClient, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { LibraryBig } from 'lucide-react'

import { cn } from '@shared/lib/cn'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import {
  CornerDownRightIcon,
  DownloadIcon,
  ExternalLinkIcon,
  EyeIcon,
  FileDownIcon,
  FolderOpenIcon,
  MailIcon
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import type { PopmenuItem } from '@shared/components/ui/Popmenu'
import { useLibraryFileActions } from '@shared/components/library/useLibraryFileActions'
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

/** 横滚条哪一侧还有没露出来的格子，那一侧就淡出。 */
const STRIP_FADE = 32

function AttachmentStrip({ children }: { children: React.ReactNode }): React.ReactElement {
  const ref = useRef<HTMLDivElement>(null)
  const [hidden, setHidden] = useState({ left: false, right: false })
  const sync = useCallback(() => {
    const el = ref.current
    if (el === null) return
    const left = el.scrollLeft > 1
    const right = el.scrollWidth - el.clientWidth - el.scrollLeft > 1
    setHidden((prev) => (prev.left === left && prev.right === right ? prev : { left, right }))
  }, [])
  // 格子数和容器宽度都会改变能不能滚。
  useEffect(sync)
  useEffect(() => {
    const el = ref.current
    if (el === null) return
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [sync])
  return (
    <div
      ref={ref}
      onScroll={sync}
      className="flex gap-2 overflow-x-auto pb-1 scrollbar-thin"
      style={
        hidden.left || hidden.right
          ? {
              maskImage: `linear-gradient(to right, transparent, #000 ${hidden.left ? STRIP_FADE : 0}px, #000 calc(100% - ${hidden.right ? STRIP_FADE : 0}px), transparent)`
            }
          : undefined
      }
    >
      {children}
    </div>
  )
}

const TILE_BUTTON = 'size-6 rounded-[var(--r-tag)] px-0 text-ink-fg-2 [&_svg]:size-3.5'

interface Props {
  threadId: string | null
  activeInternalId: number
  activeSenderName: string | null
  activeSender: string
  activeDate: string | null
  activeAttachments: ReadonlyArray<Attachment>
  /** 菜单里的「跳到那封邮件」。不传就在邮件页选中它。 */
  onJump?: (internalId: number) => void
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
  activeAttachments,
  onJump
}: Props): React.ReactElement | null {
  const { t } = useTranslation()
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
            icon: <MailIcon size={16} />,
            onSelect: () => (onJump ? onJump(sourceId) : setActive(sourceId, { navTarget: true }))
          }
        ]
      : []),
    ...(canOpen
      ? [
          {
            kind: 'action' as const,
            id: 'reveal',
            label: t('emailDetail.attachmentBar.reveal'),
            icon: <FolderOpenIcon size={16} />,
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
      icon: <FileDownIcon size={16} />,
      onSelect: () => void download(d)
    })),
    ...(desktopMacEnabled()
      ? [
          {
            kind: 'action' as const,
            id: 'keep',
            label: t('library.actions.keepToLibrary'),
            icon: <LibraryBig size={16} strokeWidth={1.75} />,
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
      <div data-testid="attachment-bar-placeholder" aria-hidden className="flex h-7 items-center">
        <Skeleton rows={1} width="1/2" className="flex-1" />
      </div>
    )
  }

  return (
    <section
      aria-label={t('emailDetail.attachmentBar.title')}
      className="animate-in fade-in duration-150 motion-reduce:animate-none"
    >
      {/* 锁住行高：收起时「全部下载」不在了，标题不能跟着挪。 */}
      <div className="flex h-7 items-center gap-2">
        {/* Whole header row toggles (flex-1), not just the chevron. "Download
            all" sits outside it as a sibling so we never nest buttons; when
            collapsed it's hidden and the toggle spans the full row. */}
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          aria-controls={bodyId}
          className={cn(
            'flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-[var(--r-ctl)] text-left text-aux',
            'text-ink-fg-1 transition-colors duration-fast hover:text-ink-fg',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70'
          )}
        >
          <CollapseChevron expanded={expanded} />
          <span className="truncate font-medium tabular-nums">
            {t('emailDetail.attachmentBar.title')} · {cards.length}
            {!fullyLoaded && <span> …</span>}
          </span>
        </button>
        {expanded && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void downloadAll()}
            disabled={!fullyLoaded}
            className="-mr-2.5 shrink-0"
          >
            <DownloadIcon />
            {fullyLoaded
              ? t('emailDetail.attachmentBar.downloadAll')
              : t('emailDetail.attachmentBar.loading')}
          </Button>
        )}
      </div>

      {/* 恒挂载 + grid-rows 高度过渡 (统一原语)。缩略图 IPC 仍由 `expanded`
          在 `thumbTargets` 那层门控 —— 省的是网络/磁盘读, 不是几个 DOM 节点。 */}
      <CollapsibleRegion expanded={expanded} id={bodyId} className="-mx-3" bodyClassName="pt-1">
        <AttachmentStrip>
          {cards.map((c) => {
            const a = c.att
            const src = sourceById.get(c.sourceId)
            const isImage = isImageAttachment(a)
            const thumbUrl = thumbFailed.has(a.id) ? undefined : thumbById.get(a.id)
            const tone = pickIconTone(a)
            const I = tone.Icon
            // 这封邮件自己的附件写「本封」，较早回复里的写来自谁、什么时候。
            const isActiveSource = c.sourceId === activeInternalId
            const typeLabel = attachmentTypeLabel(a, t)
            const sizeLabel = a.size_bytes != null ? formatFileSize(a.size_bytes) : '—'
            const actionCount = 2 + (isImage ? 1 : 0) + (canOpen ? 1 : 0)
            const openFile = (): void => {
              if (isImage) void preview(a)
              else if (canOpen) void openInSystem(a, 'open')
              else void download(a)
            }
            return (
              <div
                key={`${c.sourceId}-${a.id}`}
                data-testid="attachment-card"
                className="relative w-52 shrink-0 rounded-[var(--r-card)] bg-[var(--surface-card)]"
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
                      'flex w-full min-w-0 flex-col gap-1.5 rounded-[var(--r-card)] px-3 py-2.5 text-left',
                      'transition-colors duration-fast hover:bg-ink-fg/[0.04]',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70'
                    )}
                  >
                    <span className="flex w-full min-w-0 items-center gap-2.5">
                      <span className="grid size-9 shrink-0 place-items-center">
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
                            className="size-full rounded-[var(--r-ctl)] object-cover"
                          />
                        ) : (
                          <I size={24} strokeWidth={1.5} className={tone.text} />
                        )}
                      </span>
                      <span className="block min-w-0 flex-1">
                        <span
                          data-testid="attachment-name"
                          className="block truncate text-aux font-medium text-ink-fg"
                        >
                          {a.filename}
                        </span>
                        <span className="flex text-aux text-ink-fg-2">
                          <span className="truncate">{typeLabel}</span>
                          <span className="shrink-0 whitespace-pre tabular-nums">
                            {` · ${sizeLabel}`}
                          </span>
                        </span>
                      </span>
                    </span>
                    {/* 右边让出操作按钮的位置，它们叠在这一行上。 */}
                    <span
                      className="flex h-6 w-full min-w-0 items-center text-aux"
                      style={{ paddingRight: actionCount * 24 }}
                    >
                      {isActiveSource ? (
                        <span className="truncate text-ink-fg-1">
                          {t('emailDetail.attachmentBar.thisMessage')}
                        </span>
                      ) : (
                        src && (
                          <>
                            <CornerDownRightIcon
                              size={12}
                              active={false}
                              className="mr-1 shrink-0 text-ink-fg-3"
                            />
                            <span className="truncate text-ink-fg-2">
                              {src.label}
                              {src.date && <span> · {formatRelativeTime(src.date)}</span>}
                            </span>
                          </>
                        )
                      )}
                    </span>
                  </button>
                </HoverTip>
                <div className="absolute bottom-2.5 right-2 flex items-center">
                  {isImage && (
                    <HoverTip asChild text={t('emailDetail.attachmentBar.preview')} portal>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={t('emailDetail.attachmentBar.preview')}
                        onClick={() => void preview(a)}
                        className={TILE_BUTTON}
                      >
                        <EyeIcon />
                      </Button>
                    </HoverTip>
                  )}
                  {canOpen && (
                    <HoverTip asChild text={t('emailDetail.attachmentBar.open')} portal>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={t('emailDetail.attachmentBar.open')}
                        onClick={() => void openInSystem(a, 'open')}
                        className={TILE_BUTTON}
                      >
                        <ExternalLinkIcon />
                      </Button>
                    </HoverTip>
                  )}
                  <HoverTip asChild text={t('emailDetail.attachmentBar.download')} portal>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={t('emailDetail.attachmentBar.download')}
                      onClick={() => void download(a)}
                      className={TILE_BUTTON}
                    >
                      <DownloadIcon />
                    </Button>
                  </HoverTip>
                  <OverflowMenu
                    label={t('emailDetail.attachmentBar.moreFor', { name: a.filename })}
                    items={moreItems(a, c.sourceId)}
                    width={248}
                    className="size-6 rounded-[var(--r-tag)]"
                  />
                </div>
              </div>
            )
          })}
        </AttachmentStrip>
      </CollapsibleRegion>

      {libraryActions.dialogs}

      {previewSrc !== null && (
        <ImageLightbox src={previewSrc} onClose={() => setPreviewSrc(null)} />
      )}
    </section>
  )
}
