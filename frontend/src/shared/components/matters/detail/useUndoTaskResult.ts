// 撤销助手直接写进任务的结果。能不能撤只看派发上的 `update_undoable`；后来动过的部分服务端留着，
// 列在返回的 `kept` 里，这里说清楚是哪几样。

import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'

import { undoAutoAcceptedUpdate } from '@shared/api/matters'
import type {
  MatterItem,
  MatterItemDispatch,
  MatterUpdateUndoParts
} from '@shared/api/types/matter'
import { resolveApiBaseUrl } from '@shared/components/settings/custom-ai/shared'
import { enumLabel } from '@shared/lib/enumLabel'
import { useToastStore } from '@shared/state/toast'

import { refreshMatter } from '../matterMutation'
import { toastMatterFailure } from '../matterWriteErrorText'

/** 有结果可看的那份提案的编号：做完了，或交了提案等着看。没做成的没有。 */
export function resultUpdateOf(latest: MatterItemDispatch | undefined): number | null {
  return latest?.state === 'done' || latest?.state === 'proposed' ? latest.update_id : null
}

/** 现在能撤销的那份结果的编号，没有就是 null。 */
export function undoableResultOf(latest: MatterItemDispatch | undefined): number | null {
  return latest?.update_undoable ? latest.update_id : null
}

/** 哪几样因为后来改过而没有动，全都改回去了就是 undefined。 */
export function keptText(
  kept: MatterUpdateUndoParts,
  t: TFunction,
  language: string
): string | undefined {
  const names = [
    ...kept.fields.map((field) =>
      field === 'description'
        ? t('matters.item.description')
        : enumLabel(t, 'matters.eventField', field, { onUnknown: 'generic' }).text
    ),
    ...(['item_ids', 'progress_ids', 'resource_ids'] as const)
      .filter((key) => kept[key].length > 0)
      .map((key) => t(`matters.tasks.keptParts.${key}`))
  ]
  if (names.length === 0) return undefined
  return t('matters.tasks.resultKept', { what: new Intl.ListFormat(language).format(names) })
}

export function useUndoTaskResult(matterId: string): {
  undo(item: MatterItem, updateId: number): void
  pending: boolean
} {
  const { t, i18n } = useTranslation()
  const client = useQueryClient()
  const { mutate, isPending } = useMutation({
    mutationFn: ({ updateId }: { updateId: number; title: string }) =>
      undoAutoAcceptedUpdate(resolveApiBaseUrl(), matterId, updateId),
    onSuccess: ({ kept }, { title }) =>
      useToastStore.getState().push({
        variant: 'success',
        title: t('matters.tasks.resultUndone', { title }),
        detail: keptText(kept, t, i18n.language || 'zh-CN')
      }),
    onError: (error) => toastMatterFailure(t('matters.tasks.resultUndoFailed'), error, t),
    onSettled: () => refreshMatter(client, matterId)
  })
  return {
    undo: ({ title }, updateId) => mutate({ updateId, title }),
    pending: isPending
  }
}
