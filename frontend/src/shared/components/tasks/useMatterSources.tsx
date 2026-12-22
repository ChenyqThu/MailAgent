// 一件事项的资料，和打开其中一份的办法：邮件去邮件页，其余在抽屉里看。和事项页同一份缓存。

import { useMemo, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import type { MatterResourceListItem } from '@shared/api/types/matter'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'

import { useOpenCitation } from '../matters/detail/useOpenCitation'
import { useMattersApi } from '../matters/hooks'
import { refreshMatter } from '../matters/matterMutation'
import { ResourceDrawer } from '../matters/ResourceDrawer'
import { SUGGESTION_HIDE_SCOPE, withoutRejectedSuggestions } from '../matters/suggestionReject'

export function useMatterSources(
  matterId: string,
  /** 还没读到事项时为 undefined，这时抽屉不开 */
  matterVersion: number | undefined
): {
  resources: MatterResourceListItem[]
  open(item: MatterResourceListItem): void
  drawer: ReactNode
} {
  const api = useMattersApi()
  const client = useQueryClient()
  const [opened, setOpened] = useState<MatterResourceListItem | null>(null)
  const open = useOpenCitation(setOpened)
  // query-optional: 读不到就只写来源的种类，点不开原件
  const query = useQuery({
    queryKey: qk.matters.resources(matterId),
    queryFn: () => api.listResources(matterId, { includeUnavailable: true }),
    staleTime: 5 * 60_000,
    gcTime: 15 * 60_000
  })
  const rejected = useDeferredHidden(SUGGESTION_HIDE_SCOPE)
  const resources = useMemo(
    () => withoutRejectedSuggestions(query.data ?? [], rejected),
    [query.data, rejected]
  )
  const item = opened && (resources.find((row) => row.resource.id === opened.resource.id) ?? opened)
  return {
    resources,
    open,
    drawer:
      matterVersion === undefined ? null : (
        <ResourceDrawer
          open={item !== null}
          matterId={matterId}
          matterVersion={matterVersion}
          item={item}
          onClose={() => setOpened(null)}
          onChanged={() => void refreshMatter(client, matterId)}
        />
      )
  }
}
