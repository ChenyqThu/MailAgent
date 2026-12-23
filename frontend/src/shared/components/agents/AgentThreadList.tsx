// AI 对话页左侧的对话列表。只管显示和列表自己的状态（搜索、筛选、分组展开、改名），会话的读写都在
// 父组件 AgentViewLayout。清单是合并的（邮件、事项、飞书来的都在），按最近更新分成今天 / 昨天 /
// 更早，置顶在最上面，归档在最下面且默认收起。
//
// 收起整列由顶栏统一负责（navHidden），这里没有自己的收起按钮。

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MoreHorizontal, Star } from 'lucide-react'

import type { ChatSessionListItem } from '@shared/api/types'
import { cn } from '@shared/lib/cn'
import { isSessionUnread } from '@shared/lib/chatUnread'
import type { ListStatus } from '@shared/lib/listStatus'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { contactKeysYield } from '@shared/components/contacts/useContactKeyboardNav'
import { SkeletonRow } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { ChevronDown, ListFilterIcon, Pin, SquarePenIcon } from '@shared/components/icons'
import { useCursorMenu } from '@shared/components/library/cursorMenu'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { LeavingRow } from '@shared/components/ui/LeavingRow'
import { ListRow, type ListRowMenuEvent } from '@shared/components/ui/ListRow'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { useExitingRows } from '@shared/hooks/useExitingRows'

import { reportFullTime } from './reportName'
import { SessionRenameInput } from './SessionRenameInput'
import { SessionSearchBox, SessionSearchEmpty } from './SessionSearchBox'
import { sessionMenuItems } from './sessionMenu'
import { sessionTimeText } from './sessionTime'
import { titleOf } from './sessionTitle'
import { useListRowNav, type ListRowNav } from './useListRowNav'
import { useSessionFilter } from './useSessionFilter'

export interface AgentThreadListProps {
  /** 全部会话，新的在前。 */
  items: ChatSessionListItem[]
  /** 列表查询的状态（`listStatusOf`）。读失败时显示原因和重新加载，不显示成空列表。 */
  status: ListStatus
  error?: unknown
  onRetry: () => void
  activeSessionId: number | null
  onSelect: (id: number) => void
  onNew: () => void
  onDelete: (id: number) => void
  onRename: (id: number, title: string) => void
  onArchive: (id: number) => void
  onRestore: (id: number) => void
  onPin: (id: number, pinned: boolean) => void
  onStar: (id: number, starred: boolean) => void
  /** Agent id → 名字。对话属于某个自定义 Agent 时写在第二行，也是筛选里的选项。 */
  agentNames?: Readonly<Record<string, string>>
  /** 窄窗单栏：占满宽度。 */
  fluid?: boolean
  /** 顶栏把这一列收起来了：宽度归零但不卸载，滚动位置和分组展开都还在。 */
  navHidden?: boolean
  /** 一次性请求：展开已归档的分组，完成后回调。 */
  revealArchived?: boolean
  onArchivedRevealed?: () => void
}

type GroupKey = 'pinned' | 'today' | 'yesterday' | 'earlier' | 'archived'
const GROUP_ORDER: readonly GroupKey[] = ['pinned', 'today', 'yesterday', 'earlier', 'archived']

const sessionIdOf = (s: ChatSessionListItem): number => s.id

function groupOf(updatedAtMs: number, todayStartMs: number): GroupKey {
  if (updatedAtMs >= todayStartMs) return 'today'
  if (updatedAtMs >= todayStartMs - 86_400_000) return 'yesterday'
  return 'earlier'
}

const NO_NAMES: Readonly<Record<string, string>> = {}

/** 「按 Agent」筛选里通用 Agent 的取值；其余取值是 Agent 的 id。 */
const GENERAL_AGENT = 'main'

export function AgentThreadList({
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
  agentNames = NO_NAMES,
  fluid,
  navHidden = false,
  revealArchived = false,
  onArchivedRevealed
}: AgentThreadListProps): React.ReactElement {
  const { t } = useTranslation()
  const [renamingId, setRenamingId] = useState<number | null>(null)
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

  const agentNameOf = useCallback(
    (s: ChatSessionListItem): string | null =>
      s.agent_id ? (agentNames[s.agent_id] ?? t('common.unknownAgent')) : null,
    [agentNames, t]
  )

  // ── 搜索和筛选 ──
  const [query, setQuery] = useState('')
  const [agentFilter, setAgentFilter] = useState<string | null>(null)
  const [starredOnly, setStarredOnly] = useState(false)
  const filterOn = agentFilter !== null || starredOnly
  const narrowed = query.trim() !== '' || filterOn
  const filtered = useMemo(
    () =>
      items.filter(
        (s) =>
          (!starredOnly || Boolean(s.starred)) &&
          (agentFilter === null || (s.agent_id ?? GENERAL_AGENT) === agentFilter)
      ),
    [items, starredOnly, agentFilter]
  )
  const visible = useSessionFilter(filtered, query, agentNameOf)
  const searchRef = useRef<HTMLInputElement>(null)
  const clearNarrowing = (): void => {
    setQuery('')
    setAgentFilter(null)
    setStarredOnly(false)
    searchRef.current?.focus()
  }
  const focusSearch = useCallback((evt: KeyboardEvent): boolean => {
    if (contactKeysYield(evt.target)) return false
    evt.preventDefault()
    searchRef.current?.focus()
    return true
  }, [])
  useKeymapShortcut('sessionsSearch', focusSearch, { enabled: !navHidden })

  const [filterOpen, setFilterOpen] = useState(false)
  const filterRef = useRef<HTMLButtonElement>(null)
  const agentIds = [...new Set(items.flatMap((s) => (s.agent_id ? [s.agent_id] : [])))]
  const agentOption = (value: string | null, label: string): PopmenuItem => ({
    kind: 'radio',
    id: `agent-${value ?? 'all'}`,
    label,
    checked: agentFilter === value,
    onSelect: () => setAgentFilter(value)
  })
  const filterItems: PopmenuItem[] = [
    // 列表里只有通用 Agent 的对话时，按 Agent 分没有意义。
    ...(agentIds.length === 0
      ? []
      : [
          { kind: 'label' as const, id: 'agent', label: t('agentView.filter.byAgent') },
          agentOption(null, t('agentView.filter.allAgents')),
          agentOption(GENERAL_AGENT, t('chat.title')),
          ...agentIds.map((id) => agentOption(id, agentNames[id] ?? t('common.unknownAgent'))),
          { kind: 'separator' as const, id: 'agent-end' }
        ]),
    {
      kind: 'checkbox',
      id: 'starred',
      label: t('agentView.filter.starred'),
      checked: starredOnly,
      onToggle: () => setStarredOnly((on) => !on)
    }
  ]

  // ── 分组 ──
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
  // 归档优先于置顶。
  for (const s of visible) {
    if (s.archived) grouped.archived.push(s)
    else if (s.pinned_at != null) grouped.pinned.push(s)
    else grouped[groupOf(s.updated_at, todayStartMs)].push(s)
  }
  grouped.pinned.sort((a, b) => (b.pinned_at ?? 0) - (a.pinned_at ?? 0))

  // 搜索和筛选时全部展开，命中的归档对话才看得到。
  const isCollapsed = (g: GroupKey): boolean => !narrowed && collapsedGroups.has(g)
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
    // 归档里的对话没有置顶，和「更多」菜单一致。
    if (item === undefined || item.archived) return
    nav.keepFocus(id)
    onPin(id, item.pinned_at == null)
  }
  const endRename = (id: number, keyed: boolean): void => {
    if (keyed) nav.keepFocus(id)
    setRenamingId(null)
  }

  const keys = { enabled: !navHidden }
  useKeymapShortcut('sessionsNavDown', nav.moveDown, keys)
  useKeymapShortcut('sessionsNavUp', nav.moveUp, keys)
  useKeymapShortcut('sessionsRename', (evt) => nav.actOnRow(evt, setRenamingId), keys)
  useKeymapShortcut('sessionsDelete', (evt) => nav.actOnRow(evt, removeRow), keys)
  useKeymapShortcut('sessionsArchive', (evt) => nav.actOnRow(evt, toggleArchived), keys)
  useKeymapShortcut('sessionsPin', (evt) => nav.actOnRow(evt, togglePinned), keys)

  // ── 行菜单：整张列表共用一个，锚在「更多」按钮上，或右键的位置 ──
  const cursorMenu = useCursorMenu<number>()
  const [buttonMenuId, setButtonMenuId] = useState<number | null>(null)
  const moreRef = useRef<HTMLButtonElement | null>(null)
  const menuItem = items.find((s) => s.id === (buttonMenuId ?? cursorMenu.payload))
  const closeRowMenu = (): void => {
    setButtonMenuId(null)
    cursorMenu.close()
  }

  const showTools = status === 'ready' && items.length > 0

  return (
    <aside
      data-nav-second
      className={cn(
        'flex h-full shrink-0 flex-col overflow-hidden',
        fluid
          ? 'w-full'
          : 'w-[var(--app-second-w,336px)] border-r border-[var(--hairline)] transition-[width] duration-base ease-standard motion-reduce:transition-none'
      )}
      style={
        navHidden && !fluid ? { width: 0, visibility: 'hidden', borderRightWidth: 0 } : undefined
      }
    >
      <div className="relative shrink-0 pb-1.5 pt-2.5">
        <div className="flex items-center gap-1 pb-2 pl-4 pr-2.5">
          <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-ink-fg">
            {t('agentView.historyTitle')}
          </h2>
          {showTools && (
            <HoverTip asChild side="bottom" text={t('agentView.filter.button')}>
              <Button
                ref={filterRef}
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t('agentView.filter.button')}
                aria-haspopup="menu"
                aria-expanded={filterOpen}
                onClick={() => setFilterOpen((open) => !open)}
                className={cn(
                  'relative w-7 shrink-0 px-0',
                  filterOn ? 'text-coral hover:text-coral' : 'text-ink-fg-2',
                  filterOpen && 'bg-ink-3'
                )}
              >
                <ListFilterIcon />
                {filterOn && (
                  <span
                    aria-hidden
                    className="absolute right-[3px] top-[3px] size-1.5 rounded-full bg-coral/100 ring-2 ring-ink-1"
                  />
                )}
              </Button>
            </HoverTip>
          )}
          <HoverTip asChild side="bottom" text={t('agentView.newSession')} shortcut="chatNew">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={t('agentView.newSession')}
              onClick={onNew}
              className="w-7 shrink-0 px-0 text-ink-fg-2"
            >
              <SquarePenIcon />
            </Button>
          </HoverTip>
        </div>
        {showTools && (
          <div className="px-3">
            <SessionSearchBox
              value={query}
              onChange={setQuery}
              placeholder={t('sessions.searchPlaceholder')}
              shortcut="sessionsSearch"
              inputRef={searchRef}
            />
          </div>
        )}
        <Popmenu
          open={filterOpen}
          onClose={() => setFilterOpen(false)}
          items={filterItems}
          ariaLabel={t('agentView.filter.button')}
          triggerRef={filterRef}
          width={220}
          anchorClassName="right-2 top-11"
        />
      </div>

      <div
        ref={listRef}
        onFocus={nav.onFocus}
        onKeyDown={nav.onKeyDown}
        className="scrollbar-thin min-h-0 flex-1 overflow-y-auto px-1 pb-2"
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
          <div className="px-4 py-6 text-center text-aux text-ink-fg-2">
            {t('agentView.emptyHistory')}
          </div>
        ) : visible.length === 0 ? (
          <SessionSearchEmpty
            title={t('sessions.noMatchTitle')}
            clearLabel={filterOn ? t('agentView.filter.clear') : undefined}
            onClear={clearNarrowing}
          />
        ) : (
          GROUP_ORDER.map((g) => (
            <SessionGroup
              key={g}
              label={t(`agentView.group.${g}`)}
              pinned={g === 'pinned'}
              rows={grouped[g]}
              collapsed={isCollapsed(g)}
              animateExit={!narrowed}
              onToggle={() => toggleGroup(g)}
              renderRow={(s) => (
                <SessionRow
                  rowProps={nav.rowProps(s.id)}
                  item={s}
                  agentName={agentNameOf(s)}
                  unread={s.id !== activeSessionId && isSessionUnread(s)}
                  selected={s.id === activeSessionId}
                  onSelect={() => onSelect(s.id)}
                  renaming={renamingId === s.id}
                  onSubmitRename={(next, keyed) => {
                    endRename(s.id, keyed)
                    onRename(s.id, next)
                  }}
                  onCancelRename={(keyed) => endRename(s.id, keyed)}
                  menuOpen={buttonMenuId === s.id}
                  onMore={(button) => {
                    moreRef.current = button
                    setButtonMenuId(buttonMenuId === s.id ? null : s.id)
                  }}
                  onMenu={(event) => {
                    setButtonMenuId(null)
                    cursorMenu.openAt(event, s.id)
                  }}
                />
              )}
            />
          ))
        )}
      </div>
      <span {...cursorMenu.anchorProps} />
      {menuItem !== undefined && (
        <Popmenu
          key={buttonMenuId === null ? 'cursor' : 'button'}
          open
          onClose={closeRowMenu}
          ariaLabel={titleOf(menuItem, t)}
          portal
          align={buttonMenuId === null ? 'start' : 'end'}
          width={200}
          triggerRef={buttonMenuId === null ? cursorMenu.anchorRef : moreRef}
          items={sessionMenuItems(
            t,
            'list',
            {
              pinned: menuItem.pinned_at != null,
              starred: Boolean(menuItem.starred),
              archived: menuItem.archived
            },
            {
              onRename: () => setRenamingId(menuItem.id),
              onTogglePin: () => togglePinned(menuItem.id),
              onToggleStar: () => onStar(menuItem.id, !menuItem.starred),
              onToggleArchive: () => toggleArchived(menuItem.id),
              onDelete: () => removeRow(menuItem.id)
            }
          )}
        />
      )}
    </aside>
  )
}

/** 一个可折叠的分组。最后一行离开时，等它收起完再撤掉组头。 */
function SessionGroup({
  label,
  pinned,
  rows,
  collapsed,
  animateExit,
  onToggle,
  renderRow
}: {
  label: string
  pinned: boolean
  rows: ChatSessionListItem[]
  collapsed: boolean
  animateExit: boolean
  onToggle: () => void
  renderRow: (item: ChatSessionListItem) => React.ReactNode
}): React.ReactElement | null {
  const shown = useExitingRows(rows, sessionIdOf, animateExit && !collapsed)
  if (shown.length === 0) return null
  return (
    <div>
      {/* 样子和邮件列表的分组标题同一份（inbox.css）。 */}
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        data-collapsed={collapsed}
        className="group-header w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70"
      >
        <ChevronDown className="group-chev" aria-hidden />
        {pinned && <Pin className="group-pin-glyph" fill="currentColor" aria-hidden />}
        <span>{label}</span>
        <span className="group-count">{rows.length}</span>
      </button>
      {!collapsed &&
        shown.map(({ key, item, leaving }) =>
          leaving ? (
            <LeavingRow key={`leaving-${key}`}>{renderRow(item)}</LeavingRow>
          ) : (
            <Fragment key={key}>{renderRow(item)}</Fragment>
          )
        )}
    </div>
  )
}

function SessionRow({
  rowProps,
  item,
  agentName,
  unread,
  selected,
  renaming,
  menuOpen,
  onSelect,
  onSubmitRename,
  onCancelRename,
  onMore,
  onMenu
}: {
  rowProps: ReturnType<ListRowNav<number>['rowProps']>
  item: ChatSessionListItem
  agentName: string | null
  unread: boolean
  selected: boolean
  renaming: boolean
  menuOpen: boolean
  onSelect: () => void
  /** `keyed`：这次改名是按键结束的。点别处结束时焦点归被点的地方，不能拉回这一行。 */
  onSubmitRename: (title: string, keyed: boolean) => void
  onCancelRename: (keyed: boolean) => void
  onMore: (button: HTMLButtonElement) => void
  onMenu: (event: ListRowMenuEvent) => void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const title = titleOf(item, t)
  const source =
    item.origin === 'im'
      ? t('agentView.fromFeishu')
      : item.anchor_type === 'matter'
        ? t('agentView.fromMatter')
        : agentName
  const details = [
    source,
    item.message_count > 0 && t('chat.sidebar.messageCount', { n: item.message_count })
  ].filter(Boolean)
  const star = Boolean(item.starred) && (
    <Star
      size={13}
      fill="currentColor"
      role="img"
      aria-label={t('agentView.starred')}
      className="mr-1.5 inline shrink-0 align-[-1.5px] text-impt"
    />
  )
  const description = (
    <span className="tabular-nums">
      <span title={reportFullTime(item.updated_at, i18n.language)}>
        {sessionTimeText(item.updated_at, t)}
      </span>
      {details.map((text) => ` · ${text}`).join('')}
    </span>
  )

  if (renaming) {
    return (
      <ListRow
        selected={selected}
        title={
          <span className="flex items-center">
            {star}
            <SessionRenameInput title={title} onSubmit={onSubmitRename} onCancel={onCancelRename} />
          </span>
        }
        description={description}
      />
    )
  }
  return (
    <ListRow
      title={
        <span title={title}>
          {star}
          {title}
        </span>
      }
      description={description}
      unread={unread}
      selected={selected}
      onOpen={onSelect}
      onMenu={onMenu}
      buttonProps={rowProps}
      actions={
        <HoverTip asChild text={t('agentView.more')}>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            tabIndex={rowProps.tabIndex}
            aria-label={t('agentView.more')}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(event) => onMore(event.currentTarget)}
            className={cn(
              'size-5 text-ink-fg-2 [&_svg]:size-4',
              menuOpen && 'bg-ink-3 text-ink-fg'
            )}
          >
            <MoreHorizontal aria-hidden />
          </Button>
        </HoverTip>
      }
    />
  )
}
