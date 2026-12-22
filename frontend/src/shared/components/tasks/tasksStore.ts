// 任务页的模块级界面状态：离开再回来还是原样。只有「写完交给谁」存在本机，其余跟着这次运行。

import { create } from 'zustand'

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
  /** 换一条，并让它在列表里看得见 */
  select(key: TaskKey | null, options?: { auto: boolean }): void
  /** 点开一条：单列时进详情 */
  open(key: TaskKey): void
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

const INITIAL = {
  filter: 'all',
  grouping: 'state',
  collapsed: new Set([DONE_GROUP]),
  selected: null,
  selectedTitle: '',
  auto: false,
  paneOpen: false,
  reveal: null,
  requested: null
} satisfies Partial<TasksView>

export const useTasksView = create<TasksView>((set) => ({
  ...INITIAL,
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
  select: (key, { auto } = { auto: false }) => set({ selected: key, reveal: key, auto }),
  open: (key) => set({ selected: key, reveal: key, auto: false, paneOpen: true }),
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

/** 列表滚到哪了。不进 store：每滚一下都通知订阅者没有意义。 */
export const taskListScroll = { top: 0 }

export function resetTasksView(): void {
  taskListScroll.top = 0
  useTasksView.setState({ ...INITIAL, newOwner: readNewOwner() })
}
