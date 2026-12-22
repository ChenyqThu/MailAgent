// 一次搜索的会话状态：输入、当前类型、AI 回答。⌘K 面板和 /search 标签页各有一份，互不影响。
//
// 放在组件外：标签页切走再切回、面板关掉再打开，输入和 AI 回答都还在；标签页里的 AI 回答
// 离开页面后继续跑，只有改输入、停止或开始新一次才中断。

import { create, type StoreApi, type UseBoundStore } from 'zustand'

import type { SearchAgentPhase, SearchHit } from '@shared/api/types'
import type { SearchKind } from '@shared/api/types/search'

import { useSearchHistory } from './search-history'

export type SearchView = 'all' | SearchKind | 'similar' | 'ai'

export type SearchAi =
  | { status: 'idle' }
  | { status: 'running'; phase: SearchAgentPhase; detail: string | null }
  | { status: 'done'; summary: string | null; hits: SearchHit[] }
  | { status: 'error'; code: string }

/** 以 `/` 开头是命令。中文输入法会把这个键打成「／」或「、」，三种写法等价。 */
export function isCommandQuery(query: string): boolean {
  return /^[/／、]/.test(query)
}

export interface SearchSessionState {
  query: string
  /** 最近一次不是命令的搜索词。命令模式下「对上次搜索的结果做什么」用它。 */
  lastSearch: string
  view: SearchView
  ai: SearchAi
  setQuery(query: string): void
  setView(view: SearchView): void
  /** 打开面板时调用：保留输入，其余回到初始状态。 */
  reopen(): void
  /** 执行完命令后调用：下次打开不再带出这次的输入，免得 ⌘K 加回车把同一个动作再做一遍。 */
  dropQuery(): void
  startAi(): AbortSignal
  updateAi(signal: AbortSignal, ai: SearchAi): void
  /** 用户点「停止」：中断并收起 AI 回答。 */
  stopAi(): void
  /** 只中断，不动界面状态。 */
  abortAi(): void
}

export type SearchSession = UseBoundStore<StoreApi<SearchSessionState>>

function createSearchSession(): SearchSession {
  let run: AbortController | null = null
  let dropped = false
  const abort = (): void => {
    run?.abort()
    run = null
  }
  return create<SearchSessionState>((set) => ({
    query: '',
    lastSearch: '',
    view: 'all',
    ai: { status: 'idle' },
    setQuery(query) {
      abort()
      dropped = false
      set((s) => ({
        query,
        lastSearch: isCommandQuery(query) || query.trim() === '' ? s.lastSearch : query.trim(),
        view: s.view === 'ai' || s.view === 'similar' ? 'all' : s.view,
        ai: { status: 'idle' }
      }))
    },
    setView: (view) => set({ view }),
    reopen() {
      abort()
      set({ view: 'all', ai: { status: 'idle' }, ...(dropped ? { query: '' } : {}) })
      dropped = false
    },
    dropQuery() {
      dropped = true
    },
    startAi() {
      abort()
      run = new AbortController()
      set({ view: 'ai', ai: { status: 'running', phase: 'searching', detail: null } })
      return run.signal
    },
    updateAi(signal, ai) {
      if (!signal.aborted) set({ ai })
    },
    stopAi() {
      abort()
      set({ view: 'all', ai: { status: 'idle' } })
    },
    abortAi: abort
  }))
}

/** ⌘K 面板。 */
export const usePaletteSearch = createSearchSession()
/** /search 标签页。 */
export const useTabSearch = createSearchSession()

/** 记进「最近搜索」。打开了结果、问了 AI、固定到标签页才算用过，打字途中的停顿不算。 */
export function rememberSearch(session: SearchSession): void {
  const { query } = session.getState()
  if (!isCommandQuery(query)) useSearchHistory.getState().pushHistory(query)
}

/** 把面板里的搜索搬到标签页。 */
export function pinPaletteSearch(): void {
  rememberSearch(usePaletteSearch)
  const { query, lastSearch, view, ai } = usePaletteSearch.getState()
  useTabSearch.getState().abortAi()
  useTabSearch.setState(
    // 还没答完的 AI 回答随面板关闭而中断，不搬。
    ai.status === 'running'
      ? { query, lastSearch, view: 'all', ai: { status: 'idle' } }
      : { query, lastSearch, view, ai }
  )
}
