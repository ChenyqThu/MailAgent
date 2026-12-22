// 把任务移到别的事项或收集箱，或新建一个事项再移过去。移完给撤销。

import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { moveMatterItems } from '@shared/api/matters'
import type { MatterDetailResponse, MatterItemsMoveResult } from '@shared/api/types/matter'
import { resolveApiBaseUrl } from '@shared/components/settings/custom-ai/shared'
import { matterTitle } from '@shared/lib/matterTitle'
import { qk } from '@shared/lib/queryKeys'

import { useMattersApi } from '../hooks'
import { queueMatterWrite, refreshMatter, useMatterMutation } from '../matterMutation'
import { toastMatterFailure } from '../matterWriteErrorText'
import { useMatterUndoToast } from '../useMatterUndoToast'

/** 移到哪：已有的事项、收集箱，或用这个名字新建一个。 */
export type MoveDestination =
  | { kind: 'matter'; publicId: string }
  | { kind: 'inbox' }
  | { kind: 'new'; title: string }

export interface MoveRequest {
  ids: readonly number[]
  /** 只移一条时写在提示里 */
  title: string
  to: MoveDestination
}

interface MoveOutcome {
  moved: MatterItemsMoveResult
  /** 为这次移动新建的事项 */
  createdId: string | null
}

export function useMoveTasks(
  matterId: string,
  /** 移成之后、任务从列表里消失之前调用，用来安排焦点。 */
  onMoved: (ids: readonly number[]) => void
): { move(request: MoveRequest): void; pending: boolean } {
  const { t } = useTranslation()
  const api = useMattersApi()
  const queryClient = useQueryClient()
  const pushUndoToast = useMatterUndoToast()
  const detailKey = qk.matters.detail(matterId)

  const mutation = useMatterMutation({
    matterId,
    mutationFn: async ({ ids, to }: MoveRequest): Promise<MoveOutcome> => {
      const seen = queryClient.getQueryData<MatterDetailResponse>(detailKey)?.matter.version
      if (seen === undefined) throw new Error('Matter is not loaded')
      const created = to.kind === 'new' ? (await api.create({ title: to.title })).matter : null
      const targetId = to.kind === 'matter' ? to.publicId : (created?.public_id ?? null)
      try {
        const moved = await queueMatterWrite(queryClient, matterId, seen, (expectedVersion) =>
          moveMatterItems(resolveApiBaseUrl(), matterId, ids, targetId, { expectedVersion })
        )
        return { moved, createdId: created?.public_id ?? null }
      } catch (error) {
        // 没移成就把刚建的空事项收走，不给清单留一个没人要的。
        if (created) {
          await api
            .trash(created.public_id, { expectedVersion: created.version })
            .catch(() => undefined)
          void refreshMatter(queryClient, created.public_id)
        }
        throw error
      }
    },
    onSuccess: ({ moved, createdId }, { ids, title }) => {
      onMoved(ids)
      const gone = new Set(moved.item_ids)
      queryClient.setQueryData<MatterDetailResponse>(
        detailKey,
        (current) =>
          current && { ...current, items: current.items?.filter((item) => !gone.has(item.id)) }
      )
      void refreshMatter(queryClient, matterId)
      void refreshMatter(queryClient, moved.target.public_id)
      const target = matterTitle(moved.target.title, moved.target.builtin, t)
      const lost = [
        moved.removed_dependency_count > 0
          ? t('matters.move.depsRemoved', { count: moved.removed_dependency_count })
          : null,
        moved.warnings?.includes('waiting_on_cleared') ? t('matters.move.waitingCleared') : null
      ].filter((line) => line !== null)
      pushUndoToast(
        ids.length === 1
          ? t('matters.move.done', { title, target })
          : t('matters.move.doneMany', { count: ids.length, target }),
        moved,
        matterId,
        () => void refreshMatter(queryClient, moved.target.public_id),
        {
          detail: lost.length > 0 ? lost.join(' ') : undefined,
          // 新建的事项随撤销一起收走。移回去以后它的版本变了，取最新的。
          afterUndo:
            createdId === null
              ? undefined
              : async () => {
                  const { matter } = await api.get(createdId)
                  await api.trash(createdId, { expectedVersion: matter.version })
                }
        }
      )
    },
    onError: (error) => {
      void refreshMatter(queryClient, matterId)
      toastMatterFailure(t('matters.move.failed'), error, t)
    }
  })

  return {
    move: (request) => {
      if (!mutation.isPending) mutation.mutate(request)
    },
    pending: mutation.isPending
  }
}
