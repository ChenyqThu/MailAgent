// 通知面板内容（task 08-20-notification-center 步骤 7 + M2 批 B5；design §6.3，视觉基线 =
// owner 拍板的 mockup「MailAgent 通知中心」Main/Empty）。
//
// 壳（portal / theme-popover 几何 / 出入场动画）在 `NotificationBellBadge.tsx`，这里只画内容：
//   标题行（未读数 +「更多」） → tab 行（全部 + 四个 category）
//   → 列表（按本地时区分「今天/昨天/更早」）→ 空态。
// 分日、相对时间、图标/色调映射全是纯前端呈现逻辑 —— 后端 list 契约不变、不加分组参数。
//
// M2 补上的三件：① 5 个 tab + per-tab 未读数（`byCategory`，与徽标同一条查询）；
// ② 每条移入时出「标为已处理」和「更多」，右键是同一份菜单；③ deep-link 从两型扩到六型（解析仍在
// `navigation.ts` 单源，这里只负责「解析结果 → 落地动作」的那一跳）。

import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useRouter } from '@tanstack/react-router'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import type { NotificationItem } from '@shared/api/types/notifications'
import { cn } from '@shared/lib/cn'
import { BellIcon, Check } from '@shared/components/icons'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { StaleDataNotice } from '@shared/components/feedback/StaleDataNotice'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { ListRow, type ListRowMenuEvent } from '@shared/components/ui/ListRow'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { useKeymapPresence } from '@shared/hooks/useKeymapShortcut'
import { useMailApi } from '@shared/hooks/useMailApi'
import { navigateToReport, navigateToSettingsTab } from '@shared/navigation/registry'
import {
  navigateToGroupSession,
  navigateToGroupThread
} from '@shared/components/agents/groups/navigation'
import { useContactNavigation } from '@shared/components/contacts/navigation'
import { useCursorMenu } from '@shared/components/library/cursorMenu'
import { navigateToLibraryFile } from '@shared/components/library/deeplink'
import { useMatterNavigation } from '@shared/components/matters/navigation'
import { useActiveEmail } from '@shared/state/active-email'
import { useDavMailReauthStore } from '@shared/state/davmail-reauth'
import { useTeamsReauthStore } from '@shared/state/teams-reauth'

import {
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotificationHistoryList,
  useNotificationList,
  useNotificationUnreadCount,
  useResolveNotification,
  useSnoozeNotification
} from './hooks'
import {
  executeNotificationAction,
  navigateNotificationRoute,
  openNotificationSession,
  parseNotificationActions,
  resolveNotificationLink,
  type NotificationActionSpec
} from './navigation'
import { NotificationIcon } from './NotificationIcon'
import { NotificationListSkeleton } from './NotificationSkeleton'
import {
  NOTIFICATION_TAB_IDS,
  SNOOZE_PRESETS,
  filterByTab,
  groupByDay,
  historyTimeOf,
  notificationTimeLabel,
  snoozeUntilMs,
  sortByHistoryTime,
  tabCategory,
  tabUnread,
  type NotificationTabId,
  type SnoozePreset
} from './notificationModel'

/** 面板打开时焦点落在这一行（见 useFocusTrap）。 */
const FIRST_ROW = { 'data-autofocus': true } as React.ButtonHTMLAttributes<HTMLButtonElement>

/** Snooze 档位 → i18n key（档位值域单源在 notificationModel，这里只映射文案）。 */
const SNOOZE_LABEL_KEY: Record<SnoozePreset, string> = {
  hour: 'notifications.menu.snoozeHour',
  tomorrow: 'notifications.menu.snoozeTomorrow',
  threeDays: 'notifications.menu.snoozeThreeDays'
}

const snoozeUntil = (preset: SnoozePreset): number => snoozeUntilMs(preset, Date.now())

interface RowHandlers {
  onMarkRead(item: NotificationItem): void
  onSnooze(item: NotificationItem, preset: SnoozePreset): void
  onResolve(item: NotificationItem): void
}

/** 行尾「更多」和右键是同一份菜单。 */
function rowMenuItems(
  item: NotificationItem,
  t: TFunction,
  { onMarkRead, onSnooze, onResolve }: RowHandlers
): PopmenuItem[] {
  return [
    ...(item.readAt == null
      ? [
          {
            kind: 'action' as const,
            id: 'read',
            label: t('notifications.menu.markRead'),
            onSelect: () => onMarkRead(item)
          }
        ]
      : []),
    {
      kind: 'submenu',
      id: 'snooze',
      label: t('notifications.menu.snooze'),
      items: SNOOZE_PRESETS.map((preset) => ({
        kind: 'action' as const,
        id: preset,
        label: t(SNOOZE_LABEL_KEY[preset]),
        onSelect: () => onSnooze(item, preset)
      }))
    },
    { kind: 'separator', id: 'sep' },
    {
      kind: 'action',
      id: 'resolve',
      label: t('notifications.menu.resolve'),
      onSelect: () => onResolve(item)
    }
  ]
}

function NotificationRow({
  item,
  nowMs,
  first = false,
  history = false,
  onActivate,
  onAction,
  onMenu,
  ...handlers
}: RowHandlers & {
  item: NotificationItem
  /** 由面板统一注入的「此刻」（见 NotificationPanel 里 nowMs 的取法）—— 逐行各读一次
   *  `Date.now()` 会让同一屏的相对时间基准不一致，也过不了 react-hooks/purity。 */
  nowMs: number
  /** 列表第一条：面板打开时焦点落在它上面。 */
  first?: boolean
  /** 历史（已处理）视图：行是终态，既没有可做的动作也没有未读态，时间读处理时刻。 */
  history?: boolean
  onActivate(item: NotificationItem): void
  onAction(item: NotificationItem, action: NotificationActionSpec): void
  onMenu(event: ListRowMenuEvent, item: NotificationItem): void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const actions = useMemo(
    () => (history ? [] : parseNotificationActions(item.payload)),
    [history, item.payload]
  )
  const time = notificationTimeLabel(
    history ? historyTimeOf(item) : item.lastEventAt,
    nowMs,
    i18n.language,
    t
  )

  return (
    // 行离面板边 6px，未读圆点才不会贴边。
    <div data-notification-row className="mx-1.5 [&:last-child_[data-row-line]]:hidden">
      <ListRow
        // 历史行一律按已读画：未读数只统计活跃行，在这里标未读只会让人以为还有事要做。
        unread={!history && item.readAt == null}
        leading={<NotificationIcon item={item} />}
        title={item.title}
        meta={
          <>
            {item.recurrenceNo > 1 && (
              <span title={t('notifications.recurrenceTitle', { count: item.recurrenceNo })}>
                {t('notifications.recurrence', { count: item.recurrenceNo })}
              </span>
            )}
            <span title={time.title}>{time.text}</span>
          </>
        }
        // 已处理是终态：没有能做的操作，按钮和右键菜单都不出。
        actions={
          history ? undefined : (
            <HoverTip asChild text={t('notifications.menu.resolve')}>
              <button
                type="button"
                aria-label={t('notifications.menu.resolve')}
                onClick={() => handlers.onResolve(item)}
                className="grid size-6 place-items-center rounded-[var(--r-ctl)] text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/60"
              >
                <Check size={15} strokeWidth={2} aria-hidden />
              </button>
            </HoverTip>
          )
        }
        // 「更多」一直占着位置，平时只是看不见：时间因此离面板右边有足够的空。
        trailing={
          history ? undefined : (
            <span className="flex h-5 items-center opacity-0 transition-opacity duration-fast group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100 has-[[aria-expanded=true]]:opacity-100">
              <OverflowMenu
                label={t('notifications.menu.trigger')}
                items={rowMenuItems(item, t, handlers)}
                width={208}
                className="size-6"
              />
            </span>
          )
        }
        onOpen={() => onActivate(item)}
        onMenu={history ? undefined : (event) => onMenu(event, item)}
        buttonProps={first ? FIRST_ROW : undefined}
        className={cn(
          history ? 'pr-10' : 'pr-1',
          actions.length > 0 && 'pb-1.5 [&>[data-row-line]]:hidden'
        )}
      >
        {item.body ? <span className="line-clamp-2 text-ink-fg-2">{item.body}</span> : undefined}
      </ListRow>
      {actions.length > 0 && (
        // 左边和正文对齐：行内边距 16、图标槽 20、间隔 10。
        <div className="relative flex flex-wrap gap-1.5 pb-3 pl-[46px] pr-4">
          {actions.map((act, idx) => (
            <Button
              key={`${act.id}-${idx}`}
              size="sm"
              variant="secondary"
              onClick={() => onAction(item, act)}
            >
              {act.label}
            </Button>
          ))}
          <span
            aria-hidden
            data-row-line=""
            className="pointer-events-none absolute bottom-0 left-[46px] right-1 h-px bg-[var(--hairline)]"
          />
        </div>
      )}
    </div>
  )
}

function rowElements(list: HTMLElement | null): HTMLElement[] {
  return Array.from(list?.querySelectorAll<HTMLElement>('[data-notification-row]') ?? [])
}

/** 焦点落在行的主按钮上（⏎ 打开）；行尾的「更多」用 Tab 到达。 */
function focusRow(row: HTMLElement | undefined): void {
  row?.querySelector('button')?.focus()
}

export function NotificationPanel({ onClose }: { onClose(): void }): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  // `library` 型的落地借道 `router.history.push`（不是 `navigate({ to: '/library' })`）——
  // 该路由由另一批注册，注册前 `to` 字面量过不了 typecheck；history 是路由器的公开面，
  // push 之后照常走匹配（见 `library/deeplink.ts` 头注）。
  const router = useRouter()
  const api = useMailApi()
  const [tab, setTab] = useState<NotificationTabId>('all')
  const rowMenu = useCursorMenu<NotificationItem>()
  // 历史（已处理）视图。「标为已处理」之后条目从活跃列表消失，行还在库里（resolve 只改
  // state 不删行）—— 这个开关就是它唯一的入口。
  const [history, setHistory] = useState(false)
  const category = tabCategory(tab)
  // 一条查询喂五个 tab：拉的是全类目那一份，切 tab 只在下面本地过滤 —— 面板打开即有内容
  // （启动预热已把这份缓存放好），切 tab 不再各自冷加载各自白屏。
  const activeList = useNotificationList(true)
  // 历史那份是独立 key、只在历史态才拉；活跃那份**不关掉** —— 来回切视图不该把已经在手
  // 的活跃缓存冲掉再冷取一遍。
  const historyList = useNotificationHistoryList(history)
  const list = history ? historyList : activeList
  // 与铃铛徽标**同一条查询**（同 queryKey，react-query 去重不多发请求）：tab 上的未读数、
  // 头部 chip、「全部已读」的可用性全读它，三处口径因此不会各说各话。
  const counts = useNotificationUnreadCount()
  const markRead = useMarkNotificationRead()
  const markAllRead = useMarkAllNotificationsRead()
  const snooze = useSnoozeNotification()
  const resolve = useResolveNotification()
  const openContactQueue = useContactNavigation((state) => state.openQueue)
  const openMatter = useMatterNavigation((state) => state.open)
  const openDavMailReauth = useDavMailReauthStore((state) => state.openDialog)

  const allItems = list.data?.items
  // tab 过滤在前端做；未读计数不走这里（读服务端 `byCategory`，见下面的 tabOptions）——
  // 两条口径分家是有意的：过滤的是「这一屏能看到的」，计数报的是「服务端一共有多少」。
  const items = useMemo(() => {
    const filtered = filterByTab(allItems ?? [], tab)
    // 历史视图显示的是处理时刻，排序跟着换（否则组头与行上的时间会打架，见 model 头注）。
    return history ? sortByHistoryTime(filtered) : filtered
  }, [allItems, tab, history])
  const unread = tabUnread(tab, counts.data)
  // 「此刻」的基准：优先取本次数据的落地时刻（React Query 的纯值，随每次 refetch 前进），
  // 首帧无数据时回落面板打开的时刻。🔴 不在 render 里直读 `Date.now()` —— 那是不纯调用
  // (react-hooks/purity)，而且逐处各读一次会让分日与相对时间用两个不同的 now。
  const [openedAt] = useState(() => Date.now())
  const nowMs = list.dataUpdatedAt || openedAt
  // 分组只随数据/基准变，不随每次 render 重算。
  const groups = useMemo(
    () => groupByDay(items, nowMs, history ? historyTimeOf : undefined),
    [items, nowMs, history]
  )

  useKeymapPresence(['notificationsDown', 'notificationsUp'])
  const listRef = useRef<HTMLDivElement>(null)
  const lastRowRef = useRef(0)
  const onListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    // 行菜单 portal 在 body 上，它的方向键会沿 React 树冒泡到这里。
    if (!(e.target instanceof Node) || !listRef.current?.contains(e.target)) return
    e.preventDefault()
    const rows = rowElements(listRef.current)
    const current = rows.findIndex((row) => row.contains(e.target as Node))
    focusRow(rows[current + (e.key === 'ArrowDown' ? 1 : current < 0 ? 1 : -1)])
  }
  // 有焦点的那一行被处理掉、或面板打开后列表才加载出来时，焦点会掉到 body 或停在列表容器
  // 上：接到原位置的那一行，列表空了就留在容器里，Esc / Tab 才继续有效。
  useEffect(() => {
    const active = document.activeElement
    if (active !== document.body && active !== listRef.current) return
    const rows = rowElements(listRef.current)
    if (rows.length > 0) focusRow(rows[Math.min(lastRowRef.current, rows.length - 1)])
    else listRef.current?.focus()
  }, [items])

  const activate = (item: NotificationItem): void => {
    // 历史视图是只读的：不回写 readAt（已处理行不进任何徽标口径，标它没有消费点），
    // 但点击照常按 link 跳转 —— 「找回那条通知」的下一步多半就是去看它指向的东西。
    if (!history && item.readAt == null) markRead.mutate(item)
    const link = resolveNotificationLink(item.payload)
    if (!link) return // 无 link / 未知型 → 只标已读，面板不动（design §6.4）
    onClose()
    switch (link.type) {
      case 'session':
        // 落地单源在 ./navigation（与系统通知点击共用）：带 agentId / 回查判定是 agent 的
        // 会话 → 团队页那位成员的记录档；其余仍是对话域 AI 分段。
        void openNotificationSession(navigate, link, {
          getSession: (id) => api.chat.getSession(id)
        })
        return
      case 'group':
        // 群会话不是主 agent 会话面：走群聊分段的落地单源（与系统通知点击共用那一处）。
        navigateToGroupSession(navigate, link.sessionId)
        return
      case 'thread':
        // T3：话题回复不在群主时间线上，必须连话题面一起打开（落地单源同上）。
        navigateToGroupThread(navigate, link.groupId, link.threadId)
        return
      case 'report':
        // 08-27 P3：报告有了自己的路由，深链直接落 `/reports/$reportId` —— 原来那条
        // store-intent（reportNavigation）随之退役。目标报告不在列表里（已删 / 分页
        // 没翻到）时 ReportsPage 的派生选中回落第一份，不弹空详情。
        navigateToReport(navigate, link.reportId)
        return
      case 'contact_queue':
        openContactQueue()
        void navigate({ to: '/contacts' })
        return
      case 'matter':
        openMatter(link.publicId, { itemId: link.itemId })
        void navigate({ to: '/matters' })
        return
      case 'updater_restart':
        // 现成守卫：`updater.ts` 在 state !== 'downloaded' 时直接 no-op，不会误退出。
        void api.updater.quitAndInstall()
        return
      case 'davmail_reauth':
        openDavMailReauth()
        return
      case 'teams_reauth':
        useTeamsReauthStore.getState().openDialog()
        return
      case 'email':
        useActiveEmail.getState().setActive(link.emailId, { navTarget: true })
        void navigate({ to: '/' })
        return
      case 'library':
        // `/library` 页读 URL 的 `file` 参数后自行展开所在文件夹 + 选中 + missing/trashed
        // 时 toast（design §9.5），这里只负责把 URL 换过去。
        navigateToLibraryFile(router, link.fileId)
        return
      case 'route':
        // 落地 switch 单源在 ./navigation（与系统通知点击共用；含 `/settings` case 与
        // `default: never` 穷尽闸）。
        navigateNotificationRoute(navigate, link)
        return
    }
  }

  const tabOptions = NOTIFICATION_TAB_IDS.map((id) => {
    const label = t(`notifications.tab.${id}`)
    // 🔴 历史态不挂计数：这条计数是**活跃未读**口径（服务端 unread-count 只统计活跃行），
    // 挂在一屏已处理条目上方会读成「这个 tab 里有 3 条」而其实一条都不在眼前。
    const count = history ? 0 : tabUnread(id, counts.data)
    return {
      value: id,
      ariaLabel: label,
      label: (
        <span className="flex items-center gap-1">
          <span>{label}</span>
          {count > 0 && (
            <span className="tabular-nums text-ink-fg-2">{count > 99 ? '99+' : count}</span>
          )}
        </span>
      )
    }
  })

  const handlers: RowHandlers = {
    onMarkRead: (target) => markRead.mutate(target),
    onSnooze: (target, preset) => snooze(target, snoozeUntil(preset)),
    onResolve: resolve
  }

  const panelMenu: PopmenuItem[] = [
    // 标的是当前这个分类，所以分类下要换个说法。
    ...(history
      ? []
      : [
          {
            kind: 'action' as const,
            id: 'read-all',
            label: t(
              category === null ? 'notifications.markAllRead' : 'notifications.markCategoryRead'
            ),
            disabled: unread === 0,
            onSelect: () => markAllRead.mutate(category ?? undefined)
          }
        ]),
    {
      kind: 'action',
      id: 'history',
      label: t(history ? 'notifications.history.back' : 'notifications.history.open'),
      onSelect: () => setHistory((on) => !on)
    },
    { kind: 'separator', id: 'sep' },
    {
      kind: 'action',
      id: 'settings',
      label: t('notifications.settings'),
      onSelect: () => {
        onClose()
        navigateToSettingsTab(navigate, 'notifications')
      }
    }
  ]

  return (
    <>
      <header className="flex items-center gap-1.5 px-4 pb-1.5 pt-3">
        <h2 className="min-w-0 flex-1 truncate text-lead font-semibold text-ink-fg">
          {t(history ? 'notifications.history.title' : 'notifications.title')}
        </h2>
        {!history && unread > 0 && (
          <span className="text-aux tabular-nums text-ink-fg-2">
            {t('notifications.unreadChip', { count: unread })}
          </span>
        )}
        <OverflowMenu items={panelMenu} className="-mr-1.5" />
      </header>

      {/* 段宽随文字：英文标签加上计数，五段等分会折行；放不下时这一行自己横向滚动。 */}
      <div className="overflow-x-auto px-4 pb-1.5 scrollbar-none">
        <SegmentedControl<NotificationTabId>
          value={tab}
          onChange={setTab}
          options={tabOptions}
          ariaLabel={t('notifications.tabsAria')}
        />
      </div>

      {list.isError && list.data !== undefined ? (
        <StaleDataNotice
          updatedAt={list.dataUpdatedAt}
          onRetry={() => void list.refetch()}
          className="mx-3 mt-2"
        />
      ) : null}

      <div
        ref={listRef}
        tabIndex={-1}
        data-autofocus={items.length === 0 || undefined}
        onKeyDown={onListKeyDown}
        onFocus={(e) => {
          const index = rowElements(listRef.current).findIndex((row) => row.contains(e.target))
          if (index >= 0) lastRowRef.current = index
        }}
        className="max-h-[440px] overflow-y-auto pb-1.5 focus:outline-none"
      >
        {list.isPending ? (
          <NotificationListSkeleton />
        ) : list.isError && list.data === undefined ? (
          <QueryErrorState
            title={t('notifications.error')}
            error={list.error}
            retryLabel={t('common.reload')}
            onRetry={() => void list.refetch()}
          />
        ) : items.length === 0 ? (
          <EmptyState
            className="min-h-[180px]"
            icon={<BellIcon size={20} />}
            title={t(history ? 'notifications.history.empty.title' : 'notifications.empty.title')}
            hint={t(history ? 'notifications.history.empty.hint' : 'notifications.empty.hint')}
          />
        ) : (
          <>
            {groups.map((group, i) => (
              <div key={`${group.bucket}-${i}`}>
                <h3 className="px-4 pb-1 pt-3 text-aux text-ink-fg-2">
                  {t(`notifications.group.${group.bucket}`)}
                </h3>
                {group.items.map((item) => (
                  <NotificationRow
                    key={item.id}
                    item={item}
                    nowMs={nowMs}
                    first={item === groups[0]?.items[0]}
                    history={history}
                    onMenu={rowMenu.openAt}
                    onActivate={activate}
                    onAction={(target, act): void => {
                      if (!history && target.readAt == null) markRead.mutate(target)
                      if (act.id !== 'snooze_1h') onClose()
                      executeNotificationAction(act, {
                        navigate,
                        onSnooze1h: () => snooze(target, Date.now() + 3_600_000)
                      })
                    }}
                    {...handlers}
                  />
                ))}
              </div>
            ))}
          </>
        )}
      </div>

      {/* portal 档：列表会滚动，行内的菜单会被裁掉。铃铛的点外面关闭和 Esc 按
          `[data-popmenu-portal]` 放行，见 NotificationBellBadge。 */}
      <span {...rowMenu.anchorProps} />
      {rowMenu.payload && (
        <Popmenu
          open
          portal
          onClose={rowMenu.close}
          ariaLabel={t('notifications.menu.trigger')}
          items={rowMenuItems(rowMenu.payload, t, handlers)}
          triggerRef={rowMenu.anchorRef}
          align="start"
          width={208}
        />
      )}
    </>
  )
}
