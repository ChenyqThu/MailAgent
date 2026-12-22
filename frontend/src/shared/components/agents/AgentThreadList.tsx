// redesign Phase 1 — MailAgent view LEFT session-history sidebar.
//
// A collapsible (`--app-second-w`，默认 336 ↔ 48px rail) thread-list for the general-agent surface, restyled from the
// assistant-ui base template with our coral/ink tokens. Visual DNA borrowed from the ChatsTab
// SessionRow/SessionListPane (the read-only /sessions browser this view replaces). Pure
// props-driven — the parent AgentViewLayout owns the session state — so the same component serves
// Phase 1 (static list) and Phase 9 (live CRUD). Phase 9: the list is UNIFIED (all agent sessions,
// email + general) from listAllSessions; rows carry their own title (email subject / first user
// message) + anchor icon. Sessions group by updated_at into Today / Yesterday / Earlier; each row has
// a hover arm-to-delete (rename deferred — no rename IPC).

import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  Mail,
  MessagesSquare,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Star,
  Trash2
} from 'lucide-react'

import type { ChatSessionListItem } from '@shared/api/types'
import { cn } from '@shared/lib/cn'
import { isSessionUnread } from '@shared/lib/chatUnread'
import type { ListStatus } from '@shared/lib/listStatus'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { contactKeysYield } from '@shared/components/contacts/useContactKeyboardNav'
import { SkeletonRow } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popover, PopoverContent, PopoverTrigger } from '@shared/components/ui/popover'

import { LeavingRow } from '@shared/components/ui/LeavingRow'
import { MenuKbd } from './MenuKbd'
import { SessionSearchBox, SessionSearchEmpty } from './SessionSearchBox'
// 行标题与主标签面包屑共用同一条口径（见 sessionTitle.ts 的头注）。
import { titleOf } from './sessionTitle'
import { useExitingRows } from '@shared/hooks/useExitingRows'
import { useListRowNav, type ListRowNav } from './useListRowNav'
import { useSessionFilter } from './useSessionFilter'

export interface AgentThreadListProps {
  /** Unified history — all sessions (email + general), newest-first. */
  items: ChatSessionListItem[]
  /** 列表查询的状态（`listStatusOf`）。读失败时显示原因和重新加载，不显示成空列表。 */
  status: ListStatus
  error?: unknown
  onRetry: () => void
  activeSessionId: number | null
  onSelect: (id: number) => void
  onNew: () => void
  onDelete: (id: number) => void
  /** Phase 10 — inline rename → updateSessionTitle (parent persists + refreshes the list). */
  onRename: (id: number, title: string) => void
  /** dogfood-2 — 归档 → updateSessionArchived(id, true)（parent persists + refreshes，移到底部归档组）。 */
  onArchive: (id: number) => void
  /** dogfood-3 — 恢复 → updateSessionArchived(id, false)（从归档组移回日期分组）。 */
  onRestore: (id: number) => void
  /** custom-agent epic W3 — pin/unpin and refresh the dedicated top group. */
  onPin: (id: number, pinned: boolean) => void
  /** custom-agent epic W3 — independent leading star icon state. */
  onStar: (id: number, starred: boolean) => void
  collapsed: boolean
  onToggleCollapse: () => void
  /** fluid = full-width single pane (narrow / mobile); ignores collapse. */
  fluid?: boolean
  /** 09-01 侧栏批：nav shell 的二级栏折叠（对话域的二级栏 = 这一列，按域记忆）。整列
   *  0 宽 + visibility hidden **不卸载**（保滚动位置与分组展开态）。与列自己的 48px rail
   *  折叠（`collapsed`）正交：两者叠加时 navHidden 优先（整列都不在场，rail 宽窄无意义）。 */
  navHidden?: boolean
  /** 一次性请求：展开已归档的分组，完成后回调。 */
  revealArchived?: boolean
  onArchivedRevealed?: () => void
}

// dogfood-3 — 'archived' is a synthetic group pinned to the BOTTOM (collapsed by default); active
// sessions still group by updated_at into today / yesterday / earlier.
type GroupKey = 'pinned' | 'today' | 'yesterday' | 'earlier' | 'archived'
const GROUP_ORDER: readonly GroupKey[] = ['pinned', 'today', 'yesterday', 'earlier', 'archived']

const sessionIdOf = (s: ChatSessionListItem): number => s.id

function groupOf(updatedAtMs: number, todayStartMs: number): GroupKey {
  if (updatedAtMs >= todayStartMs) return 'today'
  if (updatedAtMs >= todayStartMs - 86_400_000) return 'yesterday'
  return 'earlier'
}

export function AgentThreadList(props: AgentThreadListProps): React.ReactElement {
  const {
    items,
    status,
    error,
    onRetry,
    activeSessionId,
    onSelect,
    onNew,
    onDelete,
    onRename,
    onArchive,
    onRestore,
    onPin,
    onStar,
    collapsed,
    onToggleCollapse,
    fluid,
    navHidden = false,
    revealArchived = false,
    onArchivedRevealed
  } = props
  const { t } = useTranslation()
  const [renamingId, setRenamingId] = useState<number | null>(null)
  // dogfood-3 — per-group collapse (date headers + the archived group are all collapsible). Archived
  // starts collapsed so it stays out of the way until expanded.
  const [collapsedGroups, setCollapsedGroups] = useState<Set<GroupKey>>(() => new Set(['archived']))
  useEffect(() => {
    if (!revealArchived) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCollapsedGroups((prev) => new Set([...prev].filter((g) => g !== 'archived')))
    onArchivedRevealed?.()
  }, [revealArchived, onArchivedRevealed])
  const toggleGroup = (g: GroupKey): void =>
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(g)) next.delete(g)
      else next.add(g)
      return next
    })

  // Desktop collapses to a 48px rail; fluid (narrow / mobile) stays full-width and never collapses.
  // Single <aside> with a width + opacity transition (demo parity): the rail keeps the PanelLeft
  // toggle + New icon visible while the title and session list fade out — no DOM swap, so the 200ms
  // collapse animates smoothly instead of hard-cutting between two layouts.
  const isRail = collapsed && !fluid

  const [query, setQuery] = useState('')
  const searching = query.trim() !== ''
  const visible = useSessionFilter(items, query)
  const searchRef = useRef<HTMLInputElement>(null)
  const clearSearch = (): void => {
    setQuery('')
    searchRef.current?.focus()
  }
  const focusSearch = useCallback((evt: KeyboardEvent): boolean => {
    if (contactKeysYield(evt.target)) return false
    evt.preventDefault()
    searchRef.current?.focus()
    return true
  }, [])
  useKeymapShortcut('sessionsSearch', focusSearch, { enabled: !isRail && !navHidden })

  // Sessions arrive newest-first from the hook; group them by their updated_at day.
  const todayStart = new Date()
  todayStart.setHours(0, 0, 0, 0)
  const todayStartMs = todayStart.getTime()
  const grouped: Record<GroupKey, ChatSessionListItem[]> = {
    pinned: [],
    today: [],
    yesterday: [],
    earlier: [],
    archived: []
  }
  // Archived takes precedence over pinned. Active pinned rows get their own top group; the rest use
  // conversation recency. A fresh pin sorts above an older pin without touching updated_at.
  for (const s of visible) {
    if (s.archived) grouped.archived.push(s)
    else if (s.pinned_at != null) grouped.pinned.push(s)
    else grouped[groupOf(s.updated_at, todayStartMs)].push(s)
  }
  grouped.pinned.sort((a, b) => (b.pinned_at ?? 0) - (a.pinned_at ?? 0))

  // 搜索时全部展开，命中的归档对话才看得到。
  const isCollapsed = (g: GroupKey): boolean => !searching && collapsedGroups.has(g)
  const listRef = useRef<HTMLDivElement>(null)
  const nav = useListRowNav({
    listRef,
    ids: GROUP_ORDER.flatMap((g) => (isCollapsed(g) ? [] : grouped[g].map(sessionIdOf))),
    currentId: activeSessionId
  })
  const removeRow = (id: number): void => {
    nav.keepFocus(id)
    onDelete(id)
  }
  const toggleArchived = (id: number): void => {
    nav.keepFocus(id)
    if (items.find((s) => s.id === id)?.archived) onRestore(id)
    else onArchive(id)
  }
  const togglePinned = (id: number): void => {
    const item = items.find((s) => s.id === id)
    // 归档里的对话没有置顶，和「…」菜单一致。
    if (item === undefined || item.archived) return
    nav.keepFocus(id)
    onPin(id, item.pinned_at == null)
  }
  const endRename = (id: number, keyed: boolean): void => {
    if (keyed) nav.keepFocus(id)
    setRenamingId(null)
  }

  const keys = { enabled: !isRail && !navHidden }
  useKeymapShortcut('sessionsNavDown', nav.moveDown, keys)
  useKeymapShortcut('sessionsNavUp', nav.moveUp, keys)
  useKeymapShortcut('sessionsRename', (evt) => nav.actOnRow(evt, setRenamingId), keys)
  useKeymapShortcut('sessionsDelete', (evt) => nav.actOnRow(evt, removeRow), keys)
  useKeymapShortcut('sessionsArchive', (evt) => nav.actOnRow(evt, toggleArchived), keys)
  useKeymapShortcut('sessionsPin', (evt) => nav.actOnRow(evt, togglePinned), keys)

  const toggleLabel = t(isRail ? 'agentView.expandSidebar' : 'agentView.collapseSidebar')

  return (
    <aside
      data-nav-second
      className={cn(
        // 会话侧栏材质与右侧对话区（AgentThread glass-3）统一为玻璃，暗色下不再是孤立纯色块。
        'glass-panel flex h-full shrink-0 flex-col overflow-hidden',
        fluid
          ? 'w-full'
          : cn(
              'border-r border-ink-border transition-[width] duration-base ease-standard motion-reduce:transition-none',
              // 08-27 标签工作区批：对话域的页面自管列充当二级栏，展开态宽读
              // `--app-second-w`（09-01 侧栏批：对话域自己的记忆，默认 336）。折叠到
              // 48px rail 是用户主动行为，保留；P3 对话域重做时再统一。
              isRail ? 'w-12' : 'w-[var(--app-second-w,336px)]'
            )
      )}
      // nav shell 折叠：0 宽 + 不可见（内联样式压过上面的宽度类，不靠 Tailwind 顺序）。
      style={
        navHidden && !fluid ? { width: 0, visibility: 'hidden', borderRightWidth: 0 } : undefined
      }
    >
      {/* Header — PanelLeft collapse toggle (demo icon) + fading title. */}
      <div
        className={cn(
          'flex h-12 shrink-0 items-center gap-1',
          isRail ? 'justify-center px-2' : 'px-3'
        )}
      >
        {!fluid && (
          <HoverTip text={toggleLabel} side="right" portal>
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label={toggleLabel}
              className="grid size-7 shrink-0 place-items-center rounded-md text-ink-fg-3 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
            >
              <PanelLeft size={15} strokeWidth={1.75} />
            </button>
          </HoverTip>
        )}
        {!isRail && (
          <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-ink-fg">
            {t('agentView.historyTitle')}
          </h2>
        )}
      </div>

      {/* New-session button — collapses to a centered icon on the rail. */}
      <div className={cn('pb-2', isRail ? 'px-2' : 'px-3')}>
        <HoverTip asChild text={isRail ? t('agentView.newSession') : ''}>
          <button
            type="button"
            onClick={onNew}
            aria-label={t('agentView.newSession')}
            className={cn(
              'flex h-8 items-center rounded-lg border border-ink-border-soft bg-ink-2',
              'text-body font-medium text-ink-fg transition-colors duration-fast hover:bg-ink-3',
              isRail ? 'w-8 justify-center px-0' : 'w-full gap-2 px-2.5'
            )}
          >
            <Plus size={15} strokeWidth={2} className="shrink-0 text-coral" />
            {!isRail && <span className="truncate">{t('agentView.newSession')}</span>}
          </button>
        </HoverTip>
      </div>

      {!isRail && status === 'ready' && items.length > 0 && (
        <div className="px-3 pb-2">
          <SessionSearchBox
            value={query}
            onChange={setQuery}
            placeholder={t('sessions.searchPlaceholder')}
            shortcut="sessionsSearch"
            inputRef={searchRef}
          />
        </div>
      )}

      {/* Session list — fades out on the rail (kept mounted, no DOM swap). */}
      <div
        ref={listRef}
        aria-hidden={isRail}
        onFocus={nav.onFocus}
        onKeyDown={nav.onKeyDown}
        className={cn(
          'scrollbar-thin flex-1 overflow-y-auto px-2 pb-2 transition-opacity duration-200',
          isRail && 'pointer-events-none opacity-0'
        )}
      >
        {status === 'pending' ? (
          <div role="status" aria-label={t('common.loading')}>
            {Array.from({ length: 5 }, (_, i) => (
              <SkeletonRow key={`session-skeleton-${i}`} />
            ))}
          </div>
        ) : status === 'error' ? (
          <QueryErrorState
            title={t('agentView.historyLoadFailed')}
            error={error}
            onRetry={onRetry}
            retryLabel={t('common.reload')}
          />
        ) : items.length === 0 ? (
          <div className="px-2 py-6 text-center text-meta text-ink-fg-3">
            {t('agentView.emptyHistory')}
          </div>
        ) : visible.length === 0 ? (
          <SessionSearchEmpty title={t('sessions.noMatchTitle')} onClear={clearSearch} />
        ) : (
          GROUP_ORDER.map((g) => (
            <SessionGroup
              key={g}
              label={t(`agentView.group.${g}`)}
              rows={grouped[g]}
              collapsed={isCollapsed(g)}
              animateExit={!searching}
              onToggle={() => toggleGroup(g)}
              renderRow={(s) => (
                <SessionRow
                  rowProps={nav.rowProps(s.id)}
                  title={titleOf(s, t)}
                  isEmail={s.anchor_type === 'email'}
                  fromIm={s.origin === 'im'}
                  fromMatter={s.anchor_type === 'matter'}
                  isArchived={g === 'archived'}
                  pinned={s.pinned_at != null}
                  starred={Boolean(s.starred)}
                  unread={s.id !== activeSessionId && isSessionUnread(s)}
                  selected={s.id === activeSessionId}
                  onSelect={() => onSelect(s.id)}
                  renaming={renamingId === s.id}
                  onStartRename={() => setRenamingId(s.id)}
                  onSubmitRename={(next, keyed) => {
                    endRename(s.id, keyed)
                    onRename(s.id, next)
                  }}
                  onCancelRename={(keyed) => endRename(s.id, keyed)}
                  onArchive={() => onArchive(s.id)}
                  onRestore={() => onRestore(s.id)}
                  onPin={(pinned) => onPin(s.id, pinned)}
                  onStar={(starred) => onStar(s.id, starred)}
                  onDelete={() => onDelete(s.id)}
                  t={t}
                />
              )}
            />
          ))
        )}
      </div>
    </aside>
  )
}

/** 一个可折叠的分组。最后一行离开时，等它收起完再撤掉组头。 */
function SessionGroup({
  label,
  rows,
  collapsed,
  animateExit,
  onToggle,
  renderRow
}: {
  label: string
  rows: ChatSessionListItem[]
  collapsed: boolean
  animateExit: boolean
  onToggle: () => void
  renderRow: (item: ChatSessionListItem) => React.ReactNode
}): React.ReactElement | null {
  const shown = useExitingRows(rows, sessionIdOf, animateExit && !collapsed)
  if (shown.length === 0) return null
  return (
    <div className="mb-1">
      {/* Collapsible group header — the chevron rotates on expand; a count sits to the right. */}
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        className="flex w-full items-center gap-1 rounded px-2 pb-1 pt-2.5 text-micro font-medium uppercase tracking-wider text-ink-fg-3 transition-colors duration-fast hover:text-ink-fg-1"
      >
        <ChevronRight
          size={11}
          strokeWidth={2.5}
          className={cn('shrink-0 transition-transform duration-fast', !collapsed && 'rotate-90')}
        />
        <span className="flex-1 text-left">{label}</span>
        <span className="shrink-0 tabular-nums opacity-60">{rows.length}</span>
      </button>
      {!collapsed && (
        <div className="flex flex-col gap-0.5">
          {shown.map(({ key, item, leaving }) =>
            leaving ? (
              <LeavingRow key={`leaving-${key}`}>{renderRow(item)}</LeavingRow>
            ) : (
              <Fragment key={key}>{renderRow(item)}</Fragment>
            )
          )}
        </div>
      )}
    </div>
  )
}

function SessionRow({
  rowProps,
  title,
  isEmail,
  fromIm,
  fromMatter,
  isArchived,
  pinned,
  starred,
  unread,
  selected,
  renaming,
  onSelect,
  onStartRename,
  onSubmitRename,
  onCancelRename,
  onArchive,
  onRestore,
  onPin,
  onStar,
  onDelete,
  t
}: {
  rowProps: ReturnType<ListRowNav<number>['rowProps']>
  title: string
  isEmail: boolean
  /** Stage 2 PR-1 (Q18=A 信任可见) — origin='im' session (飞书会话): rows carry a「来自飞书」badge
   *  so provenance is explicit in the desktop list, not only in the DB column. */
  fromIm: boolean
  /** Matters MVP P3 — matter-anchored sessions carry an explicit provenance badge. */
  fromMatter: boolean
  isArchived: boolean
  pinned: boolean
  starred: boolean
  /** B4 (07-15) — unread badge: content persisted after the last read (never on the selected row). */
  unread: boolean
  selected: boolean
  renaming: boolean
  onSelect: () => void
  onStartRename: () => void
  onSubmitRename: (title: string, keyed: boolean) => void
  onCancelRename: (keyed: boolean) => void
  onArchive: () => void
  onRestore: () => void
  onPin: (pinned: boolean) => void
  onStar: (starred: boolean) => void
  onDelete: () => void
  t: TFunction
}): React.ReactElement {
  // Anchor cue: an email-anchored session (opened from the inbox panel) vs a general agent chat.
  // 08-06 owner dogfood ④ — 星标会话把这颗图标整个换成**实心黄星**（owner：「只是 star 后，会话
  // 前面的 icon 换成实心黄色 star icon 来标识就好了」）。星标动作本身搬进了 `…` 菜单，列表行上
  // 不再常驻按钮。用 `--c-impt`（琥珀）而不是 warn/fail：后两个在本 app 恒表示「出问题了」。
  const Icon = starred ? Star : isEmail ? Mail : MessagesSquare
  const iconClass = starred ? 'text-impt' : 'text-ink-fg-3'
  // 实心只加在星上（Mail / MessagesSquare 填充后会糊成一团）。
  const iconFill = starred ? 'currentColor' : 'none'
  // 🔴 读屏可及性：星标从一颗带 `aria-pressed` 的按钮变成纯视觉图标后，状态必须由图标自己说
  // 出来，否则读屏用户只能从「…」菜单里的动作文案（加星 / 取消星标）倒推。**两态都给名**，
  // 不是只在星标时加一句 —— 搬迁前那颗按钮的 `aria-pressed` 也是两态都播报的，这里守的是同一条
  // parity（何况「这条会话没加星」本身就是信息）。
  // 名给在图标上而不是另起 `sr-only` 文本：按钮的可及名按内容计算，`role="img"` + `aria-label`
  // 会直接并进行标题里（读作「已加星，续约确认」），不必往 DOM 里塞一个只为读屏存在的文本节点。
  // 已知留白（**改动前就如此，不是本批引入**）：Mail / MessagesSquare 表达的「邮件锚定 vs 通用
  // 会话」仍是纯视觉的 —— 那颗图标从来没有可及名，本批不扩大这个缺口，也不顺手补。
  const iconLabel = t(starred ? 'agentView.starred' : 'agentView.notStarred')

  // Inline rename — local draft, re-seeded from the title each time the row enters rename mode
  // (adjust-on-prop-change setState; conditional so it doesn't loop). Enter / Escape both blur the
  // input so onBlur is the single commit/cancel path (no double-fire); an escape flag (mutated only in
  // the keydown handler, never during render) distinguishes cancel from commit.
  const [draft, setDraft] = useState(title)
  const [wasRenaming, setWasRenaming] = useState(renaming)
  const escapeRef = useRef(false)
  /** 这次改名是按键结束的。点别处结束时焦点归被点的地方，不能拉回这一行。 */
  const keyedRef = useRef(false)
  if (renaming !== wasRenaming) {
    setWasRenaming(renaming)
    if (renaming) setDraft(title)
  }
  const commit = (keyed: boolean): void => {
    const next = draft.trim()
    if (next.length > 0 && next !== title) onSubmitRename(next, keyed)
    else onCancelRename(keyed)
  }

  if (renaming) {
    // 主题 v3 C8/批 4: 会话行圆角 rounded-lg(8) → token 化 --r-ctl
    return (
      <div className="relative flex items-center rounded-[var(--r-ctl)] bg-ink-3 pl-2.5">
        <Icon
          size={13}
          strokeWidth={1.75}
          fill={iconFill}
          role="img"
          aria-label={iconLabel}
          className={cn('mr-2 shrink-0', iconClass)}
        />
        <input
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Enter') {
              e.preventDefault()
              keyedRef.current = true
              e.currentTarget.blur()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              escapeRef.current = true
              keyedRef.current = true
              e.currentTarget.blur()
            }
          }}
          onBlur={() => {
            const keyed = keyedRef.current
            keyedRef.current = false
            if (escapeRef.current) {
              escapeRef.current = false
              onCancelRename(keyed)
            } else {
              commit(keyed)
            }
          }}
          aria-label={t('agentView.rename')}
          className="h-9 min-w-0 flex-1 bg-transparent pr-2.5 text-body text-ink-fg outline-none"
        />
      </div>
    )
  }

  return (
    <div
      className={cn(
        // 主题 v3 C8/批 4: 会话行圆角 rounded-lg(8) → token 化 --r-ctl
        'group relative flex items-center rounded-[var(--r-ctl)]',
        // 主题 v3 C5/批 4: 选中 wash 从中性灰 bg-ink-3 收编到 --sel-wash
        // (与 Sidebar/EmailRow 跨视图同一选中签名); 左条 span 本体保留 (owner 红线)。
        selected ? '[background-image:var(--sel-wash)]' : 'hover:bg-ink-fg/[0.04]'
      )}
    >
      {selected && (
        <span
          className="absolute left-0 top-2 bottom-2 w-[3px] rounded-sm"
          style={{ background: 'rgb(var(--c-accent))' }}
        />
      )}
      {/* 08-06 ④：这里原来常驻一颗 star 按钮（`ml-1.5 size-6`），已搬进下面的 `…` 菜单 ——
          行上只剩「点开会话」这一个动作面，星标态由行首图标本身表达。左内边距因此从 pl-1
          （给那颗按钮让位的值）回到 pl-2.5，与重命名态同一条边。 */}
      <button
        type="button"
        {...rowProps}
        onClick={onSelect}
        // 主题 v3 C8/批 4: 会话行点击面圆角 rounded-lg(8) → token 化 --r-ctl
        className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[var(--r-ctl)] pl-2.5 pr-10 text-left"
      >
        <Icon
          size={13}
          strokeWidth={1.75}
          fill={iconFill}
          role="img"
          aria-label={iconLabel}
          className={cn('shrink-0', iconClass)}
        />
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-body',
            unread ? 'font-semibold text-ink-fg' : 'text-ink-fg-1'
          )}
          title={title}
        >
          {title}
        </span>
        {fromIm && (
          // Stage 2 PR-1 (Q18=A) — provenance badge for 飞书-originated sessions. Styling follows
          // the list's existing micro/pill idioms (group-header text-micro + soft ink border);
          // the i18n key ships with a defaultValue（locale files归 PR-4 信任可见收尾）.
          <span className="shrink-0 rounded-full border border-ink-border-soft bg-ink-3 px-1.5 py-px text-micro text-ink-fg-3">
            {t('agentView.fromFeishu', { defaultValue: '来自飞书' })}
          </span>
        )}
        {fromMatter && (
          <span className="shrink-0 rounded-full border border-ink-border-soft bg-ink-3 px-1.5 py-px text-micro text-ink-fg-3">
            {t('agentView.fromMatter', { defaultValue: '事项' })}
          </span>
        )}
        {unread && (
          <span
            data-session-unread-dot
            aria-label={t('chat.sidebar.unread')}
            className="size-1.5 shrink-0 rounded-full bg-coral/100"
          />
        )}
      </button>
      <SessionRowMenu
        tabIndex={rowProps.tabIndex}
        onRename={onStartRename}
        isArchived={isArchived}
        pinned={pinned}
        onPin={() => onPin(!pinned)}
        starred={starred}
        onStar={() => onStar(!starred)}
        onArchive={onArchive}
        onRestore={onRestore}
        onDelete={onDelete}
        t={t}
      />
    </div>
  )
}

/** dogfood-2 — session row hover「...」菜单（demo ThreadListItemMore 形态，取代旧的双 icon 铅笔+
 *  垃圾桶）：hover / 选中 / 菜单打开时显示单个 ... → radix Popover 菜单 改名 / 星标 / 归档 / 删除。
 *  08-06 ④：星标从行上的常驻按钮搬进这里；与置顶**分开两项**（置顶 = 排到最上面的分组，
 *  星标 = 行首图标的标识，两件事）。归档行也能加星（与搬迁前逐字一致）。 */
function SessionRowMenu({
  tabIndex,
  onRename,
  isArchived,
  pinned,
  onPin,
  starred,
  onStar,
  onArchive,
  onRestore,
  onDelete,
  t
}: {
  tabIndex: 0 | -1
  onRename: () => void
  isArchived: boolean
  pinned: boolean
  onPin: () => void
  starred: boolean
  onStar: () => void
  onArchive: () => void
  onRestore: () => void
  onDelete: () => void
  t: TFunction
}): React.ReactElement {
  const [open, setOpen] = useState(false)
  const ITEM =
    'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-aux transition-colors duration-fast'
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <HoverTip asChild text={t('agentView.more')}>
        <PopoverTrigger asChild>
          <button
            type="button"
            tabIndex={tabIndex}
            aria-label={t('agentView.more')}
            className={cn(
              'absolute right-1 grid size-6 place-items-center rounded text-ink-fg-3 transition-opacity duration-fast',
              'hover:bg-ink-4 hover:text-ink-fg',
              open ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
            )}
          >
            <MoreHorizontal size={14} strokeWidth={2} />
          </button>
        </PopoverTrigger>
      </HoverTip>
      <PopoverContent align="start" side="right" sideOffset={6} className="w-44 p-1">
        <button
          type="button"
          onClick={() => {
            setOpen(false)
            onRename()
          }}
          className={cn(ITEM, 'text-ink-fg-1 hover:bg-ink-3')}
        >
          <Pencil size={13} strokeWidth={1.75} className="shrink-0 text-ink-fg-3" />
          {t('agentView.rename')}
          <MenuKbd shortcut="sessionsRename" />
        </button>
        <button
          type="button"
          onClick={() => {
            setOpen(false)
            onStar()
          }}
          className={cn(ITEM, 'text-ink-fg-1 hover:bg-ink-3')}
        >
          <Star
            size={13}
            strokeWidth={1.75}
            fill={starred ? 'currentColor' : 'none'}
            className={cn('shrink-0', starred ? 'text-impt' : 'text-ink-fg-3')}
          />
          {t(starred ? 'agentView.unstar' : 'agentView.star')}
        </button>
        {isArchived ? (
          <button
            type="button"
            onClick={() => {
              setOpen(false)
              onRestore()
            }}
            className={cn(ITEM, 'text-ink-fg-1 hover:bg-ink-3')}
          >
            <ArchiveRestore size={13} strokeWidth={1.75} className="shrink-0 text-ink-fg-3" />
            {t('agentView.restore')}
            <MenuKbd shortcut="sessionsArchive" />
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                onPin()
              }}
              className={cn(ITEM, 'text-ink-fg-1 hover:bg-ink-3')}
            >
              {pinned ? (
                <PinOff size={13} strokeWidth={1.75} className="shrink-0 text-ink-fg-3" />
              ) : (
                <Pin size={13} strokeWidth={1.75} className="shrink-0 text-ink-fg-3" />
              )}
              {t(pinned ? 'agentView.unpin' : 'agentView.pin')}
              <MenuKbd shortcut="sessionsPin" />
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                onArchive()
              }}
              className={cn(ITEM, 'text-ink-fg-1 hover:bg-ink-3')}
            >
              <Archive size={13} strokeWidth={1.75} className="shrink-0 text-ink-fg-3" />
              {t('agentView.archive')}
              <MenuKbd shortcut="sessionsArchive" />
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => {
            setOpen(false)
            onDelete()
          }}
          className={cn(ITEM, 'text-fail hover:bg-fail/10')}
        >
          <Trash2 size={13} strokeWidth={1.75} className="shrink-0" />
          {t('agentView.delete')}
          <MenuKbd shortcut="sessionsDelete" />
        </button>
      </PopoverContent>
    </Popover>
  )
}
