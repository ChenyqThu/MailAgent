// 统一搜索的取数：主搜索、时间线分页、意思相近。约定见 docs/plans/search-optimization/contract.md。

import { useCallback, useMemo } from 'react'
import {
  keepPreviousData,
  useQueries,
  useQuery,
  useQueryClient,
  type UseQueryResult
} from '@tanstack/react-query'

import { getSearchApi, type SearchParams } from '@shared/api/search'
import type {
  SearchItem,
  SearchKind,
  SearchResponse,
  SearchSimilarResponse
} from '@shared/api/types/search'
import { useContactsEnabled } from '@shared/components/contacts/hooks'
import { useMattersEnabled } from '@shared/components/matters/hooks'
import { useTeamsEnabled } from '@shared/components/teams/hooks'
import { caps } from '@shared/lib/caps'
import { qk } from '@shared/lib/queryKeys'

export const PAGE_SIZE = 100
const STALE_MS = 30_000

/** 主搜索的返回，带上它对应的参数：换查询时先显示旧结果，旧结果的分页要按旧参数取。 */
export type SearchHead = SearchResponse & { params: SearchParams }

export type SimilarParams = Pick<SearchParams, 'q' | 'kinds' | 'tz'>

/** 已启用的类型。没有资料库的平台（网页版、Windows）没有文件类型。 */
export function useSearchKinds(): SearchKind[] {
  const teams = useTeamsEnabled()
  const matters = useMattersEnabled()
  const { enabled: contacts } = useContactsEnabled()
  return useMemo(() => {
    const on: Record<SearchKind, boolean> = {
      mail: true,
      teams,
      matter: matters,
      file: caps.libraryDomain,
      person: contacts
    }
    return (Object.keys(on) as SearchKind[]).filter((kind) => on[kind])
  }, [teams, matters, contacts])
}

/** `params` 为 null 时没有在搜索。清空输入后再搜，不会把清空前的结果当成旧结果显示。 */
export function useSearchHead(params: SearchParams | null): UseQueryResult<SearchHead | null> {
  return useQuery({
    queryKey: qk.search.main(params),
    queryFn: async ({ signal }): Promise<SearchHead | null> =>
      params && {
        ...(await getSearchApi().search(params, { offset: 0, limit: PAGE_SIZE }, signal)),
        params
      },
    staleTime: STALE_MS,
    placeholderData: keepPreviousData
  })
}

export interface SearchPages {
  /** 第 index 行；还没加载到时是 undefined。 */
  itemAt(index: number): SearchItem | undefined
  /** 这一行所在的页没加载出来。 */
  failedAt(index: number): boolean
  retry(): void
}

/** 时间线的其他页。快照号变了说明后端重新检索过，新的一页顶替主结果，旧快照的页全部作废。 */
export function useSearchPages(
  head: SearchHead | null,
  pages: readonly number[],
  enabled: boolean
): SearchPages {
  const client = useQueryClient()
  const headPage = head ? head.offset / PAGE_SIZE : 0
  const wanted = useMemo(
    () => (head ? pages.filter((page) => page !== headPage) : []),
    [head, headPage, pages]
  )
  const results = useQueries({
    queries: wanted.map((page) => {
      const { params, snapshot } = head as SearchHead
      return {
        queryKey: qk.search.page(params, snapshot, page),
        queryFn: async ({ signal }: { signal: AbortSignal }): Promise<SearchResponse> => {
          const offset = page * PAGE_SIZE
          const next = await getSearchApi().search(
            params,
            { offset, limit: PAGE_SIZE, snapshot },
            signal
          )
          if (next.snapshot !== snapshot) {
            client.setQueryData<SearchHead | null>(qk.search.main(params), (current) =>
              current?.snapshot === snapshot ? { ...next, params } : current
            )
          }
          return next
        },
        staleTime: Infinity,
        enabled
      }
    })
  })

  const itemAt = useCallback(
    (index: number): SearchItem | undefined => {
      if (!head) return undefined
      const page = Math.floor(index / PAGE_SIZE)
      if (page === headPage) return head.items[index % PAGE_SIZE]
      const data = results[wanted.indexOf(page)]?.data
      return data?.snapshot === head.snapshot ? data.items[index % PAGE_SIZE] : undefined
    },
    [head, headPage, results, wanted]
  )
  return {
    itemAt,
    failedAt: (index) => results[wanted.indexOf(Math.floor(index / PAGE_SIZE))]?.isError === true,
    retry: () => {
      for (const result of results) if (result.isError) void result.refetch()
    }
  }
}

/** 意思相近。独立的一次请求，晚到，不影响主列表。 */
export function useSimilarSearch(
  params: SimilarParams | null
): UseQueryResult<SearchSimilarResponse | null> {
  return useQuery({
    queryKey: qk.search.similar(params),
    queryFn: async ({ signal }): Promise<SearchSimilarResponse | null> =>
      params && (await getSearchApi().similar(params, signal)),
    staleTime: STALE_MS,
    meta: { optional: '只是补充，没取到时不显示这一节' }
  })
}
