import { useQuery } from '@tanstack/react-query'

import { MatterReviewDialog } from '../matters/detail/MatterReviewDialog'
import { useMattersApi } from '../matters/hooks'
import { matterDetailQueryOptions } from '../matters/matterDetailQuery'
import { useMatterSources } from './useMatterSources'

/** 在任务页上打开一份提案逐项审阅。先读到它的事项才画。 */
export function TaskReview({
  matterId,
  updateId,
  onClose
}: {
  matterId: string
  updateId: number
  onClose(): void
}): React.ReactElement | null {
  const api = useMattersApi()
  // query-optional: 读不到事项就不开弹窗，任务行上仍有入口
  const matter = useQuery(matterDetailQueryOptions(api, matterId)).data?.matter
  const { resources, open, drawer } = useMatterSources(matterId, matter?.version)
  if (!matter) return null
  return (
    <>
      <MatterReviewDialog
        key={updateId}
        matter={matter}
        updateId={updateId}
        resources={resources}
        onDone={onClose}
        onClose={onClose}
        onOpenResource={(resourceId) => {
          const item = resources.find((row) => row.resource.id === resourceId)
          if (item) open(item)
        }}
      />
      {drawer}
    </>
  )
}
