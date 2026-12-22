// 任务页的模块级界面状态：离开再回来还是原样。只有「写完交给谁」存在本机，其余跟着这次运行。
//
// 选中的任务和标签条两边对着走：点开、上一条下一条会开或换标签；点标签、关标签再反过来换选中。
// 页面替用户选的、决策卡、放到稍后的建议、正在加的那条都没有标签，选中它们时标签条上没有高亮。

import { create } from 'zustand'

import {
  isSingletonKind,
  selectedTabIn,
  tabId,
  useTabWorkspace,
  type TabWorkspaceState
} from '@shared/state/tab-workspace'
import {
  deselectObjectTab,
  getObjectTab,
  openObjectTab,
  replaceObjectTab,
  tabsInert
} from '@shared/state/tab-workspace-bridge'

export type TaskFilter = 'all' | 'mine' | 'assistant'
export type TaskGrouping = 'state' | 'matter' | 'source'
/** 列表里的一行：任务编号，或者决策卡、放到稍后的建议、正在加的那条的编号。 */
export type TaskKey = number | string
export type NewTaskOwner = 'me' | 'agent'

interface TasksView {
  filter: TaskFilter
  grouping: TaskGrouping
  /** 收起来的组 */
  collapsed: ReadonlySet<string>
  selected: TaskKey | null
  /** 选中的那一条叫什么，前进后退的记录里用 */
  selectedTitle: string
  /** 是页面替用户选的，不是用户自己点的 */
  auto: boolean
  /** 单列时详情盖住列表 */
  paneOpen: boolean
  /** 要滚到眼前的那一行，滚过去就清掉 */
  reveal: TaskKey | null
  newOwner: NewTaskOwner
  /** 从别的页面点名来的任务，读到清单以后打开 */
  requested: number | null
  setFilter(filter: TaskFilter): void
  setGrouping(grouping: TaskGrouping): void
  toggleGroup(id: string): void
  expandGroup(id: string): void
  /** 只换显示哪一条，并让它在列表里看得见。已经有标签的停到标签上，没有的不新开。 */
  select(key: TaskKey | null, options?: { auto: boolean }): void
  /** 上一条、下一条：任务在当前标签里换。标签满了开不成时什么都不变。 */
  step(key: TaskKey, title?: string): void
  /** 点开一条，单列时进详情。`newTab` 时另开一个标签。 */
  open(key: TaskKey, options?: { title?: string; newTab?: boolean }): void
  closePane(): void
  request(itemId: number | null): void
  setNewOwner(owner: NewTaskOwner): void
}

export const DONE_GROUP = 'done'
const NEW_OWNER_KEY = 'mailagent.tasks.newOwner'

function readNewOwner(): NewTaskOwner {
  try {
    return localStorage.getItem(NEW_OWNER_KEY) === 'me' ? 'me' : 'agent'
  } catch {
    return 'agent'
  }
}

/** 任务这个主菜单停在哪个任务标签上。 */
function taskTabOf(state: Pick<TabWorkspaceState, 'tabs' | 'selected'>): number | null {
  const tab = selectedTabIn(state, 'tasks')
  return tab?.kind === 'task' ? tab.targetId : null
}

/** 最后停过的任务标签。看过一张决策卡再点任务，换的还是这一个，不另开。 */
let lastTab: number | null = taskTabOf(useTabWorkspace.getState())

/** 让标签停在选中的那一条上，不开新的。 */
function alignTab(key: TaskKey | null): void {
  if (tabsInert()) return
  const state = useTabWorkspace.getState()
  const at = selectedTabIn(state, 'tasks')
  if (at !== null && isSingletonKind(at.kind)) return
  if (typeof key === 'number' && getObjectTab('task', key) !== null) {
    state.selectInDomain(tabId('task', key))
  } else {
    deselectObjectTab('task')
  }
}

/** 给任务开标签或换到当前标签里。标签满了且都锁着时返回 false。 */
function showInTab(itemId: number, title: string | undefined, newTab: boolean): boolean {
  if (newTab) return openObjectTab('task', itemId, title)
  const state = useTabWorkspace.getState()
  if (!tabsInert()) {
    if (selectedTabIn(state, 'tasks') === null && lastTab !== null) {
      state.selectInDomain(tabId('task', lastTab))
    }
    state.enterDomain('tasks')
  }
  return replaceObjectTab('task', itemId, title)
}

const INITIAL = {
  filter: 'all',
  grouping: 'state',
  collapsed: new Set([DONE_GROUP]),
  selectedTitle: '',
  auto: false,
  paneOpen: false,
  reveal: null,
  requested: null
} satisfies Partial<TasksView>

export const useTasksView = create<TasksView>((set, get) => ({
  ...INITIAL,
  selected: lastTab,
  newOwner: readNewOwner(),
  setFilter: (filter) => set({ filter }),
  setGrouping: (grouping) => set(({ selected }) => ({ grouping, reveal: selected })),
  toggleGroup: (id) =>
    set(({ collapsed }) => {
      const next = new Set(collapsed)
      if (!next.delete(id)) next.add(id)
      return { collapsed: next }
    }),
  expandGroup: (id) =>
    set(({ collapsed }) => ({ collapsed: new Set([...collapsed].filter((row) => row !== id)) })),
  select: (key, { auto } = { auto: false }) => {
    set({ selected: key, reveal: key, auto })
    alignTab(key)
  },
  step: (key, title) => {
    const { selected, reveal, auto, paneOpen } = get()
    if (typeof key === 'string' || showInTab(key, title, false)) {
      set({ selected: key, reveal: key, auto: false, paneOpen })
      if (typeof key === 'string') alignTab(key)
    } else {
      set({ selected, reveal, auto, paneOpen })
      alignTab(selected)
    }
  },
  open: (key, { title, newTab = false } = {}) => {
    const { step, select } = get()
    if (newTab && typeof key === 'number') {
      if (!showInTab(key, title, true)) return
      select(key)
    } else {
      step(key, title)
    }
    if (get().selected === key) set({ paneOpen: true })
  },
  closePane: () => set({ paneOpen: false }),
  request: (requested) => set({ requested }),
  setNewOwner: (newOwner) => {
    try {
      localStorage.setItem(NEW_OWNER_KEY, newOwner)
    } catch {
      // 存不下就只在这次运行里记着
    }
    set({ newOwner })
  }
}))

useTabWorkspace.subscribe((state, prev) => {
  if (tabsInert()) return
  const at = taskTabOf(state)
  const { selected } = useTasksView.getState()
  if (at !== null) {
    lastTab = at
    if (at !== taskTabOf(prev) && at !== selected) {
      useTasksView.setState({ selected: at, reveal: at, auto: false, paneOpen: true })
    }
    return
  }
  // 选中那一条的标签关掉了，也没有别的任务标签接上：由页面另选一条。
  if (typeof selected !== 'number') return
  const has = ({ tabs }: Pick<TabWorkspaceState, 'tabs'>): boolean =>
    tabs.some((tab) => tab.kind === 'task' && tab.targetId === selected)
  if (has(prev) && !has(state)) useTasksView.setState({ selected: null, paneOpen: false })
})

/** 列表滚到哪了。不进 store：每滚一下都通知订阅者没有意义。 */
export const taskListScroll = { top: 0 }

export function resetTasksView(): void {
  taskListScroll.top = 0
  lastTab = null
  useTasksView.setState({ ...INITIAL, selected: null, newOwner: readNewOwner() })
}
