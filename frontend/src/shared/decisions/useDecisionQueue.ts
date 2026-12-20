// 决策队列的查询（契约 3.8）：GET /api/decisions，结果经 toDecisionCard 转成牌面，只留 waiting 桶。
// 查询键先在这里定义，1B 迁入 lib/queryKeys.ts 的 qk.decisions.list(params)。
// SSE 和 IPC 的失效接线在 1B；这里只有轮询和窗口获得焦点时重新请求（读模型契约第 9 节）。

import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { request } from '@shared/api/http_client'
import { resolveApiBaseUrl } from '@shared/lib/apiBaseUrl'

import { toDecisionCard } from './toDecisionCard'
import type { DecisionListData, DecisionQueryParams, DecisionQueueResult } from './types'

/** 每 90 秒重新请求一次：审批会随时长和 Gateway 重启变得不可批，没有事件通知 */
const REFETCH_INTERVAL_MS = 90_000
const STALE_TIME_MS = 4_000

export function decisionListKey(
  params: DecisionQueryParams
): readonly ['decisions', 'list', DecisionQueryParams] {
  return ['decisions', 'list', params] as const
}

export function fetchDecisions(params: DecisionQueryParams): Promise<DecisionListData> {
  return request<DecisionListData>(resolveApiBaseUrl(), 'GET', '/decisions', {
    query: {
      kind: params.kind && params.kind.length > 0 ? params.kind.join(',') : undefined,
      bucket: params.bucket,
      matter: params.matter,
      limit: params.limit
    }
  })
}

/** ISO 转成「月/日 时:分」（按界面语言）；认不出的返回空串，调用方按缺席处理 */
function formatDateTime(iso: string, locale: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString(locale, {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

export function useDecisionQueue(params: DecisionQueryParams = {}): DecisionQueueResult {
  const { t, i18n } = useTranslation()
  const locale = i18n.language
  const query = useQuery({
    queryKey: decisionListKey(params),
    queryFn: () => fetchDecisions(params),
    refetchInterval: REFETCH_INTERVAL_MS,
    refetchOnWindowFocus: 'always',
    staleTime: STALE_TIME_MS
  })
  const data = query.data
  const cards = useMemo(
    () =>
      (data?.items ?? [])
        .filter((dto) => dto.bucket === 'waiting')
        .map((dto) =>
          toDecisionCard(dto, t, { formatDateTime: (iso) => formatDateTime(iso, locale) })
        ),
    [data, t, locale]
  )
  // 功能开关关闭（disabled）不是读取失败，不算不全（读模型契约第 10 节）
  const partial = (data?.sources ?? []).some((s) => s.status === 'failed' || s.truncated)
  const { refetch } = query
  return {
    cards,
    data,
    isLoading: query.isLoading,
    isError: query.isError,
    partial,
    refetch: () => void refetch()
  }
}
