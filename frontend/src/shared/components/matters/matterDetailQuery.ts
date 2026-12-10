import type { MatterDetailResponse, MattersApi } from '@shared/api/types/matter'
import { qk } from '@shared/lib/queryKeys'

/** 单个事项详情的 options 单源：详情页、日历里的事项投影、「打开不在清单里的事项」共用同一份
 *  缓存。include 列表必须一致，否则先到的那份会让后来者少字段。 */
export function matterDetailQueryOptions(
  api: MattersApi,
  publicId: string
): {
  queryKey: ReturnType<typeof qk.matters.detail>
  queryFn: () => Promise<MatterDetailResponse>
  staleTime: number
  gcTime: number
} {
  return {
    queryKey: qk.matters.detail(publicId),
    queryFn: () => api.get(publicId, ['items', 'progress', 'timeline']),
    staleTime: 5 * 60_000,
    gcTime: 15 * 60_000
  }
}
