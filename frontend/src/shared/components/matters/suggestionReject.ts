// 忽略资料建议。后端没有「取消忽略」，所以走延迟提交：建议先从界面消失，撤销窗口结束才真正
// 写入。单条「不相关」和「全部忽略」是同一个动作，共用这一份。

import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type {
  Matter,
  MatterDetailResponse,
  MatterResourceListItem,
  MattersApi,
  MatterSuggestionBulkResult
} from '@shared/api/types/matter'
import { deferCommit } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { toastInfo } from '@shared/state/toast'

import { useMattersApi } from './hooks'
import { matterResourceTitle } from './matterResource'
import { isMatterStaleError, queueMatterWrite, refreshMatter } from './matterMutation'
import { toastMatterFailure } from './matterWriteErrorText'

/** 还在撤销窗口里的建议，id = `item.link.id`。 */
export const SUGGESTION_HIDE_SCOPE = 'matter-suggestion'

/** 撤销窗口内被忽略的建议不显示。已确认的关联照常显示：窗口内用户可能又把它关联了回来。 */
export function withoutRejectedSuggestions(
  items: MatterResourceListItem[],
  hidden: ReadonlySet<string>
): MatterResourceListItem[] {
  return hidden.size === 0
    ? items
    : items.filter((item) => item.link.confirmed_at !== null || !hidden.has(String(item.link.id)))
}

interface RejectBatch {
  resourceIds: Set<number>
  done: Promise<MatterSuggestionBulkResult>
}

/** 还没发出的批次。 */
const batches = new WeakMap<QueryClient, Map<string, RejectBatch>>()

/**
 * 同一时刻提交的几次忽略合成一个请求。连着点几条「不相关」之后关窗，它们会一起提交；分开发
 * 就得排队等前一个返回，窗口早已关掉，后面几条会丢。
 */
function commitReject(
  client: QueryClient,
  api: MattersApi,
  matter: Matter,
  resourceIds: readonly number[]
): Promise<MatterSuggestionBulkResult> {
  const matterId = matter.public_id
  const byMatter = batches.get(client) ?? new Map<string, RejectBatch>()
  batches.set(client, byMatter)
  const open = byMatter.get(matterId)
  if (open !== undefined) {
    for (const id of resourceIds) open.resourceIds.add(id)
    return open.done
  }

  const ids = new Set(resourceIds)
  const send = (expectedVersion: number): Promise<MatterSuggestionBulkResult> =>
    api.bulkResolveResourceSuggestions(
      matterId,
      { action: 'reject', resourceIds: [...ids] },
      { expectedVersion, reason: 'user_marked_resource_suggestion_irrelevant' }
    )
  const seen = client.getQueryData<MatterDetailResponse>(qk.matters.detail(matterId))?.matter
  const done = queueMatterWrite(client, matterId, seen?.version ?? matter.version, (version) => {
    byMatter.delete(matterId)
    return send(version).catch(async (error: unknown) => {
      // 撤销窗口里事项被别处改过很常见。后端只忽略仍未确认的建议，换成最新版本再发一次不会
      // 覆盖别人的修改。
      if (!isMatterStaleError(error)) throw error
      return send((await api.get(matterId)).matter.version)
    })
  })
  byMatter.set(matterId, { resourceIds: ids, done })
  return done
}

/** 忽略一条或一批建议：立刻从界面消失，8 秒内可撤销，到期才提交。 */
export function useRejectSuggestions(
  matter: Matter
): (items: readonly MatterResourceListItem[]) => void {
  const { t } = useTranslation()
  const api = useMattersApi()
  const client = useQueryClient()
  return useCallback(
    (items) => {
      const matterId = matter.public_id
      const resourceIds = items.map((item) => item.resource.id)
      const single = items.length === 1 ? items[0] : null
      deferCommit({
        title: single
          ? t('matters.resource.rejectedOne')
          : t('matters.resource.bulkRejectDone', { applied: items.length, skipped: 0 }),
        detail: single ? matterResourceTitle(single.resource, t) : undefined,
        hide: { scope: SUGGESTION_HIDE_SCOPE, ids: items.map((item) => item.link.id) },
        commit: async () => {
          const result = await commitReject(client, api, matter, resourceIds)
          // 重拉可能因为还有别的写入在排队而推迟，先从缓存里去掉，免得隐藏解除后又露出来。
          const applied = new Set(result.applied)
          client.setQueryData<MatterResourceListItem[]>(qk.matters.resources(matterId), (current) =>
            current?.filter(
              (item) => item.link.confirmed_at !== null || !applied.has(item.resource.id)
            )
          )
          const confirmed = result.skipped.filter(
            (entry) =>
              entry.reason === 'already_confirmed' && resourceIds.includes(entry.resource_id)
          )
          if (confirmed.length > 0) {
            toastInfo(t('matters.resource.rejectSkipped', { count: confirmed.length }))
          }
          await refreshMatter(client, matterId)
        },
        onError: (error) => {
          toastMatterFailure(t('matters.resource.rejectFailed'), error, t)
          void refreshMatter(client, matterId)
        }
      })
    },
    [api, client, matter, t]
  )
}
