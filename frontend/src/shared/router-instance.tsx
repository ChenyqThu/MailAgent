/* eslint-disable react-refresh/only-export-components */
// A router instance is a module-level singleton (TanStack Router requires it)
// and is necessarily a non-component export. Co-locating the tiny root + inbox
// shell here keeps Sprint 1 file count down; Sprint 2+ split routes/*.tsx as
// the route count grows. HMR loss on edits to this file is the expected
// trade-off — every other module HMRs normally.
//
// Sprint 11 V1.4 — route tree reorganised per the new SSoT design.
// Search-module 1:1 mockup-search.html — `/search` route removed; the
// command palette (⌘K overlay) is now the sole search entry, per
// mockup-search.html design intent. SearchLayout / SearchPage deleted.
//
//   /                  → InboxLayout  (?view=outbox|flagged|all swaps filter)
//   /admin             → parent route, no component of its own
//     /admin/llm       → LlmDashboardLayout    (was /llm)
//     /admin/kanban    → AdminLayout           (was /admin)
//     /admin/calendar  → CalendarLayout        (was /calendar)
//   /settings          → SettingsLayout
//
// `/admin` itself routes to `/admin/kanban` by default so a direct visit
// lands somewhere useful instead of an empty parent.

import { Suspense, lazy, useEffect } from 'react'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  redirect,
  rootRouteId,
  useMatch,
  useNavigate,
  useRouter,
  type ErrorComponentProps
} from '@tanstack/react-router'

import { AppShell } from './components/layout/AppShell'
import { InboxLayout } from './components/layout/InboxLayout'
import { CrashFallback } from './components/ErrorBoundary'
import { Skeleton } from './components/feedback/LoadingSkeleton'
import { useActiveEmail } from './state/active-email'
// Sprint 7 D2 — `?` / ⌘K / ⌘, bindings + the modals they open.
// MUST mount inside `RouterProvider` (i.e. inside this rootRoute layout),
// otherwise the `useNavigate()` call in GlobalShortcuts / CommandPalette
// fires a "useRouter must be used inside a <RouterProvider> component"
// warning every keypress. App.tsx originally tried to mount these as
// RouterProvider's sibling — co-located here so they share the router
// context with the rest of the route tree.
import { CommandPalette } from './components/command/CommandPalette'
import { useAppMenu } from './components/command/useAppMenu'
import { GlobalShortcuts } from './components/keyboard/GlobalShortcuts'
import { KeyboardHelpModal } from './components/keyboard/KeyboardHelpModal'
import { ComposeNewModal } from './components/email/compose/ComposeNewModal'
import { NewEventHost } from './components/calendar/NewEventHost'
import { FeedbackDialog } from './components/feedback/FeedbackDialog'
import { DavMailReauthDialog } from './components/davmail/DavMailReauthDialog'
import { TeamsReauthDialog } from './components/teams/TeamsReauthDialog'
import { useDavMailReauthStore } from './state/davmail-reauth'
import { useTeamsReauthStore } from './state/teams-reauth'
import { useMatterNavigation } from './components/matters/navigation'
import { useMatterFlags } from './components/matters/hooks'
// task 08-20-notification-center M2 批 B4 — 系统通知点击深跳：main 的通知 fanout 经
// 'notifications:navigate' 送来通知行 payload，这里用**单源解析器**收窄（不另抄判据）。
import {
  executeNotificationAction,
  navigateNotificationRoute,
  openNotificationSession,
  parseNotificationAction,
  resolveNotificationLink
} from './components/notifications/navigation'
import { useNotificationsApi } from './components/notifications/hooks'
import { useMailApi } from './hooks/useMailApi'
import { openNewChatTab } from './state/active-chat'
import { openNewCompose } from './state/compose-new'
import {
  navigateToGroupSession,
  navigateToGroupThread
} from './components/agents/groups/navigation'
// 一级入口单源（task 08-24-l4-nav-shell Step R）：deeplink 的落点与「AI → General Agent」
// 菜单项的目标都从 registry 取，不在这里第二次写死 path。
import { NAV_ENTRIES, navEntry, navigateToNavEntry, NAV_DEEPLINK_PATH } from './navigation/registry'
import { resolveStaticNavGate } from './navigation/useNavGates'
// 标签工作区 ↔ 路由双向同步（08-27 P2 Lane W）：boot 恢复 / 标签激活跟路由 / rail 切域收敛标签态。
import { useNavHistoryRecorder } from './navigation/useNavHistory'
import { useTabRouteSync } from './navigation/useTabRouteSync'
import { useComputerUseActivityBridge } from './hooks/useComputerUseActivityBridge'
import { onIpcEvent } from './ipc/client'
import type { DeeplinkTarget } from './lib/deeplink_target'
import { clampSettingsTab, legacyAnchorForTab, type SettingsTab } from './lib/settingsTabs'

// F6 — mailagent:// deeplink target。形状单源自 @shared/lib/deeplink_target（issue #68：
// 此前这里 inline 抄一份，理由是"renderer 不能 import main 模块" —— 属实，但正解是把类型
// 放到两边都能引的 shared/，不是抄）。

/**
 * 监听 main 转发的 'mailagent:deeplink' → router.navigate 切视图 + (email) setActive.
 * 灵动岛 open_mail/open_notion → plugin open mailagent://email/<id> → main → 这里.
 */
function useDeeplinkRouter(): void {
  useEffect(() => {
    return onIpcEvent('mailagent:deeplink', (target: DeeplinkTarget) => {
      if (!target || typeof target !== 'object') return
      // 门控通用解（Step R check ②）：kind 对应 entry 的 gate 在非组件上下文求值 ——
      // calendar 的 Windows 出范围判定（2026-08-13 拍板）由此自动生效，深链静默忽略；
      // deeplink 加新 kind 时给 entry 标 gate 即接上，不再在这里手写平台判定。
      const gateEntry = NAV_ENTRIES.find((e) => e.deeplinkKind === target.kind)
      if (gateEntry !== undefined && !resolveStaticNavGate(gateEntry.gate)) return
      // 目标 path 从 nav registry 查（`NAV_DEEPLINK_PATH` 的键域 = DeeplinkTarget['kind']
      // 全集，少一个 kind 编译期就红）；search 的形状按 kind 各不相同，仍逐个落地。
      switch (target.kind) {
        case 'email':
          if (typeof target.id === 'number') {
            // navTarget：深链目标可能不在当前列表（别的文件夹 / 未分页到），不豁免的话
            // active-reset 会把刚开出来的标签 replace 成列表第一封（08-27 标签工作区起
            // setActive 默认 openTab，被抢 = 标签目标被改写，比旧日的抢高亮更重）。
            useActiveEmail.getState().setActive(target.id, { navTarget: true })
            void router.navigate({ to: NAV_DEEPLINK_PATH.email })
          }
          break
        case 'calendar': {
          const v = (CALENDAR_VIEWS as readonly string[]).includes(target.view ?? '')
            ? (target.view as CalendarView)
            : 'week'
          void router.navigate({ to: NAV_DEEPLINK_PATH.calendar, search: { view: v } })
          break
        }
        case 'kanban':
          void router.navigate({ to: NAV_DEEPLINK_PATH.kanban })
          break
        case 'matter':
          if (typeof target.publicId === 'string') {
            useMatterNavigation.getState().open(target.publicId)
            void router.navigate({ to: NAV_DEEPLINK_PATH.matter })
          }
          break
        case 'llm':
          void router.navigate({ to: NAV_DEEPLINK_PATH.llm })
          break
        case 'settings':
          void router.navigate({
            to: NAV_DEEPLINK_PATH.settings,
            search: { tab: clampSettingsTab(target.view) }
          })
          break
        default: {
          // 漏写一个 kind 编译期就红；运行时收到不认识的 kind 什么都不做
          const exhaustive: never = target.kind
          return exhaustive
        }
      }
    })
  }, [])

  // 事项功能确定关着时，事项深链放下的目标没有人会消费（事项页关着时不处理它），留着会在
  // 以后打开事项时被误用：直接丢掉。还不知道开没开（读取中、读取失败）时不动它。
  const { mattersEnabled, flagsPending, flagsError } = useMatterFlags()
  const mattersOff = !flagsPending && !flagsError && !mattersEnabled
  const matterTarget = useMatterNavigation((state) => state.targetPublicId)
  useEffect(() => {
    if (mattersOff && matterTarget !== null) useMatterNavigation.getState().clear()
  }, [mattersOff, matterTarget])
}

/**
 * 监听 main 托盘（新建 AI 会话）转发的 'mailagent:open-general-agent' →
 * 进 AI Chat 域 (/sessions) **并开一个新会话标签**。RootLayout 仅主 shell
 * 渲染（popout 绕过 router），与 main 端「只发主窗口」对齐。
 *
 * 🔴 与 ⌘O 同一套动作：同一个入口的两个触发面行为必须一致，否则「托盘点进去落在上一次
 * 的会话、快捷键开新的」。动作本身收敛在 `state/active-chat.ts::openNewChatTab`。
 */
function useGeneralAgentMenu(): void {
  const navigate = useNavigate()
  useEffect(() => {
    // 目标同侧栏「MailAgent」行 / ⌘K 的通用 agent 行 —— 三处共用 registry 的同一条 entry。
    const entry = navEntry('sessions')
    return onIpcEvent('mailagent:open-general-agent', (payload) => {
      const prompt =
        payload && typeof payload.prompt === 'string' && payload.prompt.trim().length > 0
          ? payload.prompt.trim()
          : undefined
      navigateToNavEntry(navigate, entry)
      openNewChatTab(prompt)
    })
  }, [navigate])
}

function useTrayNavigation(): void {
  const navigate = useNavigate()
  useEffect(() => {
    const offToday = onIpcEvent('mailagent:tray-open-today', () => {
      void navigate({ to: '/today' })
    })
    const offCompose = onIpcEvent('mailagent:tray-compose-new', () => {
      openNewCompose()
    })
    return (): void => {
      offToday()
      offCompose()
    }
  }, [navigate])
}

/**
 * task 08-20-notification-center M2 批 B4 — 系统通知（macOS Notification）点击深跳。
 * main 的 notification_fanout 聚焦主窗口后经 'notifications:navigate' 送来
 * `{ id, payload }`（payload = 通知行 payload_json）；这里落地 session / route /
 * matter 三型（与 NotificationPanel.activate 同口径；matter 型是 M3 批 C1 老
 * `matters:navigate` 链退役后 macOS 通知进事项的唯一入口）以及 davmail_reauth（打开
 * 全局重认证弹窗；登录失效是 critical，用户多半是从系统通知发现的），其余型（report /
 * contact_queue / updater_restart）的系统通知点击退化为「仅聚焦主窗口」（main 侧
 * 已做），不在此处抄第二份落地逻辑。
 */
function useNotificationClickNavigation(): void {
  const navigate = useNavigate()
  // session 型的落地要回查会话（老通知行没带 agentId），api 走与组件同一条取法。
  const mailApi = useMailApi()
  const notifRestApi = useNotificationsApi()
  useEffect(() => {
    const notificationsApi = (
      window as unknown as {
        api?: {
          notifications?: {
            onNavigate(handler: (payload: unknown) => void): () => void
          }
        }
      }
    ).api?.notifications
    if (!notificationsApi) return

    return notificationsApi.onNavigate((raw) => {
      if (!raw || typeof raw !== 'object') return
      const msg = raw as { id?: unknown; payload?: unknown; action?: unknown }
      const notifId = typeof msg.id === 'number' && Number.isInteger(msg.id) ? msg.id : 0
      if (notifId > 0) {
        void notifRestApi.markRead(notifId).catch(() => {})
      }
      const action = parseNotificationAction(msg.action)
      if (action) {
        executeNotificationAction(action, {
          navigate,
          onSnooze1h:
            notifId > 0
              ? () => {
                  void notifRestApi.snooze(notifId, Date.now() + 3_600_000).catch(() => {})
                }
              : undefined
        })
        return
      }
      const payload = msg.payload
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return
      const link = resolveNotificationLink(payload as Record<string, unknown>)
      if (!link) return
      if (link.type === 'session') {
        // 与面板内点击同一处落地（notifications/navigation）：agent 的活直达团队页记录档，
        // 其余仍进对话域 AI 分段。
        void openNotificationSession(navigate, link, {
          getSession: (id) => mailApi.chat.getSession(id)
        })
        return
      }
      if (link.type === 'group') {
        navigateToGroupSession(navigate, link.sessionId)
        return
      }
      if (link.type === 'thread') {
        // T3：与面板内点击同一处落地（groups/navigation）——话题回复不在群主时间线上，
        // 只点名群等于跳过去看不见那条回复。
        navigateToGroupThread(navigate, link.groupId, link.threadId)
        return
      }
      if (link.type === 'matter') {
        useMatterNavigation.getState().open(link.publicId, { itemId: link.itemId })
        void navigate({ to: '/matters' })
        return
      }
      if (link.type === 'davmail_reauth') {
        useDavMailReauthStore.getState().openDialog()
        return
      }
      if (link.type === 'teams_reauth') {
        useTeamsReauthStore.getState().openDialog()
        return
      }
      if (link.type === 'email') {
        useActiveEmail.getState().setActive(link.emailId, { navTarget: true })
        void navigate({ to: '/' })
        return
      }
      if (link.type === 'route') {
        // 落地 switch 单源在 notifications/navigation.ts（与 NotificationPanel 共用，
        // Step R check ① 的两份手抄 switch 收敛 + `/settings` case 补齐在那边）。
        navigateNotificationRoute(navigate, link)
      }
    })
  }, [navigate, mailApi, notifRestApi])
}

// Popmenu showcase（dev-only 审批物, ⌃⇧P 开）。生产构建时 Vite 把 import.meta.env.DEV
// 换成 false → 三元折成 null, 这个动态 import 不可达, 不进 chunk 图也不渲染。
const PopmenuShowcaseMount = import.meta.env.DEV
  ? lazy(() => import('./components/dev/PopmenuShowcaseMount'))
  : null

function RootLayout(): React.ReactElement {
  useDeeplinkRouter()
  useGeneralAgentMenu()
  useAppMenu()
  useTrayNavigation()
  useNotificationClickNavigation()
  useTabRouteSync()
  useNavHistoryRecorder()
  useComputerUseActivityBridge()
  return (
    <>
      {/* 外壳单例 (§②, task 08-20-perf-shell-prefetch-sidebar): TitleBar/Sidebar
          只在这里渲染一次, 路由切换只换 <Outlet/> 的中间内容区 —— Sidebar 不再
          逐路由 remount。(底部 StatusBar 已随 08-27 标签工作区批退役。) */}
      <AppShell>
        <Outlet />
      </AppShell>
      <GlobalShortcuts />
      <KeyboardHelpModal />
      <CommandPalette />
      {/* 写新邮件居中模态 — 全局单实例, 由列表头「写邮件」CTA / ⌘N 打开。 */}
      <ComposeNewModal />
      {/* 新建日程表单 — 全局单实例, 日历页、邮件「为这封邮件新建日程」和 ⌘K 都经 openNewEvent 打开。 */}
      <NewEventHost />
      {/* 快捷反馈弹窗 — 全局单实例, 入口在设置域二级栏底部 (task 08-27 P4a)。 */}
      <FeedbackDialog />
      {/* DavMail 重新认证弹窗 — 全局单实例, 入口在设置-账户 / 看板卡片 / 认证类通知。 */}
      <DavMailReauthDialog />
      {/* Teams 重新认证弹窗 — 全局单实例, 入口在 Teams 对话列表 / 看板卡片 / 设置-账户 / 通知。 */}
      <TeamsReauthDialog />
      {PopmenuShowcaseMount !== null && (
        <Suspense fallback={null}>
          <PopmenuShowcaseMount />
        </Suspense>
      )}
    </>
  )
}

/** 路由 pending 态与各域懒加载区（Sessions / Groups / Library 的 Suspense）共用的骨架。 */
export function RouteLoadingSkeleton(): React.ReactElement {
  // 外壳单例后 pending 态渲染在中间内容槽 (TitleBar/Sidebar 保持在场) —— 自带
  // flex-1 吃满剩余宽度; 旧 w-full 在 flex 行里按容器全宽算会把 Sidebar 挤溢出。
  return <Skeleton rows={6} className="h-full flex-1 min-w-0 p-6" width="2/3" />
}

/** 单页崩溃落在该路由自己的 CatchBoundary 里：导轨和标签条照常可用，只换掉内容槽。
 *  根路由（RootLayout 本身）崩溃时外壳也没了，按整窗口崩溃说明。 */
function RouteErrorFallback({ error, info, reset }: ErrorComponentProps): React.ReactElement {
  const router = useRouter()
  const nested = useMatch({
    strict: false,
    shouldThrow: false,
    select: (match) => match.routeId !== rootRouteId
  })
  return (
    <CrashFallback
      scope={nested === true ? 'route' : 'app'}
      error={error}
      componentStack={info?.componentStack}
      onRetry={() => {
        void router.invalidate()
        reset()
      }}
    />
  )
}

const rootRoute = createRootRoute({ component: RootLayout })

// Sprint 11 V1.4 — Inbox `view` is the sidebar mailbox selector (in
// state/email-filter as `view: EmailView`). URL ↔ store sync lives in
// InboxLayout (Step 8). `validateSearch` clamps unknown / missing values
// to 'inbox' so a hand-typed URL never crashes the route. The default
// `view=inbox` is intentionally omitted from the URL when its value is the
// default — TanStack Router's `stripSearchParams` handles that.
export type InboxView = 'inbox' | 'outbox' | 'drafts' | 'flagged' | 'all'
// `view` is optional in the type — TanStack Router uses this to derive
// whether `search` must be passed to `navigate({to:'/'})`. We always
// return a concrete value at runtime via `validateSearch`, so consumers
// reading `useSearch({from:'/'}).view` get a non-null value, but writers
// can navigate to '/' without ceremony when they don't care about the
// view (e.g. when the active row click already invoked `setView` and just
// wants to land on inbox).
export interface InboxSearch {
  view?: InboxView
}

const inboxRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: InboxLayout,
  validateSearch: (search: Record<string, unknown>): InboxSearch => {
    const v = search.view
    if (v === 'outbox' || v === 'drafts' || v === 'flagged' || v === 'all' || v === 'inbox') {
      return { view: v }
    }
    return { view: 'inbox' }
  }
})

// Global "AI 会话历史" page — cross-email conversation history. Top-level
// route (not under /admin) so the sidebar AI-Agents "会话历史" entry lands
// directly here. No search params — the page owns its own search/filter state.
const sessionsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sessions',
  component: lazyRouteComponent(
    () => import('./components/layout/SessionsLayout'),
    'SessionsLayout'
  )
})

// /groups — 群聊域已下线，重访时兼容重定向至 `/sessions`。
const groupsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/groups',
  beforeLoad: () => {
    throw redirect({ to: '/sessions', replace: true })
  }
})

// /agents — 团队域（智能体清单与配置）。08-27 P3：报告与对话拆成各自的一级域
// （`/reports` / `/sessions`），`?tab=` 三档过渡机制随之退役，本路由无搜索参数。
const agentsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/agents',
  component: lazyRouteComponent(() => import('./components/layout/AgentsLayout'), 'AgentsLayout')
})

// /reports — 报告域（08-27 P3 从 /agents 的 tab 里拆出）。`/reports/$reportId` 是它的
// 子路由：**父路由的组件同时渲染清单列与详情**（详情要拿列表行的元数据），子路由只
// 提供 `reportId` 参数、自身不渲染任何东西。这样切换报告时 ReportsPage 不卸载，清单
// 的筛选档、滚动位置与已翻的分页都留着。
const reportsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/reports',
  component: lazyRouteComponent(() => import('./components/layout/ReportsLayout'), 'ReportsLayout')
})

const reportDetailRoute = createRoute({
  getParentRoute: () => reportsRoute,
  path: '$reportId'
})

// /library — 资料库域（design §2.1）。唯一的 search 参数 `?file=` 是深链
// （`components/library/deeplink.ts::libraryFileHref`）：进域 + 展开所在文件夹 + 选中文件，
// 落地在 LibraryWorkspace。选中哪个文件夹不进 URL（是 state/library-tree 的域内记忆，
// 与 `/sessions` 选中哪个会话同口径）。
export interface LibrarySearch {
  file?: number
}

const libraryRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/library',
  component: lazyRouteComponent(() => import('./components/layout/LibraryLayout'), 'LibraryLayout'),
  validateSearch: (search: Record<string, unknown>): LibrarySearch => {
    // 深链里 `file` 是字符串（history.push 的 query），点导轨进来时它压根不在。
    const id = Number(search.file)
    return Number.isInteger(id) && id > 0 ? { file: id } : {}
  }
})

const mattersRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/matters',
  component: lazyRouteComponent(() => import('./components/layout/MattersLayout'), 'MattersLayout')
})

// /tasks — 所有事项里的任务。`?item=` 是一次性的打开请求，页面取走以后从地址里清掉。
export interface TasksSearch {
  item?: number
}

const tasksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/tasks',
  component: lazyRouteComponent(() => import('./components/tasks/TasksLayout'), 'TasksLayout'),
  validateSearch: (search: Record<string, unknown>): TasksSearch => {
    const id = Number(search.item)
    return Number.isInteger(id) && id > 0 ? { item: id } : {}
  }
})

const teamsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/teams',
  component: lazyRouteComponent(() => import('./components/layout/TeamsLayout'), 'TeamsLayout')
})

// /search — 「新标签页」搜索标签（08-27 P2 补批 Lane S）的承载路由。⌘T / 标签条「+」
// 开出 kind='search' 单例标签，useTabRouteSync 把它与本路由双向同步。
// 🔴 有意不进 nav registry：它不是主菜单、rail 不加格，navActiveDomain('/search')
// 返回 null 属预期：没有二级栏，整屏归页面。
const searchRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/search',
  component: lazyRouteComponent(() => import('./components/search/SearchTabPage'), 'SearchTabPage')
})

const browserRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/browser',
  component: lazyRouteComponent(
    () => import('./components/browser/BrowserTabPage'),
    'BrowserTabPage'
  )
})

// /today — L4 批次 2「例外面」：跨 agent / 跨事项的待处理态聚合。无 search 参数（页面
// 自己拥有分组/展开状态）；域二级栏形态 'none'（同日历），整屏归页面。
const todayRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/today',
  component: lazyRouteComponent(() => import('./components/today/TodayLayout'), 'TodayLayout')
})

// /contacts — 通讯录（Contact Directory WP2）。flag off 时导航不渲染，路由直达由
// ContactsWorkspace 渲染 404 空态（设计 §7：不是空页）。
const contactsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/contacts',
  component: lazyRouteComponent(
    () => import('./components/layout/ContactsLayout'),
    'ContactsLayout'
  )
})

// /connectors — 旧独立配置台入口保留为 redirect。`?item=` 深链到 Settings Connectors tab
// 的具体条目（builtin:<group> / connector:<id> / catalog:<id> / composio / external）。
const connectorsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/connectors',
  validateSearch: (search: Record<string, unknown>): { item?: string } => {
    const item = search.item
    return typeof item === 'string' && item.length > 0 ? { item } : {}
  },
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/settings',
      search: search.item ? { tab: 'connectors', item: search.item } : { tab: 'connectors' },
      replace: true
    })
  }
})

// `/admin` is a parent route that only renders <Outlet/> — visit a child
// directly (/admin/llm, /admin/kanban, /admin/calendar). The Sidebar +
// CommandPalette always navigate to a specific child, never to `/admin`
// alone. The Outlet component keeps the route legal in TanStack Router's
// nested model without rendering anything of its own.
const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/admin',
  component: Outlet
})

// Index route — a bare `/admin` visit (hand-typed URL, stale deep link)
// redirects to the kanban system board instead of rendering the empty
// parent Outlet as a blank page, fulfilling the header-comment promise.
const adminIndexRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/admin/kanban', replace: true })
  }
})

// /admin/llm?focus=kos — 直达用量看板里的知识库入库区。
export type LlmDashboardFocus = 'kos'

const adminLlmRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'llm',
  component: lazyRouteComponent(
    () => import('./components/layout/LlmDashboardLayout'),
    'LlmDashboardLayout'
  ),
  validateSearch: (search: Record<string, unknown>): { focus?: LlmDashboardFocus } =>
    search.focus === 'kos' ? { focus: 'kos' } : {}
})

// /admin/kanban?focus=deadLetter|davmail|teams|outbox — 直达看板里的某个区块。
export type KanbanFocus = 'deadLetter' | 'davmail' | 'teams' | 'outbox'

const adminKanbanRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'kanban',
  component: lazyRouteComponent(() => import('./components/layout/AdminLayout'), 'AdminLayout'),
  validateSearch: (search: Record<string, unknown>): { focus?: KanbanFocus } => {
    const focus = search.focus
    return focus === 'deadLetter' || focus === 'davmail' || focus === 'teams' || focus === 'outbox'
      ? { focus }
      : {}
  }
})

// Phase 3 §3.3 — /admin/calendar?view=today|week|month|agenda|recurring.
// view 缺省或非法时留空, CalendarLayout 落到上次用的视图 (再缺省为 week).
export const CALENDAR_VIEWS = ['today', 'week', 'month', 'agenda', 'recurring'] as const
export type CalendarView = (typeof CALENDAR_VIEWS)[number]

const adminCalendarRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: 'calendar',
  component: lazyRouteComponent(
    () => import('./components/layout/CalendarLayout'),
    'CalendarLayout'
  ),
  validateSearch: (search: Record<string, unknown>): { view?: CalendarView } => {
    const v = search.view
    if (typeof v === 'string' && (CALENDAR_VIEWS as readonly string[]).includes(v)) {
      return { view: v as CalendarView }
    }
    return {}
  }
})

// Sprint 18 §PR C — `?tab=` deep-link. Validated enum so a malformed link
// (`/settings?tab=rogue`) silently falls back to "general" rather than
// rendering a blank pane. 枚举本体自 Step B 起下沉到零依赖叶子
// `@shared/lib/settingsTabs`（通知落地也要 clamp 它，留在这里是 import 环）；
// 这里 re-export 保住既有消费方（SettingsShell 等）的 import 路径。
export { SETTINGS_TABS, type SettingsTab } from './lib/settingsTabs'
export interface SettingsSearch {
  tab: SettingsTab
  item?: string
  section?: 'connectors' | 'mcp'
  anchor?: string
}

const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: lazyRouteComponent(
    () => import('./components/layout/SettingsLayout'),
    'SettingsLayout'
  ),
  validateSearch: (search: Record<string, unknown>): SettingsSearch => {
    const rawTab = typeof search.tab === 'string' ? search.tab : undefined
    const tab: SettingsTab = clampSettingsTab(rawTab)
    const item = search.item
    const section = search.section === 'mcp' || rawTab === 'mcp' ? 'mcp' : undefined
    const anchor =
      typeof search.anchor === 'string' && search.anchor.length > 0
        ? search.anchor
        : legacyAnchorForTab(rawTab)
    return {
      tab,
      ...(typeof item === 'string' && item.length > 0 ? { item } : {}),
      ...(section ? { section } : {}),
      ...(anchor ? { anchor } : {})
    }
  }
})

// Sprint 10 (c) packaged-app fix — TanStack Router defaults to
// `createBrowserHistory`, which reads `window.location.pathname`. In a packaged
// Electron app the renderer loads via `file:///.../app.asar/out/renderer/index.html`
// so the pathname is the full filesystem path, not `/`, and no registered
// route matches → users see the default "Not Found" screen with no UI.
//
// Detect "real `file://` protocol, not a dev server" and fall through to
// `createMemoryHistory({initialEntries: ['/']})`. In dev (vite serves the page
// over http://localhost) we stay on browser history so URL changes show up in
// devtools and HMR navigation works as expected.
const isPackagedFileProtocol =
  typeof window !== 'undefined' && window.location?.protocol === 'file:'

// web build (vite base=/app/) 跑在 mail.chenge.ink/app 下 → router basepath 必须 = /app,
// 否则 /app/ 不匹配任何 route → NotFound。electron (file: memory history / dev base=/) 不设。
const _baseUrl = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL ?? '/'
const _routerBasepath =
  !isPackagedFileProtocol && _baseUrl.startsWith('/') && _baseUrl !== '/'
    ? _baseUrl.replace(/\/+$/, '')
    : undefined

export const router = createRouter({
  routeTree: rootRoute.addChildren([
    inboxRoute,
    todayRoute,
    sessionsRoute,
    groupsRoute,
    agentsRoute,
    reportsRoute.addChildren([reportDetailRoute]),
    mattersRoute,
    tasksRoute,
    teamsRoute,
    searchRoute,
    browserRoute,
    contactsRoute,
    libraryRoute,
    connectorsRoute,
    adminRoute.addChildren([adminIndexRoute, adminLlmRoute, adminKanbanRoute, adminCalendarRoute]),
    settingsRoute
  ]),
  basepath: _routerBasepath,
  history: isPackagedFileProtocol ? createMemoryHistory({ initialEntries: ['/'] }) : undefined,
  // 速赢包 §3 —— 除 `/`（InboxLayout 静态 import）外全部是 lazyRouteComponent，chunk 最大
  // 591 KB（MattersLayout）。'intent' = hover/focus 侧边栏入口就开始下载对应 chunk，点击时
  // 通常已在本地；50ms 延迟避免鼠标划过一排入口就把整棵路由树全拉下来。
  defaultPreload: 'intent',
  defaultPreloadDelay: 50,
  // 默认 1000ms 意味着 chunk 在 1s 内下载完就**完全没有**视觉反馈（点了没反应的死区）；
  // 150ms 是「不闪一下就消失」与「点击有回应」之间的常用折中。
  defaultPendingMs: 150,
  defaultPendingComponent: RouteLoadingSkeleton,
  // 不配的话没有 errorComponent 的路由不设 CatchBoundary，错误一路冒泡到全局边界，
  // 整个外壳（导轨、标签条）都会被换成 TanStack 内置的英文错误页。
  defaultErrorComponent: RouteErrorFallback
})

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
