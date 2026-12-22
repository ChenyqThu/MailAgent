import { useQuery, type UseQueryResult } from '@tanstack/react-query'

import { listMatterTasks, type MatterTaskList } from '@shared/api/matters'
import { resolveApiBaseUrl } from '@shared/lib/apiBaseUrl'
import { qk } from '@shared/lib/queryKeys'

/** 全部进行中事项的任务。写入（refreshMatter）和事件都会让它失效，所以可以放久。 */
export function useMatterTasks(): UseQueryResult<MatterTaskList> {
  return useQuery({
    queryKey: qk.matters.tasks(),
    queryFn: () => listMatterTasks(resolveApiBaseUrl()),
    staleTime: 5 * 60_000,
    gcTime: 15 * 60_000
  })
}
