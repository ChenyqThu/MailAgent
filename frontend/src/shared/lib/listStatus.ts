// 列表查询的三种状态，供只收 props 的列表组件用。手里有旧数据时一律算 ready：后台重拉失败不该
// 把已经看得到的列表换成错误页。

import type { UseQueryResult } from '@tanstack/react-query'

export type ListStatus = 'pending' | 'error' | 'ready'

export function listStatusOf(
  query: Pick<UseQueryResult<unknown>, 'data' | 'isError'>
): ListStatus {
  if (query.data !== undefined) return 'ready'
  return query.isError ? 'error' : 'pending'
}
