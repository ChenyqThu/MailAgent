// 统一搜索的两个只读接口。Electron 和网页版都走 HTTP，写法同 api/teams.ts。

import { resolveApiBaseUrl } from '@shared/lib/apiBaseUrl'

import { request } from './http_client'
import type { SearchKind, SearchResponse, SearchSimilarResponse } from './types/search'

export interface SearchParams {
  q: string
  /** 已启用的类型，未启用的后端不查。 */
  kinds: readonly SearchKind[]
  kind: 'all' | SearchKind
  includeWeak: boolean
  tz: string
}

export interface SearchApi {
  search(
    params: SearchParams,
    page: { offset: number; limit: number; snapshot?: string },
    signal?: AbortSignal
  ): Promise<SearchResponse>
  similar(
    params: Pick<SearchParams, 'q' | 'kinds' | 'tz'>,
    signal?: AbortSignal
  ): Promise<SearchSimilarResponse>
}

function createSearchApi(baseUrl: string): SearchApi {
  return {
    search({ q, kinds, kind, includeWeak, tz }, { offset, limit, snapshot }, signal) {
      return request<SearchResponse>(baseUrl, 'GET', '/search', {
        query: {
          q,
          kinds: kinds.join(','),
          kind,
          include_weak: includeWeak,
          offset,
          limit,
          tz,
          snapshot
        },
        signal
      })
    },
    similar({ q, kinds, tz }, signal) {
      return request<SearchSimilarResponse>(baseUrl, 'GET', '/search/similar', {
        query: { q, kinds: kinds.join(','), tz },
        signal
      })
    }
  }
}

let instance: { baseUrl: string; api: SearchApi } | null = null

export function getSearchApi(): SearchApi {
  const baseUrl = resolveApiBaseUrl()
  if (instance?.baseUrl !== baseUrl) instance = { baseUrl, api: createSearchApi(baseUrl) }
  return instance.api
}
