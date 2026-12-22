// 打开一份提案逐项审阅：取提案、接受或拒绝、过期时就地说明。事项页和任务页共用。

import { useEffect, useEffectEvent, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type { Matter, MatterResourceListItem } from '@shared/api/types/matter'
import { asWriteError } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { toastSuccess } from '@shared/state/toast'

import { useMattersApi } from '../hooks'
import { isMatterStaleError, refreshMatter, useMatterMutation } from '../matterMutation'
import { MatterUpdateReview, type ReviewAcceptPayload } from '../MatterUpdateReview'
import { toastMatterFailure } from '../matterWriteErrorText'

type ReviewVerdict =
  | { kind: 'accept'; payload: ReviewAcceptPayload }
  | { kind: 'reject'; payload: string }

/** 换一份提案时调用方按 `updateId` 给 key。 */
export function MatterReviewDialog({
  matter,
  updateId,
  resources,
  onDone,
  onClose,
  onOpenResource,
  onRerun,
  rerunBusy
}: {
  matter: Matter
  updateId: number
  resources: MatterResourceListItem[]
  /** 接受或拒绝写入之后 */
  onDone(): void
  onClose(): void
  onOpenResource(resourceId: number): void
  /** 提案失效后的出口：再跑一轮 */
  onRerun?(): void
  rerunBusy?: boolean
}): React.ReactElement | null {
  const { t, i18n } = useTranslation()
  const api = useMattersApi()
  const queryClient = useQueryClient()
  const matterId = matter.public_id
  const [reviewError, setReviewError] = useState<string | null>(null)
  const selected = useQuery({
    queryKey: [...qk.matters.detail(matterId), 'update', updateId],
    queryFn: () => api.getUpdate(matterId, updateId)
  })
  // 没打开就算关了：否则再点同一条提案不会重新请求。
  const failed = selected.isLoadingError ? selected.error : null
  const giveUp = useEffectEvent((error: Error) => {
    toastMatterFailure(i18n.t('matters.review.openFailed'), error, i18n.t)
    onClose()
  })
  useEffect(() => {
    if (failed !== null) giveUp(failed)
  }, [failed])

  const review = useMatterMutation({
    matterId,
    // 提案或事项过期时由审阅面就地说明（setReviewError），不需要全局兜底再弹一条提示。
    meta: { skipErrorFallback: true },
    mutationFn: ({ kind, payload }: ReviewVerdict) =>
      kind === 'accept'
        ? api.acceptUpdate(
            matterId,
            updateId,
            {
              selected_change_ids: payload.selectedIds,
              edited_changes: payload.editedChanges,
              edited_summary: payload.editedSummary
            },
            { expectedVersion: matter.version }
          )
        : api.rejectUpdate(matterId, updateId, payload, { expectedVersion: matter.version }),
    // 🔴 接受和拒绝都不带撤销：服务端对这两个写入不给 undo descriptor，也没有等价的反向端点。
    onSuccess: async (_result, variables) => {
      setReviewError(null)
      await refreshMatter(queryClient, matterId)
      toastSuccess(
        variables.kind === 'accept'
          ? t('matters.toast.reviewAccepted', {
              // 与提案计数同一口径（Python proposal_change_count）：摘要即当前状态，也算一项。
              count:
                variables.payload.selectedIds.length +
                ((variables.payload.editedSummary ?? selected.data?.summary)?.trim() ? 1 : 0)
            })
          : t('matters.toast.reviewRejected')
      )
      onDone()
    },
    onError: (error) => {
      // 重新拉取由 `useMatterMutation` 统一做，这里只管文案。
      if (isMatterStaleError(error)) {
        setReviewError(
          asWriteError(error).code === 'E_UPDATE_STALE'
            ? t('matters.review.staleReload')
            : t('matters.review.versionReload')
        )
        return
      }
      toastMatterFailure(t('matters.toast.saveFailed'), error, t)
    }
  })

  if (!selected.data) return null
  return (
    <MatterUpdateReview
      matter={matter}
      update={selected.data}
      resources={resources}
      busy={review.isPending}
      error={reviewError}
      onClose={onClose}
      onAccept={(payload) => review.mutate({ kind: 'accept', payload })}
      onReject={(payload) => review.mutate({ kind: 'reject', payload })}
      onOpenResource={onOpenResource}
      onRerun={onRerun}
      rerunBusy={rerunBusy}
    />
  )
}
