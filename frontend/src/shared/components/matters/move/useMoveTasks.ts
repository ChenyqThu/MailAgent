// 把任务移到别的事项或收集箱，或新建一个事项再移过去。移完给撤销。

import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { moveMatterItems } from '@shared/api/matters'
import type { MatterDetailResponse, MatterItemsMoveResult } from '@shared/api/types/matter'
import { resolveApiBaseUrl } from '@shared/components/settings/custom-ai/shared'
import { matterTitle } from '@shared/lib/matterTitle'
import { qk } from '@shared/lib/queryKeys'

import { useMattersApi } from '../hooks'
import { refreshMatter, useMatterMutation } from '../matterMutation'
import { toastMatterFailure } from '../matterWriteErrorText'
import { queueTaskWrite } from '../queueTaskWrite'
import { useMatterUndoToast } from '../useMatterUndoToast'

/** 移到哪：已有的事项、收集箱，或用这个名字新建一个。 */
export type MoveDestination =
  | { kind: 'matter'; publicId: string }
  | { kind: 'inbox' }
  | { kind: 'new'; title: string }

export interface MoveRequest {
  /** 要移的任务，按现在所在的事项分开 */
  from: readonly { matterId: string; ids: readonly number[] }[]
  /** 只移一条时写在提示里 */
  title: string
  to: MoveDestination
}

interface MoveOutcome {
  moved: { matterId: string; result: MatterItemsMoveResult }[]
  /** 为这次移动新建的事项 */
  createdId: string | null
  /** 移了一部分以后停下的原因 */
  error: unknown
}

export function useMoveTasks(
  /** 移成之后、任务从列表里消失之前调用，用来安排焦点。 */
  onMoved: (ids: readonly number[]) => void
): { move(request: MoveRequest): void; pending: boolean } {
  const { t } = useTranslation()
  const api = useMattersApi()
  const queryClient = useQueryClient()
  const pushUndoToast = useMatterUndoToast()

  const mutation = useMatterMutation({
    matterId: ({ from }: MoveRequest) => from[0]?.matterId,
    mutationFn: async ({ from, to }: MoveRequest): Promise<MoveOutcome> => {
      const created = to.kind === 'new' ? (await api.create({ title: to.title })).matter : null
      const targetId = to.kind === 'matter' ? to.publicId : (created?.public_id ?? null)
      const moved: MoveOutcome['moved'] = []
      try {
        for (const { matterId, ids } of from) {
          const result = await queueTaskWrite(queryClient, api, matterId, (expectedVersion) =>
            moveMatterItems(resolveApiBaseUrl(), matterId, ids, targetId, { expectedVersion })
          )
          moved.push({ matterId, result })
        }
      } catch (error) {
        if (moved.length > 0) return { moved, createdId: created?.public_id ?? null, error }
        // 没移成就把刚建的空事项收走，不给清单留一个没人要的。
        if (created) {
          await api
            .trash(created.public_id, { expectedVersion: created.version })
            .catch(() => undefined)
          void refreshMatter(queryClient, created.public_id)
        }
        throw error
      }
      return { moved, createdId: created?.public_id ?? null, error: null }
    },
    onSuccess: ({ moved, createdId, error }, { title }) => {
      const results = moved.map(({ result }) => result)
      const ids = results.flatMap((result) => result.item_ids)
      onMoved(ids)
      const gone = new Set(ids)
      for (const { matterId } of moved) {
        queryClient.setQueryData<MatterDetailResponse>(
          qk.matters.detail(matterId),
          (current) =>
            current && { ...current, items: current.items?.filter((item) => !gone.has(item.id)) }
        )
      }
      const { target } = results[0]!
      const refresh = (): void => {
        for (const { matterId } of moved) void refreshMatter(queryClient, matterId)
        void refreshMatter(queryClient, target.public_id)
      }
      refresh()
      const name = matterTitle(target.title, target.builtin, t)
      const depsRemoved = results.reduce((sum, row) => sum + row.removed_dependency_count, 0)
      const lost = [
        depsRemoved > 0 ? t('matters.move.depsRemoved', { count: depsRemoved }) : null,
        results.some((row) => row.warnings?.includes('waiting_on_cleared'))
          ? t('matters.move.waitingCleared')
          : null
      ].filter((line) => line !== null)
      pushUndoToast(
        ids.length === 1
          ? t('matters.move.done', { title, target: name })
          : t('matters.move.doneMany', { count: ids.length, target: name }),
        results,
        moved[0]!.matterId,
        refresh,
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
      if (error !== null) toastMatterFailure(t('matters.move.someFailed'), error, t)
    },
    onError: (error, { from }) => {
      for (const { matterId } of from) void refreshMatter(queryClient, matterId)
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
