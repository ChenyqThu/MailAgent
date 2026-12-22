// 撤销助手自己加进清单的任务：没跑完的派发取消，任务删掉。

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import { undoSuggestion } from '@shared/api/assistant'
import type { MatterItem } from '@shared/api/types/matter'
import { toastSuccess } from '@shared/state/toast'

import { refreshMatter } from '../matterMutation'
import { toastMatterFailure } from '../matterWriteErrorText'

export function useUndoAssistantTask(matterId: string): {
  undo(item: MatterItem): void
  pending: boolean
} {
  const { t } = useTranslation()
  const client = useQueryClient()
  const { mutate, isPending } = useMutation({
    mutationFn: ({ suggestionId }: { suggestionId: number; title: string }) =>
      undoSuggestion(suggestionId),
    onSuccess: (_, { title }) => toastSuccess(t('matters.tasks.undoneAdd', { title })),
    onError: (error) => toastMatterFailure(t('matters.toast.saveFailed'), error, t),
    onSettled: () => refreshMatter(client, matterId)
  })
  return {
    undo: ({ undo_suggestion_id: suggestionId, title }) => {
      if (suggestionId != null) mutate({ suggestionId, title })
    },
    pending: isPending
  }
}
