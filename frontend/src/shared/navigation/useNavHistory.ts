// 前进后退：把「现在停在哪」记进 state/nav-history，以及按记录回去。挂载点 = RootLayout。
//
// 现在停在哪 = 路由 + 标签 store + 各页状态。状态在 store 里的页面由下面的 SOURCES 直接读；状态
// 在组件里的页面（通讯录、智能体、资料库、报告）用 useHistoryPage 自己报上来。
//
// 回去分两步：先打开那个对象并导航（goToHistory），页内的筛选和搜索词再由页面取走恢复请求自己
// 放回去。请求没取走之前不记录，免得把页面刚挂上时的缺省状态当成新的一站。
//
// 🔴 弹出窗和独立小窗不挂 router，本 hook 不在那里跑，历史恒为空。

import { useEffect, useRef } from 'react'
import { useRouter, useRouterState } from '@tanstack/react-router'

import type { MatterListView } from '@shared/components/matters/matterListQuery'
import { useMatterWorkspace } from '@shared/components/matters/matterWorkspaceStore'
import { matterNumericId, matterPublicIdOf } from '@shared/components/matters/matterTabIdentity'
import { useTasksView } from '@shared/components/tasks/tasksStore'
import { presetObjectScroll } from '@shared/hooks/useViewMemory'
import { openChatTab, useActiveChat } from '@shared/state/active-chat'
import { useActiveEmail } from '@shared/state/active-email'
import { useCalendarView } from '@shared/state/calendar-view'
import { useEmailFilter } from '@shared/state/email-filter'
import {
  arriveByBrowser,
  beginReplay,
  cancelReplay,
  recordSnapshot,
  settleReplay,
  takeRestore,
  useNavHistory,
  type HistoryEntry,
  type HistoryPlace,
  type HistorySnapshot,
  type HistorySpot
} from '@shared/state/nav-history'
import { useTabSearch } from '@shared/state/search-session'
import { useMainBreadcrumbs } from '@shared/state/main-breadcrumb'
import { NAV_ENTRIES, navActiveDomain, type NavDomain } from '@shared/navigation/registry'
import {
  getObjectTab,
  openBrowserTab,
  openSearchTab,
  replaceObjectTab
} from '@shared/state/tab-workspace-bridge'
import { selectRouteTarget, useTabWorkspace } from '@shared/state/tab-workspace'
import { useTeamsWorkspace } from '@shared/state/teams'

import { SINGLETON_PATH, recordRouteLocation, type RouteSearch } from './domain-location'

interface RouteLocation {
  pathname: string
  search: RouteSearch
}

/** 页面自己报上来的部分；place 和路由由这里补。 */
export interface HistoryPageState extends Partial<
  Pick<HistorySnapshot, 'container' | 'title' | 'view' | 'auto' | 'pending'>
> {
  item: string | number | null
}

type Router = ReturnType<typeof useRouter>

let mountedRouter: Router | null = null
const pages = new Map<HistoryPlace, HistoryPageState>()

function historyPlaceOf(pathname: string): HistoryPlace | null {
  if (pathname === SINGLETON_PATH.search) return 'search'
  if (pathname === SINGLETON_PATH.browser) return 'browser'
  return navActiveDomain(NAV_ENTRIES, pathname)
}

/** 本地日期。日历只按天定位，时刻不算。 */
function dayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
}

const pageReported = (place: HistoryPlace) => (): HistoryPageState | null =>
  pages.get(place) ?? null

/** 搜索页和内置浏览器归哪个主菜单，回来时还在那里打开。 */
const singletonHome = (): Pick<HistoryPageState, 'container'> => ({
  container: useTabWorkspace.getState().domain
})

/** 每个主菜单现在停在哪；null = 页面还没准备好。 */
const SOURCES: Record<HistoryPlace, (loc: RouteLocation) => HistoryPageState | null> = {
  mail: ({ search }) => {
    const f = useEmailFilter.getState()
    const urlView = search.view ?? 'inbox'
    // 地址先变、列表的文件夹随后跟上，中间那一拍不算。
    if (f.view !== urlView) return null
    const { activeInternalId: item, activeSource } = useActiveEmail.getState()
    return {
      container: f.customMailbox === null ? f.view : `folder:${f.customMailbox}`,
      item,
      title: item === null ? null : (getObjectTab('email', item)?.title ?? null),
      auto: activeSource === 'auto',
      view: {
        view: f.view,
        customMailbox: f.customMailbox,
        customMailboxPath: f.customMailboxPath,
        tab: f.tab,
        selectedPriorities: f.selectedPriorities,
        selectedCategories: f.selectedCategories,
        sortKey: f.sortKey,
        sortDir: f.sortDir,
        unread: f.unread,
        flagMark: f.flagMark,
        toMe: f.toMe,
        hasAttach: f.hasAttach,
        failed: f.failed
      }
    }
  },
  matters: () => {
    const { query, search, selectedId } = useMatterWorkspace.getState()
    const item = matterNumericId(selectedId)
    return {
      item,
      title: item === null ? null : (getObjectTab('matter', item)?.title ?? null),
      view: { query, search },
      pending: selectedId !== null && item === null
    }
  },
  chats: () => {
    const item = useActiveChat.getState().activeChatTargetId
    return { item, title: item === null ? null : (getObjectTab('chat', item)?.title ?? null) }
  },
  teams: () => {
    const { selectedConversationId, selectedTitle, filter, chatType, searchQuery } =
      useTeamsWorkspace.getState()
    return { item: selectedConversationId, title: selectedTitle, view: { filter, chatType, searchQuery } }
  },
  today: () => ({ item: null }),
  tasks: () => {
    const { selected: item, selectedTitle, auto, filter, grouping } = useTasksView.getState()
    return { item, title: selectedTitle || null, auto, view: { filter, grouping } }
  },
  calendar: () => {
    const { currentDate } = useCalendarView.getState()
    return { item: dayKey(currentDate), view: currentDate }
  },
  settings: ({ search }) => ({ item: typeof search.tab === 'string' ? search.tab : null }),
  ops: ({ pathname }) => ({ item: pathname }),
  groups: ({ pathname }) => ({ item: pathname }),
  search: () => {
    const { query, view } = useTabSearch.getState()
    return { ...singletonHome(), item: null, title: query.trim() || null, view: { query, view } }
  },
  browser: () => ({ ...singletonHome(), item: null }),
  contacts: pageReported('contacts'),
  agents: pageReported('agents'),
  library: pageReported('library'),
  reports: pageReported('reports')
}

/** 路由和标签是不是已经对上了；切换过程中两边会差一拍。 */
function placeSettled(place: HistoryPlace): boolean {
  return selectRouteTarget(useTabWorkspace.getState()) === place
}

function sample(): void {
  if (mountedRouter === null) return
  const { pathname, search } = mountedRouter.state.location as RouteLocation
  const place = historyPlaceOf(pathname)
  if (place === null || !placeSettled(place)) return
  // 资料库地址里的 ?file= 和任务页的 ?item= 是一次性的打开请求，回放它会顶掉要恢复的那一个。
  const oneShot = place === 'library' || place === 'tasks'
  const here = { place, pathname, search: oneShot ? {} : search }
  settleReplay(here)
  const { replay, restore } = useNavHistory.getState()
  if (replay !== null) return
  if (restore !== null) {
    if (restore.place === place) return
    takeRestore()
  }
  const state = SOURCES[place]({ pathname, search })
  if (state === null) return
  recordSnapshot({
    ...here,
    container: state.container ?? '',
    item: state.item,
    title:
      state.title === undefined
        ? (useMainBreadcrumbs.getState()[place as NavDomain] ?? null)
        : state.title,
    view: state.view,
    auto: state.auto,
    pending: state.pending
  })
}

let scheduled = false
/** 一次操作常常连着改几个 store，等这一轮改完再看。 */
function scheduleSample(): void {
  if (scheduled) return
  scheduled = true
  queueMicrotask(() => {
    scheduled = false
    sample()
  })
}

/** 打开记录里的那个对象。打不开（标签满且都锁着，提示已经出过）返回 false。 */
function openEntry(entry: HistoryEntry): boolean {
  const { place, item, view } = entry
  const title = entry.title ?? undefined
  switch (place) {
    case 'mail': {
      if (typeof item !== 'number') break
      useActiveEmail.getState().setActive(item, { navTarget: true, title })
      if (useActiveEmail.getState().activeInternalId !== item) return false
      presetObjectScroll('email', item, entry.scrollTop ?? 0)
      return true
    }
    case 'matters': {
      const matters = useMatterWorkspace.getState()
      const { query, search } = view as MatterListView
      const publicId = typeof item === 'number' ? matterPublicIdOf(item) : null
      matters.selectMatter(publicId, { title })
      if (useMatterWorkspace.getState().selectedId !== publicId) return false
      matters.restoreView({ query, search })
      if (publicId !== null) return true
      break
    }
    case 'library':
      if (typeof item !== 'number') break
      if (!replaceObjectTab('file', item, title)) return false
      presetObjectScroll('file', item, entry.scrollTop ?? 0)
      return true
    case 'chats':
      if (typeof item !== 'number') break
      openChatTab(item, title)
      return useActiveChat.getState().activeChatTargetId === item
    case 'search': {
      const { query, view: scope } = view as { query: string; view: 'all' }
      if (useTabSearch.getState().query !== query) useTabSearch.getState().setQuery(query)
      if (scope !== useTabSearch.getState().view) useTabSearch.getState().setView(scope)
      openSearchTab(entry.container as NavDomain)
      return true
    }
    case 'browser':
      openBrowserTab(undefined, entry.container as NavDomain)
      return true
    case 'teams': {
      const teams = useTeamsWorkspace.getState()
      const { filter, chatType, searchQuery } = view as Pick<
        typeof teams,
        'filter' | 'chatType' | 'searchQuery'
      >
      teams.setFilter(filter)
      if (chatType !== undefined) teams.setChatType(chatType)
      teams.setSearchQuery(searchQuery)
      teams.selectConversation(item as string | null, { title })
      break
    }
    case 'tasks': {
      const tasks = useTasksView.getState()
      const { filter, grouping } = view as Pick<typeof tasks, 'filter' | 'grouping'>
      useTasksView.setState({ filter, grouping })
      if (item !== null && !entry.auto) tasks.open(item as string | number, { title })
      else tasks.select(item as string | number | null, { auto: true })
      if (typeof item !== 'number' || entry.auto) break
      return useTasksView.getState().selected === item
    }
    case 'calendar':
      useCalendarView.getState().setCurrentDate(view as Date)
      break
  }
  useTabWorkspace.getState().showDomainHome(place as NavDomain)
  return true
}

/** 页内状态要页面自己放回去的主菜单；其余的 openEntry 已经一并放好。 */
const PAGE_RESTORES: ReadonlySet<HistoryPlace> = new Set([
  'mail',
  'contacts',
  'agents',
  'library',
  'reports'
])

/** 跳到历史里的第 index 条。 */
export function goToHistory(index: number): void {
  if (mountedRouter === null) return
  const entry = beginReplay(index)
  if (entry === null) return
  if (!PAGE_RESTORES.has(entry.place)) takeRestore()
  const { pathname, search } = entry
  // 打开对象会带着路由去「这个主菜单上次的位置」，先把那个位置换成要回到的这个。
  recordRouteLocation(pathname, search)
  if (!openEntry(entry)) {
    cancelReplay()
    return
  }
  void mountedRouter.navigate({ to: pathname, search })
  scheduleSample()
}

export function goBack(): void {
  goToHistory(useNavHistory.getState().index - 1)
}

/** 前一条就是这个主菜单时退回去；不是就不动，返回 false。 */
export function goBackTo(domain: NavDomain): boolean {
  const { entries, index } = useNavHistory.getState()
  if (entries[index - 1]?.place !== domain) return false
  goBack()
  return true
}

export function goForward(): void {
  goToHistory(useNavHistory.getState().index + 1)
}

/** 页面取走恢复请求：轮到自己时把页内状态放回去。`apply` 返回 false 表示现在还放不了，下次
 *  渲染再试。 */
export function useHistoryRestore(
  place: HistoryPlace,
  apply: (entry: HistoryEntry) => boolean | void
): void {
  const request = useNavHistory((s) => (s.restore?.place === place ? s.restore : null))
  useEffect(() => {
    if (request === null || apply(request) === false) return
    pages.delete(place)
    takeRestore()
    scheduleSample()
  })
}

/** 状态在组件里的页面用它报「现在停在哪」，并在后退回来时把页内状态放回去。 */
export function useHistoryPage<V>(
  place: HistoryPlace,
  state: HistoryPageState & { view: V },
  apply: (item: HistorySpot['item'], view: V) => void
): void {
  useHistoryRestore(place, (entry) => apply(entry.item, entry.view as V))
  const restoring = useNavHistory((s) => s.restore?.place === place)
  // 恢复请求在上面那个 effect 里取走，取走后会再渲染一次，那时报的才是恢复后的样子。
  useEffect(() => {
    if (restoring) return
    pages.set(place, state)
    scheduleSample()
  })
  useEffect(() => () => void pages.delete(place), [place])
}

export function useNavHistoryRecorder(): void {
  const router = useRouter()
  const location = useRouterState({ select: (s) => s.location })
  const poppedRef = useRef<-1 | 0 | 1>(0)

  useEffect(() => {
    mountedRouter = router
    const stores = [
      useTabWorkspace,
      useMainBreadcrumbs,
      useActiveEmail,
      useEmailFilter,
      useMatterWorkspace,
      useTasksView,
      useActiveChat,
      useTeamsWorkspace,
      useCalendarView,
      useTabSearch
    ]
    const offs = stores.map((store) => store.subscribe(scheduleSample))
    // 网页版：浏览器自己的后退 / 前进只移动位置，不新增记录。
    const offHistory = router.history.subscribe(({ action }) => {
      if (useNavHistory.getState().replay !== null) return
      const delta =
        action.type === 'BACK'
          ? -1
          : action.type === 'FORWARD'
            ? 1
            : action.type === 'GO'
              ? action.index
              : 0
      if (delta !== 0) poppedRef.current = delta < 0 ? -1 : 1
    })
    return () => {
      mountedRouter = null
      offs.forEach((off) => off())
      offHistory()
    }
  }, [router])

  useEffect(() => {
    const popped = poppedRef.current
    poppedRef.current = 0
    const place = historyPlaceOf(location.pathname)
    if (popped !== 0 && place !== null) {
      arriveByBrowser(popped, {
        place,
        pathname: location.pathname,
        search: location.search as RouteSearch
      })
    }
    scheduleSample()
  }, [location])
}
