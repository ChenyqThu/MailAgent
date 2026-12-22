// 标签 ↔ 路由 双向同步。挂载点 = RootLayout（router-instance）。
//
// 事件驱动的两条腿，各自只在不一致时动手，定点收敛不打环：
//
//   store → route：该显示的页面（selectRouteTarget）变了 —— 点标签、关标签后由别的标签接管、
//   从别的主菜单打开一个对象 —— 就导航过去（路径字面量不出 registry / domain-location）。
//
//   route → store：路由换到某个主菜单（导轨点击 / 深链 / 通知）时，标签跟到那个主菜单，停在它
//   上次停的标签上。正停在搜索页或内置浏览器上、却又导航到同一个主菜单的页面，说明要看的是页面
//   本身：停到最近用过的内容标签，没有就停在页面上。
//
//   boot：启动时**标签侧赢一次** —— 路由恒从 '/' 起步，上次停在别的主菜单时先导航过去；deeplink
//   （若有）在其后照常压过。
//
// 跨域切回落在**该域上次的落点**而不是域缺省 entry（解析与记忆在 ./domain-location，
// 导轨格点击共用同一份）—— 域内位置在 URL 里（邮件五视图 `/?view=flagged`、日历
// `?view=month`、报告 `/reports/<id>`），恒落缺省会把「已加星标」重置成收件箱。
//
// 🔴 popout 窗与 P5 轻窗（detached）都不挂 router，本 hook 天然不在它们里面跑，无需另设闸。

import { useEffect, useRef, useState } from 'react'
import { useNavigate, useRouter, useRouterState } from '@tanstack/react-router'

import { useMatterWorkspace } from '@shared/components/matters/matterWorkspaceStore'
import { matterNumericId } from '@shared/components/matters/matterTabIdentity'
import {
  isSingletonKind,
  isTabbedDomain,
  selectActiveTab,
  selectActiveTargetId,
  selectRouteTarget,
  selectedTabIn,
  tabId,
  tabsInDomain,
  useTabWorkspace,
  type RouteTarget,
  type TabWorkspaceState
} from '@shared/state/tab-workspace'
import { openBrowserTab, openSearchTab } from '@shared/state/tab-workspace-bridge'
import { SINGLETON_PATH, navigateToDomain, recordRouteLocation } from './domain-location'
import { NAV_ENTRIES, navActiveDomain } from './registry'
import { goBackTo } from './useNavHistory'

type Slice = Pick<TabWorkspaceState, 'tabs' | 'domain' | 'selected'>

/** 导航到该显示的页面。 */
function goToTarget(navigate: ReturnType<typeof useNavigate>, target: RouteTarget): void {
  if (target === 'search' || target === 'browser') void navigate({ to: SINGLETON_PATH[target] })
  else navigateToDomain(navigate, target)
}

/** 路由停在哪个页面；不认识的路径 → null。 */
function routeTargetOf(pathname: string): RouteTarget | null {
  if (pathname === SINGLETON_PATH.search) return 'search'
  if (pathname === SINGLETON_PATH.browser) return 'browser'
  return navActiveDomain(NAV_ENTRIES, pathname)
}

/** 订阅腿要不要校一次路由：该显示的页面变了；或者搜索页 / 内置浏览器被重新激活
 *  （还停在它上面，但路由可能已经走开）。 */
export function needsRouteResync(state: Slice, prev: Slice): boolean {
  const target = selectRouteTarget(state)
  if (target !== selectRouteTarget(prev)) return true
  return (
    (target === 'search' || target === 'browser') &&
    selectActiveTab(state)?.lastActiveAt !== selectActiveTab(prev)?.lastActiveAt
  )
}

/** route → store 的一次收敛（纯 store 操作，不导航）。导出供单测。 */
export function reconcileRouteToTabs(target: RouteTarget): void {
  const state = useTabWorkspace.getState()
  if (selectRouteTarget(state) === target) return
  if (target === 'search' || target === 'browser') {
    // 已经开着就回到它自己那个主菜单，不挪过来：能直接走到这里的只有回放和刷新。
    const existing = state.tabs.find((t) => t.kind === target)
    if (existing !== undefined) state.activateTab(existing.id)
    else if (target === 'search') openSearchTab()
    else openBrowserTab()
    return
  }
  const kind = selectedTabIn(state, target)?.kind
  if (kind === undefined || !isSingletonKind(kind)) {
    state.enterDomain(target)
    return
  }
  const content = tabsInDomain(state.tabs, target).filter((t) => !isSingletonKind(t.kind))
  const recent = content.toSorted((a, b) => b.lastActiveAt - a.lastActiveAt)[0]
  if (recent !== undefined) state.activateTab(recent.id)
  else state.showDomainHome(target)
}

/** 事项的看板没有对应的标签：看板 ⇔ 没有停在任何事项标签上。看板 / 清单怎么切归事项页自己管，
 *  这里只让标签跟着它。 */
export function alignMatterTabs(): void {
  const { tab, selectedId } = useMatterWorkspace.getState()
  const state = useTabWorkspace.getState()
  const at = selectedTabIn(state, 'matters')
  if (at !== null && isSingletonKind(at.kind)) return
  if (tab === 'board' || selectedId === null) {
    if (at !== null) state.deselect('matters')
    return
  }
  const shown = matterNumericId(selectedId)
  if (shown !== null) state.selectInDomain(tabId('matter', shown))
}

export function useTabRouteSync(): void {
  const navigate = useNavigate()
  const router = useRouter()
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  // 取整个 search（不只 `?tab=`）：落点要原样记下来才能回放。TanStack 对
  // `location.search` 做结构共享（parseLocation 的 nullReplaceEqualDeep），内容不变时
  // 引用也不变 —— 放进下面的 effect 依赖不会每次路由通知都重跑。
  const search = useRouterState({ select: (s) => s.location.search })

  // boot：标签侧赢一次。目标与 '/' 相同则什么都不发生（最常见：上次就停在邮件上）。
  // lazy useState 只在首渲染求值一次（render 期写 ref 会撞 react-hooks/refs）。
  const [bootTarget] = useState<RouteTarget | null>(() => {
    const target = selectRouteTarget(useTabWorkspace.getState())
    const current = routeTargetOf(pathname)
    return current !== null && current !== target ? target : null
  })
  const bootNavTarget = useRef(bootTarget)

  useEffect(() => {
    // 消费与否都只试一次；未到达前 route → store 腿按下方 pending 判据让路。
    if (bootNavTarget.current !== null) goToTarget(navigate, bootNavTarget.current)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // route → store。boot 导航在途时（路由还停在出发点）不反向收敛，否则会把恢复的位置
  // 又改回出发的那个主菜单。
  useEffect(() => {
    // 记录本次落点（含在途的 boot 出发点：确实到过，回放它不会错）。
    recordRouteLocation(pathname, search)
    const target = routeTargetOf(pathname)
    if (target === null) return
    if (bootNavTarget.current !== null) {
      if (target === bootNavTarget.current) bootNavTarget.current = null
      return
    }
    reconcileRouteToTabs(target)
  }, [pathname, search])

  // store → route。订阅在 effect 里挂（StrictMode 双跑靠 cleanup 对冲）。
  useEffect(() => {
    return useTabWorkspace.subscribe((state, prev) => {
      if (!needsRouteResync(state, prev)) return
      const target = selectRouteTarget(state)
      if (routeTargetOf(router.state.location.pathname) === target) return
      // 在没有标签的主菜单里关掉搜索页 / 内置浏览器：退回打开它之前的样子。
      const closed = selectActiveTab(prev)
      if (
        target !== 'search' &&
        target !== 'browser' &&
        !isTabbedDomain(target) &&
        state.domain === prev.domain &&
        closed !== null &&
        !state.tabs.some((t) => t.id === closed.id) &&
        goBackTo(target)
      ) {
        return
      }
      goToTarget(navigate, target)
    })
  }, [navigate, router])

  useEffect(() => {
    // 事项页一次操作常常先清选中再关标签：等这一轮改完，由接管的标签说了算。
    const offMatters = useMatterWorkspace.subscribe((state, prev) => {
      if (state.tab !== prev.tab || state.selectedId !== prev.selectedId) {
        queueMicrotask(alignMatterTabs)
      }
    })
    // 看板上点回刚才那件事的标签：事项页的选中没变，不会自己切到清单。
    const offTabs = useTabWorkspace.subscribe((state, prev) => {
      const id = selectActiveTargetId(state, 'matter')
      if (id === null || id === selectActiveTargetId(prev, 'matter')) return
      const { tab, selectedId, setTab } = useMatterWorkspace.getState()
      if (tab === 'board' && selectedId !== null && matterNumericId(selectedId) === id) {
        setTab('list')
      }
    })
    return () => {
      offMatters()
      offTabs()
    }
  }, [])
}
