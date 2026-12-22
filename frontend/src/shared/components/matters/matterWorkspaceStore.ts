// 事项工作台的**模块级** UI 状态（tab / 选中 / 搜索 / 筛选 / 折叠组）。
//
// 为什么提升出组件（task 08-20 P0-3）：`MattersWorkspace` 随路由切换整树卸载，本地 useState
// 每次回来都复位 —— tab 复位 `'board'`、`initialSelectionApplied` 复位 false ⇒ 每次进入都要
// 先渲染一帧看板、等 `/matters` 回来再由冷启动 effect 翻到清单，这就是「每次进事项页都抖一下」
// 的来源；顺带搜索词与筛选也一并丢失。放进模块级 store 后，切走再回直接是上次那一屏。
//
// 🔴 持久化边界：「上次选中的事项」（`matterLastSelected`，冷启动 seed）和分组、排序、方向
// （`matterDisplayPrefs`）落 localStorage，其余全是**会话级**。store 是运行时权威 —— 选中变化
// 时顺手写一次 seed，读 seed 只发生在冷启动 effect（且要过一遍「这条现在还可见吗」的判定，
// 见 MattersWorkspace）。tab / 搜索 / 筛选不持久化是有意的：带着一个筛选重启应用、然后看到
// 一个「空列表」，是 bug 不是特性（同 email-filter 里五条二值轴不持久化的先例）。
//
// 形态跟随仓内既有 store（`navigation.ts` 的 `useMatterNavigation`、`@shared/state/*`）：
// 裸 `create()`、action 与 state 同居，无 middleware。

import { create } from 'zustand'

import type { MatterCreateInput } from '@shared/api/types/matter'
import { usePopoutMode } from '@shared/state/popout-mode'
import { selectActiveTargetId, useTabWorkspace } from '@shared/state/tab-workspace'
import { openObjectTab, replaceObjectTab } from '@shared/state/tab-workspace-bridge'

import { DEFAULT_MATTER_LIST_QUERY, relaxViewToShow } from './matterListQuery'
import type {
  MatterListQuery,
  MatterListView,
  MatterQueryContext,
  MatterQuickFilter,
  MatterRevealTarget,
  MatterTab
} from './matterListQuery'
import { matterNumericId, matterPublicIdOf } from './matterTabIdentity'
import { writeLastSelectedMatterId } from './matterLastSelected'
import { readMatterDisplayPrefs, writeMatterDisplayPrefs } from './matterDisplayPrefs'

/** 新建事项时按清单当前的搜索词和筛选预填的内容。 */
export type MatterCreateDefaults = Pick<MatterCreateInput, 'tags' | 'priority'> & {
  title?: string
}

/** 事项页右侧可以打开的几块面板，同一时间只开一块。 */
export type MatterPanel = 'resources' | 'stakeholders' | 'progress' | 'brief' | 'runs'

export interface MatterTaskRef {
  matterPublicId: string
  itemId: number
  title: string
}

export interface MatterWorkspaceState {
  tab: MatterTab
  query: MatterListQuery
  search: string
  selectedId: string | null
  /** 刚被选中、还没在「已加载且可见」的清单里出现过的事项。清单可能没加载到它（排在后面的页、
   *  从链接打开），切换范围时「不在新范围里就收起详情」对它豁免；改筛选时清掉。 */
  revealedId: string | null
  /** 工作台上开着的弹窗。放在 store 里，侧栏速览才能请求打开：速览是悬停浮层，自己挂弹窗的话
   *  指针一离开就连同填了一半的内容一起卸载。 */
  dialog: 'create' | 'tags' | null
  /** 打开新建弹窗那一刻带入的内容，弹窗开着时再改筛选不影响它。 */
  createDefaults: MatterCreateDefaults | null
  /** 跟进规则弹窗开在哪条事项上。放在 store 里，离开事项页之后撤销「关闭」也能重新打开。 */
  agentConfigFor: string | null
  /** V3-05 行内分组的折叠态（key 自带维度前缀，见 matterListQuery::MatterGroup）。 */
  collapsedGroups: ReadonlySet<string>
  /** 冷启动「记住上次选中 / 选第一条」是否已跑过 —— 提升到 store 后，重进事项页不再重挑一次。 */
  initialSelectionApplied: boolean
  /** 事项页右侧打开着的面板。放在 store 里：对话栏要给它让位。 */
  panel: MatterPanel | null
  setPanel(panel: MatterPanel | null): void
  /** 展开着的任务，同时只有一条。 */
  openTask: MatterTaskRef | null
  /** 展开或收起一条任务，对话输入框里的标记跟着换。 */
  setOpenTask(task: MatterTaskRef | null): void
  /** 展开着的任务改了标题：对话里还带着它的话一起改。 */
  renameOpenTask(title: string): void
  /** 对话里正带着的任务。从输入框里去掉标记不会收起左边的任务。 */
  chatTask: MatterTaskRef | null
  dropChatTask(): void
  setTab(tab: MatterTab): void
  setQuery(query: MatterListQuery): void
  setSearch(search: string): void
  setDialog(dialog: MatterWorkspaceState['dialog']): void
  /** 打开新建弹窗。在清单旁边新建时传 `withContext`，把搜索词、标签和优先级筛选带进表单。 */
  openCreate(opts?: { withContext?: boolean }): void
  /** ⌘K「打开筛选与排序菜单」的请求号，每请求一次加 1；清单看到它变了就打开菜单。 */
  filterMenuRequest: number
  requestFilterMenu(): void
  /** 撤销「关闭跟进规则」：回到这条事项并重新打开弹窗。 */
  reopenAgentConfig(publicId: string): void
  closeAgentConfig(publicId: string): void
  clearRevealed(): void
  /** 清掉筛选和搜索，让正在查看的事项回到清单里。`scope` 是它所在的范围。 */
  clearFiltersKeepingSelection(scope: MatterListQuery['scope']): void
  /** 标签改名（`next` 为 null 表示已删除）后，筛选条件和折叠态里的旧名跟着换。 */
  replaceTagInView(name: string, next: string | null): void
  /**
   * V3-11 —— 只在选中一条真实事项时持久化 seed；取消选中（`publicId === null`，例如切换范围后
   * 收起详情）不清空记录：记录留着，下次冷启动按「当前 scope 可见集里找不找
   * 得到」重新判定，找不到自然退化成选第一条。
   *
   * 08-27 标签工作区（Lane W）—— selectMatter 是事项侧的**唯一桥**（对应 active-email 的
   * setActive）：非空选中转发标签 store（默认 openTab = 点行/程序化 reveal；`mode:'replace'`
   * = 详情上/下条与冷启动初选，原位换目标不涨标签数）。`publicId === null` 是视图局部的
   * 取消选中，标签不动。索引未命中（对象还没进过任何数据面）时只落本地选中，不落标签。
   */
  selectMatter(publicId: string | null, opts?: { mode?: 'open' | 'replace'; title?: string }): void
  /**
   * 展示某个具体事项（看板卡片 / 深链 / 新建落点）：切到清单并选中它。筛选或搜索挡住它时只
   * 放宽挡住的那几项，并返回放宽之前的筛选和搜索词，给调用方做「恢复」；没动过返回 null。
   * `context` 用来判断快捷筛选和搜索命中，不传则这两类一律当作挡住。
   */
  revealMatter(matter: MatterRevealTarget, context?: MatterQueryContext): MatterListView | null
  /** 换回 `revealMatter` 放宽之前的筛选和搜索词。正在查看的事项留着。 */
  restoreView(view: MatterListView): void
  /** V3-13 —— 看板 tile 的跳转载荷：切到清单 tab 并套用对应快捷筛选预设，范围、其余筛选和搜索
   *  一并复位，分组、排序、方向保留。tile 上数的是事项（不是信号或提案的条数），活跃事项全部
   *  加载后与清单里筛出的条数一致。 */
  applyQuickFilter(quick: MatterQuickFilter): void
  toggleGroup(key: string): void
  clearCollapsedGroups(): void
  /** reveal-on-navigate：把选中项所在的折叠组展开（详情上/下条导航要求）。 */
  expandGroups(keys: readonly string[]): void
  markInitialSelectionApplied(): void
}

const EMPTY_COLLAPSED: ReadonlySet<string> = new Set<string>()

function initialState(): Pick<
  MatterWorkspaceState,
  | 'tab'
  | 'query'
  | 'search'
  | 'selectedId'
  | 'revealedId'
  | 'dialog'
  | 'createDefaults'
  | 'agentConfigFor'
  | 'collapsedGroups'
  | 'initialSelectionApplied'
  | 'filterMenuRequest'
  | 'panel'
  | 'openTask'
  | 'chatTask'
> {
  return {
    // V3-01 —— 默认落看板（≙ 旧默认 view 'focus'）；有有效的「记住上次选中」记录时，
    // MattersWorkspace 的冷启动 effect 会把它改成 'list'。
    tab: 'board',
    query: { ...DEFAULT_MATTER_LIST_QUERY, ...readMatterDisplayPrefs() },
    search: '',
    selectedId: null,
    revealedId: null,
    dialog: null,
    createDefaults: null,
    agentConfigFor: null,
    collapsedGroups: EMPTY_COLLAPSED,
    initialSelectionApplied: false,
    filterMenuRequest: 0,
    panel: null,
    openTask: null,
    chatTask: null
  }
}

// 选中 → 标签 store 的转发半边。先落本地再转发（active-email.setActive 同款次序）：
// 转发引起的标签提交触发下方订阅时投影值已相等，不会二次覆写。
// 返回是否被接受（check 波3 续改）：标签满且全 locked 被拒 → false，调用方回滚本地选中。
// popout（纯本地投影）与索引未命中（有意只落本地选中，不落标签）都视为接受。
function forwardMatterSelectToTab(
  publicId: string,
  opts?: { mode?: 'open' | 'replace'; title?: string }
): boolean {
  if (usePopoutMode.getState().isPopout) return true
  const numericId = matterNumericId(publicId)
  if (numericId === null) return true
  if (opts?.mode === 'replace') return replaceObjectTab('matter', numericId, opts?.title)
  return openObjectTab('matter', numericId, opts?.title)
}

export const useMatterWorkspace = create<MatterWorkspaceState>((set) => ({
  ...initialState(),
  setTab: (tab) => set({ tab }),
  setPanel: (panel) => set({ panel }),
  setOpenTask: (task) => set({ openTask: task, chatTask: task }),
  renameOpenTask: (title) =>
    set(({ openTask, chatTask }) =>
      openTask === null || openTask.title === title
        ? {}
        : { openTask: { ...openTask, title }, chatTask: chatTask && { ...chatTask, title } }
    ),
  dropChatTask: () => set({ chatTask: null }),
  setQuery: (query) =>
    set((state) => {
      const { group, sort, dir } = query
      if (group !== state.query.group || sort !== state.query.sort || dir !== state.query.dir) {
        writeMatterDisplayPrefs({ group, sort, dir })
      }
      return {
        query,
        // 只换分组 / 排序不改变可见集，正打开的事项留着。
        revealedId:
          query.scope === state.query.scope &&
          query.quick === state.query.quick &&
          query.statusGroups === state.query.statusGroups &&
          query.priorities === state.query.priorities &&
          query.tags === state.query.tags
            ? state.revealedId
            : null
      }
    }),
  setSearch: (search) => set({ search }),
  setDialog: (dialog) => set({ dialog }),
  requestFilterMenu: () =>
    set(({ filterMenuRequest }) => ({ filterMenuRequest: filterMenuRequest + 1 })),
  openCreate: ({ withContext = false } = {}) =>
    set(({ query, search }) => ({
      dialog: 'create',
      createDefaults: withContext
        ? {
            title: search.trim() || undefined,
            tags: query.tags.length > 0 ? [...query.tags] : undefined,
            priority: query.priorities.length === 1 ? query.priorities[0] : undefined
          }
        : null
    })),
  reopenAgentConfig: (publicId) => {
    useMatterWorkspace.getState().selectMatter(publicId)
    // 标签满且全锁定时选不过去，这时也不打开。
    if (useMatterWorkspace.getState().selectedId === publicId) {
      set({ tab: 'list', agentConfigFor: publicId })
    }
  },
  closeAgentConfig: (publicId) =>
    set((state) => (state.agentConfigFor === publicId ? { agentConfigFor: null } : state)),
  clearRevealed: () => set({ revealedId: null }),
  clearFiltersKeepingSelection: (scope) =>
    set((state) => ({
      search: '',
      query: { ...state.query, scope, quick: [], statusGroups: [], priorities: [], tags: [] },
      revealedId: state.selectedId
    })),
  replaceTagInView: (name, next) =>
    set(({ query, collapsedGroups }) => {
      const rename = (values: Iterable<string>, from: string, to: string | null): string[] => [
        ...new Set([...values].flatMap((value) => (value === from ? (to ?? []) : value)))
      ]
      return {
        query: query.tags.includes(name)
          ? { ...query, tags: rename(query.tags, name, next) }
          : query,
        collapsedGroups: collapsedGroups.has(`tag:${name}`)
          ? new Set(rename(collapsedGroups, `tag:${name}`, next && `tag:${next}`))
          : collapsedGroups
      }
    }),
  selectMatter: (selectedId, opts) => {
    const { selectedId: prevSelected, revealedId: prevRevealed } = useMatterWorkspace.getState()
    set({ selectedId, revealedId: selectedId })
    if (selectedId) {
      // 被拒（标签满且全 locked）→ 回滚本地选中，seed 也不写（写了会让冷启动去追一件
      // 根本没开成标签的事）；接受后才落 seed —— 详情区与标签条保持一致（check 波3）。
      if (forwardMatterSelectToTab(selectedId, opts)) writeLastSelectedMatterId(selectedId)
      else set({ selectedId: prevSelected, revealedId: prevRevealed })
    }
  },
  revealMatter: (matter, context) => {
    const {
      query,
      search,
      selectedId: prevSelected,
      revealedId: prevRevealed
    } = useMatterWorkspace.getState()
    const view = { query, search }
    const shown = relaxViewToShow(matter, view, context)
    set({
      tab: 'list',
      ...shown,
      selectedId: matter.public_id,
      revealedId: matter.public_id
    })
    // 被拒只回滚选中：已经切到清单并放宽的筛选留着（用户意图里「去清单看这件事」的一半已达成）。
    if (forwardMatterSelectToTab(matter.public_id, { title: matter.title })) {
      writeLastSelectedMatterId(matter.public_id)
    } else {
      set({ selectedId: prevSelected, revealedId: prevRevealed })
    }
    return shown === view ? null : view
  },
  restoreView: (view) => set((state) => ({ ...view, revealedId: state.selectedId })),
  applyQuickFilter: (quick) =>
    set(({ query: { group, sort, dir } }) => ({
      tab: 'list',
      search: '',
      query: { ...DEFAULT_MATTER_LIST_QUERY, quick: [quick], group, sort, dir },
      revealedId: null
    })),
  toggleGroup: (key) =>
    set((state) => {
      const next = new Set(state.collapsedGroups)
      if (!next.delete(key)) next.add(key)
      return { collapsedGroups: next }
    }),
  clearCollapsedGroups: () =>
    set((state) =>
      state.collapsedGroups.size === 0 ? state : { collapsedGroups: EMPTY_COLLAPSED }
    ),
  expandGroups: (keys) =>
    set((state) => {
      if (state.collapsedGroups.size === 0) return state
      const next = new Set(state.collapsedGroups)
      let changed = false
      for (const key of keys) changed = next.delete(key) || changed
      return changed ? { collapsedGroups: next } : state
    }),
  markInitialSelectionApplied: () => set({ initialSelectionApplied: true })
}))

// 标签 store → selectedId 的反向投影（事件驱动：只对「激活事项目标变化」动作，
// 切换范围后收起详情的本地清空不会被无关标签提交翻回来 —— active-email 同款模型）。
// 顺带切到清单 tab：从标签条激活一件事，落在看板上是看不见它的。
useTabWorkspace.subscribe((state, prev) => {
  if (usePopoutMode.getState().isPopout) return
  const projected = selectActiveTargetId(state, 'matter')
  const prevProjected = selectActiveTargetId(prev, 'matter')
  if (projected !== prevProjected && projected !== null) {
    const publicId = matterPublicIdOf(projected)
    if (publicId !== null && publicId !== useMatterWorkspace.getState().selectedId) {
      writeLastSelectedMatterId(publicId)
      useMatterWorkspace.setState({ selectedId: publicId, revealedId: publicId, tab: 'list' })
    }
    return
  }
  // 选中项对应的标签被关掉、且没有别的事项标签接管激活位 → 清选中（留着会让工作台
  // 展示一件「标签条上已经没有」的事）。
  const cur = useMatterWorkspace.getState().selectedId
  if (cur === null || projected !== null) return
  const curId = matterNumericId(cur)
  if (curId === null) return
  const existedBefore = prev.tabs.some((t) => t.kind === 'matter' && t.targetId === curId)
  const existsNow = state.tabs.some((t) => t.kind === 'matter' && t.targetId === curId)
  if (existedBefore && !existsNow) {
    useMatterWorkspace.setState({ selectedId: null, revealedId: null })
  }
})

/** 测试用复位 —— 模块级 store 会跨用例存活，不复位就是用例间互相污染。 */
export function resetMatterWorkspace(): void {
  useMatterWorkspace.setState(initialState())
}
