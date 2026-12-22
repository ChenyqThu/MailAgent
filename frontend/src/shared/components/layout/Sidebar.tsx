// task 08-24-l4-nav-shell Step B — 方案 B nav shell 的组装层。
//
// 老单栏（240↔56 双宽态，三段 11-13 行）退役，拆为：
//   · IconRail（56px 常驻图标导轨，切域）
//   · DomainPanel（域二级栏，随域换内容；宽读 --app-second-w）
// 本文件负责**数据与写路径**：mailbox 计数 / 事项关注 / agent 未读 → badgeValue，
// 邮件视图切换（setView + `?view=` 同步 + useMailbox 联动）、同步状态点、域推导
// （navActiveDomain）。渲染细节在两个子组件。
//
// task 09-01-sidebar-fluid-optimization（owner 拍板 A′+C 混合）—— 本文件接 nav-shell store：
//   · 路由归属域 → `setDomain`（切域回放该域的 `{collapsed, width}`，store 写两个 CSS 变量，
//     过渡在 :root 上，顶栏左段 / 二级栏 / 清单列同帧跟随）；
//   · 折叠态 hover / 聚焦导轨格 150ms 开 peek、离开导轨与浮层 300ms 关（定时器在这里，
//     导轨与浮层都不知道对方）；
//   · 主菜单隐藏时：指到窗口左边缘（.nav-rail-edge）150ms 或键盘聚焦进去就浮出，离开
//     300ms 收回；浮出期间照样能从格子上浮出列表；
//   · 拖宽手柄（NavResizeHandle）；收起按钮在 TitleBar，`[` `]` 在 GlobalShortcuts；
//   · 远程 web <768 抽屉：`caps.offCanvasNav && belowMd` ⇒ mode='drawer'，左列 off-canvas。
//
// 🔴 AppShell 红线：Sidebar 仍是中行的**单个** flex item（外层 aside 自身是
// flex row 容器，rail + panel 是它的内部列）——AssistantChatDock 兄弟位挤压语义
// 不变，AppShell 零改动。抽屉遮罩是 position:fixed 的兄弟，不占 flex 位。
// `[data-app-nav]` 唯一根 / `.row-selected ≤ 1` 契约保留（闸：tests/components/sidebar-contract.test.tsx）。
//
// 条目单源仍是 `@shared/navigation/registry`（Step R）：rail 格与 panel 行都是
// registry 投影，路由 path 字面量不出现在本文件。

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { qk } from '@shared/lib/queryKeys'
import { useNavigate, useRouter, useRouterState } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import type { EventsConnectionState } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useIsBelowLg, useIsBelowMd } from '@shared/hooks/useMediaQuery'
import { usePollingFallback } from '@shared/hooks/usePollingFallback'
import { caps } from '@shared/lib/caps'
import { isInboxMailbox, mailboxForView } from '@shared/lib/mailboxSemantics'
import { navigateToDomain } from '@shared/navigation/domain-location'
import {
  navActiveDomain,
  navDomainSecond,
  navigateToNavEntry,
  preloadNavEntry,
  type NavBadgeKind,
  type NavEntry
} from '@shared/navigation/registry'
import { useVisibleNavEntries } from '@shared/navigation/useNavGates'
import { useEmailFilter, type EmailView } from '@shared/state/email-filter'
import { useEventsStatusStore } from '@shared/state/eventsStatus'
import { useMailbox } from '@shared/state/mailbox'
import { domainPref, RAIL_W, useNavRailHidden, useNavShell } from '@shared/state/nav-shell'
import { useTabWorkspace } from '@shared/state/tab-workspace'
import { useDecisionQueue } from '@shared/decisions/useDecisionQueue'
import { useAgentUnreadCount, useSessionProvenanceEnabled } from '@shared/components/agents/hooks'
import {
  useGlobalAttention,
  useMattersEnabled,
  useRunningItemDispatches
} from '@shared/components/matters/hooks'
import {
  useReportTeamsActivity,
  useTeamsEnabled,
  useTeamsStatus
} from '@shared/components/teams/hooks'

import { OverlayScrim } from '@shared/components/ui/OverlayScrim'

import { DomainPanel } from './DomainPanel'
import { IconRail } from './IconRail'
import { NavPeek } from './NavPeek'
import { NavResizeHandle } from './NavResizeHandle'

// MattersP5Renderer 等既有消费方从本文件拿它 —— 定义随行原语一起搬去了 DomainPanel。
export { MatterAttentionBadge } from './DomainPanel'

/** 和「今日」页同一个查询键，共用缓存。 */
const ALL_DECISIONS = {}

/** peek 时序（design.md §3）：hover 格 150ms 后开，离开 300ms 后关。 */
export const PEEK_OPEN_MS = 150
export const PEEK_CLOSE_MS = 300

/** 「运维」格上的同步状态：SSE 连接状态 + fallback polling 周期 → 点色（正常时为 null，不画）
 *  + 一句完整的状态说明。 */
function buildSyncDot(
  t: (k: string, opts?: Record<string, unknown>) => string,
  sseState: EventsConnectionState,
  fallbackMs: number | false
): { dotClass: string | null; title: string } {
  const disconnectedTitle =
    typeof fallbackMs === 'number' && fallbackMs > 0
      ? t('statusbar.sync.tooltipFallback', { seconds: Math.round(fallbackMs / 1000) })
      : t('statusbar.sync.tooltipFallbackOff')
  switch (sseState) {
    case 'connected':
      return { dotClass: null, title: t('statusbar.sync.tooltipConnected') }
    case 'connecting':
    case 'reconnecting':
      return {
        dotClass: 'bg-coral/100 animate-pulse motion-reduce:animate-none',
        title: sseState === 'connecting' ? t('statusbar.sync.tooltipConnecting') : disconnectedTitle
      }
    case 'disconnected':
      return { dotClass: 'bg-fail', title: disconnectedTitle }
    case 'disabled':
      return { dotClass: 'bg-ink-fg-3', title: t('statusbar.sync.tooltipDisabled') }
    case 'idle':
    default:
      return { dotClass: 'bg-ink-fg-3', title: t('statusbar.sync.tooltipIdle') }
  }
}

export function Sidebar(): React.ReactElement {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const navigate = useNavigate()
  const routerInstance = useRouter()
  // 门控过滤后的一级入口（registry 单源）。rail / panel 投影在子组件里做。
  const navEntries = useVisibleNavEntries()
  const sessionProvenanceEnabled = useSessionProvenanceEnabled()
  const mattersEnabled = useMattersEnabled()
  const teamsEnabled = useTeamsEnabled()
  useReportTeamsActivity(teamsEnabled)
  // query-optional: 只用来挂导轨角标，读不到就不挂，不显示 0
  const teamsStatus = useTeamsStatus({
    enabled: teamsEnabled,
    refetchIntervalMs: teamsEnabled ? 20_000 : false
  })
  const teamsAttention = teamsEnabled ? (teamsStatus.data?.attentionCount ?? 0) : 0
  // query-optional: 只用来挂导轨角标，读不到就不挂，不显示 0
  const matterAttention = useGlobalAttention(mattersEnabled)
  const matterAttentionCount = matterAttention.data?.items.length ?? 0
  const agentUnreadTotal = useAgentUnreadCount(sessionProvenanceEnabled).total
  const setView = useEmailFilter((s) => s.setView)
  const setActiveMailbox = useMailbox((s) => s.setActive)
  const pathname = useRouterState({ select: (s) => s.location.pathname })

  // 路由归属域。🔴 null 是**真值**不是缺省：搜索页和内置浏览器有意不进 registry，它们整屏
  // 归页面、没有二级栏。导轨高亮打开它们的那个主菜单。
  const routeDomain = navActiveDomain(navEntries, pathname)
  const workspaceDomain = useTabWorkspace((s) => s.domain)
  // 域二级栏形态：'nav' = DomainPanel；'page' = 页面列表列自己充当二级栏。不属于任何域的
  // 页面没有二级栏，整屏归页面。
  const second = routeDomain === null ? 'none' : navDomainSecond(routeDomain)
  const hasPanel = second === 'nav'

  // ── nav-shell store 接线（09-01 侧栏批）─────────────────────────────────────
  // 形态：远程 web <768 走抽屉；Electron 恒 fixed（主窗 minWidth 940，永不 <768）。
  const belowMd = useIsBelowMd()
  const drawerMode = caps.offCanvasNav && belowMd
  // 邮件和 Teams 在 <1024 时列表和详情叠成一栏，左边没有列表这一列。
  const stacked = useIsBelowLg() && (routeDomain === 'mail' || routeDomain === 'teams')
  /** 有列表可收起的域；没有列表时是 null，收起按钮改为隐藏主菜单。 */
  const listDomain = second === 'none' || (stacked && !drawerMode) ? null : routeDomain
  useLayoutEffect(() => {
    useNavShell.getState().setMode(drawerMode ? 'drawer' : 'fixed')
  }, [drawerMode])
  // 切域回放：store 按域写 --app-nav-w / --app-second-w（唯一写入点在 store）。
  // useLayoutEffect：在首帧 paint 前写入，避免闪一帧上个域的宽。
  useLayoutEffect(() => {
    useNavShell.getState().setDomain(listDomain)
  }, [listDomain])
  const mode = useNavShell((s) => s.mode)
  const collapsed = useNavShell(
    (s) => listDomain === null || domainPref(s.prefs, listDomain).collapsed
  )
  const width = useNavShell((s) =>
    listDomain === null ? 0 : domainPref(s.prefs, listDomain).width
  )
  const drawerOpen = useNavShell((s) => s.drawerOpen)
  const peekDomain = useNavShell((s) => s.peekDomain)
  const peekWidth = useNavShell((s) =>
    s.peekDomain === null ? 0 : domainPref(s.prefs, s.peekDomain).width
  )
  const fixed = mode === 'fixed'
  const railHidden = useNavRailHidden()
  const railPeek = useNavShell((s) => s.railPeek)
  const effectiveCollapsed = fixed && (collapsed || railHidden)

  // peek 定时器：导轨格 enter 150ms 后开、leave 300ms 后关；浮层自身 enter 取消关闭、
  // leave 再排关闭。只在折叠态生效（展开态 hover 不 peek，与常驻栏冲突）。
  const openTimer = useRef<number | undefined>(undefined)
  const closeTimer = useRef<number | undefined>(undefined)
  const clearTimers = useCallback((): void => {
    window.clearTimeout(openTimer.current)
    window.clearTimeout(closeTimer.current)
  }, [])
  useEffect(() => clearTimers, [clearTimers])
  const closePeekNow = useCallback((): void => {
    clearTimers()
    useNavShell.getState().closePeek()
  }, [clearTimers])
  const scheduleClose = useCallback((): void => {
    window.clearTimeout(openTimer.current)
    window.clearTimeout(closeTimer.current)
    closeTimer.current = window.setTimeout(() => useNavShell.getState().closePeek(), PEEK_CLOSE_MS)
  }, [])
  const cancelClose = useCallback((): void => {
    window.clearTimeout(closeTimer.current)
  }, [])
  const handleCellEnter = (entry: NavEntry): void => {
    if (!effectiveCollapsed) return
    if (navDomainSecond(entry.domain) === 'none') {
      closePeekNow()
      return
    }
    window.clearTimeout(closeTimer.current)
    if (useNavShell.getState().peekDomain === entry.domain) return
    window.clearTimeout(openTimer.current)
    openTimer.current = window.setTimeout(
      () => useNavShell.getState().openPeek(entry.domain),
      PEEK_OPEN_MS
    )
  }
  const handleCellLeave = (): void => {
    if (!effectiveCollapsed) return
    scheduleClose()
  }
  // 主菜单隐藏时的浮出：左边缘热区进入 150ms 后开；离开主菜单、热区和浮出的列表 300ms 后关。
  // 和列表的定时器分开记：在格子之间的空隙停留时，列表该收、主菜单不该收。
  const railOpenTimer = useRef<number | undefined>(undefined)
  const railCloseTimer = useRef<number | undefined>(undefined)
  const keepRail = useCallback((): void => {
    window.clearTimeout(railCloseTimer.current)
  }, [])
  const leaveRail = useCallback((): void => {
    window.clearTimeout(railOpenTimer.current)
    window.clearTimeout(railCloseTimer.current)
    railCloseTimer.current = window.setTimeout(
      () => useNavShell.getState().setRailPeek(false),
      PEEK_CLOSE_MS
    )
  }, [])
  const enterRailEdge = useCallback((): void => {
    keepRail()
    window.clearTimeout(railOpenTimer.current)
    railOpenTimer.current = window.setTimeout(
      () => useNavShell.getState().setRailPeek(true),
      PEEK_OPEN_MS
    )
  }, [keepRail])
  // 只认键盘聚焦：鼠标点过的格子也有焦点，切回窗口时浏览器会再聚焦它一次。
  const focusRail = useCallback(
    (e: React.FocusEvent): void => {
      if (!e.target.matches(':focus-visible')) return
      keepRail()
      useNavShell.getState().setRailPeek(true)
    },
    [keepRail]
  )
  useEffect(
    () => () => {
      window.clearTimeout(railOpenTimer.current)
      window.clearTimeout(railCloseTimer.current)
    },
    []
  )
  // Esc 收回浮出的主菜单；上面还浮着列表时，先由列表自己收。
  useEffect(() => {
    if (!railPeek || peekDomain !== null) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      const focused = document.activeElement
      if (focused instanceof HTMLElement && focused.closest('[data-nav-rail]') !== null) {
        focused.blur()
      }
      useNavShell.getState().setRailPeek(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [railPeek, peekDomain])

  // 折叠态在导轨格上按 →：立刻打开这一格的 peek，焦点移进去（Tab 会走到下一格）。
  const [peekAutoFocus, setPeekAutoFocus] = useState(false)
  const clearPeekAutoFocus = useCallback(() => setPeekAutoFocus(false), [])
  const handleCellKeyDown = (entry: NavEntry, e: React.KeyboardEvent): void => {
    if (!effectiveCollapsed || e.key !== 'ArrowRight') return
    if (navDomainSecond(entry.domain) === 'none') return
    e.preventDefault()
    clearTimers()
    useNavShell.getState().openPeek(entry.domain)
    setPeekAutoFocus(true)
  }
  // 展开 / 切形态时若还挂着 peek，收掉。
  useEffect(() => {
    if (!effectiveCollapsed) closePeekNow()
  }, [effectiveCollapsed, closePeekNow])

  // 抽屉：Esc 关。
  useEffect(() => {
    if (!drawerOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') useNavShell.getState().setDrawerOpen(false)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [drawerOpen])

  // Mailbox counts — SSE driven (useEventBridge invalidate ['mailboxes']);
  // polling 作 SSE 断线 fallback.
  const pollingInterval = usePollingFallback()

  const sseState = useEventsStatusStore((s) => s.status.state)
  const sync = buildSyncDot(t, sseState, pollingInterval)
  // query-optional: 只用来挂邮件格的未读角标，读不到就不挂
  const { data } = useQuery({
    queryKey: qk.mailboxes(),
    queryFn: () => mailApi.email.listMailboxes(),
    staleTime: 30_000,
    refetchInterval: pollingInterval,
    refetchIntervalInBackground: false
  })
  const mailboxes = data ?? []

  // 收件箱未读（rail 的邮件格角标）。08-27 批：草稿箱 / 已标旗 / 所有邮件三个总数
  // 随内建视图行搬进列表头下拉一并退役（下拉不显计数），聚合与 badge kind 都已删。
  // 🔴 徽标与列表必须同径 —— listMailboxes 按 mailbox **原值** GROUP BY, 变体行
  // (INBOX/Drafts…) 自成一组; 而列表查询已按判定集 IN(...) 认全变体 (issue #42
  // 后续)。这里若还 find(=== canonical), 就成了「列表显 6 值、徽标算 1 值」——
  // 正是那一轮要消的那种不一致, 只是方向反了。故按判定集求和。
  const inboxUnread = mailboxes
    .filter((m) => isInboxMailbox(m.mailbox))
    .reduce((sum, mb) => sum + mb.unread, 0)

  // 09-01 侧栏批的两个无数字状态点：
  //   · 事项「进行中」= 有排队中或执行中的行动项派发（等回答、挂了的派发不算，它们在
  //     「需要我」和「助手正在做」里另有去处）；
  //   · 群聊「有新消息」= 群聊会话（origin='group'）有未读，含底下有未读话题（T3，
  //     `isGroupRowUnread` 与群列表行 / peek 同一判据）。30s 一拉，SSE 不推它；
  //     没配群聊时 mock / 旧 serve-api 返回空数组或报错都只是「无点」。09-02 对话域拆分
  //     前这颗点挂在对话格上（口径一直是群聊），拆域后随 registry 的 badge 落到群聊格。
  // query-optional: 只用来挂事项格的进行中圆点，读不到就不挂
  const runningDispatches = useRunningItemDispatches(mattersEnabled)
  const matterRunning = runningDispatches.data?.items.length ?? 0

  // 「今日」格挂等用户决定的张数，和「今日」页同一份查询；事项功能关着时没有这回事。
  const decisions = useDecisionQueue(ALL_DECISIONS, 'today', mattersEnabled)
  const decisionsWaiting = mattersEnabled ? decisions.cards.length : 0

  // 徽标数值按 registry 的 badge.kind 索引 —— rail 格只问「这一格挂哪个计数」，
  // 不逐处手接变量。
  const badgeValue: Record<NavBadgeKind, number> = {
    inboxUnread,
    matterAttention: matterAttentionCount,
    agentUnread: agentUnreadTotal,
    matterRunning,
    groupUnread: 0,
    teamsAttention,
    decisionsWaiting
  }

  const handleViewClick = (entry: NavEntry, next: EmailView): void => {
    setView(next)
    // Keep useMailbox.active in lockstep（搜索范围等读态的既有联动；此前还服务
    // StatusBar mailbox 段，08-27 批 StatusBar 退役后联动本身保留）。
    const nextMailbox = mailboxForView(next)
    if (nextMailbox) setActiveMailbox(nextMailbox)
    // flagged + all leave activeMailbox alone — they are cross-mailbox views.
    navigateToNavEntry(navigate, entry)
  }

  /** 条目点击的统一入口（panel 行与 rail 格共用）：邮件视图行走 setView 联动，
   *  其余直接 navigateToNavEntry。 */
  const handleEntryClick = (entry: NavEntry): void => {
    if (entry.view !== undefined) handleViewClick(entry, entry.view)
    else navigateToNavEntry(navigate, entry)
  }

  /** 导轨格点击：恒为「回该域上次的落点」。 */
  const handleRailCellClick = (entry: NavEntry): void => {
    // 🔴 切域走 navigateToDomain（有落点回放 / 无落点才是这一格的缺省 entry），与
    // ⌃⇥ / 标签条切域同径 —— 导轨是「回邮件域」最常走的路径，恒落缺省会把
    // 「已加星标」重置成收件箱。不走 handleEntryClick：那条路会 setView(格的缺省视图)，
    // 正好把回放的视图覆盖掉；回放后的 view→store 同步由 InboxLayout 的 URL→store
    // effect 负责（它本就是深链那条腿）。
    closePeekNow()
    navigateToDomain(navigate, entry.domain)
  }

  const handleEntryHover = (entry: NavEntry): void => {
    preloadNavEntry(routerInstance, entry)
  }

  // 抽屉宽：rail + （有 DomainPanel 才带）该域记忆宽；上限 100vw − 48 在 CSS 里 min。
  const drawerWidth = RAIL_W + (hasPanel ? width : 0)

  return (
    <>
      <aside
        data-app-nav
        aria-label={t('nav.primaryAria')}
        className="app-nav"
        data-collapsed={effectiveCollapsed ? 'true' : 'false'}
        data-nav-mode={mode}
        data-drawer-open={mode === 'drawer' && drawerOpen ? 'true' : 'false'}
        style={
          mode === 'drawer'
            ? ({ '--app-drawer-w': `${drawerWidth}px` } as React.CSSProperties)
            : undefined
        }
      >
        <IconRail
          entries={navEntries}
          activeDomain={routeDomain ?? workspaceDomain}
          badgeValue={badgeValue}
          sync={sync}
          floating={railHidden}
          floatingOpen={railPeek}
          tips={!effectiveCollapsed}
          onRailEnter={keepRail}
          onRailLeave={leaveRail}
          onRailFocus={focusRail}
          onCellClick={handleRailCellClick}
          onCellHover={handleEntryHover}
          onCellEnter={handleCellEnter}
          onCellLeave={handleCellLeave}
          onCellKeyDown={handleCellKeyDown}
        />
        {railHidden && (
          <div
            className="nav-rail-edge"
            data-nav-rail-edge
            aria-hidden="true"
            onPointerEnter={enterRailEdge}
            onPointerLeave={leaveRail}
          />
        )}
        {hasPanel && listDomain !== null && (
          <DomainPanel
            domain={listDomain}
            entries={navEntries}
            onEntryClick={handleEntryClick}
            onEntryHover={handleEntryHover}
            innerWidth={width}
          />
        )}
        {fixed && listDomain !== null && !effectiveCollapsed && (
          <NavResizeHandle domain={listDomain} />
        )}
        {fixed && peekDomain !== null && (
          <NavPeek
            domain={peekDomain}
            width={peekWidth}
            entries={navEntries}
            onEntryClick={handleEntryClick}
            onEntryHover={handleEntryHover}
            onClose={closePeekNow}
            onPointerEnter={() => {
              cancelClose()
              keepRail()
            }}
            onPointerLeave={() => {
              scheduleClose()
              leaveRail()
            }}
            autoFocus={peekAutoFocus}
            onAutoFocused={clearPeekAutoFocus}
          />
        )}
      </aside>
      {mode === 'drawer' && (
        // 位置和淡入在 nav-shell.css 的 .nav-scrim（排在 Tailwind 之后，压过 inset-0 的 top）。
        <OverlayScrim
          dismiss="free"
          onDismiss={() => useNavShell.getState().setDrawerOpen(false)}
          className="nav-scrim"
          data-nav-scrim
          data-open={drawerOpen ? 'true' : 'false'}
          aria-hidden="true"
        />
      )}
    </>
  )
}
