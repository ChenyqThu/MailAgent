// 「新标签页」搜索页的会话内状态（task 08-27-l4-tab-workspace P2 补批 Lane S 续改 1）。
//
// query 与 AI 深度搜索的结果态原先是 SearchTabPage 的组件本地 useState —— 单挂载切换
// 下切走（点结果开对象标签）再切回是 remount，输入与 AI 结果全丢。提升到模块级 store
// 之后：FTS 结果视图由 query + react-query 缓存（qk.palette.*，与 ⌘K 共享）自然回放，
// AI 结果态直接存活；agentic run 也因此可以**离场续跑**（切走不 abort，回来看结果）。
//
// query / activeTab 是会话内状态（不持久化）；分类标签顺序（tabOrder）通过 localStorage
// 持久化在 `mailagent.search.tabOrder.v1` 下，并在读取与写入时自动清洗未知或缺失的分类。

import { create } from 'zustand'

import type { SearchAgentPhase, SearchHit } from '@shared/api/types'

export type SearchCategoryId = 'email' | 'teams' | 'library' | 'matters' | 'contacts'

export const DEFAULT_SEARCH_TAB_ORDER: readonly SearchCategoryId[] = [
  'email',
  'teams',
  'library',
  'matters',
  'contacts'
]

export const SEARCH_TAB_ORDER_STORAGE_KEY = 'mailagent.search.tabOrder.v1'

export function isSearchCategoryId(value: unknown): value is SearchCategoryId {
  return (
    typeof value === 'string' &&
    (DEFAULT_SEARCH_TAB_ORDER as readonly string[]).includes(value)
  )
}

/** Reconcile a persisted or user-reordered tab list so it always contains every
 *  canonical SearchCategoryId exactly once, preserving valid order first and
 *  appending any missing IDs in default order. */
export function reconcileSearchTabOrder(raw: unknown): SearchCategoryId[] {
  if (!Array.isArray(raw)) return [...DEFAULT_SEARCH_TAB_ORDER]
  const seen = new Set<SearchCategoryId>()
  const out: SearchCategoryId[] = []
  for (const item of raw) {
    if (isSearchCategoryId(item) && !seen.has(item)) {
      seen.add(item)
      out.push(item)
    }
  }
  for (const id of DEFAULT_SEARCH_TAB_ORDER) {
    if (!seen.has(id)) {
      seen.add(id)
      out.push(id)
    }
  }
  return out
}

function readPersistedTabOrder(): SearchCategoryId[] {
  try {
    const storage =
      typeof globalThis !== 'undefined' && 'localStorage' in globalThis
        ? globalThis.localStorage
        : undefined
    if (!storage) return [...DEFAULT_SEARCH_TAB_ORDER]
    const raw = storage.getItem(SEARCH_TAB_ORDER_STORAGE_KEY)
    if (!raw) return [...DEFAULT_SEARCH_TAB_ORDER]
    return reconcileSearchTabOrder(JSON.parse(raw) as unknown)
  } catch {
    return [...DEFAULT_SEARCH_TAB_ORDER]
  }
}

function writePersistedTabOrder(order: readonly SearchCategoryId[]): void {
  try {
    const storage =
      typeof globalThis !== 'undefined' && 'localStorage' in globalThis
        ? globalThis.localStorage
        : undefined
    if (!storage) return
    storage.setItem(SEARCH_TAB_ORDER_STORAGE_KEY, JSON.stringify(order))
  } catch {
    /* ignore storage errors */
  }
}

/** AI 态的静止形状。`setQuery` / `beginAiRun` 都从它重置 —— palette 的 onChange
 *  同规则（改 query 即清上一轮 agentic 结果，让普通 FTS 干净接管）。 */
const AI_IDLE = {
  aiSearching: false,
  aiHits: [] as SearchHit[],
  aiSummary: null as string | null,
  aiError: null as string | null,
  aiCompleted: false,
  aiPhase: 'searching' as SearchAgentPhase,
  aiPhaseDetail: null as string | null
}

/** 在途 agentic run 的 AbortController —— 模块级而非组件 ref：页面 remount 之后
 *  「新输入要能掐掉旧 run」这条语义仍然成立。 */
let currentRun: AbortController | null = null

function abortCurrentRun(): void {
  currentRun?.abort()
  currentRun = null
}

interface SearchTabPageState {
  readonly query: string
  readonly activeTab: SearchCategoryId
  readonly tabOrder: SearchCategoryId[]
  readonly aiSearching: boolean
  readonly aiHits: SearchHit[]
  readonly aiSummary: string | null
  readonly aiError: string | null
  readonly aiCompleted: boolean
  readonly aiPhase: SearchAgentPhase
  readonly aiPhaseDetail: string | null

  setActiveTab(id: SearchCategoryId): void
  reorderTabs(nextOrder: readonly SearchCategoryId[]): void
  /** 输入 / chip / 历史回放的唯一写入口：写 query + 清 AI 态 + abort 在途 run。 */
  setQuery(next: string): void
  /** 开始一次 agentic run。已在途 → null（并发由这里拦，调用方直接 return）；
   *  否则重置 AI 态并返回新 controller —— 后续状态写入由调用方按 `signal.aborted`
   *  闸（被 setQuery / 新 run 顶掉的旧 run 不许再写）。 */
  beginAiRun(): AbortController | null
  setAiPhase(phase: SearchAgentPhase, detail?: string): void
  /** run 正常收官（含诚实 0 命中 —— aiCompleted 标记空态可渲染）。 */
  resolveAiRun(hits: SearchHit[], summary: string | null): void
  failAiRun(message: string): void
  /** finally 腿：searching 归位 + 释放 controller。 */
  endAiRun(): void
  dismissAiError(): void
}

export const useSearchTabPage = create<SearchTabPageState>((set, get) => ({
  query: '',
  activeTab: 'email',
  tabOrder: readPersistedTabOrder(),
  ...AI_IDLE,

  setActiveTab(id) {
    if (!isSearchCategoryId(id)) return
    set({ activeTab: id })
  },

  reorderTabs(nextOrder) {
    const reconciled = reconcileSearchTabOrder(nextOrder)
    writePersistedTabOrder(reconciled)
    set({ tabOrder: reconciled })
  },

  setQuery(next) {
    abortCurrentRun()
    set({ query: next, ...AI_IDLE })
  },

  beginAiRun() {
    if (get().aiSearching) return null
    abortCurrentRun()
    const ac = new AbortController()
    currentRun = ac
    set({ ...AI_IDLE, aiSearching: true })
    return ac
  },

  setAiPhase(phase, detail) {
    set((prev) => ({
      aiPhase: phase,
      aiPhaseDetail: detail !== undefined ? detail : prev.aiPhase !== phase ? null : prev.aiPhaseDetail
    }))
  },

  resolveAiRun(hits, summary) {
    set({ aiHits: hits, aiSummary: summary, aiCompleted: true })
  },

  failAiRun(message) {
    set({ aiError: message })
  },

  endAiRun() {
    currentRun = null
    set({ aiSearching: false })
  },

  dismissAiError() {
    set({ aiError: null })
  }
}))

/** 测试用复位（模块级 controller + store 一起归零）。生产代码不要调。 */
export function _resetSearchTabForTest(): void {
  abortCurrentRun()
  useSearchTabPage.setState({
    query: '',
    activeTab: 'email',
    tabOrder: [...DEFAULT_SEARCH_TAB_ORDER],
    ...AI_IDLE
  })
}
