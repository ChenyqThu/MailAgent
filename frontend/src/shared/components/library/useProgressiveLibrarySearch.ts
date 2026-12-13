// 渐进式资料库搜索（Stage 1 毫秒级 FTS → Stage 2 可取消后台 hybrid 语义增强）。
//
// Stage 1 先发 `mode='fts'`：后端零 ONNX 推理立即返结果，并透过 `semantic.available` 告知
// 本地语义权重是否在盘；仅当 `semantic.available === true` 且 Stage 1 已落在当前 query 时，
// 再后台并发 `mode='hybrid'`。输入变化时 TanStack Query 自动取消 in-flight AbortSignal。
// 🔴 Stage 2 禁止用 keepPreviousData，避免上一词的 hybrid 结果覆盖当前词的新 FTS 结果。
//
// Stage 2 的结果只**追加**：已经显示的关键词结果保持原来的顺序，用户正要点的那一行不会跳走。

import { useMemo } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'

import type { LibraryApi } from '@shared/api/library'
import type { LibrarySearchResponse } from '@shared/api/types/library'

export interface ProgressiveLibrarySearchOptions {
  api: Pick<LibraryApi, 'search'>
  query: string
  limit: number
  /** 连邮件附件一起找（资料库页的搜索框）。 */
  includeAttachments?: boolean
  enabled?: boolean
  staleTime?: number
  queryKeyPrefix?: readonly unknown[]
}

export interface ProgressiveLibrarySearchResult {
  data: LibrarySearchResponse | undefined
  isPending: boolean
  isFetching: boolean
  isEnhancing: boolean
  isPlaceholderData: boolean
  isError: boolean
  error: unknown
  dataUpdatedAt: number
  refetch: () => Promise<unknown>
}

function appendSemanticHits(
  keyword: LibrarySearchResponse,
  hybrid: LibrarySearchResponse
): LibrarySearchResponse {
  const laneOf = new Map(hybrid.hits.map((hit) => [hit.path, hit.lane]))
  const shown = new Set(keyword.hits.map((hit) => hit.path))
  return {
    ...hybrid,
    hits: [
      ...keyword.hits.map((hit) => {
        const lane = laneOf.get(hit.path) ?? 'fts'
        return { ...hit, lane: lane === 'fts' ? hit.lane : ('both' as const) }
      }),
      ...hybrid.hits.filter((hit) => !shown.has(hit.path))
    ]
  }
}

export function useProgressiveLibrarySearch({
  api,
  query,
  limit,
  includeAttachments = false,
  enabled = true,
  staleTime = 10_000,
  queryKeyPrefix = ['library', 'search']
}: ProgressiveLibrarySearchOptions): ProgressiveLibrarySearchResult {
  const trimmed = query.trim()
  const active = enabled && trimmed !== ''
  const scope = includeAttachments ? ['with-attachments'] : []
  // ⌘K、@ 提及等不搜附件的调用方照旧只传四个参数。
  const search = (mode: 'fts' | 'hybrid', signal: AbortSignal): Promise<LibrarySearchResponse> =>
    includeAttachments
      ? api.search(trimmed, limit, mode, signal, { includeAttachments })
      : api.search(trimmed, limit, mode, signal)

  const stage1 = useQuery<LibrarySearchResponse>({
    queryKey: active
      ? [...queryKeyPrefix, trimmed, limit, 'fts', ...scope]
      : [...queryKeyPrefix, 'none', 'fts'],
    queryFn: ({ signal }) => search('fts', signal),
    enabled: active,
    placeholderData: keepPreviousData,
    staleTime
  })

  const stage2Enabled =
    active && !stage1.isPlaceholderData && stage1.data?.semantic?.available === true

  const stage2 = useQuery<LibrarySearchResponse>({
    queryKey: stage2Enabled
      ? [...queryKeyPrefix, trimmed, limit, 'hybrid', ...scope]
      : [...queryKeyPrefix, 'none', 'hybrid'],
    queryFn: ({ signal }) => search('hybrid', signal),
    enabled: stage2Enabled,
    staleTime
  })

  const hasStage2 = stage2Enabled && stage2.data !== undefined
  const data = useMemo(
    () =>
      hasStage2 && stage1.data !== undefined && stage2.data !== undefined
        ? appendSemanticHits(stage1.data, stage2.data)
        : stage1.data,
    [hasStage2, stage1.data, stage2.data]
  )

  return {
    data,
    isPending: stage1.isPending,
    isFetching: stage1.isFetching,
    isEnhancing: stage2Enabled && stage2.isFetching && stage2.data === undefined,
    isPlaceholderData: stage1.isPlaceholderData && !hasStage2,
    isError: stage1.isError,
    error: stage1.error,
    dataUpdatedAt: stage1.dataUpdatedAt,
    refetch: stage1.refetch
  }
}
