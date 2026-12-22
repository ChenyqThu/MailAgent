// 事项清单的取数与查询结果：工作台和侧栏速览共用，两处同一组筛选得到同一份结果。
//
// 行的来源有两份：当前范围已加载的行，以及搜索词非空时服务端检索的命中。合并后再走
// `applyMatterListQuery` 的筛选与排序。

import { useEffect, useMemo } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import type { InfiniteData } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type {
  Matter,
  MatterAttentionSignal,
  MatterInbox,
  MatterListResponse,
  MatterTagDefinition,
  MatterUpdate
} from '@shared/api/types/matter'
import { useDebouncedValue } from '@shared/hooks/useDebouncedValue'
import { useNowTick } from '@shared/hooks/useNowTick'
import { describeError } from '@shared/lib/describeError'
import type { MatterAttentionIndex } from '@shared/lib/matterDerive'
import { qk } from '@shared/lib/queryKeys'

import {
  matterLiveListOptions,
  matterScopeListOptions,
  useGlobalAttention,
  useMattersApi,
  usePendingMatterUpdates
} from './hooks'
import {
  activeMatterFilterCount,
  applyMatterListQuery,
  matterInScope,
  matterScopeParams
} from './matterListQuery'
import type { MatterQueryContext } from './matterListQuery'
import { listMatterTagsSafely, MATTER_TAGS_QUERY_KEY } from './matterTags'
import { registerMatterIdentity } from './matterTabIdentity'
import { useMatterWorkspace } from './matterWorkspaceStore'

const SEARCH_DEBOUNCE_MS = 250
const NO_MATTERS: readonly Matter[] = []
const NO_TAGS: readonly MatterTagDefinition[] = []

/** 清单没有覆盖全部事项时的说明。`loaded` = 还有没加载的行；`matches` = 服务端命中超过一页。 */
export interface MatterListPartial {
  kind: 'loaded' | 'matches'
  count: number
  onLoadMore?: () => void
  loadingMore?: boolean
  /** 下一页没读出来（自动加载或手动「加载更多」）：计数只覆盖已加载的，说清原因，给「重新加载」。 */
  failedReason?: string
}

export interface MatterFailedFilter {
  kind: 'attention' | 'proposals'
  onRetry(): void
}

export interface MatterListRows {
  now: number
  /** 收集箱和它没做完的任务数；还没用过、或清单还没读出来时为 null。 */
  inbox: MatterInbox | null
  /** 活跃事项，与当前范围无关。 */
  liveMatters: readonly Matter[]
  livePending: boolean
  liveLoaded: boolean
  liveFailed: boolean
  /** 一个活跃事项都没有时，是不是都归档了；还没查到为 null，查已归档失败为 'unknown'。 */
  onlyArchived: boolean | 'unknown' | null
  retryArchived: () => void
  retryLive: () => void
  /** 当前范围已加载的行（不含搜索命中）。 */
  scopeRows: readonly Matter[]
  scopePending: boolean
  scopeLoaded: boolean
  /** 筛选、搜索、排序之后的最终可见有序集。 */
  visible: Matter[]
  /** 服务端检索还没给出当前搜索词的结果。 */
  searchPending: boolean
  /** 一行都没有时该出骨架而不是空态。 */
  loading: boolean
  onRetry: (() => void) | undefined
  onRetrySearch: (() => void) | undefined
  /** 正在用的快捷筛选靠的数据没读出来：这时筛不出东西，不能说成「没有」。 */
  failedFilter: MatterFailedFilter | null
  partial: MatterListPartial | null
  scopeTotal: number | null
  queryContext: MatterQueryContext
  attentionIndex: MatterAttentionIndex
  updateIndex: ReadonlyMap<string, readonly MatterUpdate[]>
  tags: readonly MatterTagDefinition[]
}

/** 翻页期间有事项被更新时，同一行可能出现在相邻两页里。 */
function flattenPages(data: InfiniteData<MatterListResponse> | undefined): readonly Matter[] {
  if (!data) return NO_MATTERS
  const byId = new Map<string, Matter>()
  for (const page of data.pages) {
    for (const matter of page.items) {
      if (!byId.has(matter.public_id)) byId.set(matter.public_id, matter)
    }
  }
  return [...byId.values()]
}

export function useMatterListRows({
  enabled,
  agentEnabled
}: {
  enabled: boolean
  agentEnabled: boolean
}): MatterListRows {
  const { t } = useTranslation()
  const api = useMattersApi()
  const query = useMatterWorkspace((state) => state.query)
  const search = useMatterWorkspace((state) => state.search)
  // 筛选、分组、排序和上下条导航用同一个「此刻」，跨过午夜时一起换档。
  const now = useNowTick(60_000)

  const live = useInfiniteQuery({ ...matterLiveListOptions(api), enabled })
  // 已归档 / 回收站的行服务端默认不返回，要按范围单独取。
  const serverScope = query.scope === 'archived' || query.scope === 'trash' ? query.scope : null
  const scoped = useInfiniteQuery({
    ...matterScopeListOptions(api, serverScope ?? 'archived'),
    enabled: enabled && serverScope !== null
  })
  const list = serverScope !== null ? scoped : live

  // 筛选在客户端算，只覆盖已加载的页。这时把剩下的页自动取完，第 100 条之后的
  // 事项也筛得出来；没有筛选的清单仍按需「加载更多」。出错就停，留给手动重试。
  const filtering = activeMatterFilterCount(query) > 0
  const needAllLive = serverScope === null && (filtering || query.scope !== 'all')
  const needAllScoped = serverScope !== null && filtering
  useEffect(() => {
    for (const [target, needed] of [
      [live, needAllLive],
      [scoped, needAllScoped]
    ] as const) {
      if (
        enabled &&
        needed &&
        target.hasNextPage &&
        !target.isFetching &&
        !target.isFetchNextPageError
      ) {
        void target.fetchNextPage()
      }
    }
  }, [enabled, live, needAllLive, needAllScoped, scoped])
  const liveMatters = useMemo(() => flattenPages(live.data), [live.data])
  const inbox = live.data?.pages[0]?.inbox ?? null
  const noLiveMatters = live.data !== undefined && liveMatters.length === 0
  const archived = useInfiniteQuery({
    ...matterScopeListOptions(api, 'archived'),
    enabled: enabled && noLiveMatters
  })
  const scopeRows = useMemo(() => flattenPages(list.data), [list.data])

  const term = search.trim()
  const debouncedTerm = useDebouncedValue(term, SEARCH_DEBOUNCE_MS)
  const searching = term !== ''
  const searchQuery = useQuery({
    queryKey: qk.matters.search(serverScope ?? 'live', debouncedTerm),
    queryFn: () => api.list({ ...matterScopeParams(query.scope), q: debouncedTerm, limit: 100 }),
    enabled: enabled && searching && debouncedTerm !== '',
    staleTime: 60_000
  })
  // 还在输入时手上的是上一个词的结果，不能并进来。
  const searchSettled = searching && debouncedTerm === term
  const hits = searchSettled ? searchQuery.data : undefined
  const searchPending = searching && (!searchSettled || searchQuery.isPending)
  const searchFailed = searchSettled && searchQuery.isError && hits === undefined

  const rows = useMemo((): readonly Matter[] => {
    if (!hits) return scopeRows
    const loaded = new Set(scopeRows.map((matter) => matter.public_id))
    return [...scopeRows, ...hits.items.filter((matter) => !loaded.has(matter.public_id))]
  }, [hits, scopeRows])

  // 标签 store 用数值 id、事项域用 public_id：行一到手就登记两者的对应关系。
  useEffect(() => {
    for (const matter of liveMatters) registerMatterIdentity(matter.id, matter.public_id)
    for (const matter of rows) registerMatterIdentity(matter.id, matter.public_id)
    if (inbox) registerMatterIdentity(inbox.matter.id, inbox.matter.public_id)
  }, [inbox, liveMatters, rows])

  const attentionQuery = useGlobalAttention(enabled)
  const attentionItems = useMemo(
    () => attentionQuery.data?.items ?? [],
    [attentionQuery.data?.items]
  )
  const attentionIndex = useMemo(() => {
    const index = new Map<string, MatterAttentionSignal[]>()
    for (const signal of attentionItems) {
      const matterId = signal.matter?.public_id
      if (!matterId) continue
      index.set(matterId, [...(index.get(matterId) ?? []), signal])
    }
    return index
  }, [attentionItems])
  // 待审提案：一个请求覆盖全部活跃事项（服务端聚合端点 `GET /matters/updates`）。
  const pendingUpdates = usePendingMatterUpdates(enabled && agentEnabled)
  const updateIndex = useMemo(
    () =>
      new Map<string, readonly MatterUpdate[]>(
        (pendingUpdates.data?.items ?? []).map(
          (entry) => [entry.matter_public_id, entry.updates] as const
        )
      ),
    [pendingUpdates.data]
  )
  // 标签定义喂筛选菜单的「标签」面板和组头配色。缓存全局共享（MatterDetail 用同一个 key），
  // 写侧直接 invalidate，所以缓存时间放长。
  const tagsQuery = useQuery({
    queryKey: MATTER_TAGS_QUERY_KEY,
    queryFn: () => listMatterTagsSafely(api),
    enabled,
    staleTime: 5 * 60_000,
    gcTime: 15 * 60_000
  })

  const queryContext = useMemo(
    (): MatterQueryContext => ({
      attention: attentionIndex,
      updates: updateIndex,
      now,
      searchHits: hits && new Set(hits.items.map((matter) => matter.public_id))
    }),
    [attentionIndex, hits, now, updateIndex]
  )
  const visible = useMemo(
    () => applyMatterListQuery(rows, query, search, queryContext),
    [query, queryContext, rows, search]
  )

  // V3-07（缩减版，owner 拍板）—— 头部只显示「命中数 / 范围总数」。archived/trash 的总数 =
  // 服务端 meta.total；🔴 只认第一页的：后续页的 total 带着游标条件，数的是剩余行。
  // all/open/done 只能在已加载的活跃行上数，还有没加载的行时宁可不显示（null）也不显示一个
  // 错的数（owner 原话：错的数字比没有数字更糟）。
  const scopeTotal = useMemo((): number | null => {
    if (!list.data) return null
    if (serverScope !== null) return list.data.pages[0]?.total ?? null
    if (list.hasNextPage) return null
    return scopeRows.filter((matter) => matterInScope(matter, query.scope)).length
  }, [list.data, list.hasNextPage, query.scope, scopeRows, serverScope])

  // 下一页的失败就地说明（failedReason），不另弹提示。
  const loadMore = (target: typeof list): void => {
    void target.fetchNextPage()
  }
  const failedReason = (target: typeof list): string | undefined =>
    target.isFetchNextPageError ? describeError(target.error, t).message : undefined

  let partial: MatterListPartial | null = null
  if (hits?.next_cursor) {
    partial = { kind: 'matches', count: hits.items.length }
  } else if (list.hasNextPage && (!searching || visible.length === 0)) {
    partial = {
      kind: 'loaded',
      count: scopeRows.length,
      onLoadMore: () => loadMore(list),
      loadingMore: list.isFetchingNextPage,
      failedReason: failedReason(list)
    }
  }

  const usesAttention = query.quick.includes('attn')
  const usesProposals = query.quick.includes('proposal')
  const failedFilter: MatterFailedFilter | null =
    usesAttention && attentionQuery.isError && !attentionQuery.data
      ? { kind: 'attention', onRetry: () => void attentionQuery.refetch() }
      : usesProposals && pendingUpdates.isError && !pendingUpdates.data
        ? { kind: 'proposals', onRetry: () => void pendingUpdates.refetch() }
        : null
  const filterPending =
    (usesAttention && attentionQuery.isLoading) || (usesProposals && pendingUpdates.isLoading)

  const { refetch: refetchLive } = live
  return {
    now,
    inbox,
    liveMatters,
    livePending: live.isPending,
    liveLoaded: live.data !== undefined,
    // 请求失败且手上一行都没有：出「加载失败 + 重试」，不出「没有事项 / 一切正常」。有旧数据时
    // （后台刷新失败）照常显示旧行。
    liveFailed: live.isError && liveMatters.length === 0,
    onlyArchived: !noLiveMatters
      ? false
      : archived.isError && !archived.data
        ? 'unknown'
        : archived.isPending
          ? null
          : (archived.data?.pages[0]?.items.length ?? 0) > 0,
    retryArchived: () => void archived.refetch(),
    retryLive: () => void refetchLive(),
    scopeRows,
    scopePending: list.isPending,
    scopeLoaded: list.data !== undefined,
    visible,
    searchPending,
    loading: list.isPending || searchPending || filterPending,
    onRetry: list.isError && scopeRows.length === 0 ? () => void list.refetch() : undefined,
    onRetrySearch: searchFailed ? () => void searchQuery.refetch() : undefined,
    failedFilter,
    partial,
    scopeTotal,
    queryContext,
    attentionIndex,
    updateIndex,
    tags: tagsQuery.data?.items ?? NO_TAGS
  }
}
