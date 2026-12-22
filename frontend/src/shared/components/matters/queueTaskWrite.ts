// 往一件事项里写任务，手上不一定有它的详情：任务页一次列出所有事项的任务，只读过打开过的那几件。

import type { QueryClient } from '@tanstack/react-query'

import type {
  MatterDetailResponse,
  MatterMutationResult,
  MattersApi
} from '@shared/api/types/matter'
import { qk } from '@shared/lib/queryKeys'

import { matterDetailQueryOptions } from './matterDetailQuery'
import { queueMatterWrite } from './matterMutation'

/** 界面上有这件事项时用看到的版本，没有就先读一次，再排队写入。 */
export function queueTaskWrite<T extends MatterMutationResult>(
  client: QueryClient,
  api: MattersApi,
  matterId: string,
  write: (expectedVersion: number) => Promise<T>
): Promise<T> {
  const query = client
    .getQueryCache()
    .find<MatterDetailResponse>({ queryKey: qk.matters.detail(matterId), exact: true })
  const seen = query?.state.data?.matter.version
  // 没人在看的详情，失效以后不会自己重拉，手里的版本可能早就旧了。
  if (seen !== undefined && (query?.isActive() || !query?.state.isInvalidated)) {
    return queueMatterWrite(client, matterId, seen, write)
  }
  return client
    .fetchQuery(matterDetailQueryOptions(api, matterId))
    .then(({ matter }) => queueMatterWrite(client, matterId, matter.version, write))
}
