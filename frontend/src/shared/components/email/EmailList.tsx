// Sprint 12 — Inbox list pane per mockup-inbox.html lines 1430-2596.
// Sprint 12.5 adds:
//   • Focused / Other tab dual-bucket (focused = signal mail; other =
//     low-priority + auto-archive bucket).
//   • Filter popover with priority + category multi-select.
//   • Date group headers with click-to-collapse persistence.
//   • Pinned virtual group at the top (driven by usePinned localStorage).
//   • Infinite scroll — initial 100 rows, +100 each time the list nears
//     the end (react-window v2 onRowsRendered).
//   • Real batch mode (cb checkboxes via row + floating BatchActionBar).
//
// P1-4 A-1/A-2 split (2026-07-10) — this file is now the thin JSX shell:
// it calls useEmailListRows(), mounts the keyboard hooks and assembles
// Header / List / BatchActionBar. The extracted seams:
//   • hooks/useEmailListRows.ts — the entire data pipeline (5 useQuery →
//     filter/group/paginate → rows/rowHeights, scroll anchoring, snippet
//     lazy-fetch, paging) behind a single return contract
//   • emailListRows.ts        — pure filter/group/flatten/row-height helpers
//   • EmailListVirtualRow.tsx — react-window row renderer (RowProps contract)
//   • EmailListHeader.tsx     — tabs / GSAP indicator / filter popover / batch
//     toggle (reads useEmailFilter + useBatch stores directly; only the
//     pipeline-derived counts arrive as props)

import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { List } from 'react-window'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'

import { useActiveEmail } from '@shared/state/active-email'
import { useGroupCollapse } from '@shared/state/group-collapse'
import { useBatchSelectionShortcuts } from '@shared/hooks/useBatchSelectionShortcuts'
import { useEmailKeyboardNav } from '@shared/hooks/useEmailKeyboardNav'
import { useInboxActionShortcuts } from '@shared/hooks/useInboxActionShortcuts'
import { useEmailListRows } from '@shared/hooks/useEmailListRows'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { isInsideOverlay } from '@shared/hooks/useShortcut'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useSelectMailbox } from '@shared/hooks/useSelectMailbox'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'
import { MailIcon, TriangleAlert } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { isAuthExpired } from '@shared/components/davmail/reauthUi'
import { qk } from '@shared/lib/queryKeys'
import { isComposerActive } from '@shared/state/compose'
import { useDavMailReauthStore } from '@shared/state/davmail-reauth'
import { useEmailFilter } from '@shared/state/email-filter'

import { BatchActionBar } from './BatchActionBar'
import { EmailListHeader } from './EmailListHeader'
import { EmailListSkeleton } from './EmailListSkeleton'
import { VirtualRow, type RowProps } from './EmailListVirtualRow'
import type { ListRow } from './emailListRows'

type EmailListRow = Extract<ListRow, { type: 'email' }>

/** 高亮的那一行所在线程的母行；不在线程里时为 null。 */
function cursorThreadHead(rows: ReadonlyArray<ListRow>): EmailListRow | null {
  const cursor = rows.find(
    (row): row is EmailListRow =>
      row.type === 'email' && row.bundleSelected && row.thread !== undefined
  )
  if (cursor?.thread === undefined) return null
  const { threadId } = cursor.thread
  return (
    rows.find(
      (row): row is EmailListRow =>
        row.type === 'email' && row.thread?.isHead === true && row.thread.threadId === threadId
    ) ?? null
  )
}

function subscribeOnline(onChange: () => void): () => void {
  window.addEventListener('online', onChange)
  window.addEventListener('offline', onChange)
  return () => {
    window.removeEventListener('online', onChange)
    window.removeEventListener('offline', onChange)
  }
}

/** 新邮件收不进来的原因：断网、邮箱登录失效、连不上 Exchange。查询失败或没有用 DavMail 时
 *  只看断网。 */
function useSyncTrouble(): {
  trouble: 'offline' | 'authExpired' | 'unreachable' | null
  recheck: () => void
} {
  const mailApi = useMailApi()
  const queryClient = useQueryClient()
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine)
  const { data, refetch } = useQuery({
    queryKey: qk.admin.davmailHealth(),
    queryFn: () => mailApi.admin.davmailHealth(),
    staleTime: 5_000,
    refetchInterval: 60_000
  })
  const recheck = useCallback((): void => {
    void refetch()
    void queryClient.invalidateQueries({ queryKey: qk.emails.all() })
  }, [refetch, queryClient])
  let trouble: 'offline' | 'authExpired' | 'unreachable' | null = null
  if (!online) trouble = 'offline'
  else if (data?.enabled && isAuthExpired(data)) trouble = 'authExpired'
  else if (data?.enabled && data.level === 'critical') trouble = 'unreachable'
  return { trouble, recheck }
}

/** 打开运行看板的 DavMail 卡片。用到路由，只在要显示时挂载。 */
function SyncStatusButton({ variant }: { variant: 'ghost' | 'secondary' }): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  return (
    <Button
      variant={variant}
      size="sm"
      onClick={() => void navigate({ to: '/admin/kanban', search: { focus: 'davmail' } })}
      className={variant === 'ghost' ? 'h-6 shrink-0 px-2' : undefined}
    >
      {t('emailList.syncBanner.viewStatus')}
    </Button>
  )
}

/** 回到收件箱。用到路由，只在要显示时挂载。 */
function BackToInboxButton(): React.ReactElement {
  const { t } = useTranslation()
  const { selectView } = useSelectMailbox()
  return (
    <Button variant="secondary" size="sm" onClick={() => selectView('inbox')}>
      {t('emailList.empty.backToInbox')}
    </Button>
  )
}

/** 新邮件收不进来时的提示条：断网、登录失效、连不上 Exchange。 */
function SyncBanner(): React.ReactElement | null {
  const { t } = useTranslation()
  const openReauth = useDavMailReauthStore((s) => s.openDialog)
  const { trouble, recheck } = useSyncTrouble()
  if (trouble === null) return null
  return (
    <div
      role="alert"
      className="flex shrink-0 items-center gap-2 border-b [border-bottom-color:var(--hairline)] px-4 py-1.5 text-aux text-ink-fg-1"
    >
      <TriangleAlert size={14} strokeWidth={2} aria-hidden className="shrink-0 text-warn" />
      <span className="min-w-0 flex-1">{t(`emailList.syncBanner.${trouble}`)}</span>
      {trouble === 'authExpired' && (
        <Button variant="ghost" size="sm" onClick={openReauth} className="h-6 shrink-0 px-2">
          {t('emailList.syncBanner.signIn')}
        </Button>
      )}
      {trouble === 'unreachable' && (
        <>
          <Button variant="ghost" size="sm" onClick={recheck} className="h-6 shrink-0 px-2">
            {t('emailList.syncBanner.recheck')}
          </Button>
          <SyncStatusButton variant="ghost" />
        </>
      )}
    </div>
  )
}

/** 列表空着的原因和下一步。 */
function EmailListEmpty({ isMailboxEmpty }: { isMailboxEmpty: boolean }): React.ReactElement {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const view = useEmailFilter((s) => s.view)
  const customMailbox = useEmailFilter((s) => s.customMailbox)
  const tab = useEmailFilter((s) => s.tab)
  const setTab = useEmailFilter((s) => s.setTab)
  const filtered = useEmailFilter((s) => s.hasActiveFilter())
  const resetAll = useEmailFilter((s) => s.resetAll)
  const isInbox = customMailbox === null && view === 'inbox'
  const isAll = customMailbox === null && view === 'all'
  const { trouble } = useSyncTrouble()
  // 收件箱或「全部」一封都没有时，看看是不是首次同步还没跑完一轮。
  const statsQ = useQuery({
    queryKey: qk.admin.stats(),
    queryFn: () => mailApi.admin.stats(),
    enabled: isMailboxEmpty && (isInbox || isAll),
    staleTime: 10_000,
    refetchInterval: 30_000
  })
  const neverSynced =
    statsQ.data?.sync_store !== undefined && !statsQ.data.sync_store.last_sync_time

  let title = t('emailList.empty.folder')
  let action: React.ReactNode
  if (isMailboxEmpty && (isInbox || isAll) && trouble !== null) {
    title = t('emailList.empty.syncStalled')
    action = <SyncStatusButton variant="secondary" />
  } else if (isMailboxEmpty && (isInbox || isAll) && neverSynced) {
    title = t('emailList.empty.firstSync')
    action = <SyncStatusButton variant="secondary" />
  } else if (isMailboxEmpty) {
    if (isInbox) title = t('emailList.empty.inboxZero')
    else if (customMailbox === null && view === 'flagged') title = t('emailList.empty.flagged')
    else if (isAll) {
      title = t('emailList.empty.all')
      action = <SyncStatusButton variant="secondary" />
    } else action = <BackToInboxButton />
  } else if (filtered) {
    title = t('emailList.empty.filtered')
    action = (
      <Button variant="secondary" size="sm" onClick={() => resetAll()}>
        {t('list.filter.reset')}
      </Button>
    )
  } else if (isInbox && tab === 'focused') {
    title = t('emailList.empty.focused')
    action = (
      <Button variant="secondary" size="sm" onClick={() => setTab('other')}>
        {t('emailList.empty.showOther')}
      </Button>
    )
  } else if (isInbox) {
    title = t('emailList.empty.other')
  }
  return (
    <EmptyState
      icon={<MailIcon size={20} strokeWidth={1.5} className="opacity-40" />}
      title={title}
      action={action}
      fill
    />
  )
}

export function EmailList(): React.ReactElement {
  const { t } = useTranslation()
  // Store actions the JSX hands to VirtualRow (stable references; the
  // pipeline hook subscribes to the state slices it derives from itself).
  const setActive = useActiveEmail((s) => s.setActive)
  const toggleGroup = useGroupCollapse((s) => s.toggle)

  const {
    rows,
    getRowHeight,
    orderedIds,
    filterKey,
    activeId,
    newIds,
    counts,
    userEmail,
    categoryCounts,
    priorityCounts,
    selectedAllFlagged,
    selectedAllRead,
    isLoading,
    isError,
    error,
    dataUpdatedAt,
    refetch,
    isMailboxEmpty,
    listRef,
    handleRowsRendered,
    handleToggleThread,
    handleExpandThread,
    revealThreadId,
    ambiguousNames
  } = useEmailListRows()

  // 取到过数据就一直显示它；刷新失败只在上方提示。
  const hasData = !isLoading && (!isError || dataUpdatedAt > 0)

  // J/K 和批量选择都按列表里显示着的行走。展开的线程里，最新一封既是母行又是子行，去重。
  const { batchIds, cursorId } = useMemo(() => {
    const ids = new Set<number>()
    let cursor: number | null = null
    for (const row of rows) {
      if (row.type !== 'email') continue
      ids.add(row.email.internal_id)
      if (row.bundleSelected) cursor = row.email.internal_id
    }
    return { batchIds: [...ids], cursorId: cursor }
  }, [rows])
  useEmailKeyboardNav(batchIds, cursorId)
  useInboxActionShortcuts()
  const handleExtendSelection = useBatchSelectionShortcuts(batchIds, cursorId)

  // 08-27 标签工作区：点行 = 开标签（去重激活在 store），标题从行数据带上（避免新标签
  // 顶着空标题等详情回填）。rows 走 ref —— 放进 useCallback 依赖会让 5s poll 的每次
  // rows 变化都换回调引用，react-window 把可见行全部重渲一遍。
  const rowsRef = useRef(rows)
  useLayoutEffect(() => {
    rowsRef.current = rows
  }, [rows])
  // → 展开高亮行所在的线程，← 收起它并把高亮放回母行。与 J/K 一样不看焦点在哪个面板。
  const toggleThreadByKey = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (evt.repeat || isComposerActive({ walking: true }) || isInsideOverlay(evt.target)) {
        return false
      }
      const head = cursorThreadHead(rowsRef.current)
      if (head?.thread?.isHead !== true) return false
      const { threadId, expanded } = head.thread
      const headId = head.email.internal_id
      if (evt.key === 'ArrowRight') {
        if (expanded) return false
        evt.preventDefault()
        handleExpandThread(threadId, headId)
        return true
      }
      if (!expanded) return false
      evt.preventDefault()
      handleToggleThread(threadId)
      if (useActiveEmail.getState().activeInternalId !== headId) {
        setActive(headId, { mode: 'replace' })
      }
      return true
    },
    [handleExpandThread, handleToggleThread, setActive]
  )
  useKeymapShortcut('threadToggle', toggleThreadByKey)

  const handleSelect = useCallback(
    (id: number): void => {
      let title: string | undefined
      for (const row of rowsRef.current) {
        if (row.type === 'email' && row.email.internal_id === id) {
          title = row.email.subject ?? undefined
          break
        }
      }
      setActive(id, title !== undefined && title !== '' ? { title } : undefined)
    },
    [setActive]
  )

  return (
    <section
      aria-label={t('emailList.aria')}
      data-testid="email-list"
      // EMAIL-02 响应式：<lg 列表占满 master-detail 容器（详情走 absolute 覆盖）。
      // #6 — 宽度由父层 InboxLayout wrapper 控制 (≥lg 用户可拖拽调整 + localStorage
      // 记忆, default 340; <lg 占满)。本组件 w-full 填满 wrapper, 不再自带固定列宽。
      className="w-full border-r border-[var(--hairline)] flex flex-col min-h-0"
    >
      {/* Header — Focused/Other tabs · batch + filter cluster · meta line
          (extracted to EmailListHeader.tsx; reads filter/batch stores itself). */}
      <EmailListHeader
        counts={counts}
        categoryCounts={categoryCounts}
        priorityCounts={priorityCounts}
        userEmail={userEmail}
      />

      {/* Sprint 12.6 — removed the "N 封新邮件 · 点击查看" CTA pill. The
          list already auto-refreshes every 5s (refetchInterval), so newly
          arrived mail surfaces at the top without any click. The row-level
          NEW chip (driven by useNewlyAddedIds) still flashes for 2s as a
          visual "just-arrived" cue. */}

      <SyncBanner />
      {isError && hasData && (
        <StaleDataNotice
          updatedAt={dataUpdatedAt}
          onRetry={refetch}
          className="mx-3 mt-2 shrink-0"
        />
      )}

      <div className="flex-1 min-h-0">
        {isLoading && <EmailListSkeleton />}
        {isError && !hasData && (
          <QueryErrorState
            title={t('emailList.error.title')}
            error={error}
            onRetry={refetch}
            fill
          />
        )}
        {hasData && rows.length === 0 && <EmailListEmpty isMailboxEmpty={isMailboxEmpty} />}
        {hasData && rows.length > 0 && (
          <List<RowProps>
            listRef={listRef}
            rowComponent={VirtualRow}
            rowCount={rows.length}
            rowHeight={getRowHeight}
            rowProps={{
              rows,
              activeId,
              newIds,
              onSelect: handleSelect,
              onExtendSelection: handleExtendSelection,
              onToggleGroup: toggleGroup,
              onToggleThread: handleToggleThread,
              onExpandThread: handleExpandThread,
              revealThreadId,
              ambiguousNames
            }}
            onRowsRendered={handleRowsRendered}
            // 主题 v3 tweak (2026-07-12): scrollbar-thin 的 8px 经典槽位即使
            // thumb 透明也占布局 → 列表右缘留白。owner 拍板无滚动条设计:
            // scrollbar-none 零槽位, 滚动靠触控板/j·k, 药丸右缘贴齐列表边。
            className="email-list-scroll scrollbar-none"
            style={{ height: '100%' }}
          />
        )}
      </div>

      <BatchActionBar
        visibleIds={batchIds}
        listedIds={orderedIds}
        filterKey={filterKey}
        selectedAllFlagged={selectedAllFlagged}
        selectedAllRead={selectedAllRead}
      />
    </section>
  )
}
